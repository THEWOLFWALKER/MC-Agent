import {describe,it,expect} from 'vitest';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
// @ts-expect-error: isolated JavaScript environment, not a production adapter
import {summarize, verifyProbe, tree} from '../spikes/mc-live/resources.mjs';

const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const nonce='3'.repeat(64);
const data={nonce,probe:true,tick:200,at:2200,entity:41,pos:[3.5,70,-9.5],ground:true,player:'FecProbe26',world:'lab-vanilla-261',dimension:'minecraft:overworld'};
const anchor={nonce,entity:41,pos:data.pos,lastTick:199,sent:2100,received:2250};
function signed(edit={}){const payload=JSON.stringify({...data,...edit});return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};}
// Unit arithmetic, real Linux self introspection and signature refusal tests,
// not a substitute for a live window or a field success.
describe('resource evidence contracts',()=>{
  it('refuses invalid, reused, future or displaced probes',()=>{
    expect(verifyProbe(publicKey,signed(),anchor)).toEqual(data);
    for(const change of [{nonce:'1'.repeat(64)},{tick:199},{at:2251},{at:2099},{pos:[3,70,-9]},{entity:4},{ground:false},{dimension:'other'},{probe:false}])expect(()=>verifyProbe(publicKey,signed(change),anchor)).toThrow();
    expect(()=>verifyProbe(publicKey,{...signed(),payload:'{}'},anchor)).toThrow();
  });
  it.skipIf(process.platform!=='linux')('captures the actual node process in a tree without guessing its CPU mask',()=>{
    const state=tree([process.pid]);
    const root=state.find((p:{pid:number})=>p.pid===process.pid);
    expect(root.rss).toBeGreaterThan(0);expect(root.start).toBeGreaterThan(0);
    expect(root.cpus).toBe(readFileSync('/proc/self/status','utf8').match(/^Cpus_allowed_list:\s*(.*)$/m)![1]);
    expect(()=>tree([999999999])).toThrow();
  });
  it('calculates single-core ticks over elapsed time and refuses gaps, missing age and replaced processes',()=>{
    const rows=Array.from({length:21},(_,i)=>({ms:i*1000,age:i*30,phase:i<2?'approach':'observe',processes:[{pid:7,start:5,cpu:i*50,rss:101+i,cpus:'0-3'}]}));
    const result=summarize(rows,100);
    expect(result).toMatchObject({seconds:20,cpuPercent:50,peakRss:121,p95:570,full:false,within:false});
    for(const change of [{ms:9100},{age:null},{age:-1},{processes:[]},{processes:[{...rows[4]!.processes[0],start:7}]}]){
      const bad=structuredClone(rows);Object.assign(bad[4]!,change);expect(()=>summarize(bad,100)).toThrow();
    }
  });
});
