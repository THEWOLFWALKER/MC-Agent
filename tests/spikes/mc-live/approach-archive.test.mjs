// Offline evidence examination only. No client, simulated body or test signer.
import {it} from 'vitest';
import assert from 'node:assert/strict';
import {createPublicKey, verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {allowedMotion, corridorPose} from './face.mjs';
const key=createPublicKey({key:Buffer.from('MCowBQYDK2VwAyEAr8LyjpWNPbdBtL+Mji/bymgd1ed50iMTk2UfWwhNrUY=','base64'),format:'der',type:'spki'});
const read=ext=>readFileSync(new URL(`./approach-20270101.${ext}`,import.meta.url),'utf8');
const rows=ext=>read(ext).trim().split('\n').map(JSON.parse);
const entry=()=>({log:rows('ndjson'),journal:read('server.txt'),recovery:rows('reopen.ndjson'),ledgers:rows('ledger.ndjson')});
// The observer issued `execute if block ... run list` for each candidate,
// followed by an unconditional tick delimiter. Recompute all seven hits.
function markers(journal,signed){
  const support=['terracotta','red_sand','sandstone','red_sandstone','stone','dirt',
    ...'white orange magenta light_blue yellow lime pink gray light_gray cyan purple blue brown green red black'.split(' ').map(c=>c+'_terracotta')];
  const lines=journal.split('FecProbe26 joined the game\n')[1].split('\n').map(t=>t.split('/INFO]: ')[1]);
  const list='There are 1 of a max of 2 players online: FecProbe26';
  let i=0;
  for(const s of signed){
    const tick=`The game time is ${s.tick} tick(s)`;
    assert.equal(lines[i++],list);assert.equal(lines[i++],tick);
    for(let n=0;n<6;n++)assert.ok(lines[i++].startsWith('FecProbe26 has the following entity data: '));
    const check=(candidates,value)=>{
      const hits=[];
      for(const name of candidates){
        if(lines[i]===list){i++;hits.push(name);}
        assert.equal(lines[i++],tick);
      }
      assert.deepEqual(hits,[value]);
    };
    check(['red_sand','dirt','air'],s.block);
    for(const c of [s.corridor.origin,s.corridor.stand]){
      check(support,c.support);check(['air'],c.feet);check(['air'],c.head);
    }
    assert.equal(lines[i++],list);
  }
  assert.equal(lines[i],'FecProbe26 lost connection: Disconnected');
}
function inspect({log,journal,recovery,ledgers}){
  const filter=f=>log.filter(f);
  const all=stage=>filter(r=>r.stage===stage);
  const one=(name,list=all(name))=>{assert.equal(list.length,1,name);return list[0];};
  const {origin,route,target,block,entity,before,time,mode,difficulty,advancing}=one('selection');
  assert.ok(time>=0 && time<12500 && advancing && mode==='survival' && difficulty==='normal' && one('ready').ready);
  assert.equal(journal.match(/FecProbe26 joined the game/g)?.length,1);
  assert.equal(journal.match(/FecProbe26 left the game/g)?.length,1);
  assert.ok(journal.includes(`logged in with entity id ${entity} at`));
  const {request,context}=one('request');
  assert.deepEqual(request,{skill:'gather_blocks',block,count:1,proposalId:request.proposalId});
  assert.ok(request.proposalId && context.accountId==='FecProbe26');
  const [a,y,b]=route.origin,[x,h,z]=route.stand;
  assert.equal(y,h);assert.equal(y,target[1]);
  assert.equal(Math.abs(x-a)+Math.abs(z-b),1);
  assert.equal(Math.abs(target[0]-x)+Math.abs(target[2]-z),1);
  assert.equal(Math.abs(target[0]-a)+Math.abs(target[2]-b),2);
  const motion=all('motion');
  const walk=one('walk',motion.filter(m=>m.intent.kind==='walk'));
  const launch=one('released'), hold=launch.samples;
  assert.ok(motion.length<=2 && motion.every(m=>allowedMotion(m.intent,route)) && motion.at(-1)===walk);
  assert.ok(launch.clear && hold.length>0 && hold.length<=6 && hold.at(-1).remaining<=.33);
  for(const [i,sample] of hold.entries())assert.ok(sample.ground && corridorPose(sample.pos,route) && (!i || sample.remaining<hold[i-1].remaining));
  const barrier=one('barrier').row;
  assert.equal(barrier.status,'may-have-dispatched');assert.deepEqual(barrier.context,context);
  assert.deepEqual(barrier.intent,{kind:'dig',block,x:target[0],y,z:target[2],ordinal:0});
  const ordered=[one('request'),walk,launch,all('stop-witness').at(-1),one('barrier'),one('dig-intent'),one('settlement'),one('closed')];
  for(let i=1;i<ordered.length;i++)assert.ok(log.indexOf(ordered[i])>log.indexOf(ordered[i-1]));
  assert.deepEqual(one('dig-intent').target,target);
  const records=journal.split('\n').filter(line=>line.includes('FecProbe26 has the following entity data: ')).map(line=>line.split('entity data: ')[1]);
  const signed=all('witness').map(({payload,signature})=>{
    assert.ok(verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')));return JSON.parse(payload);
  });
  assert.equal(records.length,6*signed.length);assert.equal(new Set(signed.map(s=>s.nonce)).size,signed.length);
  markers(journal,signed);
  const vector=t=>JSON.parse(t.replace(/([0-9])[fd]/g,'$1'));
  const baseline=signed.at(-3),last=signed.at(-1);
  assert.ok(last.tick-signed.at(-2).tick>=4 && last.at-signed.at(-2).at>=200);
  const departure=signed.findIndex(s=>String(s.tick)===walk.revision);
  assert.ok(departure>0 && departure<signed.length-4);
  for(const [i,s] of signed.entries()){
    const [pos,ground,rotation,motion,inventory,dimension]=records.slice(6*i,6*i+6);
    assert.deepEqual(vector(pos),s.pos);assert.deepEqual(vector(rotation),s.rotation);assert.deepEqual(vector(motion),s.motion);
    assert.equal(JSON.parse(dimension),s.dimension);assert.equal(ground,'1b');assert.ok(s.ground);
    assert.equal(s.entity,entity);assert.equal(s.player,context.accountId);assert.equal(s.world,context.worldGenerationId);assert.equal(s.dimension,context.dimension);
    assert.deepEqual(s.origin,route.origin);assert.deepEqual(s.stand,route.stand);assert.deepEqual(s.target,target);
    assert.equal(s.feet,'air');assert.equal(s.head,'air');assert.deepEqual(s.corridor,signed[0].corridor);
    assert.equal(s.support,s.corridor[i<=departure?'origin':'stand'].support);
    assert.ok(journal.includes(`The game time is ${s.tick} tick(s)`));
    if(i)assert.ok(s.tick>signed[i-1].tick);
    assert.equal(s.pos[1],y);
    if(i<=departure)assert.ok(Math.hypot(s.pos[0]-origin.x,s.pos[2]-origin.z)<.025);
    else assert.ok(Math.hypot(s.pos[0]-x-.5,s.pos[2]-z-.5)<=.2);
    const after=i>=signed.length-2;
    assert.equal(after,log.indexOf(all('witness')[i])>log.indexOf(one('dig-intent')));
    assert.equal(s.block,after?'air':block);
    const count=before+Number(after);
    assert.deepEqual(s.inventory,[{count,slot:0,item:block}]);
    assert.equal(inventory,`[{count: ${count}, Slot: 0b, id: "minecraft:${block}"}]`);
    if(i>=signed.length-3)assert.ok(Math.hypot(s.motion[0],s.motion[2])<.02 && Math.hypot(s.pos[0]-baseline.pos[0],s.pos[2]-baseline.pos[2])<.025);
  }
  const packets=name=>filter(r=>r.packet===name && log.indexOf(r)>log.indexOf(one('dig-intent')));
  const {drop,collector,picked}=one('pickup',packets('collect'));
  assert.equal(collector,entity);assert.equal(picked,1);
  const id=block==='red_sand'?62:28;
  assert.deepEqual(one('drop',packets('spawn_entity').filter(r=>r.state===71 && r.entity===drop)).xyz.map(Math.floor),target);
  assert.ok(packets('entity_metadata').some(r=>r.entity===drop && r.item===id && r.count===1));
  assert.ok(packets('block_change').some(r=>r.state===0 && r.xyz.x===target[0] && r.xyz.y===y && r.xyz.z===target[2]));
  assert.ok(packets('set_slot').some(r=>r.item===id && r.count===before+1 && r.slot===36));
  const {execution,executions,effects,output}=one('settlement');
  assert.ok(output.ok && one('lifecycle',executions).state==='succeeded');
  const effect=one('effect',effects);
  assert.equal(effect.status,'confirmed');assert.equal(effect.effectId,barrier.effectId);assert.deepEqual(effect.intent,barrier.intent);
  assert.equal(effect.executionId,execution.executionId);assert.equal(execution.proposalId,request.proposalId);
  const {observation,commandId}=effect.evidence;
  assert.equal(commandId,barrier.evidence.commandId);assert.equal(observation.lastCommandId,commandId);
  assert.equal(barrier.evidence.baseline.revision,String(baseline.tick));assert.equal(observation.revision,String(last.tick));
  assert.equal(barrier.evidence.baseline.inventory,before);assert.equal(observation.inventory,before+1);
  const closed=one('closed');assert.ok(closed.issued && closed.ended && closed.stopped && !closed.aborted && closed.evidence.complete);
  assert.deepEqual(recovery.map(r=>r.kind),['barrier','terminal']);
  assert.deepEqual(ledgers.map(r=>r.kind),['barrier','terminal']);
  for(const r of recovery){
    const terminal=r.kind==='terminal';
    const db=ledgers[Number(terminal)];
    assert.equal(db.hash,r.hash);
    const e=one('execution row',db.executions),f=one('effect row',db.effects);
    assert.equal(e.execution_id,r.executionId);assert.equal(e.proposal_id,request.proposalId);
    assert.deepEqual(JSON.parse(e.proposal_hash),{args:request,skillId:'gather_blocks'});
    assert.deepEqual(JSON.parse(e.context_json),context);assert.deepEqual(JSON.parse(f.context),context);
    assert.equal(e.scope_key,f.scope_key);assert.equal(e.status,terminal?'succeeded':'running');
    assert.equal(f.execution_id,e.execution_id);assert.equal(f.effect_id,r.effectId);assert.equal(f.status,r.before);
    assert.deepEqual(JSON.parse(f.intent_json),barrier.intent);
    assert.deepEqual(JSON.parse(f.evidence_json),terminal?effect.evidence:barrier.evidence);
    const sequence=['prepared','may-have-dispatched',...(terminal?['confirmed']:[])];
    assert.deepEqual(db.effect_transitions.map(t=>t.to_status),sequence);
    for(const [index,t] of db.effect_transitions.entries()){
      assert.equal(t.effect_id,r.effectId);assert.equal(t.revision,index);assert.equal(t.from_status,sequence[index-1]??null);
    }
    assert.equal(r.sha256,one('bundle').sha256);assert.equal(r.proposalId,request.proposalId);
    assert.equal(r.executionId,execution.executionId);assert.equal(r.effectId,barrier.effectId);
    assert.equal(r.before,terminal?'confirmed':'may-have-dispatched');assert.equal(r.effectStatus,terminal?'confirmed':'ambiguous');
    assert.equal(r.status,terminal?'succeeded':'suspended');assert.equal(r.outcome,terminal?'confirmed':'ambiguous');
    assert.ok(r.recovered.recovered && r.recovered.context.connectionEpoch!==context.connectionEpoch);
    assert.ok(r.scopeConflict && r.contentConflict && r.dispatches===0);
  }
  return {entity,target,drop,before,after:before+1,ticks:signed.map(s=>s.tick)};
}
it('cross-checks the archived movement, native observer, pickup, ledger and both cold starts',()=>{
  assert.deepEqual(inspect(entry()),{entity:100,target:[4,71,-4],drop:111,before:3,after:4,ticks:[72609,72612,72614,72616,72618,72622,72624,72632,72634,72636,72638,72640,72642,72644,72684,72690]});
});
it('rejects substituted movement, pickup, journal or recovery outcomes',()=>{
  for(const corrupt of [r=>r.log.find(v=>v.payload).payload+=' ',r=>r.log.find(v=>v.stage==='released').clear=false,
    r=>r.log.find(v=>v.packet==='collect').collector++,r=>r.journal=r.journal.replace('Slot: 0b','Slot: 1b'),
    r=>r.journal=r.journal.replace('There are 1 of','There are 0 of'),
    r=>r.ledgers[0].effect_transitions.pop(),r=>r.ledgers[1].effects.push(r.ledgers[1].effects[0]),
    r=>r.recovery[0].effectStatus='confirmed',r=>r.recovery[1].dispatches++]){
    const sample=entry();corrupt(sample);assert.throws(()=>inspect(sample));
  }
});
