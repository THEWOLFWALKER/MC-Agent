import {it,expect} from 'vitest';
import {generateKeyPairSync,sign} from 'node:crypto';
import {proofs} from './proofs.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
function session(passiveStart=false){
  const target=[1,72,0],path=[[0,72,0]],wood='oak';
  const column={feet:'air',head:'air',support:'dirt'};
  const check=proofs({publicKey,target,path,wood,entity:20,passiveStart});
  let n=0;
  return (phase='walk',change={},delta=5,mutate=false)=>{
    n+=delta;
    const req={nonce:n.toString(16).padStart(64,'0'),origin:path[0],stand:path[0],phase,edge:0,target,wood};
    const base={...req,at:1000,tick:n,entity:20,player:'FecProbe26',world:'lab-survival-261',dimension:'minecraft:overworld',
      inventory:[],rotation:[-90,65],ground:true,pos:[.5,72,.5],motion:[0,0,0],...column,health:20,targetSupport:'dirt',above2:'oak_log',
      corridor:{origin:{...column,overhead:'air'},stand:{...column,overhead:'air'}},block:'oak_log',above:'oak_log'};
    const payload=JSON.stringify({...base,...change});
    const signature=sign(null,Buffer.from(payload),privateKey).toString('base64');
    return check(req,{payload:mutate?payload+' ':payload,signature},999,1005);
  };
}
it('requires authentic context, known supports, stable epochs, target and sight line',()=>{
  for(const change of [{world:'elsewhere'},{tick:0},{entity:21},{slot:3},{origin:[2,72,0]},{support:'stone'},{motion:[.3,0,0]},
    {block:'air'},{above:'air'},{ground:false},{at:9999},{nonce:'other'},{feet:'water'},{wood:'birch'},
    {health:19},{targetSupport:'air'},{above2:'air'},{motion:[0,.1,0]}])expect(()=>session()('walk',change)).toThrow();
  expect(()=>session()('walk',{},5,true)).toThrow();
  const observe=session();observe();expect(()=>observe('aim',{rotation:[-90,48]})).toThrow();expect(()=>observe('aim')).toThrow();
});
it('requires two independent stationary anchors before a new passive-start session can aim',()=>{
  const one=session(true);one();expect(()=>one('aim')).toThrow();
  const fast=session(true);fast();expect(()=>fast('walk',{},3)).toThrow();
  for(const change of [{rotation:[-90,63]},{pos:[.55,72,.5]}]){
    const drift=session(true);drift();expect(()=>drift('walk',change)).toThrow();
  }
  const good=session(true);good();good();expect(good('aim').phase).toBe('aim');
});
it('rejects skipped phases, replay and insufficient proof spacing before a successor',()=>{
  const mine={block:'air',inventory:[{slot:0,item:'oak_log',count:1}]};
  const planks={block:'air',inventory:[{slot:9,item:'oak_planks',count:4}]};
  expect(()=>session()('postMine',mine)).toThrow();
  const replay=session();replay();expect(()=>replay('walk',{},0)).toThrow();
  const run=session();run();run('aim');run('preMine');run('postMine',mine);run('postMine',mine,2);
  expect(()=>run('postPlanks',planks)).toThrow();
  const full=session();full();full('aim');full('preMine');full('postMine',mine);full('postMine',mine);full('postPlanks',planks);full('postPlanks',planks);
  expect(full('postTable',{block:'air',inventory:[{slot:9,item:'crafting_table',count:1}]}).tick).toBe(40);
});
