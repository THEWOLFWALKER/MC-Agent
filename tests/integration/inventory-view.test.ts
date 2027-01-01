import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as candidate from '../../src/adapters/minecraft/candidate.js';
import { createMinecraftRuntime } from '../../src/execution/factory.js';
import type { BodyAdapter, WorldObservation } from '../../src/motor/contracts.js';
import { createControlServer, type ControlServerOptions } from '../../src/server/index.js';
import { inventoryItems, inventoryKey } from '../../web/src/api.js';

// As in candidate-crafting-observation: replace the isolated package installation and bot,
// not the packet listener, PlayerInventory, frame authority, SQLite, control or HTTP handlers.
const fixture = vi.hoisted(() => ({ root: '', create: () => new Object(), lock: '{"packages":{},"inventoryFixture":true}' }));
vi.mock('node:module', async load => {
  const mod = await load<typeof import('node:module')>();
  return { ...mod, createRequire(path: string) {
    if (!fixture.root || path !== join(fixture.root, 'node_modules/mineflayer/package.json')) return mod.createRequire(path);
    return Object.assign((name: string) => {
      if (name === 'mineflayer') return { createBot: fixture.create };
      if (name !== 'minecraft-data') throw Error('unexpected package');
      return () => ({ version: { version: 775, dataVersion: 4786 }, entitiesByName: { item: { id: 71, metadataKeys: { 8: 'item' } } },
        blocksByName: { air: { defaultState: 0 } }, items: { 5: { name: 'oak_planks' }, 8: { name: 'stick' } } });
    }, { resolve: (name: string) => join(fixture.root, 'node_modules', name, 'index.js') });
  } };
});
vi.mock('node:crypto', async load => {
  const mod = await load<typeof import('node:crypto')>();
  return { ...mod, createHash(algo: string) {
    const hash = mod.createHash(algo);
    const update = hash.update.bind(hash);
    return Object.assign(hash, { update: (data: string | Buffer) => Buffer.isBuffer(data) && data.toString() === fixture.lock
      ? { digest: () => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' } : update(data) });
  } };
});

const status = '/api/v1/status';
const view = `${status}?view=inventory`;
const headers = { authorization: 'Bearer local-fixture' };
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
  fixture.root = '';
  vi.restoreAllMocks();
});
function point(x: number, y: number, z: number) {
  return { x, y, z, floored: () => point(x, y, z), offset: (a: number, b: number, c: number) => point(x+a, y+b, z+c),
    minus: () => ({ norm: () => 1, unit: () => ({ norm: () => 1 }) }) };
}
function windowItems(itemId: number, stateId = 1) {
  return { windowId: 0, stateId, carriedItem: { itemCount: 0 }, items: Array.from({ length: 46 }, (_, slot) =>
    itemId && [9, 45].includes(slot) ? { itemId, itemCount: slot === 9 ? 3 : 4, addedComponentCount: 0,
      removedComponentCount: 0, components: [], removeComponents: [] } : { itemCount: 0 }) };
}
async function open(itemId = 5, options: ControlServerOptions = { cliBearer: 'local-fixture' }) {
  const root = fixture.root = mkdtempSync(join(tmpdir(), 'fec-view-'));
  cleanup.push(async () => { rmSync(root, { recursive: true, force: true }); });
  writeFileSync(join(root, 'package-lock.json'), fixture.lock);
  const write = vi.fn();
  const client = Object.assign(new EventEmitter(), { write });
  const packet = (name: string, data: unknown, state = 'play') => client.emit('packet', data, { name, state });
  const bot = Object.assign(new EventEmitter(), { _client: client, version: '26.1', protocolVersion: 775, food: 20, health: 20,
    game: { gameMode: 'survival', dimension: 'overworld' },
    entity: { id: 7, position: point(0,5,0), velocity: point(0,0,0), yaw: 0, pitch: 0, eyeHeight: 1.62, onGround: true },
    blockAt: ({ x,y,z }: ReturnType<typeof point>) => x === 0 && y === 4 && z === 0
      ? { name: 'stone', boundingBox: 'block', shapes: [[0,0,0,1,1,1]] } : null,
    world: { raycast: () => ({ position: point(0,4,0) }) }, quit: () => bot.emit('end') });
  const predicted = vi.fn(() => { throw Error('predicted inventory read'); });
  Object.defineProperty(bot, 'inventory', { get: predicted });
  fixture.create = () => {
    queueMicrotask(() => {
      packet('success', { username: 'Observer' }, 'login');
      packet('login', { entityId: 7, worldState: { name: 'minecraft:overworld', gamemode: 'survival' } });
      packet('map_chunk', {}); packet('window_items', windowItems(itemId)); bot.emit('forcedMove'); bot.emit('spawn');
    });
    return bot;
  };
  // Instrument the original adapter just before it is frozen, preserving identity and dispatch.
  const peek = vi.fn<() => WorldObservation | undefined>();
  const observe = vi.fn<BodyAdapter['observe']>();
  const runtime = await createMinecraftRuntime({ db: join(root, 'test.sqlite') }, async () => {
    const freeze = Object.freeze;
    const spy = vi.spyOn(Object, 'freeze').mockImplementation(value => {
      const adapter = value as BodyAdapter;
      if (adapter?.source === 'observed-server' && adapter.peek && !Object.isFrozen(adapter)) {
        peek.mockImplementation(adapter.peek.bind(adapter)); observe.mockImplementation(adapter.observe.bind(adapter));
        Object.assign(adapter, { peek, observe });
      }
      return freeze(value);
    });
    try { return await candidate.connectMinecraft({ root, username: 'Observer', world: 'offline', port: 12345, maxDigs: 0, materials: [] }); }
    finally { spy.mockRestore(); }
  });
  cleanup.push(() => runtime.close());
  await runtime.start();
  const server = createControlServer(runtime, options);
  cleanup.push(() => server.close());
  const snapshot = vi.spyOn(runtime.bridge, 'snapshot');
  const getter = vi.spyOn(runtime.bridge, 'inventory', 'get');
  peek.mockClear(); observe.mockClear();
  const get = (url = view) => server.inject({ method: 'GET', url, headers });
  return { runtime, server, packet, get, peek, observe, snapshot, getter, predicted, write };
}

it('aggregates a single inbound frame including offhand; no extra observation, input or persistence', async () => {
  const { runtime, get, peek, observe, snapshot, getter, predicted, write, packet } = await open();
  const head = runtime.control.eventsHead();
  const response = await get();
  const body = response.json();
  expect(response.statusCode).toBe(200);
  expect(body.inventory).toBe(7);
  expect(body.inventoryView).toEqual({ state: 'complete', revision: body.observation.revision, scope: 'player-5-45', items: [{ item: 'oak_planks', count: 7 }] });
  expect(response.headers['cache-control']).toContain('no-store');
  expect(peek).toHaveBeenCalledTimes(1);
  expect(peek.mock.results[0]!.value.revision).toBe(body.inventoryView.revision);
  for (const spy of [observe, snapshot, getter, predicted, write]) expect(spy).not.toHaveBeenCalled();
  expect(runtime.control.eventsHead()).toBe(head);
  expect(runtime.store.getLatestCheckpoint('runtime')).toBeUndefined();
  packet('window_items', windowItems(8, 2));
  const next = (await get()).json();
  expect(next.inventoryView.items).toEqual([{ item: 'stick', count: 7 }]);
  expect(next.inventoryView.revision).not.toBe(body.inventoryView.revision);
  packet('window_items', windowItems(0, 3));
  expect((await get()).json()).toMatchObject({ inventory: 0, inventoryView: { state: 'complete', items: [] } });
  packet('respawn', {});
  expect((await get()).json().inventoryView).toEqual({ state: 'unknown' });
});

it('accepts the redacted candidate HTTP payloads directly in the web inventory validators', async () => {
  const { get, packet } = await open();
  const plain = (await get(status)).json();
  const key = inventoryKey(plain);
  expect(key).toBeTruthy();
  expect(inventoryItems(plain, key)).toBeUndefined();
  const detailed = (await get()).json();
  for (const response of [plain, detailed]) {
    expect(response.body.context).toEqual(response.context);
    expect([undefined, 'ready']).toContain(response.session.clientState);
  }
  expect(inventoryItems(detailed, key)).toEqual([{ item: 'oak_planks', count: 7 }]);
  packet('window_items', windowItems(0, 2));
  const empty = (await get()).json();
  expect(inventoryItems(empty, key)).toBeUndefined();
  expect(inventoryItems(empty, inventoryKey((await get(status)).json()))).toEqual([]);
});

it('rejects an authentic frame from another connection even at equal revision, actor, world and total', async () => {
  const first = await open();
  const second = await open(8);
  const old = (await first.get()).json();
  const current = (await second.get()).json();
  expect(old.context.connectionEpoch).not.toBe(current.context.connectionEpoch);
  expect(current.inventory).toBe(7);
  expect(old.inventory).toBe(current.inventory);
  expect(old.observation.revision).toBe(current.observation.revision);
  expect(current.inventoryView.items).toEqual([{ item: 'stick', count: 7 }]);
  expect(inventoryItems(old, inventoryKey(current))).toBeUndefined();
  second.peek.mockReturnValueOnce(first.peek.mock.results[0]!.value);
  const rejected = await second.get();
  expect(rejected.json().inventoryView).toEqual({ state: 'unknown' });
  expect(rejected.body).not.toMatch(/oak_planks|stick/);
  expect(second.peek).toHaveBeenCalledTimes(2);
});

it('withholds a valid sample when the bridge and adapter are no longer approved as a pair', async () => {
  const { get, runtime } = await open();
  expect((await get()).json().inventoryView.state).toBe('complete');
  const approved = candidate.approvedMinecraft;
  vi.spyOn(candidate, 'approvedMinecraft').mockImplementation((bridge, adapter) =>
    bridge === runtime.bridge && adapter === runtime.bodyAdapter ? false : approved(bridge, adapter));
  const response = await get();
  expect(response.json().inventoryView).toEqual({ state: 'unknown' });
  expect(response.body).not.toContain('oak_planks');
});

it('clears a previously complete view for an aged frame, then for a paused runtime with fresh packets', async () => {
  const { get, peek, runtime, packet } = await open();
  expect((await get()).json().inventoryView.state).toBe('complete');
  const frame = peek.mock.results[0]!.value as WorldObservation;
  peek.mockReturnValueOnce(frame);
  const now = vi.spyOn(performance, 'now').mockReturnValue(frame.observedAt + 501);
  try { expect((await get()).json().inventoryView).toEqual({ state: 'unknown' }); }
  finally { now.mockRestore(); }
  packet('window_items', windowItems(8, 2));
  expect((await get()).json().inventoryView.state).toBe('complete');
  await runtime.control.command({ requestId: 'pause-before-view', command: 'pause', payload: {} });
  packet('window_items', windowItems(5, 3));
  const paused = await get();
  expect(paused.json()).toMatchObject({ paused: true, inventoryView: { state: 'unknown' } });
  expect(paused.body).not.toMatch(/oak_planks|stick/);
});

it('never samples for legacy open mode, malformed selectors, bad origin, peer, host or bearer', async () => {
  const legacy = await open(5, {});
  const denied = await legacy.server.inject({ url: view });
  expect(denied.statusCode).toBe(401);
  expect(denied.headers['cache-control']).toContain('no-store');
  expect(legacy.peek).not.toHaveBeenCalled();
  const { server, peek, get } = await open();
  for (const [request, expected] of [
    [{}, 401], [{ headers: { authorization: 'local-fixture' } }, 401], [{ headers: { authorization: 'Bearer expired' } }, 401],
    [{ headers: { ...headers, origin: 'https://remote.invalid' } }, 403], [{ headers: { ...headers, host: 'remote.invalid' } }, 403],
    [{ headers, remoteAddress: '192.0.2.1' }, 403],
  ] as const) {
    const response = await server.inject({ url: view, ...request });
    expect(response.statusCode).toBe(expected);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body).not.toMatch(/inventoryView|oak_planks/);
  }
  for (const query of ['view=', 'view=Inventory', 'view=inventory&view=inventory', 'view=inventory&slots=1']) {
    const response = await get(`${status}?${query}`);
    expect(response.statusCode).toBe(400);
    expect(response.headers['cache-control']).toContain('no-store');
  }
  expect(peek).not.toHaveBeenCalled();
});

