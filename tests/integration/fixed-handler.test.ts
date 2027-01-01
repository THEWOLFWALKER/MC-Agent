import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeAssembly } from '../../src/execution/factory.js';
import { createControlServer, type ControlServerOptions } from '../../src/server/index.js';
import { registerPlayerCommission } from '../../src/server/player-commission.js';

// Real admission, pairing, Fastify routes and action gate. Synthetic factory brands,
// durable rows and body; these checks do not establish gameplay or persistence.
const doubles = vi.hoisted(() => ({
  firstLaunch:vi.fn(()=>true),
  owners:new WeakMap<object,object>(), fixed:new WeakMap<object,object>(),
  ledger:vi.fn(), model:vi.fn(), validate:vi.fn(), classify:vi.fn(),
}));
vi.mock('../../src/execution/factory.js',()=>({
  isFreshFixedRuntime:doubles.firstLaunch,
  isCommissionRuntime:(v:object,p?:object)=>doubles.owners.has(v)&&(!p||doubles.owners.get(v)===p),
  isFixedCommissionRuntime:(v:object,p?:object)=>doubles.fixed.has(v)&&(!p||doubles.fixed.get(v)===p),
}));
vi.mock('../../src/providers/model-readonly.js',()=>({proposeDirtGain:doubles.model,validatePlayerReadonly:doubles.validate,commissionFailure:doubles.classify}));
vi.mock('../../src/persistence/player-commission.js',()=>({commissionLedger:doubles.ledger}));
vi.mock('../../src/adapters/minecraft/candidate.js',()=>({minecraftReady:()=>true,minecraftProfile:'minecraft-26.1-candidate',approvedMinecraft:()=>true,isCommissionPort:()=>true}));
vi.mock('../../src/server/player-readonly.js',()=>({playerWebRoot:()=>'/synthetic-web'}));
const apps:FastifyInstance[]=[];
afterEach(async()=>{
  while(apps.length)await apps.pop()!.close();
  expect(doubles.model).not.toHaveBeenCalled();expect(doubles.validate).not.toHaveBeenCalled();expect(doubles.classify).not.toHaveBeenCalled();
  vi.resetAllMocks();
});
const path='/api/v1/player-commission';
const host='127.0.0.1:42789', origin=`http://${host}`;
const requestId=randomUUID();
const context={serverProfileId:'minecraft-26.1-candidate',accountId:'Offline',worldGenerationId:'fixture',dimension:'minecraft:overworld',connectionEpoch:'one',bodyEpoch:'body'};
const base={context,requestId};
const fixed={...base,fixed:'dirt-one'};
const proposal={...fixed,allowPreview:true};
const model={...base,question:'PRIVATE',allowDisclosure:true};
const plan={block:'dirt',from:{x:0,y:1,z:0},stand:{x:0,y:1,z:0},target:{x:1,y:1,z:0},dirtBefore:0};
function fixture(){
  let now=10000;
  const generation=new AbortController();
  const row:{state:string;requestId?:string;plan?:typeof plan}={state:'ready'};
  const ledger={owns:()=>true,read:vi.fn(()=>({...row})),claimModel:vi.fn(),
    claimFixed:vi.fn((id:string)=>{if(row.state!=='ready')throw Error();Object.assign(row,{state:'fixed',requestId:id});}),
    prepare:vi.fn(()=>{if(row.state!=='fixed')throw Error();Object.assign(row,{state:'prepared',plan});}),
    claimAction:vi.fn(()=>{if(row.state!=='prepared')throw Error();row.state='spent';}),
    finish:vi.fn((_id:string,state:string)=>{row.state=state;})};
  doubles.ledger.mockReturnValue(ledger);
  const control={abortSignal:generation.signal,capabilities:()=>({}),provider:()=>({configured:false}),command:vi.fn(async()=>({state:'accepted'}))};
  const bridge={context},bodyAdapter={source:'observed-server'};
  const store={getEffect:()=>undefined,db:{prepare:()=>({get:()=>undefined})}};
  const invoke=vi.fn(async()=>{throw Error('synthetic lost receipt');});
  const available=vi.fn(()=>true);
  const runtime={control,bridge,bodyAdapter,store,dependencies:{body:bridge,bodyAdapter,store},runtimeProfile:context.serverProfileId,
    session:{state:'running'},ownership:{held:true,databasePath:'/synthetic-db'},inputsEnabled:false,
    providerMetadata:{configured:false,networkEnabled:false,transport:'unavailable'},canonicalProviderPath:false,loop:{},
    router:{invoke},observationAvailable:available} as unknown as RuntimeAssembly;
  const port={preview:vi.fn(():typeof plan|undefined=>plan),revoke:vi.fn(),
    run:vi.fn(async(_p:unknown,_id:string,_signal:AbortSignal,_current:()=>boolean,dispatch:(block:string)=>Promise<unknown>)=>dispatch('dirt'))};
  for(const v of [runtime,control]){doubles.owners.set(v,port);doubles.fixed.set(v,port);}
  const options={pairing:true,pairingCode:'a'.repeat(40),setupManaged:true,now:()=>now,playerCommission:{config:{fixed:true},port}} as unknown as ControlServerOptions;
  function mount(){const app=createControlServer(runtime,options);apps.push(app);return app;}
  async function pair(dropPreview=false){
    const app=mount();
    if(dropPreview)app.addHook('onSend',async(req,reply,payload)=>{
      if(req.url===`${path}/propose`)reply.raw.emit('close');
      return payload;
    });
    const auth=await app.inject({method:'POST',url:'/api/v1/pair',headers:{host,origin},payload:{code:options.pairingCode}});
    expect(auth.statusCode).toBe(200);
    const headers={host,origin,cookie:auth.headers['set-cookie']!.toString().split(';')[0]!, 'x-csrf-token':auth.json().csrfToken as string,
      ...(auth.json().fixedToken ? {'x-fixed-token':auth.json().fixedToken as string} : {})};
    const post=(op:string,payload:object,change:Record<string,string>={})=>app.inject({method:'POST',url:`${path}/${op}`,headers:{...headers,...change},payload});
    const get=(url=path)=>app.inject({method:'GET',url,headers});
    const preview=async()=>{
      const response=await post('propose',proposal);expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual({requestId,state:'preview',plan,previewId:expect.any(String),expiresAt:now+60000});
      return {...fixed,allowAction:true,previewId:response.json().previewId as string};
    };
    return {app,post,get,preview,headers,auth};
  }
  return {runtime,control,options,mount,pair,ledger,invoke,port,row,available,generation,advance:(ms:number)=>now+=ms};
}

