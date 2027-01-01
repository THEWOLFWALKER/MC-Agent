import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readServer, redSand } from './observer.mjs';
import { capture } from './wire.mjs';

const lines = `data get entity FecProbe26 Pos
[10:42:20] [Server thread/INFO]: FecProbe26 has the following entity data: [-9.7d, 86.0d, -4.499999999999993d]
data get entity FecProbe26 Inventory
[10:42:20] [Server thread/INFO]: FecProbe26 has the following entity data: []
data get entity FecProbe26 OnGround
[10:42:20] [Server thread/INFO]: FecProbe26 has the following entity data: 1b
execute if block 1 72 -4 minecraft:red_sand run time query gametime
[10:42:21] [Server thread/INFO]: The game time is 7446 tick(s)
execute if block 1 72 -4 minecraft:sand run time query gametime
execute if block 1 72 -4 minecraft:dirt run time query gametime
execute if block 1 72 -4 minecraft:air run time query gametime
execute if block 1 72 -4 minecraft:coarse_dirt run time query gametime
execute if block 1 72 -4 minecraft:grass_block run time query gametime`;
const target = [1, 72, -4];
test('offline audit: all eight retained query batches agree with the exported journal and collector packets', () => {
  const read = ext => readFileSync(new URL(`./vanilla-20270101.${ext}`, import.meta.url), 'utf8').trim().split('\n');
  const data = read('ndjson').map(JSON.parse);
  const journal = read('server.txt');
  const readings = rows => rows.filter(line => line.includes('has the following entity data:'));
  const observed = readings(data.flatMap(r => r.transcript?.split('\n') ?? []));
  assert.equal(observed.length, 24);
  assert.deepEqual(observed, readings(journal));
  const sessions = data.filter(r => r.stage === 'spawn');
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0].player, sessions[1].player);
  assert.notDeepEqual(sessions[0].xyz, sessions[1].xyz);
  let prior;
  for (const [i, start] of sessions.entries()) {
    const rows = data.slice(data.indexOf(start), i ? data.length : data.indexOf(sessions[1]));
    assert.ok(journal.some(line => line.includes(`logged in with entity id ${start.player} at`)));
    const batches = rows.filter(r => r.transcript);
    assert.deepEqual(batches.map(r => r.stage), ['before', 'near', 'after', 'stopped']);
    const snapshots = batches.map(r => readServer(r.transcript, start.xyz));
    assert.deepEqual(snapshots.map(s => redSand(s.inventory)), [i, i, i + 1, i + 1]);
    assert.deepEqual(snapshots.map(s => s.block), ['red_sand', 'red_sand', 'air', 'air']);
    assert.ok(snapshots.every((s,j) => !j || s.tick > snapshots[j-1].tick));
    const [before, near, after, stopped] = snapshots;
    if (prior) assert.deepEqual(before.pos, prior.pos);
    assert.ok(near.pos[0] - before.pos[0] > 0.8);
    assert.deepEqual(after.pos, stopped.pos);
    prior = stopped;
    const only = name => {
      const packets = rows.filter(r => r.packet === name);
      assert.equal(packets.length, 1);
      return packets[0];
    };
    const dropped = only('spawn_entity');
    assert.deepEqual(dropped.xyz.map(Math.floor), start.xyz);
    assert.ok(rows.some(r => r.packet === 'entity_metadata' && r.entity === dropped.entity && r.item === 62 && r.count === 1));
    assert.deepEqual(only('collect'), { packet: 'collect', collector: start.player, drop: dropped.entity, picked: 1 });
    assert.equal(only('block_change').state, 0);
    assert.deepEqual(only('set_slot'), { packet: 'set_slot', item: 62, count: i + 1, slot: 36 });
    assert.equal(rows.filter(r => r.stage === 'dig-once').length, 1);
    assert.equal(rows.at(-1).ended, true);
    assert.equal(rows.at(-1).aborted, false);
  }
  assert.equal(journal.filter(line => line.endsWith('left the game')).length, 2);
});
test('server inventory is exactly one known stack in slot zero, independent of NBT field order', () => {
  assert.equal(redSand('[]'), 0);
  assert.equal(redSand('[{count: 1, Slot: 0b, id: "minecraft:red_sand"}]'), 1);
  assert.equal(redSand('[{Slot: 0b, id: "minecraft:red_sand", count: 2}]'), 2);
  for (const s of ['', '[{Slot: 0b, count: 1, id: "minecraft:sand"}]', '[{Slot: 1b, count: 1, id: "minecraft:red_sand"}]']) assert.throws(() => redSand(s));
});
test('a real observer transcript needs one exact condition result, every query and a grounded entity', () => {
  const s = readServer(lines, target);
  assert.equal(s.tick, 7446);
  assert.equal(s.block, 'red_sand');
  assert.equal(s.inventory, '[]');
  const answer = lines.split('\n')[7];
  for (const bad of [lines.replace(answer, ''), lines.replace('1b', '0b'), lines.replace('[]', 'No entity was found'), lines.replace('1 72 -4','1 73 -4'), lines + '\n' + answer, lines.replace('data get entity FecProbe26 Pos', 'ignored')]) {
    assert.throws(() => readServer(bad, target));
  }
});
test('second red sand harvest must bind to a full pre-existing stack and a fresh increment', () => {
  const check = (before, after) => {
    const w = capture({x:1,y:72,z:-4}, { block: 'red_sand', before: 1 });
    const stack = itemCount => ({ itemId:62, itemCount });
    w.receive('login',{entityId:7,isHardcore:false,worldState:{name:'minecraft:overworld',gamemode:'survival'}});
    w.receive('window_items',{windowId:0,items:Array.from({length:46},(_,i)=>i===36?stack(before):{itemCount:0}),carriedItem:{itemCount:0}});
    w.begin(7);
    w.receive('spawn_entity',{entityId:8,type:71,x:1.2,y:72.5,z:-3.5});
    w.receive('entity_metadata',{entityId:8,metadata:[{key:8,type:'item_stack',value:stack(1)}]});
    w.receive('collect',{collectedEntityId:8,collectorEntityId:7,pickupItemCount:1});
    w.receive('block_change',{location:{x:1,y:72,z:-4},type:0});
    w.receive('set_slot',{windowId:0,slot:36,item:stack(after)});
    return w.summary().complete;
  };
  assert.equal(check(1,2),true);
  assert.equal(check(1,1),false);
  assert.throws(()=>check(0,1));
});
