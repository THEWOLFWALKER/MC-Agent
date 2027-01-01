import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import * as candidate from '../../../src/adapters/minecraft/candidate.js';
import { createMinecraftRuntime } from '../../../src/execution/factory.js';
import type { BodyAdapter, WorldObservation } from '../../../src/motor/contracts.js';
import { createControlServer, type ControlServerOptions } from '../../../src/server/index.js';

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

export const status = '/api/v1/status';
export const view = `${status}?view=inventory`;
export const headers = { authorization: 'Bearer local-fixture' };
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
export function windowItems(itemId: number, stateId = 1) {
  return { windowId: 0, stateId, carriedItem: { itemCount: 0 }, items: Array.from({ length: 46 }, (_, slot) =>
    itemId && [9, 45].includes(slot) ? { itemId, itemCount: slot === 9 ? 3 : 4, addedComponentCount: 0,
      removedComponentCount: 0, components: [], removeComponents: [] } : { itemCount: 0 }) };
}
export async function open(itemId = 5, options: ControlServerOptions = { cliBearer: 'local-fixture' }, start = true) {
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
  if (start) await runtime.start();
  const server = createControlServer(runtime, options);
  cleanup.push(() => server.close());
  const snapshot = vi.spyOn(runtime.bridge, 'snapshot');
  const getter = vi.spyOn(runtime.bridge, 'inventory', 'get');
  peek.mockClear(); observe.mockClear();
  const get = (url = view) => server.inject({ method: 'GET', url, headers });
  return { runtime, server, root, packet, get, peek, observe, snapshot, getter, predicted, write };
}
