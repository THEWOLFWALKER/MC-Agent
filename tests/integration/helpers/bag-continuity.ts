import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';

// Synthetic protocol boundary only: no installed game packages, credentials or game sockets.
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
afterEach(() => {
  const root = fixture.root; fixture.root = '';
  if (!root) return;
  if (!root.startsWith(prefix) || realpathSync(root) !== root) throw Error('unexpected fixture');
  rmSync(root, {recursive:true});
});
export function point(x:number, y:number, z:number) {
  return { x,y,z, floored:() => point(x,y,z), offset:(a:number,b:number,c:number) => point(x+a,y+b,z+c),
    minus:() => ({ norm:() => 1, unit:() => ({ norm:() => 1 }) }) };
}
const packetValue = { health:20, food:17, foodSaturation:2.5 };
export function bagFixture(injuredAtJoin = false) {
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
  const health = (n:number,food=17) => { const value = {...packetValue,health:n,food};packet('update_health',value);Object.assign(bot,value); };
  return { root, packet, bot, write, terrain, health };
}
