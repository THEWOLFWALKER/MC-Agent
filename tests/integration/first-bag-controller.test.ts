import { afterEach, expect, it, vi } from 'vitest';
import type { Selection, SetupController, SetupHost } from '../../src/launcher/player-contract.js';
import { createSetupController } from '../../src/launcher/player-controller.js';
import { runPlayerSetup } from '../../src/launcher/player-setup.js';

// Controller/entry tests only: no real assets, terminal, HTTP server or child process.
const stub=vi.hoisted(()=>({open:vi.fn(),http:vi.fn()}));
vi.mock('../../src/launcher/player-child.js',()=>({openSetupHost:stub.open}));
vi.mock('../../src/launcher/player-http.js',()=>({createSetupHttp:stub.http}));
const options={root:'/fixture/install',state:'/fixture/private',targetPort:'25565'};
const bag:Selection={version:'26.1',auth:'offline',port:25565,username:'Offline',world:'fixture',mode:'inventory',approach:false};
function host(overrides:Partial<SetupHost>={}) {
  return {port:bag.port,modelAvailable:false,prepare:vi.fn(()=> 'internal'),close:vi.fn(),
    start:vi.fn(async()=>({url:'http://127.0.0.1:31001',code:'a'.repeat(40),exited:new Promise<void>(()=>{}),stop:vi.fn(async()=>{})})),...overrides};
}
afterEach(()=>{vi.restoreAllMocks();vi.resetAllMocks();});

it('keeps a detached inventory-only restriction across each phase and re-open',async()=>{
  const h=host({saved:{...bag}}),controller=createSetupController(h,true);
  expect(controller.status()).toStrictEqual({phase:'idle',inventoryOnly:true,modelAvailable:false,saved:bag,port:bag.port});
  const input={...bag},view=controller.preview(input);expect(view.inventoryOnly).toBe(true);
  delete view.inventoryOnly;view.preview!.selection.mode=input.mode='fixed';view.saved!.landmark=true;
  const launch=controller.start(view.preview!.ticket);
  expect(controller.status()).toMatchObject({phase:'starting',inventoryOnly:true});
  expect(await launch).toMatchObject({phase:'running',inventoryOnly:true,saved:bag});
  expect(h.start).toHaveBeenCalledExactlyOnceWith(bag,expect.any(AbortSignal));
  const stop=controller.stop();expect(controller.status()).toMatchObject({phase:'stopping',inventoryOnly:true});
  expect(await stop).toMatchObject({phase:'idle',inventoryOnly:true});
  expect(()=>controller.preview({...bag,landmark:true})).toThrow('setup-selection-invalid');
  expect(controller.cancel(controller.preview(bag).preview!.ticket).inventoryOnly).toBe(true);
});

it('rejects all non-bag options before host work, including explicit landmark and mixed grants',async()=>{
  const h=host(),controller=createSetupController(h,true);
  for(const change of [{mode:'fixed'},{mode:'questions'},{mode:'commission'},{approach:true},{landmark:true},{landmark:false},
    {landmark:undefined},{apiKeyFile:undefined},{inventoryOnly:true},{inventoryOnly:false},{fixed:true},{allowAction:true}]){
    expect(()=>controller.preview({...bag,...change})).toThrow('setup-');
  }
  expect(h.prepare).not.toHaveBeenCalled();const {ticket}=controller.preview(bag).preview!;
  expect(()=>controller.preview({...bag,mode:'fixed'})).toThrow('setup-');
  await expect(controller.start(ticket)).rejects.toThrow('setup-ticket-invalid');expect(h.start).not.toHaveBeenCalled();
});

it.each(['fixed','questions','commission','landmark','model','dirty'] as const)('blocks %s sources without reflecting their saved fields',async why=>{
  const saved={...bag,username:'PrivateName'};
  if(why==='landmark')saved.landmark=true;
  else if(why!=='model'&&why!=='dirty')saved.mode=why;
  const h=host({saved,modelAvailable:why==='model',blocked:why==='dirty'}),c=createSetupController(h,true);
  expect(c.status()).toStrictEqual({phase:'blocked',inventoryOnly:true,port:bag.port,modelAvailable:false,reason:'setup-state-uncertain'});
  expect(()=>c.preview(bag)).toThrow('setup-unavailable');expect((await c.stop()).phase).toBe('blocked');expect(h.prepare).not.toHaveBeenCalled();
});

