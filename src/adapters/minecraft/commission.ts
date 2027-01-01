import { AsyncLocalStorage } from 'node:async_hooks';
import type { CommissionPlan } from '../../persistence/player-commission.js';
import type { BlockPos } from '../../motor/types.js';
import { samePoint } from './harvest.js';
import { requireFact as check } from './inventory.js';

export type DirtOncePort = {
  matches(body:object,adapter:object):boolean;
  preview():Readonly<CommissionPlan>|undefined;
  run<T>(plan:Readonly<CommissionPlan>,requestId:string,signal:AbortSignal,current:()=>boolean,
    invoke:(block:'dirt'|'grass_block')=>Promise<T>):Promise<T>;
  revoke():void;
};
type Phase='out'|'outbound'|'stand'|'starting'|'digging'|'finishing'|'collected'|'returning'|'home';
type Ticket={plan:Readonly<CommissionPlan>;phase:Phase;current:()=>boolean;signal:AbortSignal;until:number;
  requestId:string;owner?:string;lease?:string};
const scope=new AsyncLocalStorage<Ticket>();

/** One instance per locked candidate. No authority is conveyed by the plan's JSON. */
export class Commission {
  private proposed?:Readonly<CommissionPlan>;
  private active?:Ticket;
  private used=false;
  private closed=false;
  private readonly lifetime=new AbortController();
  private expires=0;
  private wall=0;
  constructor(private readonly hooks:{
    matches(body:object,adapter:object):boolean;
    preview():Readonly<CommissionPlan>|undefined;
    ready(plan:Readonly<CommissionPlan>):boolean;
    valid():boolean;
    stop():void;
  }){}
  readonly port:DirtOncePort=Object.freeze({
    matches:(body:object,adapter:object)=>this.hooks.matches(body,adapter),
    preview:()=>{
      if(this.closed || this.used || this.proposed || !this.hooks.valid()) return;
      this.expires=performance.now()+60_000;this.wall=Date.now()+60_000;
      return this.proposed=this.hooks.preview();
    },
    run:async <T>(plan:Readonly<CommissionPlan>,requestId:string,signal:AbortSignal,current:()=>boolean,
      invoke:(block:'dirt'|'grass_block')=>Promise<T>)=>{
      check(!this.closed && !this.used && plan && plan===this.proposed && !scope.getStore(),'commission-grant');
      this.used=true;
      check(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId) && performance.now()<this.expires
        && Date.now()<this.wall && !signal.aborted && current() && this.hooks.valid() && this.hooks.ready(plan),'commission-preview');
      const ticket:Ticket={plan,phase:samePoint(plan.from,plan.stand)?'stand':'out',signal,current,requestId,until:performance.now()+20_000};
      this.active=ticket;
      const abort=()=>this.port.revoke();
      signal.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(abort,20_000);
      try {
        return await scope.run(ticket,async()=>{
          this.require();
          const value=await invoke(plan.block);
          this.require();
          return value;
        });
      } finally { clearTimeout(timer);signal.removeEventListener('abort',abort);this.port.revoke(); }
    },
    revoke:()=>{
      if(this.closed)return;
      this.closed=true;this.proposed=undefined;this.active=undefined;this.lifetime.abort();this.hooks.stop();
    },
  });
  private valid(t:Ticket){
    return !this.closed && this.active===t && !t.signal.aborted && performance.now()<t.until && this.hooks.valid()
      && t.current() && this.active===t && !t.signal.aborted;
  }
  private require(){
    const t=scope.getStore();check(t && this.valid(t),'commission-scope');return t;
  }
  budget(block?:string){
    const t=scope.getStore();return !!t && this.valid(t) && (t.phase==='out'||t.phase==='stand') && (!block || block===t.plan.block);
  }
  lookup(block:string){
    const t=this.require();
    check(t.plan.block===block && (t.phase==='out'||t.phase==='stand'),'commission-lookup');
    return t.phase==='stand'?t.plan.target:undefined;
  }
  beginMove(from:BlockPos,to:BlockPos,owner:string,lease:string){
    const t=this.require(), p=t.plan;
    const returning=t.phase==='stand'||t.phase==='collected';
    check(!samePoint(p.from,p.stand) && (returning ? t.owner===owner && t.lease===lease : t.phase==='out')
      && samePoint(from,returning?p.stand:p.from) && samePoint(to,returning?p.from:p.stand),'commission-route');
    const dug=t.phase==='collected';
    t.owner=owner;t.lease=lease;
    const phase=t.phase=returning?'returning':'outbound';
    // Physics ticks originate from an external EventEmitter. Bind only this
    // check to the captured grant; never install the grant on the emitter.
    return {plan:p,dug,guard:()=>check(this.valid(t)&&t.phase===phase,'commission-motion'),
      landed:()=>{check(this.require()===t&&t.phase===phase,'commission-land');t.phase=returning?'home':'stand'}};
  }
  beginDig(stand:BlockPos,spot:BlockPos,block:string){
    const t=this.require(),p=t.plan;
    check(t.phase==='stand' && p.block===block && samePoint(p.stand,stand) && samePoint(p.target,spot),'commission-target');
    t.phase='starting';
    const advance=(expected:Phase,next:Phase)=>{
      check(this.require()===t && t.phase===expected,'commission-phase');t.phase=next;
    };
    return {plan:p,signal:AbortSignal.any([this.lifetime.signal,t.signal]),
      start:()=>advance('starting','digging'),finish:()=>advance('digging','finishing'),
      collected:()=>advance('finishing','collected')};
  }
}
