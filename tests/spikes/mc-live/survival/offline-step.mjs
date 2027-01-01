// Only this offline entry imports a terrain file. Real physics, synthetic
// client clock and saved terrain do not establish a server-side movement.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {EventEmitter} from 'node:events';
import {strict as assert} from 'node:assert';
import {inspect} from '../candidate.mjs';
import {planRise,drive,edgeSafe} from './step.mjs';
import {flightWindow} from './landing.mjs';
const root=process.argv[2],{Vec3}=await inspect(root);
const req=createRequire(root+'/package.json');
const {Physics,PlayerState}=req('prismarine-physics');
const d=req('minecraft-data')('26.1'),Block=req('prismarine-block')('26.1');
const terrain=JSON.parse(gunzipSync(readFileSync(new URL('wood-terrain.json.gz',import.meta.url))));
const read=(x,y,z)=>terrain.columns[[x,z]]?.[y-terrain.y0];
const world={getBlock(p){const v=p.floored(),n=read(v.x,v.y,v.z);if(!n)return null;
  const b=Block.fromStateId(d.blocksByName[n].defaultState,0);b.position=v;return b;}};
const physics=Physics(d,world);
const {path}=planRise(terrain.player.Pos,read);
const keys={forward:false,back:false,left:false,right:false,sprint:false,sneak:false,jump:false};
const bot=Object.assign(new EventEmitter(),{health:20,version:'26.1',inventory:{slots:[]},jumpTicks:0,
  entity:{position:new Vec3(...terrain.player.Pos),velocity:new Vec3(0,-.0784,0),yaw:0,pitch:0,onGround:true,effects:{}},
  getControlState:k=>keys[k],setControlState:(k,value)=>{keys[k]=value;}});
const reserved=new Set(),logs=[],flight=flightWindow();
const tick=()=>{physics.simulatePlayer(new PlayerState(bot,keys),world).apply(bot);bot.emit('physicsTick');};
for(let edge=0;edge<path.length-1;edge++){
  const route={origin:path[edge],stand:path[edge+1]};
  const goal=new Vec3(...route.stand).offset(.5,0,.5);
  const delta=goal.minus(bot.entity.position);bot.entity.yaw=Math.atan2(-delta.x,-delta.z);
  const motion=drive({bot,flight,route,signal:AbortSignal.timeout(1800),reserve:k=>!reserved.has(k)&&!!reserved.add(k),edge,
    safe:()=>assert(edgeSafe(route,read)),fresh(){},release(){keys.forward=keys.jump=false;},log:r=>logs.push(r)});
  for(let n=0;n<27;n++)tick();await motion;
  assert(bot.entity.onGround&&bot.entity.position.distanceTo(goal)<=.18);
  const {rise,samples}=logs.at(-1);
  console.log('offline',edge,rise?'rise':'walk',samples.length,'ticks',Math.max(...samples.map(s=>s.pos[1])),'peak',bot.entity.position);
}
assert.equal(logs.filter(r=>r.rise).length,1);assert.equal(logs.length,6);
