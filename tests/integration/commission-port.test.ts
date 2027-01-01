import { expect, it, vi } from 'vitest';
import { open, stack, V } from './commission-port-fixture.js';
import * as candidate from '../../src/adapters/minecraft/candidate.js';

it('commission mode is detectable independently of the port and spend state',async()=>{
  const f=await open();f.port.revoke();
  expect(candidate.isCommissionBody(f.a)).toBe(true);expect(candidate.isCommissionBody(f.body)).toBe(true);
  expect(candidate.isCommissionBody({...f.a})).toBe(false);
  const ordinary=await open({mode:false});
  expect(candidate.isCommissionBody(ordinary.a)).toBe(false);expect(candidate.isCommissionBody(ordinary.body)).toBe(false);
});

it('requires genuine bound capability and exact frozen preview; unrelated chain and copied plans cannot dispatch',async()=>{
  const f=await open(),p=f.port.preview()!;
  expect(candidate.isCommissionPort(f.port,f.body,f.a)).toBe(true);
  expect(candidate.isCommissionPort({...f.port},f.body,f.a)).toBe(false);
  expect(candidate.isCommissionPort(f.port,f.a,f.body)).toBe(false);
  expect(Object.isFrozen(p.target)).toBe(true);expect(p).toEqual({block:'grass_block',from:{x:0,y:5,z:0},stand:{x:0,y:5,z:0},target:{x:1,y:5,z:0},dirtBefore:9});
  expect(candidate.minecraftBudget(f.body)).toBe(0);
  await expect(f.dig()).rejects.toThrow();await expect(f.run(f.dig,{...p})).rejects.toThrow();expect(f.wire).not.toHaveBeenCalled();
});
it('accepts one exact dispatch and finish despite exhausted budget; no later descendant or repeat',async()=>{
  const f=await open(), p=f.port.preview()!;
  let release!:()=>void;const gate=new Promise<void>(r=>{release=r});let late!:Promise<unknown>;
  await f.run(async()=>{late=gate.then(()=>f.dig());expect(candidate.minecraftBudget(f.body,'grass_block')).toBe(1);await f.dig()},p);
  release();await expect(late).rejects.toThrow();await expect(f.run(f.dig,p)).rejects.toThrow();
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0,2]);
});
it.each([{selected:-1},{selected:9},{damage:130},{step:true,approach:false}])('no plan without tool, life or path %#',async args=>{
  const f=await open(args);expect(f.port.preview()).toBeUndefined();expect(f.wire).not.toHaveBeenCalled();
});
it.each(['selection','unrelated wear','surface','same material replacement','overhead','new entity','expiry','revoke'])('invalidates changed preview: %s',async reason=>{
  const f=await open(),p=f.port.preview()!;const invoke=vi.fn(f.dig);
  if(reason==='selection'){f.packet('held_item_slot',{slot:0});f.packet('held_item_slot',{slot:3})}
  if(reason==='unrelated wear')f.packet('set_slot',{windowId:0,stateId:2,slot:36,item:stack(914,1,4)});
  if(reason==='surface')f.blocks.set('0,4,0','stone');
  if(reason==='same material replacement'){f.blocks.set('1,5,0','air');f.blocks.set('-1,5,0','grass_block')}
  if(reason==='overhead')f.blocks.set('0,7,0','stone');
  if(reason==='new entity')Object.assign(f.bot.entities,{other:{id:10,position:{distanceTo:()=>1}}});
  if(reason==='expiry')vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);
  if(reason==='revoke')f.port.revoke();
  await expect(f.run(invoke,p)).rejects.toThrow(); expect(invoke).not.toHaveBeenCalled();expect(f.wire).not.toHaveBeenCalled();
});
it('wrong coordinate and player footing fail closed',async()=>{
  const f=await open();await expect(f.run(()=>f.dig({x:0,y:4,z:0}))).rejects.toThrow();expect(f.wire).not.toHaveBeenCalled();
});
it('rejects excessive wear even when dirt and total advanced',async()=>{
  const f=await open({wear:2});await expect(f.run(f.dig)).rejects.toThrow();
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0,2]);
});
it.each([null,0])('rejects missing or unchanged pickaxe damage even with +1 dirt (%s)',async wear=>{
  const f=await open({wear});await expect(f.run(f.dig)).rejects.toThrow();
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0,2]);
});
it.each([{selected:1},{heldDirt:true}])('accepts bare hand or plain dirt with no tool mutation %#',async args=>{
  const f=await open({...args,wear:null});await expect(f.run(f.dig)).resolves.toMatchObject({accepted:true});
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0,2]);
});
it.each(['revoke','cancel'])('immediately stops a long in-flight dig after first packet on %s',async reason=>{
  const f=await open({digMs:3000});const action=f.run(f.dig);
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0]);
  if(reason==='revoke')f.port.revoke();else f.controller.abort();
  await expect(action).rejects.toThrow();expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0]);
},1200);
it.each(['start','finish'])('revocation during final ray check prevents %s packet',async phase=>{
  const f=await open();const original=f.bot.world.raycast;
  const expire=()=>{f.bot.world.raycast=(eye,delta)=>{f.port.revoke();return original(eye,delta)}};
  await expect(f.run(()=>f.a.digBlock!(f.target,'grass_block',{commandId:'dig1',beforeDispatch:phase==='start'?expire:()=>{},beforeFinish:phase==='finish'?expire:()=>{}}))).rejects.toThrow();
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual(phase==='start'?[]:[0]);
});
it('never uses an unrelated tool to pay wear',async()=>{
  const f=await open({selected:0});await expect(f.run(f.dig)).rejects.toThrow();
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0,2]);
});
it('a different async caller cannot borrow an active ticket even for the same target',async()=>{
  const f=await open(), p=f.port.preview()!;
  let resume!:()=>void;
  const wait=new Promise<void>(r=>{resume=r});
  const pending=f.run(async()=>{await wait;await f.dig()},p);
  await expect(f.dig()).rejects.toThrow();await expect(f.run(f.dig,p)).rejects.toThrow();
  expect(f.wire).not.toHaveBeenCalled();resume();await pending;
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0,2]);
});
it('a moved candidate cannot silently replace the target with a nearer block',async()=>{
  const f=await open({step:true});
  const timer=setInterval(()=>{if(f.bot.listenerCount('physicsTick')){
    f.bot.entity.position=new V(1.5,5,.5);f.packet('time',{});f.bot.emit('physicsTick');
  }},10);
  try{await f.run(async()=>{
    await f.move(1);f.blocks.set('2,5,0','air');f.blocks.set('1,5,1','grass_block');
    expect(await f.a.findBlock!('grass_block')).toBeUndefined();
    await expect(f.dig({x:1,y:5,z:1})).rejects.toThrow();await expect(f.move(0,'other')).rejects.toThrow();
  })}finally{clearInterval(timer)}
  expect(f.wire).not.toHaveBeenCalled();expect(f.bot.lookAt).toHaveBeenCalledOnce();
});
it('prevents an unrelated hotbar change and transient damage across the dispatch boundary',async()=>{
  const f=await open();await expect(f.run(()=>f.a.digBlock!(f.target,'grass_block',{
    commandId:'c',beforeDispatch:()=>f.packet('set_slot',{windowId:0,stateId:2,slot:39,item:stack(924,1,80)}),beforeFinish:()=>{},
  }))).rejects.toThrow();expect(f.wire).not.toHaveBeenCalled();
});
it('no later walk after abort on an external physics tick; keys released immediately',async()=>{
  const f=await open({step:true});let released=false;
  const timer=setInterval(()=>{if(f.bot.listenerCount('physicsTick')){
    f.controller.abort();released=f.bot.clearControlStates.mock.calls.length>0;f.bot.emit('physicsTick');
  }},5);
  try{await expect(f.run(()=>f.move(1))).rejects.toThrow()}finally{clearInterval(timer)}
  expect(released).toBe(true);expect(f.bot.setControlState.mock.calls).toEqual([['forward',true]]);expect(f.wire).not.toHaveBeenCalled();
});
it('no target on unknown inventory components',async()=>{
  const f=await open();f.packet('set_slot',{windowId:0,stateId:2,slot:36,item:{...stack(914,1,3),components:[{type:'damage',data:3,extra:1}]}});
  expect(f.port.preview()).toBeUndefined();
});
it('an outbound approach cannot start once the observed target changes during the dispatch callback',async()=>{
  const f=await open({step:true});await expect(f.run(async()=>{
    const frame=await f.a.observe(),now=Date.now();
    return f.a.submit({commandId:'move',ownerToken:'owner',leaseId:'lease',issuedAt:now,deadline:now+3000,maxAge:3000,context:f.a.context,
      observationRef:frame.revision,worldRevision:frame.worldRevision,intent:{kind:'walk',toward:{x:1,y:5,z:0},direction:{x:1,y:0,z:0}}},
    ()=>{f.blocks.set('2,5,0','air')});
  })).rejects.toThrow();expect(f.bot.lookAt).not.toHaveBeenCalled();
});
it('no preflight if target is not diggable from a one-step plan',async()=>{
  const f=await open({step:true});const raw=f.bot.blockAt;
  f.bot.blockAt=(p:V)=>({...raw(p),diggable:false});
  expect(f.port.preview()).toBeUndefined();
});
it('cancellation inside the final barrier prevents finish',async()=>{
  const f=await open();await expect(f.run(()=>f.dig(f.target,()=>f.controller.abort()))).rejects.toThrow();
  expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0]);
});
it('walk ticket denies outside calls; abort during look releases synchronously, no keys afterwards',async()=>{
  const f=await open({step:true});await expect(f.move(1)).rejects.toThrow();
  f.bot.lookAt.mockImplementation(async()=>{f.controller.abort();expect(f.bot.clearControlStates).toHaveBeenCalled()});
  await expect(f.run(()=>f.move(1))).rejects.toThrow();expect(f.bot.lookAt).toHaveBeenCalledOnce();expect(f.bot.setControlState).not.toHaveBeenCalled();
});
it.each(['pushed','drift','airborne','moving'])('refuses first movement key after pre-step look: %s',async fault=>{
  const f=await open({step:true});
  f.bot.lookAt.mockImplementation(async()=>{
    const e=f.bot.entity;
    if(fault==='airborne')e.onGround=false;
    if(fault==='pushed')e.position.z+=1;
    if(fault==='drift')e.position.z+=.12;
    if(fault==='moving')e.velocity.x=.1;
  });
  await expect(f.run(()=>f.move(1))).rejects.toThrow();expect(f.bot.lookAt).toHaveBeenCalledOnce();
  expect(f.bot.setControlState).not.toHaveBeenCalled();
});
it.each(['missing effects','non-finite distance','negative time','infinite time','unknown health'])('refuses unknown environment: %s',async fault=>{
  const f=await open();
  if(fault==='missing effects')Reflect.deleteProperty(f.bot.entity,'effects');
  if(fault==='non-finite distance')Object.assign(f.bot.entities,{other:{id:8,position:{distanceTo:()=>NaN}}});
  if(fault==='negative time')f.bot.time.clocks.overworld.totalTicks=-1;
  if(fault==='infinite time')f.bot.time.clocks.overworld.totalTicks=Infinity;
  if(fault==='unknown health')f.bot.health=NaN;
  expect(f.port.preview()).toBeUndefined();
});
it('external physics events can complete only the approved out-and-back after the sole dig',async()=>{
  const f=await open({step:true}),p=f.port.preview()!;
  expect(p.stand).toEqual({x:1,y:5,z:0});expect(p.target).toEqual({x:2,y:5,z:0});
  const timer=setInterval(()=>{if(f.bot.listenerCount('physicsTick')){
    f.bot.entity.position=new V(f.bot.entity.position.x===.5?1.5:.5,5,.5);f.packet('time',{});f.bot.emit('physicsTick');
  }},10);
  try{await f.run(async()=>{await f.move(1);await f.dig();await f.move(0)},p)}finally{clearInterval(timer)}
  expect(f.bot.entity.position.x).toBe(.5);expect(f.wire.mock.calls.map(([,p])=>p.status)).toEqual([0,2]);
});
