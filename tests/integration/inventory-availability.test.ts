import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { bagFixture } from './helpers/bag-continuity.js';
import { connectMinecraft, firstBagReader } from '../../src/adapters/minecraft/candidate.js';
import { createMinecraftRuntime } from '../../src/execution/factory.js';
import { createControlServer } from '../../src/server/index.js';

const view = '/api/v1/status?view=inventory';
const header = 'x-bag-read';
const code = 'c'.repeat(40);
const host = '127.0.0.1:41777';

it.each(['expiry', 'read-deadline', 'no-read', 'internal', 'other-session', 'prior-generation',
  'wire-gap', 'late-gap', 'mirror', 'moved', 'new-health', 'new-slot', 'hazard', 'clock', 'bad-food', 'bad-saturation'])
  ('diagnoses only a proven read-only expiry: %s', async fault => {
    const { root, packet, bot, health, terrain, write } = bagFixture();
    const webRoot = join(root, 'web');
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, 'index.html'), '<html></html>');
    let now = 0;
    const runtime = await createMinecraftRuntime({ db: join(root, 'state.sqlite') }, async () => {
      const session = await connectMinecraft({ root, username: 'Observer', world: 'offline', port: 12345,
        maxDigs: 0, materials: [] }, undefined, true);
      now = Math.ceil(session.clock.now());
      session.clock.now = () => now;
      return session;
    });
    let server: ReturnType<typeof createControlServer> | undefined;
    try {
      await runtime.start();
      const create = () => createControlServer(runtime, { webRoot, pairingCode: code, pairing: true,
        playerInventory: true, setupManaged: true, firstBag: true });
      const app = server = create();
      const pair = await app.inject({ method: 'POST', url: '/api/v1/pair', headers: { host, origin: `http://${host}` }, payload: { code } });
      expect(pair.statusCode).toBe(200);
      const cookie = String(pair.headers['set-cookie']).split(';')[0]!;
      const read = (url = view, token = pair.json().csrfToken) => app.inject({ method: 'GET', url,
        headers: { host, cookie, ...(token && { 'x-csrf-token': token }) } });
      const healthy = await read();
      expect(healthy.json().inventoryView.state).toBe('complete');
      expect(healthy.headers[header]).toBeUndefined();
      if (fault === 'other-session') {
        const other = create();
        try {
          const paired = await other.inject({ method: 'POST', url: '/api/v1/pair', headers: { host, origin: `http://${host}` }, payload: { code } });
          expect(paired.statusCode).toBe(200);
          health(19);
          const response = await other.inject({ method: 'GET', url: view, headers: { host,
            cookie: String(paired.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': paired.json().csrfToken } });
          expect(response.json().bagRead.kind).toBe('injured');
        } finally { await other.close(); }
      } else health(19);
      if (!['no-read', 'internal', 'other-session'].includes(fault)) {
        const injured = await read();
        expect(injured.json().bagRead).toMatchObject({ kind: 'injured', remainingMs: 10_000 });
        expect(injured.headers[header]).toBeUndefined();
      }
      if (fault === 'prior-generation') health(19);
      if (fault === 'internal' || fault === 'prior-generation') {
        expect(firstBagReader(runtime.bridge, runtime.bodyAdapter!)!()?.kind).toBe('injured');
      }
      for (let i = 0; i < (fault === 'read-deadline' ? 9 : 10); i++) {
        now += 1000;
        if (i === 9 && fault === 'mirror') bot.food--;
        if (fault !== 'wire-gap') packet('keep_alive', {});
      }
      if (fault === 'read-deadline') {
        now += 999;
        const last = await read();
        expect(last.json().bagRead.remainingMs).toBe(1);
        expect(last.headers[header]).toBeUndefined();
        now += 0.25;
      }
      if (fault === 'late-gap') now += 2001;
      if (fault === 'bad-food') bot.food = 99;
      if (fault === 'bad-saturation') bot.foodSaturation = -1;
      if (fault === 'moved') bot.entity.onGround = false;
      if (fault === 'new-health') health(19);
      if (fault === 'new-slot') packet('set_slot', { windowId: 0, stateId: 2, slot: 9, item: { itemId: 1, itemCount: 3 } });
      if (fault === 'hazard') terrain.floor = 'magma_block';
      if (fault === 'clock') now--;
      const plain = await read(view, '');
      expect(plain.headers[header]).toBeUndefined();
      expect((await read(view, 'wrong')).headers[header]).toBeUndefined();
      expect((await read('/api/v1/status')).headers[header]).toBeUndefined();
      const result = await read();
      expect(result.statusCode).toBe(200);
      expect(result.json()).toStrictEqual(plain.json());
      expect(result.json().inventoryView.state).toBe('unknown');
      expect(result.json()).not.toHaveProperty('bagRead');
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers[header]).toBe(['expiry', 'read-deadline'].includes(fault) ? 'expired' : undefined);
      health(20);
      expect((await read()).headers[header]).toBeUndefined();
      health(19);
      const repeated = await read();
      expect(repeated.json()).not.toHaveProperty('bagRead');
      expect(repeated.headers[header]).toBeUndefined();
      expect(runtime.inputsEnabled).toBe(false);
      expect(write).not.toHaveBeenCalled();
    } finally {
      try { await server?.close(); } finally { await runtime.close(); }
    }
  });
