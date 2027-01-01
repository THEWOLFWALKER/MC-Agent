// Uses the real controller/guard/registration order; wall clock, player,
// inventory, server link and world are fixtures. No field effects asserted.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {EventEmitter} from 'node:events';
import {strict as assert} from 'node:assert';
import {inspect,settings} from '../candidate.mjs';
import {joinReadiness} from '../face.mjs';
import {flightWindow,installWatch,sessionGuard,passive} from './landing.mjs';
import {planRise,drive} from './step.mjs';
const root=process.argv[2],{Vec3}=await inspect(root);
const req=createRequire(root+'/package.json');
const {Physics,PlayerState}=req('prismarine-physics');
const d=req('minecraft-data')('26.1'),Block=req('prismarine-block')('26.1');
const terrain=JSON.parse(gunzipSync(readFileSync(new URL('wood-terrain.json.gz',import.meta.url))));
const saved=JSON.parse(readFileSync(new URL('rise-player.json',import.meta.url)));
const read=(x,y,z)=>terrain.columns[[x,z]]?.[y-terrain.y0];
const world={getBlock(p){const v=p.floored(),n=read(v.x,v.y,v.z);if(!n)return null;
  const b=Block.fromStateId(d.blocksByName[n].defaultState,0);b.position=v;return b;}};
const physics=Physics(d,world);
const center=p=>new Vec3(...p).offset(.5,0,.5);
async function test(fault,vy=0){
  const keys={forward:false,back:false,left:false,right:false,sprint:false,sneak:false,jump:false};
  const bot=Object.assign(new EventEmitter(),{health:saved.Health,version:'26.1',protocolVersion:775,jumpTicks:0,
    inventory:{slots:Array(46).fill(null),items:()=>[]},game:{gameMode:'survival',dimension:'overworld'},entities:{},
    _client:{username:settings.username},time:{timeOfDay:4000,doDaylightCycle:true,clocks:{overworld:{rate:1,totalTicks:28000}}},
    entity:{id:17,position:new Vec3(...saved.Pos),velocity:new Vec3(0,vy,0),yaw:0,pitch:0,onGround:false,effects:{}},
    getControlState:k=>keys[k],setControlState:(k,value)=>{keys[k]=value;}});
  const ready=joinReadiness();ready.receive('play','difficulty',{difficulty:'normal'});
  const flags={identified:true,spawned:true,positioned:true,inventory:true,clock:true};
  const report=()=>ready.report({...flags,grounded:bot.entity.onGround},'normal');
  const reserved=new Set(),logs=[],clear=()=>!Object.values(keys).some(Boolean);
  const tick=()=>{physics.simulatePlayer(new PlayerState(bot,keys),world).apply(bot);bot.emit('physicsTick');};
  assert(!report().ready);for(let i=0;i<30&&!report().ready;i++)tick();assert(report().ready);
  const initial=bot.entity.position.clone(),samples=[];
  for(let i=1;i<=24;i++){
    tick();samples.push({ms:50*i,grounded:bot.entity.onGround,clear:clear(),speed:Math.hypot(bot.entity.velocity.x,bot.entity.velocity.z),
      distance:initial.distanceTo(bot.entity.position),health:bot.health});
  }
  assert(passive(samples,1200));
  const {path,target,wood}=planRise([initial.x,initial.y,initial.z],read);
  const flight=flightWindow(),ctl=new AbortController(),signal=ctl.signal;
  let walking=false,route;
  const safe=phase=>sessionGuard({bot,signal,wire:{ready:true,player:17},username:settings.username,report,flight,route,read,walking,
    clear,unconfirmed:false,center,target,block:wood+'_log',stopped:false,end:path.at(-1),wood,phase});
  const watch=installWatch(bot,safe,r=>logs.push(r),()=>ctl.abort());
  for(let edge=0;edge<path.length-1;edge++){
    route={origin:path[edge],stand:path[edge+1]};const goal=center(route.stand);
    const delta=goal.minus(bot.entity.position);bot.entity.yaw=Math.atan2(-delta.x,-delta.z);
    safe('walk');walking=true;
    const motion=drive({bot,flight,route,signal,reserve:k=>!reserved.has(k)&&!!reserved.add(k),edge,
      safe:()=>safe('walk'),fresh:()=>safe('walk'),release(){keys.forward=keys.jump=false;},log:r=>logs.push(r)});
    if(fault==='health')bot.health=19;
    if(fault==='identity')flags.identified=false;
    if(fault==='legacy')flight.close();
    for(let n=0;n<27&&!signal.aborted;n++)tick();
    if(fault){await assert.rejects(motion);assert(signal.aborted&&clear()&&!flight.permits(route));
      console.log('offline refusal',fault,logs[0]);return;}
    await motion;walking=false;safe('walk');
    assert(bot.entity.onGround&&bot.entity.position.distanceTo(goal)<=.18&&clear()&&!flight.permits(route));
    const {rise,samples}=logs.at(-1);
    console.log('offline only',edge,rise?'rise':'walk',samples.length,'ticks',Math.max(...samples.map(s=>s.pos[1])),'peak',bot.entity.position);
  }
  assert.equal(logs.filter(r=>r.rise).length,1);assert.equal(logs.length,5);bot.off('physicsTick',watch);
}
for(const fault of ['legacy','health','identity',undefined])await test(fault);
// Actual prior saved Motion[1] read while stopped, distinct from a plugin
// resetting velocity on forcedMove. Neither predicts live protocol timing.
await test(undefined,0.41999998688697815);
