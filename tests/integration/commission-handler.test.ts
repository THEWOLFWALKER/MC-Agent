import { createHash, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { canonicalScopeKey } from '../../src/contracts/context.js';
import type { RuntimeAssembly } from '../../src/execution/factory.js';
import { registerPlayerCommission } from '../../src/server/player-commission.js';

// Offline fault injection only. These rows can test correlation, not prove gameplay.
const mocks = vi.hoisted(() => ({ decide: vi.fn(), ledger: vi.fn(), reason: vi.fn() }));
vi.mock('../../src/providers/model-readonly.js', () => ({ proposeDirtGain: mocks.decide, commissionFailure: mocks.reason }));
vi.mock('../../src/persistence/player-commission.js', () => ({ commissionLedger: mocks.ledger }));
vi.mock('../../src/server/commission-admission.js', () => ({ commissionIsolated: () => true }));
vi.mock('../../src/adapters/minecraft/candidate.js', () => ({ minecraftReady: () => true, minecraftInventory:()=>[{item:'dirt',count:10},{item:'stone',count:80}], minecraftBinding:()=>({id:'generation'}) }));
const context = { serverProfileId:'minecraft-26.1-candidate', accountId:'Offline', worldGenerationId:'fixture', dimension:'minecraft:overworld', connectionEpoch:'conn', bodyEpoch:'body' };
const scopeKey = canonicalScopeKey({ serverProfileId:context.serverProfileId, accountId:context.accountId, worldGenerationId:'fixture', dimensionId:context.dimension });
vi.mock('../../src/motor/contracts.js',()=>({currentBodyObservation:()=>true,observationSupport:()=> 'supported'}));
const url = '/api/v1/player-commission';
const cleanup: (()=>Promise<unknown>)[]=[];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.resetAllMocks(); });
const header='x-commission-checkpoint';
function fixture(origin='http://127.0.0.1:41500') {
  const app = Fastify(); cleanup.push(() => app.close());
  const plan = { block:'grass_block', from:{x:0,y:2,z:3}, stand:{x:0,y:2,z:3}, target:{x:1,y:2,z:3}, dirtBefore:9 };
  let now = 20_000;
  let session = { expiresAt:now+1_000_000 }; const generation = new AbortController();
  const requestId = randomUUID();
  const id = 'gather:'+createHash('sha256').update(JSON.stringify([scopeKey,requestId])).digest('hex')+':0';
  const row: any = { state:'ready' };
  const ledger = { owns:vi.fn(()=>true), read:()=>({...row}), claimModel:vi.fn(() => Object.assign(row,{state:'model',requestId})),
    prepare:vi.fn(() => Object.assign(row,{state:'prepared',plan})), claimAction:vi.fn(() => Object.assign(row,{state:'spent'})),
    finish:vi.fn((_id,state) => { Object.assign(row,{state}); }) };
  mocks.ledger.mockReturnValue(ledger);
  mocks.decide.mockImplementation(async () => { expect(row.state).toBe('model'); return 'proposed'; });
  const invocation = { executionId:'exec', context:{...context}, scopeKey, contextStatus:'resolved', status:'succeeded', outcome:'confirmed', skillId:'gather_blocks' };
  const before = {context:{...context}, inventory:89,cell:'blocked',block:plan.block,drop:{item:'dirt',count:9},bindingGeneration:'generation',revision:'12',worldRevision:'4',cellRevision:'4',observedAt:300,planar:false};
  const after = {...before,context:{...context},inventory:90,cell:'free',block:'air',drop:{item:'dirt',count:10},lastCommandId:'dig',revision:'17',worldRevision:'5',cellRevision:'5',observedAt:900};
  const effect:any = {effectId:id,context:{...context},executionId:'exec',scopeKey,contextStatus:'resolved',actionOrdinal:0,revision:2,status:'confirmed',intent:{kind:'dig',block:plan.block,ordinal:0,...plan.target},
    evidence:{baseline:before,observation:after,outcome:'confirmed',observedFree:true,inventoryDelta:1,commandId:'dig',collected:1}};
  const effects=[effect];
  const response = {ok:true,name:'start_skill',callId:requestId,result:{...invocation,positionAtResult:{x:.6,y:2,z:3.5,revision:'18'},harvest:{confirmedGain:1,unresolved:0,item:'dirt'}}};
  const invoke=vi.fn(async () => {expect(row.state).toBe('spent'); return response;});
  const getEffect = vi.fn((key:string) => invoke.mock.calls.length && key===id ? effect : undefined);
  const latest={revision:'18',pose:{x:.6,y:2,z:3.5},bindingGeneration:'generation'};
  const available=vi.fn(()=>true);
  const runtime={control:{abortSignal:generation.signal},session:{state:'running'},bridge:{context},bodyAdapter:{peek:()=>latest},store:{getEffect,listEffects:()=>effects,getExecutionById:()=>invocation},
    ownerId:'owner',ownership:{held:true},inputsEnabled:false,observationAvailable:available,router:{invoke}} as unknown as RuntimeAssembly;
  const port={preview:()=>plan,revoke:vi.fn(),run:vi.fn(async (_plan,_requestId,_signal,current,run) => {
    expect(_plan).toBe(plan); expect(current()).toBe(true); return run(plan.block);
  })};
  const clock=vi.fn(()=>now);
  registerPlayerCommission(app,runtime,{port,config:{}} as any,()=>session,clock);
  const post=async (op:string,args:object={}) => app.inject({method:'POST',url:`${url}/${op}`,headers:{host:'127.0.0.1:41500',origin},payload:{requestId,context,...args}});
  const propose=()=>post('propose',{question:'  再收一块泥土  ',allowDisclosure:true});
  const approve=(previewId:string)=>post('approve',{previewId,allowAction:true});
  const read=async()=> (await app.inject({method:'GET',url})).json();
  return {runtime,clock,available,latest,pair:()=>session={...session},rotate:()=>Reflect.set(runtime.control,'abortSignal',new AbortController().signal),advance:(ms:number)=>now+=ms,requestId,propose,approve,post,read,row,ledger,port,generation,invoke,getEffect,effect,effects,invocation,response};
}

