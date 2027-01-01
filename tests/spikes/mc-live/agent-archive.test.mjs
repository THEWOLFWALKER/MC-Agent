// Offline verification only. No Minecraft client, test signer or observer.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const spki='MCowBQYDK2VwAyEAAouAt44P+p8HfqBfVCvBmo4s3dujFcji9u9LGEwD2a0=';
const key=createPublicKey({key:Buffer.from(spki,'base64'),format:'der',type:'spki'});
function audit(log,journal){
  const readings=journal.split('\n').filter(line=>line.includes('FecProbe26 has the following entity data: '))
    .map(line=>line.split('entity data: ')[1]);
  const stages=name=>log.filter(r=>r.stage===name);
  const single=name=>{const a=stages(name);assert.equal(a.length,1,name);return a[0];};
  const first=single('selection');
  const {entity,target,before,block}=first;
  assert.equal(first.mode,'survival');
  assert.equal(first.difficulty,'normal');
  assert.ok(first.advancing && first.time>=0 && first.time<12500);
  assert.ok(single('ready').ready);
  assert.ok(journal.includes(`logged in with entity id ${entity} at`));
  assert.equal(journal.match(/FecProbe26 left the game/g)?.length,1);
  const request=single('request');
  assert.deepEqual(request.request,{skill:'gather_blocks',count:1,block});
  assert.deepEqual(request.target,target);
  const barrier=single('barrier').row;
  assert.equal(barrier.status,'may-have-dispatched');
  assert.deepEqual(barrier.context,request.context);
  assert.deepEqual(barrier.intent,{kind:'dig',ordinal:0,x:target[0],y:target[1],z:target[2],block});
  const intent=single('dig-intent');
  assert.deepEqual(intent.target,target);
  assert.ok(log.indexOf(single('barrier'))<log.indexOf(intent));
  const packets=name=>log.filter(r=>r.packet===name && log.indexOf(r)>log.indexOf(intent));
  const pickup=packets('collect').filter(r=>r.collector===entity);
  assert.equal(pickup.length,1);
  const [{drop,picked}]=pickup;
  assert.equal(picked,1);
  const id=block==='red_sand'?62:28;
  const spawn=packets('spawn_entity').filter(r=>r.entity===drop && r.state===71);
  assert.equal(spawn.length,1);
  assert.deepEqual(spawn[0].xyz.map(Math.floor),target);
  assert.ok(packets('entity_metadata').some(r=>r.entity===drop && r.item===id && r.count===1));
  assert.ok(packets('block_change').some(r=>r.state===0 && r.xyz.x===target[0] && r.xyz.y===target[1] && r.xyz.z===target[2]));
  assert.ok(packets('set_slot').some(r=>r.slot===36 && r.item===id && r.count===before+1));
  const witnesses=stages('witness');
  assert.ok(witnesses.length>=3);
  const signed=witnesses.map(({payload,signature})=>{
    assert.ok(verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')));
    return JSON.parse(payload);
  });
  assert.equal(new Set(signed.map(s=>s.nonce)).size,signed.length);
  assert.equal(readings.length,6*signed.length);
  const final=signed.at(-1);
  assert.ok(final.tick-signed.at(-2).tick>=4 && final.at-signed.at(-2).at>=200);
  for(const [i,s] of signed.entries()){
    const [pos,ground,rotation,motion,items,dimension]=readings.slice(i*6,i*6+6);
    const vector=text=>JSON.parse(text.replace(/([0-9])[fd]/g,'$1'));
    assert.deepEqual(vector(pos),s.pos);assert.deepEqual(vector(rotation),s.rotation);assert.deepEqual(vector(motion),s.motion);
    assert.equal(ground,'1b'); assert.equal(JSON.parse(dimension),s.dimension);
    assert.equal(s.player,'FecProbe26');assert.equal(s.world,'lab-vanilla-261');assert.equal(s.dimension,'minecraft:overworld');
    assert.equal(s.entity,entity);assert.deepEqual(s.target,target);
    assert.equal(s.feet,'air');assert.equal(s.head,'air');assert.ok(s.ground);
    assert.equal(s.support,signed[0].support);assert.ok(Math.hypot(...s.pos.map((n,j)=>n-signed[0].pos[j]))<.025);
    const post=i>=signed.length-2;
    assert.equal(post,log.indexOf(witnesses[i])>log.indexOf(intent));
    if(i)assert.ok(s.tick>signed[i-1].tick);
    assert.equal(s.block,post?'air':block);
    const count=before+Number(post);
    assert.equal(items,`[{count: ${count}, Slot: 0b, id: "minecraft:${block}"}]`);
    assert.deepEqual(s.inventory,count?[{slot:0,item:block,count}]:[]);
    assert.ok(journal.includes(`The game time is ${s.tick} tick(s)`));
  }
  const {output,executions,execution,effects}=single('settlement');
  assert.ok(output.ok);assert.equal(executions.length,1);assert.equal(executions[0].state,'succeeded');
  assert.equal(execution.skillId,'gather_blocks');assert.equal(execution.status,'succeeded');assert.equal(execution.outcome,'confirmed');
  assert.equal(effects.length,1);
  const [effect]=effects;
  assert.equal(effect.status,'confirmed');assert.equal(effect.effectId,barrier.effectId);
  assert.equal(effect.executionId,execution.executionId);assert.deepEqual(effect.intent,barrier.intent);
  const {observation,baseline,commandId}=effect.evidence;
  assert.equal(barrier.evidence.commandId,commandId);assert.equal(observation.lastCommandId,commandId);
  assert.deepEqual(baseline,barrier.evidence.baseline);assert.equal(baseline.bindingGeneration,observation.bindingGeneration);
  assert.equal(baseline.revision,String(signed.at(-3).tick));assert.equal(observation.revision,String(final.tick));
  assert.equal(baseline.inventory,before);assert.equal(observation.inventory,before+1);
  assert.equal(baseline.cell,'blocked');assert.equal(observation.cell,'free');
  assert.equal(stages('stationary').length,2);
  const closed=single('closed');
  assert.ok(closed.issued && closed.ended && closed.stopped && closed.evidence.complete && !closed.aborted && !closed.evidence.invalid);
  return {target,entity,drop,before,after:before+1,ticks:signed.map(s=>s.tick),commandId};
}

const read=ext=>readFileSync(new URL(`./agent-20270101.${ext}`,import.meta.url),'utf8');
const rows=()=>read('ndjson').trim().split('\n').map(JSON.parse);
test('archived Agent field event: compare signed batches, native server journal, packets and skill ledger',()=>{
  assert.deepEqual(audit(rows(),read('server.txt')),{
    target:[3,71,-4],entity:194,drop:210,before:2,after:3,
    ticks:[51457,51459,51460,51499,51505],commandId:'dig_mu24ncae',
  });
});
test('reject a changed witness, missing final batch, incorrect inventory log or substituted pickup',()=>{
  const journal=read('server.txt');
  const changed=rows();changed.find(r=>r.stage==='witness').payload+=' ';
  assert.throws(()=>audit(changed,journal));
  assert.throws(()=>audit(rows().filter(r=>!r.payload?.includes('51505')),journal));
  assert.throws(()=>audit(rows(),journal.replace('count: 3','count: 4')));
  const wrong=rows();wrong.find(r=>r.packet==='collect').collector++;
  assert.throws(()=>audit(wrong,journal));
});
