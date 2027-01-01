import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { connectMinecraft, minecraftInventory, minecraftReady, firstBagReader } from '../../src/adapters/minecraft/candidate.js';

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
        blocksByName:{air:{defaultState:0}}, items:{1:{name:"stone"}} });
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
const prefix = join(realpathSync(tmpdir()), 'bag-continuity-fixture-');
let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.(); stop = undefined;
  const root = fixture.root; fixture.root = '';
  if (!root) return;
  if (!root.startsWith(prefix) || realpathSync(root) !== root) throw Error('unexpected fixture');
  rmSync(root, {recursive:true});
});
function point(x:number, y:number, z:number) {
  return { x,y,z, floored:() => point(x,y,z), offset:(a:number,b:number,c:number) => point(x+a,y+b,z+c),
    minus:() => ({ norm:() => 1, unit:() => ({ norm:() => 1 }) }) };
}
const packetValue = { health:20, food:17, foodSaturation:2.5 };
async function open(ordinary = false, injuredAtJoin = false) {
  const root = fixture.root = mkdtempSync(prefix);
  writeFileSync(join(root,'package-lock.json'), '{"packages":{},"vitalsFixture":true}');
  const write = vi.fn(), client = Object.assign(new EventEmitter(),{write});
  const packet = (name:string, data:unknown, state='play') => client.emit('packet', data, {name,state});
  const terrain = { floor:'stone', feet:'air', head:'air' };
  const bot = Object.assign(new EventEmitter(), { _client:client, version:'26.1', protocolVersion:775, ...packetValue,
    game:{gameMode:'survival',dimension:'overworld'}, entity:{id:7,position:point(0,5,0),velocity:point(0,0,0),yaw:0,pitch:0,eyeHeight:1.62,onGround:true,isInWater:false,isInLava:false},
    blockAt:({x,y,z}:ReturnType<typeof point>) => x===0 && y===4 && z===0 ? {name:terrain.floor,boundingBox:'block',shapes:[[0,0,0,1,1,1]]} : x===0 && z===0 && (y===5 || y===6) ? {name:y===5?terrain.feet:terrain.head,boundingBox:'empty',shapes:[]} : null,
    world:{raycast:()=>({position:point(0,4,0)})},quit:()=>{bot.emit('end');} });
  fixture.create = () => {
    queueMicrotask(() => {
      packet('success',{username:'Observer'},'login'); packet('update_health',packetValue);
      packet('login',{entityId:7,worldState:{name:'minecraft:overworld',gamemode:'survival'}});

      packet('map_chunk',{});packet('window_items',{windowId:0,stateId:1,items:Array.from({length:46},()=>({itemCount:0})),carriedItem:{itemCount:0}});
      bot.emit('forcedMove');bot.emit('spawn');
      if (injuredAtJoin) {
        bot.health=19;packet('update_health',{...packetValue,health:19});
        // End the synthetic admission window after one join poll, not a real 12s timeout.
        setTimeout(()=>bot.emit('kicked'),80).unref();
      }
    });
    return bot;
  };
  const session = await connectMinecraft({ root,username:'Observer',world:'offline',port:12345,maxDigs:0,materials:[] }, undefined, ordinary ? undefined : true);
  stop = session.body.shutdown;
  let now = Math.ceil(session.clock.now());const start = now;
  session.clock.now = () => now;
  const read = firstBagReader(session.body, session.bodyAdapter)!;
  const health = (n:number,food=17) => { const value = {...packetValue,health:n,food};packet('update_health',value);Object.assign(bot,value); };
  return { bot, packet, write, read, health, session, terrain,
    ready:()=>minecraftReady(session.body), frame:()=>session.bodyAdapter.observe(), advance:(ms:number)=>{now=start+ms;} };
}
it('issues no reader for ordinary sessions or imitated capabilities', async () => {
  const { read, session } = await open(true);
  expect(read).toBeUndefined();expect(firstBagReader(session.body, {...session.bodyAdapter})).toBeUndefined();
});
it('rejects mixed connect options before any install load', async () => {
  const settings = {root:'', username:'Observer',world:'offline',port:12345,maxDigs:0,materials:[]};
  for (const args of [[settings,undefined,false],[settings,{},true],[{...settings,maxDigs:1},undefined,true],
    [{...settings,allowApproach:true},undefined,true]]) {
    await expect(Reflect.apply(connectMinecraft,undefined,args)).rejects.toThrow('candidate-first-bag-settings');
  }
});
it('keeps a distinct frozen inventory projection, never revives ordinary readiness, rotates stamps on health and slots only', async () => {
  const {read,session,packet,frame,health,ready,write} = await open();
  expect(firstBagReader(session.body,session.bodyAdapter)).toBe(read);
  expect(firstBagReader(session.bodyAdapter,session.body)).toBeUndefined();
  expect(firstBagReader({},session.bodyAdapter)).toBeUndefined();
  const initial = read()!, old = await frame();expect(initial.kind).toBe('normal');expect(initial.stamp).toMatch(/^[1-9]\d*$/);
  packet('keep_alive',{});const next=read()!;expect(next.stamp).toBe(initial.stamp);expect(next.revision).not.toBe(initial.revision);
  health(19);expect(ready()).toBe(false);expect(minecraftInventory(old)).toBeUndefined();await expect(frame()).rejects.toThrow();
  const injured=read()!;expect(injured).toStrictEqual({kind:'injured',stamp:expect.any(String),revision:expect.any(String),slots:[],remainingMs:10000});
  expect(injured.stamp).not.toBe(next.stamp);expect(Object.isFrozen(injured)).toBe(true);
  packet('set_slot',{windowId:0,stateId:2,slot:9,item:{itemId:1,itemCount:3}});
  const updated=read()!;expect(updated.slots).toEqual([{slot:9,item:'stone',count:3}]);expect(Object.isFrozen(updated.slots)).toBe(true);
  expect(updated.stamp).not.toBe(injured.stamp);
  health(20);const recovered=read()!;expect(recovered.kind).toBe('normal');expect(recovered.stamp).not.toBe(updated.stamp);
  expect(write).not.toHaveBeenCalled();
});
it('does not activate on an injured first read', async () => {
  const {health,read}=await open();health(19);expect(read()).toBeUndefined();
});
it('does not admit a session that starts with only a 19-health update', async () => {
  await expect(open(false,true)).rejects.toThrow('candidate-join-failed');
});
it('does not revive after a readiness-only water mismatch', async () => {
  const {health,bot,read,ready}=await open();expect(read()?.kind).toBe('normal');health(19);
  bot.entity.isInWater=true;expect(ready()).toBe(false);bot.entity.isInWater=false;expect(read()).toBeUndefined();
});
it('rejects an injured mirror contradicted before another inbound packet even when later restored', async () => {
  const {health,bot,read,packet}=await open();expect(read()?.kind).toBe('normal');health(19);
  bot.food=16;packet('keep_alive',{});bot.food=17;expect(read()).toBeUndefined();
});
it('does not accept a later healthy default as evidence of recovery after a malformed or fatal transition', async () => {
  const {health,read}=await open();expect(read()?.kind).toBe('normal');health(0);health(20);expect(read()).toBeUndefined();
});
it('expires strictly by inbound health age, not by wire activity', async () => {
  const {advance,packet,health,read}=await open();expect(read()?.kind).toBe('normal');health(19);
  for (let i=1;i<=9;i++) { advance(i*1000);packet('keep_alive',{});expect(read()).toMatchObject({kind:'injured',remainingMs:10000-i*1000}); }
  advance(9998.25);expect(read()).toMatchObject({kind:'injured',remainingMs:1});
  advance(9999.25);expect(read()).toBeUndefined();
  health(20);expect(read()?.kind).toBe('normal');health(19);expect(read()).toBeUndefined();
});
it('subtracts time spent verifying terrain from the remaining lease', async () => {
  const {advance,bot,health,read}=await open();expect(read()?.kind).toBe('normal');health(19);
  const original = bot.blockAt;
  vi.spyOn(bot,'blockAt').mockImplementation(point=>{advance(17.5);return original(point);});
  expect(read()).toMatchObject({kind:'injured',remainingMs:9982});
});
it.each(['foot','water','timeout','mirror','missing','gap'])('preserves normal only after %s with new stamps even for equal totals', async fault => {
  const {read,health,packet,bot,ready,advance}=await open();const before=read()!;
  if (fault==='foot') bot.entity.position=point(1,5,0);
  if (fault==='water') {bot.entity.isInWater=true;expect(ready()).toBe(false);bot.entity.isInWater=false;}
  if (fault==='mirror') {health(19);bot.food=18;expect(read()).toBeUndefined();health(20);}
  if (fault==='missing') {bot.health=19;expect(read()).toBeUndefined();bot.health=20;}
  if (fault==='gap') {advance(2001);packet('keep_alive',{});}
  if (fault==='timeout') {health(19);for(let i=1;i<=10;i++){advance(i*1000);packet('keep_alive',{});}advance(10001);health(20);}
  const restored=read()!;expect(restored?.kind).toBe('normal');expect(restored.stamp).not.toBe(before.stamp);
  packet('keep_alive',{});expect(read()?.stamp).toBe(restored.stamp);
  const stamps=[restored.stamp];
  for (const [stateId,slot,itemCount] of [[2,9,1],[3,9,0],[4,10,1]] as const) {
    packet('set_slot',{windowId:0,stateId,slot,item:{itemId:1,itemCount}});stamps.push(read()!.stamp);
  }
  health(20,16);stamps.push(read()!.stamp);
  expect(stamps.every((s,i)=>!i || BigInt(s)>BigInt(stamps[i-1]!))).toBe(true);
  bot.entity.position=point(0,5,0);health(19);expect(read()).toBeUndefined();health(20);expect(read()?.kind).toBe('normal');
  bot.health=19;expect(ready()).toBe(false);bot.health=20;expect(read()?.stamp).not.toBe(stamps.at(-1));
});
it('retires the injury path when the mirror contradicts both consecutive health packets', async () => {
  const {health,read,bot}=await open();expect(read()?.kind).toBe('normal');health(19);bot.food=14;
  health(19,16);expect(read()).toBeUndefined();health(20);expect(read()?.kind).toBe('normal');
});
it.each(['death','baseline','entity','ended'])('has no normal fallback after %s', async fault => {
  const {read,health,packet,bot}=await open();expect(read()?.kind).toBe('normal');
  bot.entity.position=point(1,5,0);expect(read()?.kind).toBe('normal');
  if(fault==='death') health(0);
  if(fault==='baseline') packet('set_slot',{});
  if(fault==='entity') bot.entity={...bot.entity};
  if(fault==='ended') bot.emit('kicked');
  health(20);expect(read()).toBeUndefined();
});
it.each(['missing','mirror','saturation','low','other','dead','moved','airborne','water','lava','fire','hazard','lost','replaced','disconnect','clock','bad-slots','stale-wire'])('rejects %s without resurrecting the injury snapshot', async fault => {
  const {read,health,bot,terrain,packet,advance,ready}=await open();expect(read()?.kind).toBe('normal');
  if (fault==='missing') bot.health=19;else health(19);
  switch (fault) {
    case 'mirror': bot.food=18;break;
    case 'saturation': bot.foodSaturation=1;break;
    case 'low': health(19,11);break;
    case 'other': health(18);break;
    case 'dead': health(0);break;
    case 'moved': bot.entity.position=point(1,5,0);break;
    case 'airborne': bot.entity.onGround=false;break;
    case 'water': bot.entity.isInWater=true;break;
    case 'lava': bot.entity.isInLava=true;break;
    case 'fire': terrain.feet='fire';break;
    case 'hazard': terrain.floor='magma_block';break;
    case 'lost': terrain.floor='air';break;
    case 'replaced': bot.entity={...bot.entity};break;
    case 'disconnect': bot.emit('kicked');break;
    case 'clock': advance(-1);break;
    case 'bad-slots': packet('set_slot',{});break;
    case 'stale-wire': advance(2001);packet('keep_alive',{});break;
  }
  expect(ready()).toBe(false);expect(read()).toBeUndefined();
  bot.food=17;bot.foodSaturation=2.5;bot.entity.onGround=true;bot.entity.isInWater=false;bot.entity.isInLava=false;
  terrain.floor='stone';terrain.feet='air';packet('keep_alive',{});expect(read()).toBeUndefined();
});