it('a new pairing on a reopened but still ready store cannot issue a proposal', async()=>{
  const f=fixture();
  doubles.firstLaunch.mockReturnValue(false);
  const {auth,post,get}=await f.pair();
  expect('fixedToken' in auth.json()).toBe(false);
  expect((await get()).json()).toEqual({state:'ready'});
  expect((await post('propose',proposal,{'x-fixed-token':'a'.repeat(48)})).statusCode).toBeGreaterThanOrEqual(400);
  expect(f.ledger.claimFixed).not.toHaveBeenCalled();
});

it.each(['unmanaged','runtime','control','port','extra','hidden','credential','legacy','network','forged','ordinary'] as const)('rejects %s admission without entering either commission path',why=>{
  const f=fixture();const option=f.options.playerCommission!;
  if(why==='unmanaged')delete f.options.setupManaged;
  if(why==='runtime')doubles.fixed.delete(f.runtime);
  if(why==='control')doubles.fixed.delete(f.control);
  if(why==='port')doubles.fixed.set(f.control,{});
  if(why==='extra')Reflect.set(option,'extra',true);
  if(why==='hidden')Object.defineProperty(option.config,'apiKeyFile',{value:''});
  if(why==='credential')Reflect.set(option.config,'apiKeyFile',undefined);
  if(why==='legacy')Reflect.set(option,'config',{allowModelNetwork:true});
  if(why==='network')Reflect.set(f.runtime.providerMetadata,'networkEnabled',true);
  if(why==='forged')Reflect.set(option,'config',Object.create({fixed:true}));
  if(why==='ordinary')delete f.options.playerCommission;
  expect(f.mount).toThrow();expect(doubles.ledger).not.toHaveBeenCalled();
});

it('refuses direct registration and a second server for the same owner even after close',async()=>{
  const f=fixture();const fake=Fastify();apps.push(fake);
  expect(()=>registerPlayerCommission(fake,f.runtime,f.options.playerCommission!,()=>({expiresAt:50000}),()=>0)).toThrow();
  const app=f.mount();expect(f.mount).toThrow();await app.close();expect(f.mount).toThrow();
});

