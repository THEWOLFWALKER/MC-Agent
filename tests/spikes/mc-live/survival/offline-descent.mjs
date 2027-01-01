// Offline movement regression. The live player never reads this fixture.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {strict as assert} from 'node:assert';
import {inspect} from '../candidate.mjs';
import {moveDecision,stair} from './stair.mjs';
const root=process.argv[2],{Vec3}=await inspect(root),req=createRequire(root+'/package.json');
const {Physics,PlayerState}=req('prismarine-physics'),d=req('minecraft-data')('26.1'),Block=req('prismarine-block')('26.1');
const terrain=JSON.parse(gunzipSync(readFileSync(new URL('wood-terrain.json.gz',import.meta.url))));
const get=([x,y,z])=>terrain.columns[[x,z]]?.[y-terrain.y0];
const set=([x,y,z],name)=>{terrain.columns[[x,z]][y-terrain.y0]=name;};
const world={getBlock(p){const v=p.floored(),n=get([v.x,v.y,v.z]);if(!n)return null;
  const b=Block.fromStateId(d.blocksByName[n].defaultState,0);b.position=v;return b;}};
const physics=Physics(d,world),home=[-3,97,11];
for(const y of [97,98,99])set([-3,y,12],'air');set([-3,97,10],'crafting_table');
const route=stair(home,get);assert.equal(route.length,3);
for(const {digs} of route)for(const p of digs)set(p,'air');
const keys={forward:false,back:false,left:false,right:false,sprint:false,sneak:false,jump:false};
const bot={health:20,version:'26.1',inventory:{slots:[]},jumpTicks:0,
  entity:{position:new Vec3(-2.4997193032818115,97,11.571176723423221),velocity:new Vec3(0,-.0784,0),yaw:0,pitch:0,onGround:true,effects:{}}};
bot.entity.position.x=-2.4811548282258027;
for(const c of Object.values(terrain.columns))c.unshift(...Array(35).fill('stone'));
terrain.y0-=35;
for(let i=1;i<=30;i++){terrain.columns[[-6,11-i]]=Array.from({length:60},(_,k)=>k+terrain.y0>=94-i&&k+terrain.y0<=97-i?'air':'stone');if(i%5===0)set([-6,94-i,11-i],'torch');}
const tick=()=>physics.simulatePlayer(new PlayerState(bot,keys),world).apply(bot);
const aisle=Array.from({length:Number(process.argv[3]??22)},(_,i)=>[-6,93-i,10-i]);
let from=home;for(const to of [...route.map(s=>s.foot),...aisle,...aisle.slice(0,-1).reverse(),route[2].foot,route[1].foot,route[0].foot,home]){
  const dx=to[0]-from[0],dz=to[2]-from[2],rise=to[1]-from[1];
  bot.entity.yaw=Math.atan2(-dx,-dz);keys.jump=rise===1;keys.forward=!keys.jump;let action;
  for(let i=1;i<=36;i++){
    tick();const e=bot.entity,p=e.position.minus(new Vec3(...from).offset(.5,0,.5));
    action=moveDecision({distance:p.x*dx+p.z*dz,advance:e.velocity.x*dx+e.velocity.z*dz,h:p.y,side:p.x*dz-p.z*dx,rise,ground:e.onGround,ticks:i});
    if(action==='settled')break;
    if(keys.jump){keys.jump=false;keys.forward=true;}
    if(action==='coast')keys.forward=false;
    if(e.onGround&&!keys.forward&&Math.abs(e.velocity.x*dx+e.velocity.z*dz)<.009&&p.x*dx+p.z*dz<.80)keys.forward=true;
  }
  keys.forward=false;for(let j=0;j<10;j++)tick();console.log('offline',action,from,to,bot.entity.position);assert.equal(action,'settled');from=to;
}
