import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { open } from './helpers/candidate-inventory.js';
import { createControlServer, type ControlServerOptions } from '../../src/server/index.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';

const code = '0123456789abcdef0123456789abcdef01234567';
const local = { host: '127.0.0.1:4040', origin: 'http://127.0.0.1:4040' };
const pair = { method: 'POST' as const, url: '/api/v1/pair', headers: local, payload: { code } };
async function fixture() {
  const f = await open();
  const webRoot = join(f.root, 'web'); mkdirSync(webRoot); writeFileSync(join(webRoot, 'index.html'), '<html lang="zh-CN"><div id="root"></div></html>');
  const options: ControlServerOptions = { playerInventory: true, webRoot, pairing: true, pairingCode: code };
  return { ...f, options };
}
it('refuses broader modes, tokens, noncandidate controls, unsafe web roots and inputs', async () => {
  const { runtime, options } = await fixture();
  expect(() => createControlServer(runtime, { setupManaged: true })).toThrow('setup-managed-configuration-invalid');
  for (const extra of [{ playerInventory: false }, { pairing: false }, { pairingCode: '' }, { pairingCode: 'short' },
    { host: '0.0.0.0' }, { allowedHosts: [] }, { allowedOrigin: 'https://other.invalid' }, { cliBearer: 'x' },
    { sessionTtlMs: Infinity }, { pairingTtlMs: NaN }, { playerReadonly: {} }, { playerCommission: {} }, { webRoot: '/' }]) {
    expect(() => createControlServer(runtime, { ...options, ...extra } as ControlServerOptions)).toThrow('player-inventory-configuration-invalid');
  }
  for (const candidate of [runtime.control, { ...runtime, inputsEnabled: true }, { ...runtime, bridge: { ...runtime.bridge } },
    { ...runtime, providerMetadata: { ...runtime.providerMetadata, networkEnabled: true } }]) {
    expect(() => createControlServer(candidate, options)).toThrow('player-inventory-configuration-invalid');
  }
});
it.each(['inventory', 'questions', 'unmanaged'] as const)('keeps the setup shutdown channel exclusive for %s', async mode => {
  const { runtime, options, root } = await fixture();
  const managed = mode !== 'unmanaged';
  if (mode === 'questions') {
    delete options.playerInventory;
    const apiKeyFile = join(root, 'dummy'); writeFileSync(apiKeyFile, 'synthetic', { mode: 0o600 });
    options.playerReadonly = { ...READONLY_PROVIDER, apiKeyFile, allowModelNetwork: true };
  }
  if (managed) options.setupManaged = true;
  const app = createControlServer(runtime, options);
  try {
    const html = (await app.inject({ url: '/', headers: local })).body;
    expect(/<html\b[^>]*data-setup-managed="true"/.test(html)).toBe(managed);
    expect(html.includes('data-player-inventory="true"')).toBe(mode !== 'questions');
    const result = await app.inject(pair), token = result.cookies[0]!;
    const headers = { ...local, cookie: `${token.name}=${token.value}`, 'x-csrf-token': result.json().csrfToken };
    const config = await app.inject({ url: '/api/v1/config', headers });
    expect(config.json().setupManaged).toBe(managed ? true : undefined);
    const call = vi.spyOn(runtime.control, 'command');
    for (const command of managed ? ['stop', 'quit'] : ['stop']) {
      const reply = await app.inject({ method: 'POST', url: '/api/v1/commands', headers, payload: { requestId: randomUUID(), command, payload: {} } });
      expect(reply.statusCode).toBe(managed ? 403 : 200);
    }
    expect(call).toHaveBeenCalledTimes(managed ? 0 : 1);
  } finally { await app.close(); }
});
it('uses explicit pairing, no ambient authority, no general command or provider and only the observed inventory', async () => {
  const { runtime, options, write, predicted, observe } = await fixture();
  const app = createControlServer(runtime, options);
  try {
    expect((await app.inject({ url: '/', headers: local })).body).toContain('data-player-inventory="true"');
    expect((await app.inject({ url: '/api/v1/status?view=inventory', headers: local })).statusCode).toBe(401);
    for (const headers of [{ host: local.host }, { ...local, authorization: 'Bearer x' }, { ...local, origin: 'http://127.0.0.1:4041' }, { ...local, host: '127.0.0.1:garbage' }]) {
      expect((await app.inject({ ...pair, headers })).statusCode).toBe(403);
    }
    const result = await app.inject(pair); expect(result.statusCode).toBe(200);
    expect((await app.inject(pair)).statusCode).toBe(409);
    const token = result.cookies[0]!;
    const headers = { ...local, cookie: `${token.name}=${token.value}`, 'x-csrf-token': result.json().csrfToken };
    const read = (path: string) => app.inject({ url: `/api/v1/${path}`, headers });
    const profile = 'minecraft-26.1-candidate';
    expect((await read('config')).json()).toMatchObject({ profile, playerInventory: true, pairing: true });
    expect((await read('provider')).json()).toMatchObject({ configured: false, networkEnabled: false });
    expect((await read('capabilities')).json()).toMatchObject({ profile, inputsEnabled: false });
    expect((await read('status')).json().gameInput?.allowed).not.toBe(true);
    expect((await read('status?view=inventory')).json().inventory).toBeDefined();
    for (const route of ['doctor', 'events', 'memories', 'tasks']) expect((await read(route)).statusCode).toBe(403);
    const goals = vi.spyOn(runtime.control, 'goals');
    expect((await read('goals')).json()).toEqual([]); expect(goals).not.toHaveBeenCalled();
    const call = vi.spyOn(runtime.control, 'command');
    const submit = (command: string, payload = {}) => app.inject({ method: 'POST', url: '/api/v1/commands', headers, payload: { command, requestId: randomUUID(), payload } });
    expect((await submit('message', { text: 'not permitted' })).statusCode).toBe(403);
    expect((await submit('resume')).statusCode).toBe(403);
    expect(call).not.toHaveBeenCalled();
    for (const route of ['player-readonly', 'player-commission/submit']) {
      expect((await app.inject({ method: 'POST', url: `/api/v1/${route}`, headers, payload: {} })).statusCode).toBeGreaterThanOrEqual(400);
    }
    expect(predicted).not.toHaveBeenCalled(); expect(observe).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
    expect((await submit('pause')).statusCode).toBe(200);
  } finally { await app.close(); }
});
it('sends a scoped snapshot with the inventory total, never event history, and retires an expired stream', async () => {
  const { runtime, options } = await fixture();
  let at = 10;
  const app = createControlServer(runtime, { ...options, now: () => at, sessionTtlMs: 20, heartbeatMs: 5,
    onSseConnection: state => { if (state === 'open') queueMicrotask(() => { at += 30; }); } });
  try {
    const result = await app.inject(pair), token = result.cookies[0]!;
    const headers = { ...local, cookie: `${token.name}=${token.value}` };
    const events = vi.spyOn(runtime.control, 'events');
    const frames = await app.inject({ url: '/api/v1/events/stream?cursor=0', headers });
    expect(frames.statusCode).toBe(200);
    expect(frames.body).toContain('event: snapshot');
    expect(frames.body).toContain('"inventory":7');
    expect(frames.body).not.toContain('inventoryView');
    expect(events).not.toHaveBeenCalled();
    expect((await app.inject({ url: '/api/v1/config', headers })).statusCode).toBe(401);
  } finally { await app.close(); }
});
