import {verify} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {z} from 'zod';
import {inventory,ray,supports,requireThat as check} from './wood.mjs';
const phases=['walk','aim','preMine','postMine','postPlanks','postTable'];
const integer=z.number().safe().int(),number=z.number().finite(),vec=z.tuple([number,number,number]);
const column=z.object({support:z.enum(supports),feet:z.literal('air'),head:z.literal('air')}).strict();
const frame=column.extend({nonce:z.string().regex(/^[0-9a-f]{64}$/),origin:vec,stand:vec,target:vec,wood:z.enum(['oak','birch']),
  edge:integer.min(0).max(15),phase:z.enum(phases),at:integer.positive(),tick:integer.positive(),entity:integer.positive(),
  player:z.literal('FecProbe26'),world:z.literal('lab-survival-261'),dimension:z.literal('minecraft:overworld'),ground:z.literal(true),
  pos:vec,motion:vec,rotation:z.tuple([number,number]),block:z.string(),above:z.string(),inventory:z.array(z.unknown()).max(1),
  corridor:z.object({origin:column,stand:column}).strict()});
export function edgeOf(path,edge){
  return {edge,origin:path[edge],stand:path[edge+1]??path[edge]};
}
export function proofs({publicKey,target,path,wood,entity}){
  const spent=new Set(),columns=new Map();
  let previous,stage=0,visits=0,firstTick=0,failed=false,anchor,begin;
  const lastEdge=Math.max(0,path.length-2);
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
      if(stage>=3)check(visits>=2&&previous.tick-firstTick>=4,'unsettled');
      firstTick=r.tick;visits=0;stage=index;
    }
    check(++visits<=[7,4,14,5,5,5][index]&&inventory(phase,wood,r.inventory)&&r.above===wood+'_log'
      &&r.block===(index<3?r.above:'air'),'postcondition');
    for(const k of ['origin','stand']){
      const id=String(r[k]);check(!columns.has(id)||columns.get(id)===r.corridor[k].support,'changed-ground');
      columns.set(id,r.corridor[k].support);
    }
    const foot=[Math.floor(x),y,Math.floor(z)];
    check(columns.get(String(foot))===r.support&&Math.hypot(r.motion[0],r.motion[2])<.02&&y===target[1]
      &&(equal(foot,r.stand)||!index&&equal(foot,r.origin))&&Math.hypot(x-foot[0]-.5,z-foot[2]-.5)<=.2,'unstable');
    if(visits===1&&!stage)check(equal(foot,r.origin)&&(!previous||equal(previous.pos.map(Math.floor),r.origin)),'skipped-edge');
    if(index){
      anchor??=r.pos;
      check(Math.hypot(x-anchor[0],z-anchor[2])<.025&&Math.abs(foot[0]-target[0])+Math.abs(foot[2]-target[2])===1,'not-adjacent');
      if(index<=2)check(ray(r.pos,r.rotation,target),'missed-face');
    }
    previous=r;failed=false;return r;
  };
}
