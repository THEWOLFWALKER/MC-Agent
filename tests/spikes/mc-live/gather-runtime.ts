import { randomUUID } from 'node:crypto';
import { writeFileSync, lstatSync } from 'node:fs';
import { SessionRuntime } from '../../../src/execution/session.js';
import type { BodyContext } from '../../../src/contracts/index.js';
import type { MotionPlan } from '../../../src/motor/contracts.js';
import { SystemClock } from '../../../src/contracts/index.js';
import { bodyContextKey } from '../../../src/contracts/context.js';
import { SQLiteStore } from '../../../src/persistence/store.js';
import { ExecutionAdmission } from '../../../src/execution/admission.js';
import { Executor, InputArbiter, leaseContextEpoch } from '../../../src/execution/runtime.js';
import { SkillLifecycle } from '../../../src/skills/lifecycle.js';
import { ToolRouter } from '../../../src/agent/router.js';
import { attachBodyAdapter, type BodyAdapter, type DigOptions, type WorldObservation } from '../../../src/motor/contracts.js';
import { runGatherExperiment, witnessedStand } from '../../../src/motor/experimental-gather.js';
import type { ClientBridgeCapabilities } from '../../../src/bridge/capabilities.js';

const denied = (): never => { throw new Error('no-other-action'); };
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }

type Options = Omit<Parameters<typeof runGatherExperiment>[0], 'body'> & {
  log(value: object): void;
  // Methods are private closures over the sole client connection. No network
  // address, user-supplied action, key, plugin or model is accepted here.
  audit(after: boolean): void;
  release(): void;
  database?: string;
  move?(plan: MotionPlan, dispatch:()=>void, valid:()=>void): Promise<void>;
  execute(signal: AbortSignal, recheck: () => void): Promise<void>;
};

function closedBridge(context:BodyContext):ClientBridgeCapabilities {
  return {context,size:0,get position():never{return denied();}, get inventory():never{return denied();},
    snapshot:denied,cell:denied,walk:denied,place:denied,setUi:denied};
}

// A second process, without a client or an observation producer. Recover a
// real on-disk barrier cut or a terminal ledger and exercise actual dedupe.
export async function reopen(path:string, context:BodyContext, request:{proposalId:string;skill:string;block:string;count:number}) {
  check(lstatSync(path).isFile() && lstatSync(path).size>0,'missing-ledger');
  const store=new SQLiteStore(path);
  try {
    const previous=store.getExecutionByProposal(request.proposalId);
    const effects=store.listEffects(), row=effects[0];
    check(previous && effects.length===1 && store.listExecutions().length===1 && previous.executionId===row.executionId
      && previous.skillId==='gather_blocks' && previous.goalId==='agent' && request.skill===previous.skillId
      && request.count===1 && row.intent.kind==='dig' && row.intent.block===request.block
      && previous.proposalHash===JSON.stringify({args:{block:request.block,count:1,proposalId:request.proposalId,skill:request.skill},skillId:request.skill})
      && bodyContextKey(previous.context as BodyContext)===bodyContextKey(context) && bodyContextKey(row.context)===bodyContextKey(context)
      && store.getActionableExecution(previous.executionId,context),'ledger-mismatch');
    const next={...context,connectionEpoch:randomUUID(),bodyEpoch:randomUUID()};
    const bridge=closedBridge(next);
    const recovered=new SessionRuntime(bridge,store).start();
    const state=store.getEffect(row.effectId);
    const clock=new SystemClock();
    let dispatches=0;
    const replay=(binding:BodyContext,args= request)=>new Executor(closedBridge(binding),store,
      new InputArbiter(()=>clock.now(),()=>leaseContextEpoch(binding)),{clock,inputsEnabled:()=>false})
      .start(previous.goalId,request.skill,args,()=>{dispatches++;return denied();});
    const same=await replay(next);
    const refused=async (attempt:Promise<unknown>,code:string)=>{
      try{ await attempt;return false; }catch(e){return e instanceof Error && e.message===code;}
    };
    const scopeConflict=await refused(replay({...next,accountId:'other'}),'proposal-id-scope-conflict');
    const contentConflict=await refused(replay(next,{...request,count:2}),'proposal-id-conflict');
    const terminal=row.status==='confirmed';
    check(recovered.recovered && (terminal || row.status==='may-have-dispatched')
      && recovered.reconciled.length===(terminal?0:1)
      && (terminal || recovered.suspendedExecutions?.includes(previous.executionId))
      && same.status===(terminal?'succeeded':'suspended') && same.outcome===(terminal?'confirmed':'ambiguous')
      && state.status===(terminal?'confirmed':'ambiguous'),'unexpected-recovery');
    check(scopeConflict && contentConflict && !dispatches && same.executionId===previous.executionId
      && store.listExecutions().length===1 && store.listEffects().length===1
      && store.getEffect(row.effectId).revision===state.revision,'dedupe-failed');
    return {stage:'reopen',recovered,executionId:same.executionId,proposalId:same.proposalId,status:same.status,outcome:same.outcome,
      effectId:row.effectId,before:row.status,effectStatus:state.status,revision:state.revision,dispatches,scopeConflict,contentConflict};
  } finally {store.close();}
}