it.each(['saved','model','during','throw'] as const)('rechecks %s before handing off a consumed ticket',async why=>{
  const h=host(),c=createSetupController(h,true);const ticket=c.preview(bag).preview!.ticket;
  if(why==='saved')Reflect.set(h,'saved',{...bag,mode:'fixed'});
  if(why==='model')Reflect.set(h,'modelAvailable',true);
  if(why==='during')vi.mocked(h.prepare).mockImplementationOnce(()=>{Reflect.set(h,'modelAvailable',true);return 'internal';});
  if(why==='throw')Object.defineProperty(h,'saved',{get(){throw Error('PRIVATE');}});
  await expect(c.start(ticket)).rejects.toThrow(/^setup-/);expect(h.start).not.toHaveBeenCalled();
  await expect(c.start(ticket)).rejects.toThrow('setup-ticket-invalid');expect(JSON.stringify(c.status())).not.toContain('PRIVATE');
});

it('ordinary setup remains unrestricted and cannot be selected by a malformed authority argument',()=>{
  const h=host(),normal=createSetupController(h);expect(normal.status()).not.toHaveProperty('inventoryOnly');
  expect(normal.preview({...bag,mode:'fixed'}).phase).toBe('preview');
  for(const flag of [false,null,1,'true',{}])expect(()=>createSetupController(h,flag as true)).toThrow('setup-configuration-invalid');
});

it('does not accept a replaced or vanished prior profile or silently fall back to a new launch',async()=>{
  const h=host({saved:{...bag}}),c=createSetupController(h,true);
  const ticket=c.preview(bag).preview!.ticket;
  Reflect.deleteProperty(h,'saved');
  await expect(c.start(ticket)).rejects.toThrow('setup-');expect(h.start).not.toHaveBeenCalled();
});

it('rejects non-plain inputs with inherited grants and never invokes a selection getter',()=>{
  const h=host(),c=createSetupController(h,true),getter=vi.fn(()=>{throw Error('PRIVATE');});
  const inherited=Object.assign(Object.create({landmark:true}),bag);
  for(const selection of [inherited,Object.defineProperty({...bag},'landmark',{get:getter})]){
    expect(()=>c.preview(selection)).toThrow('setup-selection-invalid');
  }
  expect(getter).not.toHaveBeenCalled();expect(h.prepare).not.toHaveBeenCalled();
});

it('does not inspect credential values or open the host with ambiguous launcher input',async()=>{
  const getter=vi.fn(()=>{throw Error('PRIVATE');});
  for(const value of [{...options,apiKeyFile:undefined},{...options,apiKeyFile:''},{...options,apiKeyFile:'PRIVATE'},
    Object.defineProperty({...options},'apiKeyFile',{get:getter}), Object.assign(Object.create({apiKeyFile:undefined}),options),
    {...options,inventoryOnly:true},Object.defineProperty({...options},'root',{get:getter})]){
    await expect(runPlayerSetup(value,true)).rejects.toThrow('setup-configuration-invalid');
  }
  await expect(runPlayerSetup(options,false as true)).rejects.toThrow('setup-configuration-invalid');
  expect(getter).not.toHaveBeenCalled();expect(stub.open).not.toHaveBeenCalled();expect(stub.http).not.toHaveBeenCalled();
});

async function terminal(fn:()=>Promise<void>){
  const previous=[process.stdin,process.stdout].map(stream=>[stream,Object.getOwnPropertyDescriptor(stream,'isTTY')] as const);
  try {
    for(const [stream] of previous)Object.defineProperty(stream,'isTTY',{value:true,configurable:true});
    await fn();
  } finally {
    for(const [stream,d] of previous)if(d)Object.defineProperty(stream,'isTTY',d);else Reflect.deleteProperty(stream,'isTTY');
  }
}
it.each(['blocked','model','saved','open','http','close'] as const)('fails closed without exposing %s exceptions or starting a rejected host',async why=>terminal(async()=>{
  const h=host({blocked:why==='blocked',modelAvailable:why==='model',saved:why==='saved'?{...bag,mode:'fixed'}:undefined});
  const fail=()=>{throw Error('PRIVATE');};
  if(why==='open')stub.open.mockImplementation(fail);else stub.open.mockReturnValue(h);
  if(why==='close')h.close.mockImplementation(fail);
  stub.http.mockImplementation(({controller}:{controller:SetupController})=>{
    if(controller.status().inventoryOnly!==true)throw Error('wrong mode');return fail();
  });
  await expect(runPlayerSetup(options,true)).rejects.toThrow(/^setup-[a-z-]+$/);
  expect(stub.open).toHaveBeenCalledExactlyOnceWith({root:options.root,state:options.state,port:25565,webRoot:expect.any(String)},true);
  expect(stub.http).toHaveBeenCalledTimes(why==='http'||why==='close'?1:0);
  if(why==='http')expect(stub.http.mock.calls[0]![0].controller.status().inventoryOnly).toBe(true);
  expect(h.close).toHaveBeenCalledTimes(why==='open'?0:1);
}));
