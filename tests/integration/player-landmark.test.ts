import Fastify from 'fastify';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { connectMinecraft } from '../../src/adapters/minecraft/candidate.js';
import { createMinecraftRuntime } from '../../src/execution/factory.js';
import type { BodyAdapter } from '../../src/motor/contracts.js';
import { registerPlayerLandmark } from '../../src/server/player-landmark.js';

// Synthetic package boundary only: exercise actual connection events, observation
// binding, runtime ownership, Fastify and disk SQLite. No game or provider.
const fake = vi.hoisted(() => ({ root: '', bot: () => new Object(), lock: '{"packages":{},"landmarkFixture":true}' }));
vi.mock('node:module', async load => {
  const mod = await load<typeof import('node:module')>();
  return { ...mod, createRequire(path: string) {
    if (!fake.root || path !== join(fake.root, 'node_modules/mineflayer/package.json')) return mod.createRequire(path);
    return Object.assign((name: string) => {
      if (name === 'mineflayer') return { createBot: fake.bot };
      if (name !== 'minecraft-data') throw Error('unexpected package');
      return () => ({ version: { version: 775, dataVersion: 4786 }, entitiesByName: { item: { id: 71, metadataKeys: { 8: 'item' } } },
        blocksByName: { air: { defaultState: 0 } }, items: {} });
    }, { resolve: (name: string) => join(fake.root, 'node_modules', name, 'index.js') });
  } };
});
vi.mock('node:crypto', async load => {
  const mod = await load<typeof import('node:crypto')>();
  return { ...mod, createHash(algo: string) {
    const hash = mod.createHash(algo), update = hash.update.bind(hash);
    return Object.assign(hash, { update: (data: string | Buffer) => Buffer.isBuffer(data) && data.toString() === fake.lock
      ? { digest: () => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' } : update(data) });
  } };
});
class Point {
  constructor(public x: number, public y: number, public z: number) {}
  floored() { return new Point(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z)); }
  offset(x: number, y: number, z: number) { return new Point(this.x+x, this.y+y, this.z+z); }
  minus() { return { norm: () => 1, unit: () => ({ norm: () => 1 }) }; }
}
const temp = realpathSync(tmpdir());
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
  if (fake.root && realpathSync(fake.root) === fake.root && fake.root.startsWith(join(temp, 'landmark-test-'))) rmSync(fake.root, { recursive: true });
  fake.root = ''; vi.restoreAllMocks();
});
const key = 'player-landmark:v1';
async function fixture(port = 12345, world = 'PrivateWorld') {
  const root = fake.root ||= mkdtempSync(join(temp, 'landmark-test-'));
  writeFileSync(join(root, 'package-lock.json'), fake.lock);
  const write = vi.fn(), client = Object.assign(new EventEmitter(), { write });
  const packet = (name: string, data: unknown, state = 'play') => client.emit('packet', data, { name, state });
  const entity = { id: 7, position: new Point(-12.1, 62, -0.1), velocity: new Point(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.62, onGround: true };
  const support = () => entity.position.floored().offset(0, -1, 0);
  const bot = Object.assign(new EventEmitter(), { _client: client, version: '26.1', protocolVersion: 775, food: 20, health: 20,
    game: { gameMode: 'survival', dimension: 'overworld' }, entity,
    blockAt: (p: Point) => p.x === support().x && p.y === support().y && p.z === support().z
      ? { name: 'stone', boundingBox: 'block', shapes: [[0,0,0,1,1,1]] } : null,
    world: { raycast: () => ({ position: support() }) }, quit: () => bot.emit('end') });
  fake.bot = () => {
    queueMicrotask(() => {
      packet('success', { username: 'PrivateActor' }, 'login');
      packet('login', { entityId: 7, worldState: { name: 'minecraft:overworld', gamemode: 'survival' } });
      packet('map_chunk', {}); packet('window_items', { windowId: 0, stateId: 1, carriedItem: { itemCount: 0 },
        items: Array.from({ length: 46 }, () => ({ itemCount: 0 })) });
      bot.emit('forcedMove'); bot.emit('spawn');
    });
    return bot;
  };
  const observe = vi.fn<BodyAdapter['observe']>();
  const runtime = await createMinecraftRuntime({ db: join(root, 'player.sqlite') }, async () => {
    const freeze = Object.freeze;
    const spy = vi.spyOn(Object, 'freeze').mockImplementation(value => {
      const a = value as BodyAdapter;
      if (a?.source === 'observed-server' && a.peek && !Object.isFrozen(a)) {
        observe.mockImplementation(a.observe.bind(a)); Object.assign(a, { observe });
      }
      return freeze(value);
    });
    try { return await connectMinecraft({ root, username: 'PrivateActor', world, port, maxDigs: 0, materials: [] }); }
    finally { spy.mockRestore(); }
  });
  const app = Fastify();
  const close = async () => { await app.close(); await runtime.close(); };
  cleanup.push(close);
  await runtime.start();
  const session = { current: {} as object | undefined, isolated: true, valid: () => true };
  registerPlayerLandmark(app, runtime, port, req => req.headers['x-csrf-token'] === 'fixture' && session.valid() ? session.current : undefined, () => session.isolated);
  const context = runtime.bridge.context, body = { context, confirmSameSave: true };
  const post = (action: string, payload: object | string = body, token = 'fixture') => app.inject({ method: 'POST',
    url: '/api/v1/player-landmark/' + action, payload, headers: { 'content-type': 'application/json', 'x-csrf-token': token } });
  const db = runtime.store.db;
  const row = () => db.prepare('SELECT value FROM memory_scope WHERE key=?').pluck().get(key) as string | undefined;
  observe.mockClear();
  return { app, post, db, observe, runtime, session, entity, context, body, row, write, packet, close };
}
const unavailable = { state: 'unavailable' };
it('rejects a registration port that differs from the actual candidate connection', async () => {
  const f = await fixture(12345);
  const other = Fastify();
  try { expect(() => registerPlayerLandmark(other, f.runtime, 12346, () => ({}), () => true)).toThrow('landmark-unavailable'); }
  finally { await other.close(); }
});
it('rejects ambiguous raw JSON, excess bytes and malformed UTF-8 only for landmark endpoints', async () => {
  const f = await fixture();
  f.app.post('/other', async req => req.body);
  const json = JSON.stringify(f.body);
  const insert = (prefix: string) => '{' + prefix + ',' + json.slice(1);
  const raw = [insert('"confirmSameSave":false'), insert('"confirmSameS\\u0061ve":true'), insert('"context":{}'),
    json.replace('"accountId":', '"accountId":"wrong","accountId":'),
    json.replace('"bodyEpoch":', '"bodyEp\\u006fch":"wrong","bodyEpoch":'),
    Buffer.concat([Buffer.from('{"context":"'), Buffer.from([0xc0, 0x80]), Buffer.from('",'+json.slice(1))]),
    Buffer.concat([Buffer.from([0xef,0xbb,0xbf]), Buffer.from(json)]),
    ' '.repeat(2049) + json];
  for (const action of ['distance', 'save']) for (const payload of raw) {
    const response = await f.post(action, payload);
    expect(response.statusCode).toBe(400); expect(response.json()).toEqual(unavailable);
  }
  expect(f.observe).not.toHaveBeenCalled(); expect(f.row()).toBeUndefined();
  const sibling = await f.app.inject({ method: 'POST', url: '/other', headers: { 'content-type': 'application/json' }, payload: '{ "other" : 1 }' });
  expect(sibling.json()).toEqual({ other: 1 });
  const send = (charset: string) => f.app.inject({ method: 'POST', url: '/api/v1/player-landmark/distance', payload: Buffer.from(json),
    headers: { 'content-type': `application/json; charset=${charset}`, 'x-csrf-token': 'fixture' } });
  expect((await send('iso-8859-1')).statusCode).toBe(400);
  expect((await send('UTF-8')).json()).toEqual({ state: 'empty' });
});
it('uses fresh client XYZ, floors negative feet, stores once, returns only 3D distance, and survives clean reopen', async () => {
  const f = await fixture();
  const count = () => f.db.prepare('SELECT total_changes()').pluck().get();
  const before = count();
  expect((await f.post('distance')).json()).toEqual({ state: 'empty' });
  expect(count()).toBe(before);
  const saved = await f.post('save');
  expect(saved.json()).toEqual({ state: 'saved' }); expect(saved.headers['cache-control']).toBe('no-store');
  const raw = f.row()!;
  expect(JSON.parse(raw)).toEqual({ version: 1, scopeKey: expect.stringMatching(/^[a-f0-9]{64}$/), x: -13, y: 62, z: -1 });
  expect(raw).not.toMatch(/PrivateActor|PrivateWorld|connectionEpoch|bodyEpoch/);
  expect((await f.post('distance')).json()).toEqual({ state: 'distance', blocks: 0 });
  f.entity.position = new Point(-9.1, 66, -0.1);
  f.entity.velocity.y = -0.0784000015258789;
  expect((await f.post('distance')).json()).toEqual({ state: 'distance', blocks: 5 });
  expect((await f.post('save')).json()).toEqual(unavailable);
  expect(f.row()).toBe(raw); expect(f.write).not.toHaveBeenCalled();
  await f.close();
  const next = await fixture();
  expect(next.context.connectionEpoch).not.toEqual(f.context.connectionEpoch);
  expect((await next.post('distance', f.body)).json()).toEqual(unavailable);
  next.entity.position = new Point(-12.5, 59, -0.9);
  expect((await next.post('distance')).json()).toEqual({ state: 'distance', blocks: 3 });
  expect(next.write).not.toHaveBeenCalled();
});
it.each([[12346, 'PrivateWorld'], [12345, 'NewWorld']] as const)('refuses saved state in another profile %i %s', async (port, world) => {
  const f = await fixture(); await f.post('save'); const raw = f.row(); await f.close();
  const other = await fixture(port, world);
  for (const op of ['distance', 'save']) expect((await other.post(op)).json()).toEqual(unavailable);
  expect(other.row()).toBe(raw);
});
it('checks authorization, exact payload and all six identity fields before observing or probing', async () => {
  const f = await fixture();
  for (const action of ['save', 'distance']) {
    expect((await f.post(action, f.body, '')).statusCode).toBe(403);
    expect((await f.post(action + '?x=private')).json()).toEqual(unavailable);
    for (const payload of ['{private', { context: f.context }, { ...f.body, confirmSameSave: false }, { ...f.body, x: 0 },
      { ...f.body, context: { ...f.context, name: 'private' } }, ...Object.keys(f.context).map(k => ({ ...f.body, context: { ...f.context, [k]: 'other' } }))]) {
      expect((await f.post(action, payload)).json()).toEqual(unavailable);
    }
  }
  expect(f.observe).not.toHaveBeenCalled(); expect(f.row()).toBeUndefined();
});
it.each(['motion','vertical','sinking','air','stale','clone','session','scope','control','lock','exception','cached','nonfinite','commit'] as const)('refuses %s before durable change', async reason => {
  const f = await fixture();
  if (reason === 'motion') f.entity.velocity.x = .1;
  if (reason === 'vertical') f.entity.velocity.y = .2;
  if (reason === 'sinking') f.entity.velocity.y = -.04;
  if (reason === 'air') f.entity.onGround = false;
  if (reason === 'nonfinite') f.entity.velocity.x = NaN;
  if (reason === 'commit') f.session.valid = () => !f.db.inTransaction || !f.row();
  const original = f.observe.getMockImplementation()!;
  const cached = reason === 'cached' ? f.runtime.bodyAdapter!.peek?.() : undefined;
  f.observe.mockImplementationOnce(async () => {
    if (reason === 'cached') return cached!;
    const frame = await original();
    if (reason === 'session') f.session.current = {};
    if (reason === 'scope') f.session.isolated = false;
    if (reason === 'control') await f.runtime.control.command({ requestId: 'pause', command: 'pause', payload: {} });
    if (reason === 'lock') { f.runtime.ownership!.release(); f.runtime.ownership!.acquire(); }
    if (reason === 'stale') f.packet('keep_alive', {});
    if (reason === 'clone') return { ...frame };
    if (reason === 'exception') throw Error('private exception');
    return frame;
  });
  expect((await f.post('save')).json()).toEqual(unavailable);
  expect(f.row()).toBeUndefined(); expect(f.write).not.toHaveBeenCalled();
});
it('never replaces or repairs malformed, extra or unsupported records or writes through a trigger', async () => {
  const f = await fixture();
  f.db.exec('CREATE TRIGGER divert AFTER INSERT ON memory_scope BEGIN SELECT 1; END');
  expect((await f.post('save')).json()).toEqual(unavailable); expect(f.row()).toBeUndefined();
  f.db.exec('DROP TRIGGER divert');
  await f.post('save'); const raw = f.row()!;
  for (const broken of ['{private', raw + ' ', JSON.stringify({ ...JSON.parse(raw), extra: 'private' })]) {
    f.db.prepare('UPDATE memory_scope SET value=? WHERE key=?').run(broken, key);
    for (const op of ['distance','save']) expect((await f.post(op)).json()).toEqual(unavailable);
    expect(f.row()).toBe(broken);
  }
  f.db.prepare('UPDATE memory_scope SET value=? WHERE key=?').run(raw, key);
  f.db.prepare('INSERT INTO memory_scope VALUES (?,?)').run('player-landmark:v2', raw);
  expect((await f.post('distance')).json()).toEqual(unavailable);
});
it('refuses concurrent access and a lost save reply cannot grant a second save', async () => {
  const f = await fixture();
  let markStarted!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  const original = f.observe.getMockImplementation()!;
  f.observe.mockImplementationOnce(async () => { markStarted(); await resume; return original(); });
  const first = f.post('save').then(() => {});
  await started;
  try { expect((await f.post('distance')).json()).toEqual(unavailable); }
  finally { release(); await first; }
  expect((await f.post('save')).json()).toEqual(unavailable);
  expect((await f.post('distance')).json()).toEqual({ state: 'distance', blocks: 0 });
});
