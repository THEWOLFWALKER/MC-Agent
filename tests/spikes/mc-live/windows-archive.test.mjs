import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {it,expect} from 'vitest';
import {auditAction,auditMetrics} from './windows-audit.mjs';

function archive(id){
  const read=name=>readFileSync(new URL(`./${id}-${name}`,import.meta.url));
  const unpack=name=>id==='resource2'||id==='resource3'?gunzipSync(read(name+'.gz')).toString():read(name).toString();
  const rows=s=>s.trim().split('\n').map(JSON.parse);
  return {agent:rows(read('agent.ndjson').toString()),server:unpack('server.txt'),
    metrics:id.startsWith('resource')?rows(unpack('metrics.ndjson')):null};
}

it('keeps the first inhibited vanilla run with four signed reads, not five',()=>{
  const {agent,server,metrics}=archive('resource1');
  expect(auditMetrics(agent,server,metrics,1)).toMatchObject({full:false,peakRss:303423488});
});
it('does not convert the no-neighbour Paper join into evidence of motion',()=>{
  const {agent,server}=archive('paper1');
  expect(agent.map(r=>r.stage)).toEqual(['bundle','ready','stationary','no-neighbour','closed']);
  expect(agent.at(-1)).toMatchObject({issued:false,ended:true,aborted:false});
  expect(server).toContain('event=join entity=1 tick=9174 world=lab-paper-2612-control location=4.500000,70.000000,-7.500000');
  expect(server).toContain('event=quit entity=1 tick=9196 world=lab-paper-2612-control location=4.500000,70.000000,-7.500000');
});
it('keeps Paper post-action ambiguity even though event, slot and journal agree',()=>{
  const {agent,server}=archive('paper2');
  expect(auditAction(agent,server,5).observations).toHaveLength(14);
  const forged=structuredClone(agent);
  forged.find(r=>r.stage==='settlement').effects[0].status='confirmed';
  expect(()=>auditAction(forged,server,5)).toThrow();
  expect(()=>auditAction(agent,server.replace('drop=87 type=RED_SAND','drop=88 type=RED_SAND'),5)).toThrow();
});
it('verifies every second-window signature, command response, frame age and recomputed metric',()=>{
  const {agent,server,metrics}=archive('resource2');
  expect(auditMetrics(agent,server,metrics,2)).toMatchObject({full:false,peakRss:321503232,stale:2});
  expect(metrics.at(-1)).toMatchObject({count:1921});
  const altered=structuredClone(metrics);altered.find(r=>r.type==='probe').payload+=' ';
  expect(()=>auditMetrics(agent,server,altered,2)).toThrow();
  expect(()=>auditMetrics(agent,server.replace('122429 tick(s)','122428 tick(s)'),metrics,2)).toThrow();
  const missing=metrics.map(r=>r.type==='sample'?{...r,processes:r.processes.slice(0,-1)}:r);
  // A missing descendant cannot be hidden by recomputing a smaller summary.
  expect(()=>auditMetrics(agent,server,missing,2)).toThrow(/process count/);
  const badAge=structuredClone(metrics);badAge.find(r=>r.phase==='dig' && r.processes).age=0;
  expect(()=>auditMetrics(agent,server,badAge,2)).toThrow();
});
it('recomputes the interrupted third observation without inventing a closing summary',()=>{
  const {agent,server,metrics}=archive('resource3');
  expect(auditMetrics(agent,server,metrics,3)).toMatchObject({full:false,peakRss:324792320,stale:3});
  expect(metrics.at(-1)).toMatchObject({type:'sample',tick:150690,serial:1221});
  expect(readFileSync(new URL('./resource3-exit.txt',import.meta.url),'utf8')).toContain('Error: interference');
});
