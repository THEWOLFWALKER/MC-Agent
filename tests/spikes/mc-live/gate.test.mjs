import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { capture, settled } from './wire.mjs';

const cli = fileURLToPath(new URL('./run.mjs', import.meta.url));
test('noninteractive flags cannot grant a live session; missing candidates never fall back', () => {
  for (const [args, reason] of [[['live', '/missing', 'vanilla', '25565', '1', '64', '0'], 'not-authorized'], [['inspect', '/missing'], 'candidate-missing']]) {
    const p = spawnSync(process.execPath, [cli, ...args], { env: { FEC_AUTHORIZED: '1' }, encoding: 'utf8' });
    assert.equal(p.status, 2);
    assert.deepEqual(JSON.parse(p.stdout), { status: 'blocked-external', run: 'not-run', reason });
  }
});

const target = { x: 5, y: 64, z: 0 };
const login = ['login', { entityId: 7, isHardcore: false, worldState: { name: 'minecraft:overworld', gamemode: 'survival' } }];
const air = ['block_change', { location: target, type: 0 }];
const spawn = ['spawn_entity', { entityId: 11, type: 71, x: 5.5, y: 64.5, z: 0.5 }];
const item = { itemId: 28, itemCount: 1 };
const metadata = ['entity_metadata', { entityId: 11, metadata: [{ key: 8, type: 'item_stack', value: item }] }];
const pickup = ['collect', { collectedEntityId: 11, collectorEntityId: 7, pickupItemCount: 1 }];
const slot = ['set_slot', { windowId: 0, slot: 36, item }];
const initial = ['window_items', { windowId: 0, items: Array.from({ length: 46 }, () => ({ itemCount: 0 })), carriedItem: { itemCount: 0 } }];
function assess(events, baseline = initial) {
  const wire = capture(target);
  wire.receive(...login);
  wire.receive(...baseline);
  wire.begin(7);
  for (const event of events) wire.receive(...event);
  return wire.summary();
}
// Hand-written protocol records exercise only the evidence filter, never a game client.
test('a full server inventory is required before dispatch', () => {
  assert.throws(() => assess([], slot), /inventory-baseline/);
  assert.throws(() => assess([], ['window_items', { ...initial[1], items: [] }]), /inventory-baseline/);
  const reversal = capture(target);
  reversal.receive(...login);
  reversal.receive(...initial);
  reversal.receive('set_slot', { windowId: -1, slot: -1, item });
  assert.throws(() => reversal.begin(7), /inventory-baseline/);
});
test('a dimension type cannot authorize a different world, hardcore, or another actor', () => {
  for (const p of [undefined, { ...login[1], entityId: 8 }, { ...login[1], isHardcore: true },
    { ...login[1], worldState: { ...login[1].worldState, name: 'custom:other' } }]) {
    const w = capture(target);
    if (p) w.receive('login', p);
    w.receive(...initial);
    assert.throws(() => w.begin(7));
  }
  assert.equal(assess([air, spawn, metadata, pickup, slot, login]).complete, false);
});
test('retains evidence for multi-block and player-slot packets, rejects missing deltas and reused entity ids', () => {
  const multi = ['multi_block_change', { chunkCoordinates: { x: 0, y: 4, z: 0 }, records: [5 << 8] }];
  const own = ['set_player_inventory', { slotId: 0, contents: item }];
  assert.equal(assess([spawn, metadata, multi, own, pickup]).complete, true);
  assert.equal(assess([spawn, metadata, multi, own, pickup, spawn]).complete, false);
  assert.equal(assess([spawn, metadata, ['spawn_entity', { ...spawn[1], type: 1 }], multi, own, pickup]).complete, false);
  assert.equal(assess([spawn, metadata, multi, ['set_player_inventory', { slotId: -1, contents: item }], pickup]).complete, false);
  assert.equal(assess([spawn, metadata, multi, own, pickup, ['respawn', {}]]).complete, false);
  assert.equal(assess([spawn, metadata, multi, own, pickup, ['set_slot', { windowId: -2, slot: 36, item: { itemCount: 0 } }]]).complete, false);
});
test('rejects each missing inbound fact, wrong entity, wrong location, reversal and unrelated inventory', () => {
  const events = [air, spawn, metadata, pickup, slot];
  assert.equal(assess(events).complete, true);
  for (const event of events) assert.equal(assess(events.filter(e => e !== event)).complete, false);
  for (const [bad, index] of [[['collect', { ...pickup[1], collectorEntityId: 8 }], 3], [['spawn_entity', { ...spawn[1], x: 9 }], 1], [['set_slot', { ...slot[1], windowId: 2 }], 4], [['block_change', { ...air[1], location: { ...target, x: 6 } }], 0]]) {
    assert.equal(assess(events.with(index, bad)).complete, false);
  }
  assert.equal(assess([...events, ['block_change', { location: target, type: 10 }]]).complete, false);
  assert.equal(assess([...events, ['set_slot', { ...slot[1], item: { itemCount: 0 } }]]).complete, false);
  assert.equal(assess([slot, air, spawn, metadata, pickup]).complete, false);
  assert.equal(assess([...events, ['unload_chunk', { chunkX: 0, chunkZ: 0 }]]).complete, false);
  assert.equal(assess([...events, ['map_chunk', { x: 0, z: 0 }]]).complete, false);
});

test('local settlement needs fresh consecutive grounded ticks, not elapsed time or equal endpoints', () => {
  const stable = { grounded: true, speed: 0, distance: 0, clear: true };
  const samples = Array.from({ length: 10 }, (_, i) => ({ ...stable, ms: 50 * (i + 1) }));
  assert.equal(settled(samples, 510), true);
  assert.equal(settled([], 510), false);
  assert.equal(settled(samples, 900), false);
  for (const change of [{ distance: 0.2 }, { speed: 0.1 }, { grounded: false }, { clear: false }, { ms: 50 }]) {
    assert.equal(settled(samples.with(5, { ...samples[5], ...change }), 510), false);
  }
});
