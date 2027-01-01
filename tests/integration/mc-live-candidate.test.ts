import { expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeOwnershipLock } from '../../src/execution/ownership.js';
import { createControlServer } from '../../src/server/index.js';
import { DropEvidence, expectedDrop, selectTarget, aimDirection, adjacentExposure, summarizeHarvest } from '../../src/adapters/minecraft/harvest.js';
import { createRequire } from 'node:module';
import { approach, coast } from '../../src/adapters/minecraft/step.js';
import { parseProfileConfig } from '../../src/config/profile.js';
import { createRuntime, createMinecraftRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { observationBinding } from '../../src/motor/observation-authority.js';
import { PlayerInventory, singleGain } from '../../src/adapters/minecraft/inventory.js';
import { approvedMinecraft, minecraftProfile, requireCandidateSettings } from '../../src/adapters/minecraft/candidate.js';

const settings = { profile: 'minecraft-26.1-candidate', targetHost: '127.0.0.1', targetPort: 50001,
  allowMinecraftUpstream: true, candidate: { root: '/operator/isolated', username: 'TestPlayer', world: 'local-forest' } };
it('reports only durable per-item gains and never upgrades uncertain work to success', () => {
  const action = { kind:'dig', block:'grass_block' };
  const sample = (count:number) => ({ drop:{ item:'dirt',count }, inventory:count+30 });
  const row = {status:'confirmed', intent:action, evidence:{ baseline:sample(8), observation:sample(9), observedFree:true, inventoryDelta:1 }};
  expect(summarizeHarvest('grass_block', [row])).toEqual({ item:'dirt', confirmedGain:1, unresolved:0 });
  expect(summarizeHarvest('grass_block', [row,{ ...row,status:'ambiguous' }])).toEqual({ item:'dirt', confirmedGain:1, unresolved:1 });
  expect(summarizeHarvest('grass_block', [{ ...row,status:'prepared' }])).toEqual({ item:'dirt', confirmedGain:0, unresolved:0 });
  for (const evidence of [null, {}, { ...row.evidence, observation:sample(10) }, { ...row.evidence, observedFree:false },
    { ...row.evidence, baseline:{drop:{item:'stone',count:8},inventory:38} }]) {
    expect(summarizeHarvest('grass_block', [{...row,evidence}])).toEqual({ item:'dirt', confirmedGain:0, unresolved:1 });
  }
});
it('requires an explicit paired local mode; never treats missing or forged sessions as a simulated body', () => {
  const config = parseProfileConfig(settings, 'serve');
  expect(requireCandidateSettings(config).maxDigs).toBe(0);
  for (const extra of [{ targetHost: 'not-local' }, { allowMinecraftUpstream: false }, { listenPort: 20 }, { candidate: undefined }])
    expect(() => requireCandidateSettings({ ...config, ...extra })).toThrow();
  expect(() => parseProfileConfig({ ...settings, profile: 'simulated' }, 'serve')).toThrow();
  expect(() => parseProfileConfig(settings, 'bridge')).toThrow();
  expect(() => createRuntime({ profile: minecraftProfile })).toThrow('candidate-session-required');
  const fake = new FakeClientBridge();
  expect(approvedMinecraft(fake)).toBe(false);
  expect(() => createRuntime({ profile: minecraftProfile, body: fake })).toThrow('candidate-session-required');
  expect(observationBinding({ source: 'observed-server' } as never)).toBeUndefined();
});
it('rejects partial inventory and unrelated gains, and never leaks components', () => {
  const inventory = new PlayerInventory(id => ['dirt', 'spruce_log'][id]);
  expect(inventory.read()).toBeUndefined();
  const first = { windowId: 0, stateId: 1, items: Array(46).fill({ itemCount: 0 }), carriedItem: { itemCount: 0 } };
  expect(() => inventory.reset({ ...first, items: [] })).toThrow();
  inventory.reset(first);expect(inventory.read()).toEqual([]);
  const before = inventory.read()!;
  const item = { itemCount: 1, itemId: 0, components: ['ignored'] };
  inventory.update({ windowId: 0, stateId: 2, slot: 36, item });
  expect(inventory.read()).toEqual([{ slot: 36, item: 'dirt', count: 1 }]);
  expect(singleGain(before, inventory.read()!, 'spruce_log')).toBe(false);
  inventory.update({ windowId: 0, stateId: 3, slot: 36, item: { ...item, itemId: 1 } });
  expect(singleGain(before, inventory.read()!, 'spruce_log')).toBe(true);
  expect(() => inventory.update({ windowId: 0, stateId: 2, slot: 36, item })).toThrow();
  expect(() => inventory.reset({ ...first, carriedItem: item })).toThrow();expect(inventory.read()).toBeUndefined();
});
it('acquires the canonical DB lock before any network attempt and frees it after startup failure', async () => {
  const db = join(mkdtempSync(join(tmpdir(), 'mc-owner-')), 'player.sqlite');
  const owner = new RuntimeOwnershipLock(db); owner.acquire();
  const connect = vi.fn(async () => { throw new Error('connection-refused'); });
  try {
    await expect(createMinecraftRuntime({ db }, connect)).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  } finally { owner.release(); }
  await expect(createMinecraftRuntime({ db }, connect)).rejects.toThrow('connection-refused');
  expect(connect).toHaveBeenCalledTimes(1);
  const reopened = createRuntime({ db }); expect(reopened.ownership?.held).toBe(true); await reopened.close();
});

it('refuses fixture providers, conflicting auth and missing model ids before any login', async () => {
  const db = join(mkdtempSync(join(tmpdir(), 'mc-no-fixture-')), 'test.sqlite');
  const connect = vi.fn(async () => { throw Error('unexpected-connection'); });
  for (const options of [{ providers:{} }, { transport:{} as never }, { modelProvider:'scripted' as const },
    { allowModelNetwork:true }, { modelProvider:'openai' as const }, { modelProvider:'anthropic' as const, allowModelNetwork:true }]) {
    await expect(createMinecraftRuntime({ db, ...options }, connect)).rejects.toThrow('candidate-model-configuration');
  }
  expect(connect).not.toHaveBeenCalled();
});
it('never forwards unpaired or simulated operator commands, including parallel and repeated requests', async () => {
  const runtime = createRuntime({ profile: 'simulated-3d' }); const app = createControlServer(runtime);
  const invoke = vi.spyOn(runtime.router, 'invoke');
  const payload = { command: 'operator.gather', requestId: 'operator-1', payload: { ...runtime.bridge.context, block: 'dirt', count: 1 } };
  try {
    await runtime.start();
    expect((await app.inject({ method: 'POST', url: '/api/v1/commands', payload })).statusCode).toBe(403);
    const answers = await Promise.all([payload, payload, { ...payload, requestId: 'operator-2' }].map(p => runtime.control.command(p, () => true)));
    expect(answers.every(a => a.state === 'rejected')).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  } finally { await app.close(); await runtime.close(); }
});

it('replans over reachable terrain and skips an already satisfied material floor', () => {
  expect(expectedDrop('grass_block')).toBe('dirt'); expect(expectedDrop('spruce_log')).toBe('spruce_log');
  expect(expectedDrop('furnace')).toBeUndefined(); expect(expectedDrop('gravel')).toBeUndefined();
  const one = { block: 'grass_block', distance: 1, reachable: true }, two = { ...one, distance: 2 };
  expect(selectTarget([two, one], 'grass_block', [], 1)).toBe(one);
  expect(selectTarget([two, { ...one, reachable: false }], 'grass_block', [], 1)).toBe(two);
  expect(selectTarget([two], 'grass_block', [{ item: 'dirt', slot: 12, count: 1 }], 1)).toBeUndefined();
  expect(selectTarget([one], 'oak_log', [], 1)).toBeUndefined();
});
it('excludes support and inaccessible diagonals before raycasting', () => {
  const pose = {x:0, y:1, z:0};
  expect(adjacentExposure(pose, { ...pose, y:0 }, () => true)).toBe(false);
  expect(adjacentExposure(pose, { x:1,y:0,z:1 }, () => true)).toBe(false);
  expect(adjacentExposure(pose, { x:1,y:1,z:1 }, () => false)).toBe(false);
  expect(adjacentExposure(pose, { x:1,y:1,z:1 }, p => p.z === 0)).toBe(true);
  expect(adjacentExposure(pose, { x:1,y:2,z:0 }, () => false)).toBe(true);
});
it('only approaches one reachable standing cell beside a visible target with a clear return', () => {
  const pos = { x:0, y:5, z:0 }, ledge = { x:1,y:4,z:0 };
  const cells = new Map<string,string>([['0,4,0','grass_block'],['1,3,0','dirt'],['1,5,-1','grass_block'],['1,6,-1','air']]);
  for (const at of [pos,ledge]) for (let dy=0;dy<3;dy++) cells.set(`${at.x},${at.y+dy},0`,'air');
  const find = () => approach(pos,'grass_block', cells);
  expect(find()).toBeUndefined();
  cells.set('1,7,0','air');expect(find()).toEqual(ledge);
  cells.set('1,3,0','furnace'); expect(find()).toBeUndefined();
  cells.set('1,3,0','dirt'); cells.delete('0,7,0'); expect(find()).toBeUndefined();
  cells.set('0,7,0','air');cells.delete('1,5,-1');expect(find()).toBeUndefined();
  expect(coast(1.01,0,0,1,1,true,12)).toBe('settled');
  expect(() => coast(1.35,0.1,0,0,0,true,17)).toThrow();
});
it.runIf(process.env.MC_TEST_LOCK_ROOT)('casts a real eye vector with the operator-trusted locked Vec3 library', () => {
  const load = createRequire(join(process.env.MC_TEST_LOCK_ROOT!, 'node_modules/mineflayer/package.json'));
  const { Vec3 } = load('vec3');
  const delta = new Vec3(-2, 0, 1);
  expect(aimDirection(delta).norm()).toBeCloseTo(1);
  expect(delta.x).toBe(-2);
});

it('requires the actual player to pick up that newly spawned stack and the exact named slot gain', () => {
  const target = { x: 4, y: 90, z: 7 }, gain = [{ slot: 13, count: 1, item: 'dirt' }];
  const spawn = { ...target, type: 71, entityId: 10 }, take = { collectedEntityId: 10, collectorEntityId: 5, pickupItemCount: 1 };
  const meta = (id: number) => ({ entityId: 10, metadata: [{ key: 8, type: 'item_stack', value: { itemId: id, itemCount: 1 } }] });
  const begin = () => new DropEvidence(target, 5, 28, 'dirt', []);
  expect(() => begin().accept('collect', take, [])).toThrow();
  const d = begin(); d.accept('spawn_entity', spawn, []);
  expect(() => d.accept('entity_metadata', meta(55), [])).toThrow();
  const ready = () => { const e = begin(); e.accept('spawn_entity', spawn, []); e.accept('entity_metadata', meta(28), []);
    e.accept('block_change', { location: target, type: 0 }, []); return e; };
  expect(() => ready().accept('collect', { ...take, collectorEntityId: 7 }, [])).toThrow();
  const ok = ready(); ok.accept('collect', take, []); expect(ok.complete(gain)).toBe(false);
  ok.accept('set_slot', { slot: 13 }, gain); expect(ok.complete(gain)).toBe(true);
  expect(ok.complete([{ ...gain[0], item: 'oak_log' }])).toBe(false);
});