it.each(['pair','rotate'] as const)('does not label lost %s authority as inspection of nearby blocks',async change=>{
  const f=fixture();const preview=vi.spyOn(f.port,'preview');
  mocks.decide.mockImplementation(async()=>{f[change]();return 'proposed'});await f.propose();
  expect((await f.read()).checkpoint).toBe('revoked');expect(preview).not.toHaveBeenCalled();
});

it.each(['preflight','transport-unconfirmed','response-invalid','revoked'])('shows only a bounded %s checkpoint for this failed proposal on GET',async checkpoint=>{
  const f=fixture();mocks.reason.mockReturnValue(checkpoint);mocks.decide.mockRejectedValue(Error('PRIVATE'));
  const response=await f.propose();expect(response.statusCode).toBe(503);
  expect(response.headers[header]).toBe(checkpoint);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.json()).toStrictEqual({state:'unknown',code:'commission-unavailable'});
  expect(response.body).not.toMatch(/PRIVATE|checkpoint/);
  expect(await f.read()).toEqual({state:'unknown',requestId:f.requestId,checkpoint});
  expect(f.row).not.toHaveProperty('checkpoint');expect((await f.propose()).headers[header]).toBeUndefined();expect(mocks.decide).toHaveBeenCalledTimes(1);
  f.row.requestId=randomUUID();expect(await f.read()).not.toHaveProperty('checkpoint');
});
it('omits untrusted reasons and never relies on classification for revocation',async()=>{
  for(const value of ['PRIVATE',()=>{throw Error('PRIVATE');}]){
    const f=fixture();mocks.decide.mockRejectedValue(Error('PRIVATE'));
    if(typeof value==='string')mocks.reason.mockReturnValue(value);else mocks.reason.mockImplementation(value);
    expect((await f.propose()).headers[header]).toBeUndefined();expect(f.port.revoke).toHaveBeenCalledOnce();expect(await f.read()).toEqual({state:'unknown',requestId:f.requestId});
  }
});
it('separates local inspection from an approval whose result is unknown',async()=>{
  const a=fixture();a.port.preview=()=>{throw Error('PRIVATE')};expect((await a.propose()).headers[header]).toBe('inspection');
  expect(await a.read()).toEqual({state:'unknown',requestId:a.requestId,checkpoint:'inspection'});
  const b=fixture();const {previewId}= (await b.propose()).json();b.port.run.mockRejectedValueOnce(Error('PRIVATE'));
  expect((await b.approve(previewId)).headers[header]).toBeUndefined();expect(await b.read()).toEqual({state:'unknown',requestId:b.requestId,plan:b.row.plan,checkpoint:'action-unconfirmed'});
  expect(b.invoke).not.toHaveBeenCalled();await b.approve(previewId);expect(b.port.run).toHaveBeenCalledOnce();
});
it('keeps a pre-admission 503 generic without claiming or touching a proposal',async()=>{
  const f=fixture();f.available.mockReturnValue(false);
  const response=await f.propose();expect(response.statusCode).toBe(503);
  expect(response.headers[header]).toBeUndefined();expect(f.row).toEqual({state:'ready'});
  expect(response.json()).toStrictEqual({state:'unknown',code:'commission-unavailable'});
  for(const fn of [f.ledger.claimModel,mocks.decide,f.port.revoke,f.ledger.finish])expect(fn).not.toHaveBeenCalled();
});
it('does not publish inspection when the observation disappears after admission',async()=>{
  const f=fixture();f.available.mockReturnValueOnce(true).mockReturnValue(false);
  const response=await f.propose();expect(response.statusCode).toBe(503);
  expect(response.headers[header]).toBeUndefined();expect(f.row.state).toBe('unknown');
  expect((await f.read()).checkpoint).toBe('inspection');
});
it.each(['origin','pair','rotate','expired','ownership','context','stopped','finish','revoke','read','wrong-id','orphan','plan','late-rotate','late-expiry','late-owner','late-pair','late-offline','late-session','late-adapter','offline'] as const)('omits proposal header on %s even with a trusted reason',async why=>{
  const f=fixture(why==='origin'?'http://other.invalid':undefined);
  const read=f.ledger.read;
  vi.spyOn(f.ledger,'read').mockImplementation(()=>{
    const row=read(); if(row.state==='ready')return row;
    if(why==='read')throw Error('PRIVATE');
    if(why==='wrong-id')row.requestId=randomUUID();
    if(why==='orphan')row.state='model';
    if(why==='plan')row.plan={};
    if(why==='late-rotate')f.rotate();
    if(why==='late-expiry')f.advance(32000);
    if(why==='late-owner')f.ledger.owns.mockReturnValue(false);
    if(why==='late-pair')f.pair();
    if(why==='late-offline')f.available.mockReturnValue(false);
    if(why==='late-session')Reflect.set(f.runtime,'session',{...f.runtime.session});
    if(why==='late-adapter')Reflect.set(f.runtime,'bodyAdapter',{...f.runtime.bodyAdapter});
    return row;
  });
  if(why==='finish')f.ledger.finish.mockImplementation(()=>{throw Error('PRIVATE')});
  if(why==='revoke')f.port.revoke.mockImplementation(()=>{throw Error('PRIVATE')});
  mocks.reason.mockReturnValue('transport-unconfirmed');
  mocks.decide.mockImplementation(async()=>{
    if(why==='pair'||why==='rotate')f[why]();
    if(why==='expired')f.advance(32000);
    if(why==='ownership')f.ledger.owns.mockReturnValue(false);
    if(why==='context')Reflect.set(f.runtime.bridge,'context',{...context,bodyEpoch:'other'});
    if(why==='stopped')Reflect.set(f.runtime.control,'stoppingValue',true);
    if(why==='offline')f.available.mockReturnValue(false);
    throw Error('PRIVATE');
  });
  const r=await f.propose();expect(r.headers[header]).toBeUndefined();expect(r.body).not.toContain('PRIVATE');
  expect(r.statusCode).toBe(why==='revoke'?400:503);
  if(why==='offline')expect(f.ledger.read).toHaveBeenCalledOnce();
  expect(f.port.revoke).toHaveBeenCalledOnce();expect(f.ledger.finish).toHaveBeenCalledOnce();
});
it.each(['false','throw','last-owns','last-now'])('does not restore an interrupted guard or miss a final change at %s',async why=>{
  const f=fixture();mocks.reason.mockReturnValue('revoked');
  mocks.decide.mockImplementation(async(_config,_question,current)=>{
    if(why==='false'||why==='throw') {
      f.ledger.owns.mockImplementationOnce(()=>{if(why==='throw')throw Error('PRIVATE');return false});
      try{current();}catch{/* simulate an adapter handling the failure */}
    }else{
      const read=f.ledger.read;
      vi.spyOn(f.ledger,'read').mockImplementation(()=>{
        if(why==='last-owns')f.ledger.owns.mockImplementationOnce(()=>{f.rotate();return true;});
        else f.clock.mockImplementationOnce(()=>{f.rotate();return 20000;});
        return read();
      });
    }
    throw Error('PRIVATE');
  });
  const response=await f.propose();expect(response.statusCode).toBe(503);
  expect(response.headers[header]).toBeUndefined();expect(f.row.state).toBe('unknown');
});
it('only classifies after revocation and verifies the committed unknown on the original request',async()=>{
  const f=fixture(); const read=vi.spyOn(f.ledger,'read');
  mocks.decide.mockRejectedValue(new Error('PRIVATE'));mocks.reason.mockReturnValue('response-invalid');
  const response=await f.propose();expect(response.headers[header]).toBe('response-invalid');
  expect(f.port.revoke.mock.invocationCallOrder[0]).toBeLessThan(f.ledger.finish.mock.invocationCallOrder[0]);
  expect(f.ledger.finish.mock.invocationCallOrder[0]).toBeLessThan(mocks.reason.mock.invocationCallOrder[0]);
  expect(read).toHaveBeenCalledTimes(2);expect(read.mock.invocationCallOrder[1]).toBeGreaterThan(f.ledger.finish.mock.invocationCallOrder[0]);
});
it('does not reuse the same-id hint for a late error after cancellation',async()=>{
  const f=fixture();mocks.reason.mockReturnValue('transport-unconfirmed');
  mocks.decide.mockImplementation(async()=>{expect((await f.post('cancel')).headers[header]).toBeUndefined();throw Error('PRIVATE')});
  const response=await f.propose();expect(response.headers[header]).toBeUndefined();expect((await f.read()).checkpoint).toBe('revoked');
  expect(mocks.reason).not.toHaveBeenCalled();expect(f.port.revoke).toHaveBeenCalledOnce();
});
it('retains revocation over late provider errors and suppresses orphan hints',async()=>{
  const f=fixture();mocks.reason.mockReturnValue('response-invalid');
  mocks.decide.mockImplementation(async()=>{f.generation.abort();throw Error('PRIVATE')});expect((await f.propose()).headers[header]).toBeUndefined();
  expect((await f.read()).checkpoint).toBe('revoked');f.row.state='model';expect(await f.read()).not.toHaveProperty('checkpoint');
});
it('spends each authority before the next capability and only reports this exact durable gain',async()=>{
  const f=fixture();const preview=(await f.propose()).json();expect(preview.state).toBe('preview');
  expect(mocks.decide.mock.calls[0][1]).toBe('  再收一块泥土  ');
  expect(await f.read()).not.toHaveProperty('previewId');expect(f.invoke).not.toHaveBeenCalled();
  expect((await f.approve(preview.previewId)).json().state).toBe('observed');
  expect((await f.read()).state).toBe('observed');await f.approve(preview.previewId);
  expect(f.invoke).toHaveBeenCalledTimes(1);expect(f.invoke).toHaveBeenCalledWith({id:f.requestId,name:'start_skill',arguments:JSON.stringify({skill:'gather_blocks',block:'grass_block',count:1})},expect.objectContaining({owner:'owner'}));
});
for(const reason of Object.keys({
  target:{}, command:{}, scope:{}, epoch:{}, extra:{}, execution:{}, material:{}, unrelated:{}, pose:{}, stale:{}, total:{}, delta:{}, ordinal:{}, receipt:{}, oldPose:{}, wrongBinding:{}, wrongFoot:{}, missingPoseRevision:{}
})) it(`withholds observation on ${reason} mismatch`,async()=>{
  const f=fixture();const {previewId}=(await f.propose()).json();const {effect}=f;
  switch(reason){
    case 'target': effect.intent.x=9;break;
    case 'command': effect.evidence.observation.lastCommandId='another';break;
    case 'scope': effect.scopeKey='elsewhere';break;
    case 'epoch': effect.context.connectionEpoch='old';break;
    case 'extra': f.effects.push({...effect});break;
    case 'execution': f.invocation.executionId='alien';break;
    case 'material': effect.evidence.observation.drop.item='stone';break;
    case 'unrelated': effect.effectId='other';break;
    case 'pose': f.response.result.positionAtResult.x=1;break;
    case 'stale': effect.evidence.observation.revision='12';break;
    case 'total': effect.evidence.observation.inventory=91;break;
    case 'delta': effect.evidence.baseline.drop.count=10;break;
    case 'ordinal': effect.actionOrdinal=1;break;
    case 'wrongBinding': f.latest.bindingGeneration='unrelated';break;
    case 'oldPose': f.response.result.positionAtResult.revision='14';break;
    case 'wrongFoot': f.latest.pose.y=3;break;
    case 'missingPoseRevision': Reflect.deleteProperty(f.response.result.positionAtResult,'revision');break;
    case 'receipt': f.response.callId=randomUUID();break;
  }
  await f.approve(previewId);expect(f.invoke).toHaveBeenCalledTimes(1);expect((await f.read()).state).toBe('unknown');
});
it.each(['cancel','expiry','pause'] as const)('invalidates captured preview on %s',async why=>{
  const f=fixture();const {previewId}=(await f.propose()).json();
  if(why==='cancel')await f.post('cancel');else if(why==='expiry')f.advance(60001);else f.generation.abort();
  await f.approve(previewId);expect(f.invoke).not.toHaveBeenCalled();expect((await f.read()).state).toBe('unknown');
});
it('handles cancellation that overtakes the first HTTP request',async()=>{
  const f=fixture();await f.post('cancel');await f.propose();expect(mocks.decide).not.toHaveBeenCalled();
});
it('does not accept a late completion after a cancellation during the skill',async()=>{
  const f=fixture();const {previewId}=(await f.propose()).json();
  const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {resolve,promise};};
  const entered=deferred();const release=deferred();
  f.invoke.mockImplementationOnce(async()=>{entered.resolve();await release.promise;return f.response;});
  const action=f.approve(previewId);await entered.promise;await f.post('cancel');release.resolve();await action;
  expect((await f.read()).state).toBe('unknown');expect(f.port.revoke).toHaveBeenCalled();
});
it('does not allow unbound early cancel to poison another browser pairing',async()=>{
  const f=fixture();await f.post('cancel');f.pair();expect((await f.propose()).json().state).toBe('preview');
});
it('does not extend a preview that expired while checking ready',async()=>{
  const f=fixture();const {previewId}=(await f.propose()).json();
  f.available.mockImplementationOnce(()=>{f.advance(61000);return true;});
  await f.approve(previewId);expect(f.invoke).not.toHaveBeenCalled();
});
it('invalidates synchronous action authority on loss of the original DB ownership',async()=>{
  const f=fixture();const {previewId}=(await f.propose()).json();let validAtDispatch:boolean|undefined;
  f.port.run.mockImplementationOnce(async (_plan,_requestId,_signal,current)=>{
    f.ledger.owns.mockReturnValue(false);validAtDispatch=current();throw Error();
  });
  await f.approve(previewId);expect(validAtDispatch).toBe(false);
});
it('rejects request IDs the paired browser cannot recover',async()=>{
  const f=fixture();const id='00000000-0000-0000-0000-000000000000';
  const result=await f.post('propose',{requestId:id,question:'one more',allowDisclosure:true});
  expect(result.statusCode).toBe(400);expect(mocks.decide).not.toHaveBeenCalled();
});
