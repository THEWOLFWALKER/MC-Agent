import { randomUUID } from 'node:crypto';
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
  execute(signal: AbortSignal, recheck: () => void): Promise<void>;
};

export async function gather(input: Options) {
  const { target, block, signal, log, audit, release, execute, wireComplete } = input;
  const context = Object.freeze({ connectionEpoch:randomUUID(), bodyEpoch:randomUUID(), accountId:'FecProbe26',
    serverProfileId:'vanilla-26.1-lab', worldGenerationId:'lab-vanilla-261', dimension:'minecraft:overworld' });
  const clock = new SystemClock();
  const [x,y,z] = target;
  let frame: WorldObservation | undefined;
  let authority: Parameters<Parameters<typeof runGatherExperiment>[1]>[0];
  let command: string | undefined;
  const store = new SQLiteStore(':memory:');
  const body: BodyAdapter = {
    context, clock, source:'observed-server',
    capabilities:{ threeDimensional:true, walk:false, turn:true, stop:true, jump:'none', jumpMaxRise:0, stepUp:false, controlledDrop:false },
    submit:async()=>denied(), release:async()=>release(),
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
      valid(); audit(false);
      options.beforeDispatch(); // the real gateway must persist the barrier before the first input
      const rows=store.listEffects();
      const row=rows[0];
      check(rows.length===1 && row.status==='may-have-dispatched' && row.evidence?.commandId===options.commandId
        && row.intent.kind==='dig' && row.intent.x===x && row.intent.y===y && row.intent.z===z && row.intent.block===block
        && bodyContextKey(row.context)===bodyContextKey(context),'missing-dispatch-barrier');
      command=options.commandId;
      log({stage:'barrier',row});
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
  const bridge: ClientBridgeCapabilities = {context,size:0,get position():never{return denied();}, get inventory():never{return denied();},
    snapshot:denied,cell:denied,walk:denied,place:denied,setUi:denied};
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
      const request={skill:'gather_blocks',block,count:1};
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
