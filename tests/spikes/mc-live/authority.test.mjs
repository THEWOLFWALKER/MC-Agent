import { it, expect } from 'vitest';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runGatherExperiment } from '../../../src/motor/experimental-gather.ts';

// Ephemeral test-only key. Never pass a test authority, sample, or receipt to
// the live runner. Cryptographic boundary tests, not a world simulation.
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const key=publicKey.export({format:'der',type:'spki'}).toString('base64');
const source=readFileSync(new URL('../../../src/motor/experimental-gather.ts',import.meta.url),'utf8');
const {outputFiles}=await build({stdin:{contents:source.replace('const experimentalPin: string | undefined = undefined;',`const experimentalPin: string | undefined = '${key}';`),loader:'ts',resolveDir:`${process.cwd()}/src/motor`},platform:'node',bundle:true,format:'esm',write:false});
const lab=await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const target=[53,65,9];
function session(defect=''){
  const body={source:'observed-server',context:{connectionEpoch:randomUUID(),bodyEpoch:randomUUID(),accountId:'FecProbe26',serverProfileId:'vanilla-26.1-lab',worldGenerationId:'lab-vanilla-261',dimension:'minecraft:overworld'}};
  const ctl=new AbortController();
  let first,tick=719;
  async function query({nonce}){
    if(defect==='stalled')return new Promise(()=>{});
    const record={nonce,target,player:'FecProbe26',entity:673,world:'lab-vanilla-261',dimension:'minecraft:overworld',at:Date.now(),pos:[52.5,65,9.5],ground:true,inventory:[],block:'red_sand',support:'terracotta',feet:'air',head:'air',motion:[0,0,0],rotation:[0,0],tick:++tick};
    if(defect==='expired')record.at-=550;
    if(defect==='future')record.at+=1000;
    if(defect==='duplicate-tick')record.tick=720;
    if(defect==='wrong-target')record.target=[52,64,9];
    if(defect==='wrong-entity')record.entity=674;
    if(defect==='missing-support')delete record.support;
    if(defect==='wrong-inventory')record.inventory=[{slot:0,item:'dirt',count:1}];
    if(defect==='revoked')ctl.abort();
    if(tick>720 && defect.startsWith('post-')) {
      record.block='air';record.inventory=[{slot:0,item:'red_sand',count:1}];
      if(tick>721)record.tick+=4;
      if(defect==='post-moved')record.pos[0]+=2;
      if(defect==='post-support')record.support='stone';
      if(defect==='post-rollback' && tick>721)record.block='red_sand';
      if(defect==='post-single' && tick>721)throw Error('no-second-witness');
      if(defect==='post-same-tick')record.tick=721;
    }
    const payload=JSON.stringify(record);
    const signed={payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
    if(defect==='altered')signed.payload+=' ';
    first??=signed;
    return defect==='replay'?first:signed;
  }
  return {body,query,target:[...target],block:'red_sand',before:0,entity:673,signal:ctl.signal,ctl,wireComplete:()=>defect!=='post-no-wire',reads:()=>tick-719};
}
it('the default build accepts no keys, options or environment activation', async()=>{
  await expect(runGatherExperiment({...session(),key},()=>{})).rejects.toThrow(/disabled/);
});
it.each(['expired','future','wrong-target','wrong-entity','missing-support','wrong-inventory','revoked','altered','duplicate-tick','replay'])('refuses bad witness %s',async defect=>{
  await expect(lab.runGatherExperiment(session(defect), async scope=>{await scope.sample();await scope.sample();})).rejects.toThrow();
});
it('rejects copies, cross-body access, replaced epoch, retired scopes and async escape',async()=>{
  const a=session();let leaked;
  await lab.runGatherExperiment(a,async scope=>{
    const frame=await scope.sample();
    expect(lab.gatherBinding(frame,a.body)).toBeTruthy();
    expect(lab.gatherBinding({...frame},a.body)).toBeUndefined();
    expect(lab.gatherBinding(frame,{...a.body})).toBeUndefined();
    leaked=scope.sample;
    a.body.context.bodyEpoch=randomUUID();
    expect(lab.gatherBinding(frame,a.body)).toBeUndefined();
  });
  await expect(leaked()).rejects.toThrow();
});
it.each([['post-moved',2],['post-support',2],['post-rollback',3],['post-no-wire',1],['post-single',3],['post-same-tick',3]])('withholds confirmation when %s',async (defect,n)=>{
  const a=session(defect);
  await expect(lab.runGatherExperiment(a,async scope=>{
    await scope.sample();scope.dispatch('boundary-check');await scope.sample();
  })).rejects.toThrow();
  expect(a.reads()).toBe(n);
});

it('even the first stalled external query expires',async()=>{
  await expect(lab.runGatherExperiment(session('stalled'),scope=>scope.sample())).rejects.toThrow(/timeout/);
},1200);

function pathSession(defect){
  const a=session();
  const route={origin:[51,65,9],stand:[52,65,9]};
  let index=0;
  async function query(request){
    const r=JSON.parse((await a.query(request)).payload);
    const atStart=++index===1;
    const column={support:'terracotta',feet:'air',head:'air'};
    Object.assign(r,route,{corridor:{origin:{...column},stand:{...column}},pos:[atStart?51.5:52.5,65,9.5],rotation:[-90,0]});
    if(defect==='missing')delete r.corridor.stand;
    if(defect==='support')r.corridor.stand.support='lava';
    if(defect==='adjacent')r.pos[0]=52.5;
    if(!atStart && defect==='side')r.pos[2]=9.85;
    if(!atStart && defect==='changed')r.corridor.origin.support='stone';
    if(!atStart && defect==='misbound')r.stand=[52,65,8];
    if(!atStart && defect==='speed')r.motion[0]=.1;
    const payload=JSON.stringify(r);
    return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
  }
  return {...a,route,query};
}
it('projects both signed corridor columns, maps game yaw to Motor, and refuses dispatch from start',async()=>{
  const a=pathSession();
  await lab.runGatherExperiment(a,async scope=>{
    const sample=await scope.sample();
    expect(sample.cells.size).toBe(7);expect(sample.pose.yaw).toBe(0);
    expect(()=>scope.dispatch('early')).toThrow();
  });
});
it.each(['missing','support','adjacent','side','changed','misbound','speed','no-walk'])('rejects invalid signed approach %s',async defect=>{
  await expect(lab.runGatherExperiment(pathSession(defect),async scope=>{
    await scope.sample();if(defect!=='no-walk')scope.walk();await scope.sample();scope.dispatch('unsafe');
  })).rejects.toThrow();
});
it('permits only one bound walk, requiring a fresh server successor at the intended stand',async()=>{
  await lab.runGatherExperiment(pathSession(),async scope=>{
    await scope.sample();scope.walk();
    const settled=await scope.sample();expect(settled.pose.x).toBe(52.5);
    scope.dispatch('stand-checked');expect(()=>scope.walk()).toThrow();
  });
});

it('a signature-boundary control accepts two separated samples; grants do not outlive the scope',async()=>{
  const a=session('post-control');
  const final=await lab.runGatherExperiment(a,async scope=>{
    const pre=await scope.sample();
    scope.dispatch('boundary-check');
    const post=await scope.sample();
    expect(a.reads()).toBe(3);
    expect(post.revision).toBe('726');
    expect(lab.gatherBinding(pre,a.body)).toBeUndefined();
    expect(lab.gatherBinding(post,a.body)).toBeTruthy();
    return post;
  });
  expect(lab.gatherBinding(final,a.body)).toBeUndefined();
});

// A deliberately incomplete boundary: let the real skill cross the ledger
// barrier, but do not send any game input or supply any pickup evidence.
it('an uncorroborated adapter return leaves the real gateway ambiguous, not confirmed',async()=>{
  const result=await build({entryPoints:['tests/spikes/mc-live/gather-runtime.ts'],platform:'node',bundle:true,format:'cjs',packages:'external',write:false,
    plugins:[{name:'negative-only',setup(build){build.onLoad({filter:/experimental-gather\.ts$/},()=>({loader:'ts',contents:source.replace('const experimentalPin: string | undefined = undefined;',`const experimentalPin: string | undefined = '${key}';`)}));}}]});
  const targetModule={exports:{}};
  new Function('module','require',result.outputFiles[0].text)(targetModule,createRequire(import.meta.url));
  const cases=[];
  const a=session();
  await expect(targetModule.exports.gather({...a,wireComplete:()=>false,log:r=>cases.push(r),release(){},audit(){},execute:async()=>{}})).rejects.toThrow(/not-confirmed/);
  expect(cases.find(r=>r.stage==='barrier')?.row.status,JSON.stringify(cases)).toBe('may-have-dispatched');
  expect(cases.at(-1).effects).toMatchObject([{status:'ambiguous',intent:{kind:'dig',x:53,y:65,z:9,block:'red_sand'}}]);
  expect(cases.at(-1).output.ok).toBe(false);
});