it('exposes only the fixed mode, rejects model bodies, targets and mixed grants before spending',async()=>{
  const f=fixture();const {get,post}=await f.pair();
  const config=(await get('/api/v1/config')).json();expect(config.setupManaged).toBe(true);expect(config.playerCommission).toStrictEqual({fixed:true});
  expect((await get()).json()).toStrictEqual({state:'ready'});
  for(const payload of [model,base,fixed,{...proposal,allowPreview:false},{...proposal,fixed:'other'},
    {...proposal,question:'PRIVATE'},{...proposal,allowDisclosure:true},{...proposal,allowAction:true},{...proposal,target:plan.target},
    {...proposal,plan},{...proposal,context:{...context,connectionEpoch:'stale'}}]){
    const res=await post('propose',payload);expect(res.statusCode).toBe(400);expect(res.body).not.toContain('PRIVATE');
  }
  const denied:Record<string,string>[]=[{cookie:'none'},{'x-csrf-token':'bad'},{origin:'http://else.invalid'}];
  for(const bad of denied)expect((await post('propose',proposal,bad)).statusCode).toBe(403);
  expect(f.ledger.claimFixed).not.toHaveBeenCalled();expect(f.port.preview).not.toHaveBeenCalled();
  expect(f.ledger.claimModel).not.toHaveBeenCalled();expect(f.invoke).not.toHaveBeenCalled();
  expect(doubles.ledger.mock.calls.every(args=>args.length===4&&args[3]==='fixed')).toBe(true);
});

it('a copied cookie and general CSRF cannot spend, cancel, approve or control the original page',async()=>{
  const f=fixture();const {app,post,preview,headers,auth}=await f.pair();
  const {['x-fixed-token']:token,...copied}=headers;
  if (typeof token!=='string' || !/^[a-f0-9]{48}$/.test(token)) throw Error('missing fixed writer');
  expect(token===copied['x-csrf-token']).toBe(false);expect(auth.headers['cache-control']).toBe('no-store');
  const copy=(url:string,payload:object)=>app.inject({method:'POST',url,headers:copied,payload});
  const history=await app.inject({method:'GET',url:path,headers:copied});expect(history.json()).toEqual({state:'ready'});
  const config=await app.inject({method:'GET',url:'/api/v1/config',headers:copied});expect(config.body.includes(token)).toBe(false);
  expect((await copy(`${path}/propose`,proposal)).statusCode).toBe(403);
  expect((await post('propose',proposal,{'x-fixed-token':copied['x-csrf-token']})).statusCode).toBe(403);
  for(const command of ['pause','resume']){
    const payload={command,requestId:randomUUID(),payload:{}};
    expect((await copy('/api/v1/commands',payload)).statusCode).toBe(403);
    expect((await app.inject({method:'POST',url:'/api/v1/commands',headers,payload})).statusCode).toBe(200);
  }
  expect(f.control.command).toHaveBeenCalledTimes(2);expect(f.ledger.claimFixed).not.toHaveBeenCalled();
  const approval=await preview();
  expect((await copy(`${path}/cancel`,fixed)).statusCode).toBe(403);
  expect((await copy(`${path}/approve`,approval)).statusCode).toBe(403);
  expect(f.row.state).toBe('prepared');expect(f.invoke).not.toHaveBeenCalled();
  f.advance(auth.json().expiresInMs);expect((await post('approve',approval)).statusCode).toBe(403);
});

it('rejects a duplicated fixed selector or permission before a parser can silently collapse the fields',async()=>{
  const f=fixture();const {app,headers}=await f.pair();
  for(const field of ['"fixed":"other"','"allowPreview":false','"\\u0061llowPreview":true']){
    const payload=`{${field},${JSON.stringify(proposal).slice(1)}`;
    const response=await app.inject({method:'POST',url:`${path}/propose`,headers:{...headers,'content-type':'application/json'},payload});
    expect(response.statusCode).toBe(400);
  }
  expect(f.ledger.claimFixed).not.toHaveBeenCalled();expect(f.port.preview).not.toHaveBeenCalled();
});

it('revokes when the preview response closes between routing and send completion',async()=>{
  const f=fixture();const {get,post}=await f.pair(true);
  await expect(post('propose',proposal)).rejects.toThrow('response destroyed before completion');
  expect(f.ledger.claimFixed).toHaveBeenCalledOnce();expect(f.port.revoke).toHaveBeenCalledOnce();
  expect((await get()).json()).toStrictEqual({state:'unknown',requestId,plan});expect(f.invoke).not.toHaveBeenCalled();
});

