import {verify} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {z} from 'zod';
import {inventory,ray,supports,requireThat as check} from './wood.mjs';
const phases=['walk','aim','preMine','postMine','postPlanks','postTable'];
const integer=z.number().safe().int(),number=z.number().finite(),vec=z.tuple([number,number,number]);
const column=z.object({support:z.enum(supports),feet:z.literal('air'),head:z.literal('air')}).strict();
const tall=column.extend({overhead:z.literal('air')});
const frame=column.extend({nonce:z.string().regex(/^[0-9a-f]{64}$/),origin:vec,stand:vec,target:vec,wood:z.enum(['oak','birch']),
  edge:integer.min(0).max(15),phase:z.enum(phases),at:integer.positive(),tick:integer.positive(),entity:integer.positive(),
  player:z.literal('FecProbe26'),world:z.literal('lab-survival-261'),dimension:z.literal('minecraft:overworld'),ground:z.literal(true),
  pos:vec,motion:vec,rotation:z.tuple([number,number]),block:z.string(),above:z.string(),inventory:z.array(z.unknown()).max(1),
  health:z.literal(20),targetSupport:z.enum(supports),above2:z.string(),
  corridor:z.object({origin:tall.extend({fourth:z.literal('air').optional()}),stand:tall}).strict()});
export function edgeOf(path,edge){
  return {edge,origin:path[edge],stand:path[edge+1]??path[edge]};
}
export function proofs({publicKey,target,path,wood,entity,passiveStart=false}){
  const spent=new Set(),columns=new Map();
  let previous,stage=0,visits=0,firstTick=0,failed=false,anchor,begin;
  const lastEdge=Math.max(0,path.length-2);
  check(path.length>0&&path.length<=17&&path.at(-1)[1]===target[1]&&target[1]-path[0][1]<=1
    &&path.every((p,i)=>p.every(Number.isSafeInteger)&&(!i||Math.abs(p[0]-path[i-1][0])+Math.abs(p[2]-path[i-1][2])===1
      &&[0,1].includes(p[1]-path[i-1][1]))),'invalid-path');
  return (req,{payload,signature},start,end)=>{
    check(!failed&&spent.size<145,'spent-observer');failed=true;
    check(typeof payload==='string'&&payload.length<=2048&&typeof signature==='string'&&signature.length===88
      &&verify(null,Buffer.from(payload),publicKey,Buffer.from(signature,'base64')),'bad-signature');
    const r=frame.parse(JSON.parse(payload));
    const {edge,phase,pos:[x,y,z],nonce}=r;
    begin??=start;
    check(!spent.has(nonce)&&r.at>=start&&r.at<=end&&end-start<=500&&end-begin<=120000&&r.tick>(previous?.tick??0)
      &&r.entity===entity&&edge<=lastEdge,'stale');spent.add(nonce);
    const expected={...edgeOf(path,edge),wood,target,phase,nonce};
    check(equal(req,expected)&&Object.entries(expected).every(([k,v])=>equal(r[k],v)),'bad-binding');
    const index=phases.indexOf(phase);
    check(index>=stage&&index<=stage+1&&(!previous?edge===0&&index===0:edge===previous.edge||edge===previous.edge+1&&index===0)
      &&(!index||edge===lastEdge),'order');
    if(stage!==index||previous?.edge!==edge){
      if(previous&&!stage)check((visits>=(path.length===1?1:3)+Number(passiveStart&&previous.edge===0))&&equal(previous.pos.map(Math.floor),previous.stand)
        &&Math.hypot(...r.pos.map((v,i)=>v-previous.pos[i]))<.025,'unconfirmed-edge');
      if(stage>=3)check(visits>=2&&previous.tick-firstTick>=4,'unsettled');
      firstTick=r.tick;visits=0;stage=index;
    }
    check(++visits<=[7,4,14,5,5,5][index]&&inventory(phase,wood,r.inventory)&&r.above===wood+'_log'
      &&r.block===(index<3?r.above:'air')&&r.above2===r.above&&(!previous||previous.targetSupport===r.targetSupport)
      &&('fourth' in r.corridor.origin)===(r.stand[1]>r.origin[1]),'postcondition');
    for(const k of ['origin','stand']){
      const id=String(r[k]);check(!columns.has(id)||columns.get(id)===r.corridor[k].support,'changed-ground');
      columns.set(id,r.corridor[k].support);
    }
    const foot=[Math.floor(x),y,Math.floor(z)];
    check(columns.get(String(foot))===r.support&&Math.hypot(r.motion[0],r.motion[2])<.02&&r.motion[1]>=-.10&&r.motion[1]<=.01
      &&equal(foot,!index&&visits<=2+Number(passiveStart&&edge===0)?r.origin:r.stand)&&Math.hypot(x-foot[0]-.5,z-foot[2]-.5)<=.2,'unstable');
    if(passiveStart&&!index&&!edge&&visits===2)check(r.tick-previous.tick>=4&&equal(previous.rotation,r.rotation)
      &&Math.hypot(...r.pos.map((v,i)=>v-previous.pos[i]))<.025,'unstable-baseline');
    if(visits===1&&!stage)check(equal(foot,r.origin)&&(!previous||equal(previous.pos.map(Math.floor),r.origin)),'skipped-edge');
    if(index){
      anchor??=r.pos;
      check(Math.hypot(x-anchor[0],z-anchor[2])<.025&&Math.abs(foot[0]-target[0])+Math.abs(foot[2]-target[2])===1,'not-adjacent');
      if(index<=2)check(ray(r.pos,r.rotation,target),'missed-face');
    }
    previous=r;failed=false;return r;
  };
}
