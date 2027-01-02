import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { bagFixture } from './helpers/bag-continuity.js';
import { connectMinecraft } from '../../src/adapters/minecraft/candidate.js';
import { createMinecraftRuntime } from '../../src/execution/factory.js';
import { createControlServer } from '../../src/server/index.js';

it.each(['manual', 'first-bag', 'unmanaged'])('limits positive mirror counts to paired healthy managed inventory: %s', async mode => {
  const { root, bot, health, write } = bagFixture();
  const webRoot = join(root, 'web');
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, 'index.html'), '<html></html>');
  const first = mode === 'first-bag', managed = mode !== 'unmanaged';
  const runtime = await createMinecraftRuntime({ db: join(root, 'state.sqlite') }, async () => {
    const session = await connectMinecraft({ root, username: 'Observer', world: 'offline', port: 12345,
      maxDigs: 0, materials: [] }, undefined, first ? true : undefined);
    const now = Math.ceil(session.clock.now());
    session.clock.now = () => now;
    return session;
  });
  let server: ReturnType<typeof createControlServer> | undefined;
  try {
    await runtime.start();
    const code = 'b'.repeat(40), path = '/api/v1/status', view = `${path}?view=inventory`;
    const app = server = createControlServer(runtime, { webRoot, pairingCode: code, pairing: true, playerInventory: true,
      ...(managed && { setupManaged: true }), ...(first && { firstBag: true }) });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    expect((await fetch(origin + view)).ok).toBe(false);
    const pair = await fetch(origin + '/api/v1/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    expect(pair.status).toBe(200);
    const cookie = pair.headers.get('set-cookie')!.split(';')[0]!;
    const token = (await pair.json() as { csrfToken: string }).csrfToken;
    const read = async (url = view) => {
      const response = await fetch(origin + url, { headers: { cookie, 'x-csrf-token': token } });
      expect(response.status).toBe(200);
      if (url === view) expect(response.headers.get('cache-control')).toBe('no-store');
      const body = await response.text();
      expect(body).not.toContain('private-effect-details');
      return JSON.parse(body);
    };
    const mirror = Object.assign(bot.entity, { effects: { 1: { label: 'private-effect-details' }, 3: {} } as Record<string, object> });
    expect(await read(path)).not.toHaveProperty('inventoryView');
    expect(runtime.control.status('inventory').inventoryView).not.toHaveProperty('effectCount');
    const healthy = await read();
    expect(healthy.inventoryView.state).toBe('complete');
    if (managed) expect(healthy.inventoryView.effectCount).toBe(2);
    else expect(healthy.inventoryView).not.toHaveProperty('effectCount');
    for (const effects of [{ invalid: {} }, {}] as Record<string, object>[]) {
      mirror.effects = effects;
      const result = await read();
      expect(result.inventoryView.state).toBe('complete');
      expect(result.inventoryView).not.toHaveProperty('effectCount');
    }
    health(19);
    const injured = await read();
    expect(injured.inventoryView).not.toHaveProperty('effectCount');
    if (first) expect(injured.bagRead.kind).toBe('injured');
    mirror.effects = { 2: {} };
    expect((await read()).inventoryView).toEqual({ state: 'unknown' });
    expect(runtime.providerSession).toBeUndefined();
    expect(runtime.inputsEnabled).toBe(false);
    expect(write).not.toHaveBeenCalled();
  } finally { await server?.close(); await runtime.close(); }
});
