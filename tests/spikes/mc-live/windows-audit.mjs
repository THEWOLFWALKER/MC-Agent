// Independent record parsing: never sends inputs or connects to a game.
import assert from 'node:assert/strict';
import {createPublicKey,verify} from 'node:crypto';
import {pins} from './lab-bundle.mjs';
import {summarize,verifyProbe} from './resources.mjs';
const single=(rows,find)=>{const selected=rows.filter(find);assert.equal(selected.length,1);return selected[0];};
const keyFor=i=>createPublicKey({key:Buffer.from(pins[i],'base64'),format:'der',type:'spki'});
const witness=(key,row)=>{
  assert.ok(verify(null,Buffer.from(row.payload),key,Buffer.from(row.signature,'base64')));
  return JSON.parse(row.payload);
};
const onePlayer='There are 1 of a max of 2 players online: FecProbe26';
const vector=s=>JSON.parse(s.replace(/([0-9])[fd]/g,'$1'));
const time=p=>`The game time is ${p.tick} tick(s)`;
const supports=['terracotta','red_sand','sandstone','red_sandstone','stone','dirt',
  ...'white orange magenta light_blue yellow lime pink gray light_gray cyan purple blue brown green red black'.split(' ').map(c=>c+'_terracotta')];
const paperSupports=['terracotta','red_sand','dirt','orange_terracotta','sandstone','white_terracotta','red_sandstone'];
function journalReader(text,paper){
  const lines=text.split('\n').map(l=>l.split(/(?:\/INFO| INFO)\]: /).at(-1));
  single(lines,l=>l==='FecProbe26 joined the game');single(lines,l=>l==='FecProbe26 left the game');
  const from=lines.indexOf('FecProbe26 joined the game');
  const to=lines.indexOf('FecProbe26 lost connection: Disconnected');assert.ok(to>from);
  const data=lines.slice(from+1,to).filter(l=>l===onePlayer || l.startsWith('The game time is ')||l.startsWith('FecProbe26 has the following entity data: '));
  let i=0;
  const read=()=>data[i++];
  const attr=()=>{const line=read(),prefix='FecProbe26 has the following entity data: ';assert.ok(line.startsWith(prefix));return line.slice(prefix.length);};
  return {remaining:()=>data.length-i,check(p){
    assert.equal(read(),onePlayer);assert.equal(read(),time(p));
    assert.deepEqual(vector(attr()),p.pos);assert.equal(attr(),'1b');assert.equal(p.ground,true);
    if(!p.probe){
      assert.deepEqual(vector(attr()),p.rotation);assert.deepEqual(vector(attr()),p.motion);
      const slots=p.inventory.map(s=>`{count: ${s.count}, Slot: ${s.slot}b, id: "minecraft:${s.item}"}`);
      assert.equal(attr(),`[${slots.join(', ')}]`);
    }
    assert.equal(JSON.parse(attr()),p.dimension);
    if(p.probe)assert.equal(read(),time(p));
    else {
      function check(names,expected){
        const hits=[];
        for(const name of names){if(data[i]===onePlayer){hits.push(name);i++;}assert.equal(read(),time(p));}
        assert.deepEqual(hits,[expected]);
      }
      check(['red_sand','dirt','air'],p.block);
      for(const c of [p.corridor.origin,p.corridor.stand]){
        check(paper?paperSupports:supports,c.support);check(['air'],c.feet);check(['air'],c.head);
      }
      if(paper)check(['dead_bush'],'dead_bush');
    }
    assert.equal(read(),onePlayer);
  }};
}
export function auditAction(log,journal,round){
  const paper=round===5,reader=journalReader(journal,paper),key=keyFor(round);
  const stage=name=>single(log,r=>r.stage===name);
  const {entity,route,target,block,before,mode,difficulty,advancing}=stage('selection');
  assert.equal(mode,'survival');assert.equal(difficulty,'normal');assert.ok(advancing);
  assert.ok(journal.includes(`logged in with entity id ${entity} at (`));
  const {request,context}=stage('request');
  assert.equal(context.worldGenerationId,paper?'lab-paper-2612-control':'lab-vanilla-261');
  assert.equal(context.serverProfileId,paper?'paper-26.1.2-74-lab':'vanilla-26.1-lab');
  assert.deepEqual(request,{skill:'gather_blocks',block,count:1,proposalId:request.proposalId});
  assert.equal(block,'red_sand');
  const observations=log.filter(r=>r.stage==='witness' && r.signature).map(r=>witness(key,r));
  const nonces=new Set();let tick=0;
  for(const p of observations){
    assert.equal(p.world,context.worldGenerationId);assert.equal(p.player,'FecProbe26');assert.equal(p.dimension,'minecraft:overworld');assert.equal(p.entity,entity);
    assert.deepEqual(p.origin,route.origin);assert.deepEqual(p.stand,route.stand);assert.deepEqual(p.target,target);
    assert.ok(!nonces.has(p.nonce));nonces.add(p.nonce);assert.ok(p.tick>tick);tick=p.tick;reader.check(p);
  }
  const {output,effects}=stage('settlement'),closed=stage('closed');
  if(round===1){
    assert.equal(output.ok,false);assert.equal(output.error,'input-disabled');assert.deepEqual(effects,[]);
    assert.equal(closed.issued,false);assert.equal(closed.ended,true);assert.equal(closed.aborted,true);
    assert.equal(observations.length,4);assert.equal(reader.remaining(),67);
    assert.ok(!log.some(r=>['motion','barrier','dig-intent'].includes(r.stage)));
    return {reader,observations,nonces,key};
  }
  const walk=single(log,r=>r.stage==='motion' && r.intent.kind==='walk');
  const released=stage('released');assert.ok(released.clear && released.samples.length>0 && released.samples.length<=6);
  const {row}=stage('barrier');assert.equal(row.status,'may-have-dispatched');assert.equal(row.intent.block,block);
  const dig=stage('dig-intent');assert.deepEqual(dig.target,target);
  const order=[walk,released,log.filter(r=>r.stage==='stop-witness').at(-1),stage('barrier'),dig,stage('settlement'),closed];
  for(let i=1;i<order.length;i++)assert.ok(log.indexOf(order[i])>log.indexOf(order[i-1]));
  assert.equal(effects.length,1);assert.equal(effects[0].status,paper?'ambiguous':'confirmed');assert.equal(effects[0].effectId,row.effectId);
  assert.ok(closed.issued && closed.stopped && closed.ended && closed.evidence.complete);
  const count=p=>p.inventory[0]?.count??0;
  const origin=observations[0],pre=observations.at(paper?-1:-3),end=observations.at(-1);
  assert.deepEqual(origin.pos.map(Math.floor),route.origin);assert.equal(count(origin),before);
  assert.deepEqual(pre.pos.map(Math.floor),route.stand);assert.equal(pre.block,block);assert.equal(count(pre),before);
  assert.equal(row.evidence.baseline.revision,String(pre.tick));
  if(!paper){
    assert.ok(output.ok && !closed.aborted);
    assert.equal(effects[0].evidence.observation.revision,String(end.tick));
    for(const p of observations.slice(-2)){
      assert.equal(p.block,'air');assert.equal(count(p),before+1);assert.equal(p.inventory[0].item,block);assert.deepEqual(p.pos,pre.pos);
    }
    assert.ok(end.tick-observations.at(-2).tick>=4 && end.at-observations.at(-2).at>=200);
  }
  const pickup=single(log,r=>r.packet==='collect');assert.equal(pickup.collector,entity);assert.equal(pickup.picked,1);
  const drop=pickup.drop;
  assert.deepEqual(single(log,r=>r.packet==='spawn_entity' && r.entity===drop && r.state===71).xyz.map(Math.floor),target);
  assert.ok(log.some(r=>r.packet==='entity_metadata' && r.entity===drop && r.item===62 && r.count===1));
  assert.ok(log.some(r=>r.packet==='set_slot' && r.item===62 && r.slot===36 && r.count===before+1));
  assert.ok(log.some(r=>r.packet==='block_change' && r.state===0 && r.xyz.x===target[0] && r.xyz.y===target[1] && r.xyz.z===target[2]));
  if(paper){
    const rear=stage('rear');assert.deepEqual(rear.xyz,route.origin.map((v,i)=>2*v-route.stand[i]));
    assert.equal(rear.name,'dead_bush');assert.equal(rear.state,2250);assert.equal(rear.bounds,'empty');assert.deepEqual(rear.shapes,[]);
    for(const [event,tick] of [['join',24262],['cross',24302],['break',24340],['pickup',24350],['quit',24364]]){
      assert.ok(journal.includes(`[FieldWitness] event=${event} entity=${entity} tick=${tick} world=${context.worldGenerationId} `));
    }
    assert.ok(journal.includes(`drop=${drop} type=RED_SAND remaining=0`));
    assert.equal(output.ok,false);assert.equal(output.result.status,'suspended');assert.equal(output.error,'dig-dispatch-or-verification-failed');
    assert.ok(closed.aborted && !effects[0].evidence.observation);
    const refused=single(log,r=>r.stage==='witness' && r.error==='unverified');
    assert.ok(log.indexOf(refused)>log.indexOf(pickup) && !refused.signature);
    // One UNSIGNED post-action batch. Never promote journal data into a witness.
    assert.equal(reader.remaining(),39);assert.equal(observations.length,14);assert.equal(end.tick,24321);
    assert.ok(journal.includes('has the following entity data: [{Slot: 0b, id: "minecraft:red_sand", count: 1}]'));
    assert.equal(journal.split('The game time is 24362 tick(s)').length-1,23);
  }
  return {reader,observations,nonces,key};
}
export function auditMetrics(log,journal,metrics,round){
  const {reader,observations,nonces,key}=auditAction(log,journal,round);
  const start=metrics[0];assert.equal(start.type,'start');assert.equal(start.clockHz,100);assert.ok(start.bootMs>0 && start.bootMs<90000);
  const rows=[];let frame,serial=0,tick=0,actions=0,probes=0;
  const anchor=observations.at(-1);
  for(const r of metrics.slice(1)){
    if(r.type==='sample'){
      assert.equal(r.tick,tick);assert.equal(r.serial,serial);
      // Age was measured before subtracting the shared monotonic epoch.
      if(frame)assert.ok(Math.abs(r.age-(r.ms-frame.sent))<1e-6);
      else assert.equal(r.age,null);
      assert.ok(!frame || frame.ms<=r.ms);
      // This particular field run had exactly three roots and three children.
      // This is an evidence invariant, not a global limit on future adapters.
      assert.equal(r.processes.length,6,'captured process count');
      const ids=ps=>ps.map(({pid,ppid,start})=>[pid,ppid,start]);
      assert.deepEqual(ids(r.processes),ids(metrics[1].processes));
      const [agent,observer]=r.processes;
      assert.deepEqual(r.processes.slice(3).map(p=>p.ppid),[agent.pid,agent.pid,observer.pid]);
      rows.push(r);continue;
    }
    if(r.type==='summary')continue;
    assert.equal(r.serial,++serial);assert.ok(r.tick>tick);assert.ok(r.ms>r.sent);
    if(r.type==='action-frame')assert.equal(r.tick,observations[actions++].tick);
    else {
      assert.equal(r.type,'probe');assert.equal(actions,observations.length);
      const {nonce}=JSON.parse(r.payload);assert.ok(!nonces.has(nonce));nonces.add(nonce);
      const p=verifyProbe(key,r,{nonce,entity:anchor.entity,pos:anchor.pos,lastTick:tick,sent:r.wall,received:r.received});
      assert.equal(r.tick,p.tick);reader.check(p);probes++;
    }
    tick=r.tick;frame=r;
  }
  assert.equal(actions,observations.length);
  const result=summarize(rows,start.clockHz);
  if(round!==1)assert.equal(reader.remaining(),0);
  if(round===2){assert.equal(rows.length,start.limit+1);assert.deepEqual(metrics.at(-1),{type:'summary',count:probes,...result});}
  if(round===3){
    assert.equal(actions,15);assert.equal(probes,1206);assert.equal(tick,150690);
    assert.equal(rows.length,316);assert.equal(start.limit,600);assert.ok(!result.full);
    assert.equal(metrics.filter(r=>r.type==='summary').length,0);
  }
  return result;
}