export async function gather(input: Options) {
  const { target, block, signal, log, audit, release, execute, wireComplete } = input;
  const context = Object.freeze({ connectionEpoch:randomUUID(), bodyEpoch:randomUUID(), accountId:'FecProbe26',
    serverProfileId:'vanilla-26.1-lab', worldGenerationId:'lab-vanilla-261', dimension:'minecraft:overworld' });
  const clock = new SystemClock();
  const [x,y,z] = target;
  let frame: WorldObservation | undefined;
  let authority: Parameters<Parameters<typeof runGatherExperiment>[1]>[0];
  let command: string | undefined;
  const {database,route,move}=input;
  if(route){
    check(database && move,'missing-walk-ledger');
    writeFileSync(database,'',{flag:'wx',mode:0o600});
  }
  const store = new SQLiteStore(route ? database! : ':memory:');
  let ownerToken:string|undefined, lease:string|undefined;
  let walked=false;
  const body: BodyAdapter = {
    context, clock, source:'observed-server',
    capabilities:{ threeDimensional:true, walk:!!route, turn:true, stop:true, jump:'none', jumpMaxRise:0, stepUp:false, controlledDrop:false },
    reportsMotionDispatch:true,
    async submit(plan,onDispatch){
      const receipt={accepted:true,commandId:plan.commandId,observedRevision:plan.observationRef};
      check(route && move && (!ownerToken || ownerToken===plan.ownerToken && lease===plan.leaseId),'wrong-motion-owner');
      if(plan.intent.kind==='stop'){
        release();
        // MotionController compares the last controller read with peek()
        // AFTER release. A cached pre-stop sample cannot prove final rest.
        if(walked && !command && !signal.aborted){
          frame=await authority.sample();
          audit(false);
          log({stage:'stop-witness',commandId:plan.commandId,revision:frame.revision});
        }
        return receipt;
      }
      check(onDispatch && !command && !walked,'unexpected-motion');
      const valid=()=>{
        signal.throwIfAborted();audit(false);
        check(frame && witnessedStand(body) && frame.revision===plan.observationRef && frame.worldRevision===plan.worldRevision
          && bodyContextKey(context)===bodyContextKey(plan.context) && clock.now()<plan.deadline,'motion-expired');
      };
      valid();
      ownerToken=plan.ownerToken; lease=plan.leaseId;
      await move(plan,()=>{
        valid();onDispatch();
        if(plan.intent.kind==='walk'){authority.walk();walked=true;}
        log({stage:'motion',intent:plan.intent,commandId:plan.commandId,revision:plan.observationRef});
      },valid);
      return receipt;
    },
    async release(owner){if(!ownerToken || ownerToken===owner)release();},
    peek() { check(frame,'no-frame'); return frame; },
    async observe(options) {
      options?.signal?.throwIfAborted(); signal.throwIfAborted();
      if (!command) frame = await authority.sample();
      options?.signal?.throwIfAborted();
      check(frame && witnessedStand(body) && (!command || frame.lastCommandId === command && wireComplete()),'unwitnessed-frame');
      audit(!!command);
      return frame;
    },
    async findBlock(request) {
      audit(false);
      return request === block && !command && witnessedStand(body) ? {x,y,z} : undefined;
    },
    async digBlock(pos, material, options?: DigOptions) {
      check(options?.beforeDispatch && options.signal && options.commandId && options.deadline && !command
        && pos.x===x && pos.y===y && pos.z===z && material===block,'unexpected-request');
      const stop = AbortSignal.any([signal,options.signal]);
      const valid = () => { stop.throwIfAborted(); check(clock.now()<options.deadline!, 'dig-deadline'); };
      valid(); audit(false);check(!route || walked,'walk-required');
      if(route){
        const p=frame?.pose,v=frame?.velocity;
        check(p && v && Math.hypot(p.x-route.stand[0]-.5,p.z-route.stand[2]-.5)<=.2 && Math.hypot(v.x,v.z)<.02,'not-settled');
      }
      options.beforeDispatch(); // before the first mining input
      const rows=store.listEffects();
      const row=rows[0];
      check(rows.length===1 && row.status==='may-have-dispatched' && row.evidence?.commandId===options.commandId
        && row.intent.kind==='dig' && row.intent.x===x && row.intent.y===y && row.intent.z===z && row.intent.block===block
        && bodyContextKey(row.context)===bodyContextKey(context),'missing-dispatch-barrier');
      command=options.commandId;
      log({stage:'barrier',row});
      if(route)writeFileSync(database!+'.barrier',store.db.serialize(),{flag:'wx',mode:0o600,flush:true});
      authority.dispatch(command);
      stop.addEventListener('abort',release,{once:true});
      try {
        valid(); audit(false);
        await execute(stop, () => {
          valid(); audit(false);
          check(witnessedStand(body), 'baseline-expired-before-dig');
        });
        valid(); audit(true); check(wireComplete(),'missing-inbound-evidence');
        frame=await authority.sample();
        valid(); audit(true); check(wireComplete() && witnessedStand(body),'unverified-pickup');
        return {accepted:true,collected:1,items:[block],commandId:command};
      } finally { stop.removeEventListener('abort',release); release(); }
    },
  };
  // No planar facade can manufacture observations or substitute for a failed 3D call.
  const bridge=closedBridge(context);
  attachBodyAdapter(bridge,body);
  try {
    return await runGatherExperiment({...input,body},async scope=>{
      authority=scope;
      const active=()=>!signal.aborted && witnessedStand(body);
      const owner=randomUUID();
      const admission=new ExecutionAdmission(store,bridge,owner,active,active);
      const arbiter=new InputArbiter(()=>clock.now(),()=>leaseContextEpoch(context));
      const executor=new Executor(bridge,store,arbiter,{clock,inputsEnabled:active,leaseTtl:15_000,watchdogTtl:15_000});
      const lifecycle=new SkillLifecycle(undefined,{now:()=>clock.now()});
      const router=new ToolRouter(bridge,store,undefined,executor,undefined,()=>clock.now(),admission,{lifecycle,observationAvailable:active});
      frame=await scope.sample();
      const request={skill:'gather_blocks',block,count:1,...(route?{proposalId:randomUUID()}:{})};
      log({stage:'request',request,context,entity:input.entity,target});
      const output=await router.invoke({id:randomUUID(),name:'start_skill',arguments:JSON.stringify(request)},{owner,signal});
      const effects=store.listEffects(), executions=lifecycle.list();
      const row=effects[0];
      const execution=row && store.getExecutionById(row.executionId);
      log({stage:'settlement',output,executions,execution,effects});
      check(output.ok && executions.length===1 && executions[0].state==='succeeded' && execution?.outcome==='confirmed'
        && execution.skillId==='gather_blocks' && execution.status==='succeeded' && effects.length===1 && row.status==='confirmed'
        && row.intent.kind==='dig' && row.intent.x===x && row.intent.y===y && row.intent.z===z && row.intent.block===block
        && command && row.evidence?.commandId===command && bodyContextKey(row.context)===bodyContextKey(context)
        && wireComplete() && frame.lastCommandId===command && active(),'not-confirmed');
    });
  } finally { release(); store.close(); }
}
