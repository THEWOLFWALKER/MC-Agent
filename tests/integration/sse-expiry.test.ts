import { randomUUID } from 'node:crypto';
import { get, type IncomingMessage } from 'node:http';
import { expect, it } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { createControlServer } from '../../src/server/index.js';

const stream = '/api/v1/events/stream';
async function paired(options: { pollMs: number; heartbeatMs: number }) {
  const runtime = createRuntime({ db: ':memory:', profile: 'simulated', bridge: new FakeClientBridge() });
  const code = randomUUID(), bearer = randomUUID();
  const start = 1000, ttl = 50;
  let now = start;
  const app = createControlServer(runtime, { ...options, pairing: true, pairingCode: code, cliBearer: bearer,
    sessionTtlMs: ttl, now: () => now });
  const stats = app as typeof app & { activeSseConnections: number; activeSseBytes: number };
  const peers: IncomingMessage[] = [];
  const close = async () => {
    for (const peer of peers) peer.destroy();
    try { await app.close(); } finally { await runtime.close(); }
  };
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const response = await fetch(url + '/api/v1/pair', { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    expect(response.status).toBe(200);
    await response.body?.cancel();
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const open = async (path: string, cli = false) => {
      const peer = await new Promise<IncomingMessage>((resolve, reject) => {
        get(url + path, { agent: false, headers: cli ? { authorization: `Bearer ${bearer}` } : { cookie, origin: url },
          signal: AbortSignal.timeout(5000) }, resolve).once('error', reject);
      });
      peers.push(peer);
      const result = { status: peer.statusCode, frames: '', ended: false };
      peer.setEncoding('utf8').on('data', chunk => { result.frames += chunk; }).once('end', () => { result.ended = true; });
      return result;
    };
    return { open, close, stats, before: () => { now = start + ttl - 1; }, expire: () => { now = start + ttl; },
      publish: (kind: string) => runtime.session.events.publish(kind, {}, false, { ...runtime.bridge.context }) };
  } catch (error) { await close(); throw error; }
}

it('retires both paired URLs at the TTL boundary without affecting the same-scope CLI stream', async () => {
  const f = await paired({ pollMs: 5, heartbeatMs: 60_000 });
  try {
    const peers = await Promise.all([f.open(stream), f.open('/events'), f.open(stream, true)]);
    for (const peer of peers) expect(peer.status).toBe(200);
    f.before();
    f.publish('fixture.before');
    await expect.poll(() => peers.every(p => p.frames.includes('event: fixture.before\n'))).toBe(true);
    const boundary = peers.map(p => p.frames);
    f.expire();
    f.publish('fixture.after');
    await expect.poll(() => peers[2]!.frames).toContain('event: fixture.after\n');
    await expect.poll(() => peers[0]!.ended && peers[1]!.ended).toBe(true);
    for (const [i, peer] of peers.slice(0, 2).entries()) expect(peer.frames.slice(boundary[i]!.length)).toBe('');
    expect((await f.open(stream)).status).toBe(401);
    await expect.poll(() => [f.stats.activeSseConnections, f.stats.activeSseBytes]).toEqual([1, 0]);
    f.publish('fixture.still-live');
    await expect.poll(() => peers[2]!.frames).toContain('event: fixture.still-live\n');
  } finally { await f.close(); }
});

it('closes an idle paired stream on heartbeat without waiting for another event', async () => {
  const f = await paired({ pollMs: 60_000, heartbeatMs: 10 });
  try {
    const peer = await f.open(stream);
    await expect.poll(() => peer.frames).toContain('event: snapshot\n');
    f.expire();
    await expect.poll(() => peer.ended, { timeout: 1200 }).toBe(true);
    await expect.poll(() => [f.stats.activeSseConnections, f.stats.activeSseBytes]).toEqual([0, 0]);
  } finally { await f.close(); }
});