it('permits a live paired browser but rejects the same cookie at expiry before reading', async () => {
  let now = 10;
  const { server, peek } = await open(5, { pairing: true, pairingCode: 'fixture', sessionTtlMs: 100, now: () => now });
  const paired = await server.inject({ method: 'POST', url: '/api/v1/pair', payload: { code: 'fixture' } });
  expect(paired.statusCode).toBe(200);
  const cookie = paired.cookies[0]!;
  const request = () => server.inject({ url: view, cookies: { [cookie.name]: cookie.value } });
  expect((await request()).json().inventoryView.state).toBe('complete');
  now += 100;
  expect((await request()).statusCode).toBe(401);
  expect(peek).toHaveBeenCalledTimes(1);
});

it('does not propagate an opted-in read to ordinary status, SSE snapshot, saved checkpoint, receipt or events', async () => {
  const { runtime, get } = await open();
  expect((await get()).json().inventoryView.state).toBe('complete');
  const plain = await get(status);
  expect(plain.json().inventory).toBe(7);
  const receipt = await runtime.control.command({ requestId: 'save-after-view', command: 'save', payload: {} });
  expect(receipt.state).toBe('terminal');
  const saved = runtime.store.getLatestCheckpoint('runtime');
  expect(saved?.payload).toMatchObject({ inventory: 7 });
  const events = await get('/api/v1/events');
  expect(events.statusCode).toBe(200);
  const stream = createControlServer(runtime, { cliBearer: 'local-fixture', onSseConnection(state) {
    if (state === 'open') setImmediate(() => { void stream.close(); });
  } });
  const response = await stream.inject({ url: '/api/v1/events/stream', headers });
  const snapshot = response.body.match(/event: snapshot\ndata: (.+)\n\n/);
  expect(JSON.parse(snapshot![1]!)).toMatchObject({ inventory: 7 });
  expect(JSON.stringify([plain.body, receipt, saved, events.body, response.body])).not.toMatch(/inventoryView|oak_planks|player-5-45/);
});
