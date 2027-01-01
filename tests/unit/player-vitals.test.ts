import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { connectMinecraft, minecraftInventory, minecraftReady, minecraftVitals } from '../../src/adapters/minecraft/candidate.js';

// Synthetic protocol boundary only: no installed packages, credentials or sockets.
const fixture = vi.hoisted(() => ({ root:'', create:() => new Object() }));
vi.mock('node:module', async load => {
  const mod = await load<typeof import('node:module')>();
  return { ...mod, createRequire:(path:string) => {
    if (!fixture.root || path !== `${fixture.root}/node_modules/mineflayer/package.json`) return mod.createRequire(path);
    return Object.assign((name:string) => {
      if (name === 'mineflayer') return { createBot:fixture.create };
      if (name !== 'minecraft-data') throw Error('unexpected-package');
      return () => ({ version:{ version:775, dataVersion:4786 }, entitiesByName:{ item:{ id:71, metadataKeys:{8:'item'} } },
        blocksByName:{air:{defaultState:0}}, items:{} });
    }, { resolve:(name:string) => `${fixture.root}/node_modules/${name}/index.js` });
  } };
});
vi.mock('node:crypto', async load => {
  const mod = await load<typeof import('node:crypto')>();
  return { ...mod, createHash:(algo:string) => {
    const hash = mod.createHash(algo), update = hash.update.bind(hash);
    return Object.assign(hash, { update:(data:string | Buffer) => Buffer.isBuffer(data) && data.toString() === '{"packages":{},"vitalsFixture":true}'
      ? { digest:() => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' } : update(data) });
  } };
});
const prefix = join(realpathSync(tmpdir()), 'vitals-fixture-');
let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.(); stop = undefined;
  const root = fixture.root; fixture.root = '';
  if (!root.startsWith(prefix) || realpathSync(root) !== root) throw Error('unexpected fixture');
  rmSync(root, {recursive:true});
});
function point(x:number, y:number, z:number) {
  return { x,y,z, floored:() => point(x,y,z), offset:(a:number,b:number,c:number) => point(x+a,y+b,z+c),
    minus:() => ({ norm:() => 1, unit:() => ({ norm:() => 1 }) }) };
}
const packetValue = { health:20, food:17, foodSaturation:2.5 };
async function open(replaceAfterLogin = false) {
  const root = fixture.root = mkdtempSync(prefix);
  writeFileSync(join(root,'package-lock.json'), '{"packages":{},"vitalsFixture":true}');
  const write = vi.fn(), client = Object.assign(new EventEmitter(),{write});
  const packet = (name:string, data:unknown, state='play') => client.emit('packet', data, {name,state});
  const bot = Object.assign(new EventEmitter(), { _client:client, version:'26.1', protocolVersion:775, ...packetValue,
    game:{gameMode:'survival',dimension:'overworld'}, entity:{id:7,position:point(0,5,0),velocity:point(0,0,0),yaw:0,pitch:0,eyeHeight:1.62,onGround:true},
    blockAt:({x,y,z}:ReturnType<typeof point>) => x===0 && y===4 && z===0 ? {name:'stone',boundingBox:'block',shapes:[[0,0,0,1,1,1]]} : null,
    world:{raycast:()=>({position:point(0,4,0)})},quit:()=>{bot.emit('end');} });
  fixture.create = () => {
    queueMicrotask(() => {
      packet('success',{username:'Observer'},'login'); packet('update_health',packetValue);
      packet('login',{entityId:7,worldState:{name:'minecraft:overworld',gamemode:'survival'}});
      if (replaceAfterLogin) bot.entity = {...bot.entity};
      packet('map_chunk',{});packet('window_items',{windowId:0,stateId:1,items:Array.from({length:46},()=>({itemCount:0})),carriedItem:{itemCount:0}});
      bot.emit('forcedMove');bot.emit('spawn');
    });
    return bot;
  };
  const session = await connectMinecraft({ root,username:'Observer',world:'offline',port:12345,maxDigs:0,materials:[] });
  stop = session.body.shutdown;
  let now = session.clock.now();const start = now;
  session.clock.now = () => now;
  return { bot, packet, write, ready:()=>minecraftReady(session.body), frame:()=>session.bodyAdapter.observe(), advance:(ms:number)=>{now=start+ms;} };
}
it('never reads defaults or pre-login/configuration packets, binds frozen facts only to original current frames', async () => {
  const { packet,frame,write,bot } = await open();
  expect(minecraftVitals(await frame())).toBeUndefined();
  packet('update_health',packetValue,'configuration'); expect(minecraftVitals(await frame())).toBeUndefined();
  bot.food = 20;packet('update_health',packetValue);bot.food = 17;
  const current = await frame(), value = minecraftVitals(current);
  expect(value).toStrictEqual({health:20,food:17});expect(Object.isFrozen(value)).toBe(true);
  expect(minecraftVitals({...current})).toBeUndefined(); expect(current).not.toHaveProperty('vitals');
  packet('keep_alive',{});expect(minecraftVitals(current)).toBeUndefined();
  expect(minecraftVitals(await frame())).toEqual(value);expect(write).not.toHaveBeenCalled();
});
it('bounds the inbound age through hand read without expiring inventory or renewing on keep_alive', async () => {
  const {packet,frame,advance} = await open();
  packet('update_health',packetValue);advance(10000);packet('keep_alive',{});
  const f = await frame();expect(minecraftVitals(f)).toEqual({health:20,food:17});
  advance(10001);expect(minecraftVitals(f)).toBeUndefined();packet('keep_alive',{});
  const next = await frame();expect(minecraftInventory(next)).toBeDefined();expect(minecraftVitals(next)).toBeUndefined();
  packet('update_health',packetValue);expect(minecraftVitals(await frame())).toBeDefined();
});
it('rejects rollback even after a later fresh frame and does not resurrect the old evidence', async () => {
  const {packet,frame,advance} = await open();packet('update_health',packetValue);advance(400);packet('keep_alive',{});
  const f = await frame();advance(399);expect(minecraftVitals(f)).toBeUndefined();
  advance(500);expect(minecraftVitals(await frame())).toBeUndefined();
});
it('drops malformed updates instead of retaining an earlier valid fact', async () => {
  const {packet,frame} = await open();
  for (const bad of [null,{}, {health:20,food:17}, { ...packetValue, health:19 }, { ...packetValue, food:11 }, { ...packetValue, food:21 },
    { ...packetValue, food:'17' }, { ...packetValue, food:17.5 }, { ...packetValue, foodSaturation:NaN }, { ...packetValue, foodSaturation:Infinity },
    { ...packetValue, foodSaturation:18 }, { ...packetValue, foodSaturation:-1 }, { ...packetValue, foodSaturation:0.1 },
    { ...packetValue, other:1 }, Object.create(packetValue), Object.defineProperty({...packetValue},'food',{get(){throw Error('getter');}})]) {
    packet('update_health',packetValue); expect(minecraftVitals(await frame())).toBeDefined();
    packet('update_health',bad); const f=await frame();expect(minecraftVitals(f)).toBeUndefined();expect(minecraftInventory(f)).toBeDefined();
  }
});
it('requires matching mirror at capture and read; no retroactive corrections or replacement entity', async () => {
  const {packet,frame,bot} = await open();
  packet('update_health',packetValue);bot.foodSaturation=3;const missed = await frame();bot.foodSaturation=2.5;
  expect(minecraftVitals(missed)).toBeUndefined();
  packet('update_health',packetValue); const f = await frame();bot.food=18;expect(minecraftVitals(f)).toBeUndefined();bot.food=17;
  packet('update_health',packetValue); const valid = await frame();expect(minecraftVitals(valid)).toBeDefined();
  bot.entity={...bot.entity};expect(minecraftVitals(valid)).toBeUndefined();packet('update_health',packetValue);
  expect(minecraftVitals(await frame())).toBeUndefined();
});
it('revokes on session loss and admits the inclusive food boundaries only under the original health gate', async () => {
  const {packet,frame,bot} = await open();
  for (const food of [12,20]) { bot.food=food;packet('update_health',{...packetValue,food});expect(minecraftVitals(await frame())).toEqual({health:20,food}); }
  const current=await frame(); bot.health=19;expect(minecraftVitals(current)).toBeUndefined();bot.health=20;
  packet('update_health',{...packetValue,food:20});const last=await frame();bot.emit('respawn');expect(minecraftVitals(last)).toBeUndefined();
});
it('does not reauthorize an entity replaced after login before the first update', async () => {
  const {packet,frame} = await open(true);
  packet('update_health',packetValue);const f = await frame();
  expect(minecraftInventory(f)).toBeDefined();expect(minecraftVitals(f)).toBeUndefined();
});
it('drops the prior value when the original entity id or health gate failed at hand read', async () => {
  const {packet,frame,bot} = await open();
  packet('update_health',packetValue);const f = await frame();
  bot.health=19;expect(minecraftVitals(f)).toBeUndefined();bot.health=20;expect(minecraftVitals(f)).toBeUndefined();
  packet('update_health',packetValue);const next = await frame();expect(minecraftVitals(next)).toBeDefined();
  bot.entity.id=9;expect(minecraftVitals(next)).toBeUndefined();bot.entity.id=7;expect(minecraftVitals(next)).toBeUndefined();
});
it('retires evidence on a readiness-only mirror mismatch without changing the readiness gate', async () => {
  const {packet,frame,bot,ready} = await open();
  for (const mismatch of [{health:19},{food:11},{food:18},{foodSaturation:4}]) {
    packet('update_health',packetValue); const previous = await frame();
    expect(minecraftVitals(previous)).toBeDefined();
    Object.assign(bot,mismatch);expect(ready()).toBe(bot.health === 20 && bot.food >= 12);
    Object.assign(bot,packetValue);expect(ready()).toBe(true);
    expect(minecraftVitals(previous)).toBeUndefined();expect(minecraftVitals(await frame())).toBeUndefined();
  }
  packet('update_health',packetValue);const f=await frame();
  bot.entity.id=8;expect(ready()).toBe(false);bot.entity.id=7;expect(ready()).toBe(true);
  expect(minecraftVitals(f)).toBeUndefined();
});
it('does not consume the first pending health packet before the mirror listener applies it', async () => {
  const {packet,frame,bot,ready} = await open();
  bot.food = 20;packet('update_health',packetValue);
  expect(ready()).toBe(true);bot.food = 17;
  expect(minecraftVitals(await frame())).toStrictEqual({health:20,food:17});
});