it('durably claims before inspection and only dispatches after a distinct same-pair approval, once',async()=>{
  const f=fixture();const {post,get,preview}=await f.pair();const approval=await preview();
  // During port.run the real inputsEnabled getter consults the active ticket's current().
  Object.defineProperty(f.runtime,'inputsEnabled',{get(){throw Error('recursive budget guard');}});
  expect(f.ledger.claimFixed).toHaveBeenCalledExactlyOnceWith(requestId);
  expect(f.ledger.claimFixed.mock.invocationCallOrder[0]).toBeLessThan(f.available.mock.invocationCallOrder[0]);
  expect(f.ledger.claimFixed.mock.invocationCallOrder[0]).toBeLessThan(f.port.preview.mock.invocationCallOrder[0]);
  expect(f.invoke).not.toHaveBeenCalled();expect((await get()).body).not.toContain(approval.previewId);
  expect((await post('cancel',base)).statusCode).toBe(400);
  for(const change of [{fixed:undefined},{fixed:'other'},{allowPreview:true},{allowAction:false},{question:'PRIVATE'},
    {requestId:randomUUID()},{previewId:randomUUID()},{context:{...context,bodyEpoch:'other'}}]){
    expect((await post('approve',{...approval,...change})).statusCode).toBeGreaterThanOrEqual(400);
  }
  expect((await post('approve',approval,{cookie:'other'})).statusCode).toBe(403);
  expect(f.ledger.claimAction).not.toHaveBeenCalled();expect(f.port.run).not.toHaveBeenCalled();
  const failed=await post('approve',approval);expect(failed.statusCode).toBe(503);expect(failed.headers['x-commission-checkpoint']).toBeUndefined();
  expect((await get()).json()).toStrictEqual({requestId,plan,state:'unknown'});
  expect((await post('approve',approval)).statusCode).toBe(409);expect((await post('propose',proposal)).statusCode).toBe(409);
  expect(f.invoke).toHaveBeenCalledOnce();expect(f.ledger.claimAction.mock.invocationCallOrder[0]).toBeLessThan(f.invoke.mock.invocationCallOrder[0]);
  expect(f.ledger.claimModel).not.toHaveBeenCalled();expect(f.ledger.claimFixed).toHaveBeenCalledOnce();
});

it.each(['expire','cancel','disconnect','pause','rotate'] as const)('does not restore approval after %s',async why=>{
  const f=fixture();const {post,get,preview}=await f.pair();const approval=await preview();
  if(why==='cancel')expect((await post('cancel',fixed)).statusCode).toBe(200);
  if(why==='expire')f.advance(60000);
  if(why==='disconnect')f.available.mockReturnValue(false);
  if(why==='pause')f.generation.abort();
  if(why==='rotate')f.control.abortSignal=new AbortController().signal;
  expect((await post('approve',approval)).statusCode).toBeGreaterThanOrEqual(400);
  f.available.mockReturnValue(true);
  expect((await get()).json()).toStrictEqual({state:'unknown',plan,requestId});
  expect((await post('approve',approval)).statusCode).toBeGreaterThanOrEqual(400);
  expect((await post('propose',proposal)).statusCode).toBeGreaterThanOrEqual(400);
  expect(f.port.run).not.toHaveBeenCalled();expect(f.invoke).not.toHaveBeenCalled();
});

it.each(['lost','none','offline'] as const)('consumes once without disclosing diagnostics on %s inspection',async why=>{
  const f=fixture();const {post,get}=await f.pair();
  if(why==='lost')f.port.preview.mockImplementation(()=>{throw Error('PRIVATE')});
  if(why==='none')f.port.preview.mockReturnValue(undefined);
  if(why==='offline')f.available.mockReturnValue(false);
  const response=await post('propose',proposal);expect(response.statusCode).toBe(why==='none'?200:503);
  expect(response.headers['x-commission-checkpoint']).toBeUndefined();expect(response.body).not.toContain('PRIVATE');
  expect((await get()).json()).toStrictEqual({requestId,state:why==='none'?'no-target':'unknown'});
  expect((await post('propose',proposal)).statusCode).toBe(409);expect(f.ledger.claimFixed).toHaveBeenCalledOnce();
  expect(f.invoke).not.toHaveBeenCalled();
});

it('will not resume an orphaned fixed claim and rejects model lookup against fixed history',async()=>{
  const f=fixture();Object.assign(f.row,{state:'fixed',requestId});const {get,post}=await f.pair();
  expect((await get()).json()).toStrictEqual({state:'unknown',requestId});
  expect((await post('propose',proposal)).statusCode).toBe(409);
  doubles.fixed.delete(f.control);expect((await get()).statusCode).toBe(503);
  expect(f.ledger.claimFixed).not.toHaveBeenCalled();expect(f.invoke).not.toHaveBeenCalled();
});
