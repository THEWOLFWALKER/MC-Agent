import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Selection, SetupChild, SetupHost } from '../../src/launcher/player-contract.js';
import { createSetupController } from '../../src/launcher/player-controller.js';
import { createSetupHttp } from '../../src/launcher/player-http.js';

// Only the child and installation are fictional: exercise the actual HTTP and ticket boundaries together.
const selection: Selection = { version:'26.1', auth:'offline', port:25132, username:'OfflineTest', world:'qa', mode:'inventory', approach:false };
const code='a'.repeat(40), childCode='c'.repeat(40), privateValue='/private/dummy/setup-material';
const cleanups: Array<()=>Promise<void>>=[];
afterEach(async()=>{ vi.restoreAllMocks(); while(cleanups.length) await cleanups.pop()!(); });
function pending<T>() {
  let resolve!: (value:T)=>void;
  const promise = new Promise<T>(r=>{ resolve=r; });
  return {promise,resolve};
}
function fakeChild() {
  return { url:'http://127.0.0.1:25133', code:childCode, exited:pending<void>().promise, stop:vi.fn(async()=>{}) };
}
async function open(options: Partial<SetupHost>={}) {
  const webRoot=mkdtempSync(join(tmpdir(),'setup-independent-'));
  let app: FastifyInstance | undefined;
  cleanups.push(async()=>{try {await app?.close();} finally {rmSync(webRoot,{recursive:true,force:true});}});
  mkdirSync(join(webRoot,'assets'));
  writeFileSync(join(webRoot,'setup.html'),'<main>Pair locally</main><script type="module" src="/assets/setup-12345678.js"></script>');
  writeFileSync(join(webRoot,'assets','setup-12345678.js'),'void 0;');
  writeFileSync(join(webRoot,'index.html'),privateValue);
  writeFileSync(join(webRoot,'assets','index-12345678.js'),privateValue);
  const start=vi.fn(options.start ?? (async()=>fakeChild()));
  const prepare=vi.fn(options.prepare ?? (()=>privateValue));
  const controller=createSetupController({port:selection.port,modelAvailable:false,...options,prepare,start});
  const server: FastifyInstance=await createSetupHttp({controller,code,webRoot});
  app=server;
  const address=server.server.address();
  if (!address || typeof address==='string' || address.address!=='127.0.0.1') throw Error('not owned loopback');
  const host=`127.0.0.1:${address.port}`,origin=`http://${host}`;
  const base={host,origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
  function post(op:string,body:unknown={},session='',headers:Record<string,string|undefined>={}) {
    return server.inject({method:'POST',url:`/setup/v1/${op}`,headers:{...base,...(session ? {'x-setup-session':session}:{}),...headers},
      payload:typeof body==='string'?body:JSON.stringify(body)});
  }
  async function pair(){
    const r=await post('pair',{code});expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({session:expect.stringMatching(/^[a-f0-9]{48}$/)});
    expect(r.headers['set-cookie']).toBeUndefined();expect(r.headers['cache-control']).toContain('no-store');
    const token:string=r.json().session;
    return {token,send:(op:string,body:unknown={})=>post(op,body,token)};
  }
  return {start,prepare,post,pair,server,base,controller};
}
function denied(r:{statusCode:number;body:string;headers:Record<string,unknown>}) {
  expect(r.statusCode).toBeGreaterThanOrEqual(400);
  expect(JSON.parse(r.body)).toEqual({error:expect.any(String)});
  expect(r.headers['access-control-allow-origin']).toBeUndefined();
  expect(r.headers['set-cookie']).toBeUndefined();
  for(const value of [privateValue,code,childCode,selection.username])expect(r.body).not.toContain(value);
}

it('closes every setup connection and rejects a spent ticket on a fresh one',async()=>{
  const { server, base, start } = await open();
  const sockets=new Set();server.server.on('request',request=>sockets.add(request.socket));
  let session='';
  async function post(op:string,body:unknown,status=200) {
    const res=await fetch(`${base.origin}/setup/v1/${op}`,{method:'POST',redirect:'error',body:JSON.stringify(body),
      headers:{...base,...(session && {'x-setup-session':session})}});
    const data=await res.json();expect(res.status).toBe(status);expect(res.headers.get('connection')).toBe('close');return data;
  }
  session=(await post('pair',{code})).session;
  await post('status',{});
  const {ticket}=(await post('preview',selection)).preview;
  await post('start',{ticket});await post('start',{ticket},409);
  expect(sockets.size).toBe(5);expect(start).toHaveBeenCalledTimes(1);
});

it('exposes only wizard assets, never the control client, cookies, pairing material or another local origin',async()=>{
  const f=await open();
  const page=await f.server.inject({url:'/',headers:{host:f.base.host}});
  expect(page.statusCode).toBe(200);expect(page.body).toContain('Pair locally');expect(page.body).not.toContain(code);
  expect(page.headers['cache-control']).toContain('no-store');
  expect(`${page.headers['content-security-policy']} ${page.headers['x-frame-options']}`).toMatch(/frame-ancestors 'none'|deny/i);
  for(const url of ['/index.html','/assets/index-12345678.js','/api/v1/pair','/setup/v1/status','/setup/v1/start']) {
    const r=await f.server.inject({url,headers:{host:f.base.host}});
    expect(r.statusCode).toBeGreaterThanOrEqual(400);expect(r.body).not.toContain(privateValue);
  }
  for (const h of [{host:'localhost:3333'},{origin:'null'},{origin:f.base.origin+'/'},{'sec-fetch-site':'cross-site'},{'sec-fetch-site':'none'}]) {
    denied(await f.post('pair',{code},'',h));
  }
  expect(f.start).not.toHaveBeenCalled();
});

it('never treats pairing, cookies, tickets or another setup session as ambient start/stop authority',async()=>{
  const f=await open(),g=await open();
  const [a,b]=await Promise.all([f.pair(),g.pair()]);expect(a.token).not.toBe(b.token);
  denied(await f.post('pair',{code}));
  const r=await a.send('preview',selection);expect(r.statusCode).toBe(200);expect(r.body).not.toContain(privateValue);
  const ticket:string=r.json().preview.ticket;
  for(const token of ['',code,ticket,b.token,childCode]) {
    for(const op of ['status','start','cancel','stop'])denied(await f.post(op,['start','cancel'].includes(op)?{ticket}:{},token,{cookie:`x-setup-session=${a.token}`}));
  }
  denied(await b.send('start',{ticket}));
  for(const h of [{host:'localhost:3333'},{origin:'http://127.0.0.1:25133'},{'sec-fetch-site':'same-site'},{'content-type':'text/plain'}]) {
    denied(await f.post('start',{ticket},a.token,h));
  }
  for (const missing of ['origin','sec-fetch-site','content-type','x-setup-session']) {
    const headers: Record<string,string>={...f.base,'x-setup-session':a.token};
    delete headers[missing];
    denied(await f.server.inject({method:'POST',url:'/setup/v1/start',headers,payload:JSON.stringify({ticket})}));
  }
  for(const op of ['start?other=1','start/'])denied(await a.send(op,{ticket}));
  for(const body of [{},{ticket,mode:'commission'},{ticket,code},{ticket:[ticket]},{ticket,port:25133},'{} '.repeat(10_000),'{'])denied(await a.send('start',body));
  expect(f.start).not.toHaveBeenCalled();expect(g.start).not.toHaveBeenCalled();
  expect((await a.send('cancel',{ticket})).statusCode).toBe(200);
  denied(await a.send('start',{ticket}));expect(f.start).not.toHaveBeenCalled();
});

it('rejects bad preview sources before prepare; no hidden modes, paths, alternate destinations or fallback',async()=>{
  const f=await open();const {send}=await f.pair();
  for(const patch of [{version:'26.1.2'},{auth:'online'},{version:'26.3'},{mode:'commission'},{mode:'questions'},
    {approach:true},{port:25133},{port:'25132'},{host:'127.0.0.1'},{username:'a/b'},{world:'../qa'},{apiKeyFile:privateValue},{maxDigs:1}]) {
    denied(await send('preview',{...selection,...patch}));
  }
  for(const op of ['status','stop'])denied(await send(op,{ticket:code}));
  expect(f.prepare).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();
});

it('rejects duplicate JSON members even when the last key decodes to a valid ticket',async()=>{
  const f=await open();const {send}=await f.pair();
  const preview=await send('preview',selection);expect(preview.statusCode).toBe(200);
  const ticket:string=preview.json().preview.ticket;
  const duplicate=await send('start',`{"ticket":"dummy","ti\\u0063ket":"${ticket}"}`);
  expect.soft(duplicate.statusCode).toBeGreaterThanOrEqual(400);expect.soft(f.start).not.toHaveBeenCalled();
  const g=await open();const paired=await g.pair();
  denied(await paired.send('preview',`{"mode":"commission",${JSON.stringify(selection).slice(1)}`));
  expect(g.prepare).not.toHaveBeenCalled();expect(g.start).not.toHaveBeenCalled();
});

it('pairs only once under concurrency and rate limits failed pairing attempts',async()=>{
  const f=await open();const r=await Promise.all([f.post('pair',{code}),f.post('pair',{code})]);
  expect(r.filter(x=>x.statusCode===200)).toHaveLength(1);
  const g=await open();const codes=[];
  for(let i=0;i<25;i++) {
    const response=await g.post('pair',{code:'b'.repeat(40)});denied(response);codes.push(response.statusCode);
    if(response.statusCode===429)break;
  }
  expect(codes).toContain(429);expect(g.start).not.toHaveBeenCalled();
});

it('consumes before async spawn, rejects concurrent requests, revokes the late child without a second launch',async()=>{
  const child=fakeChild(),gate=pending<SetupChild>(),entered=pending<AbortSignal>();
  const f=await open({start:async(_,signal)=>{entered.resolve(signal);return gate.promise;}});
  const {send}=await f.pair();const ticket=(await send('preview',selection)).json().preview.ticket;
  const first=send('start',{ticket}).then(r=>r);
  try {
    const signal=await entered.promise;
    for(const result of await Promise.all([send('start',{ticket}),send('preview',selection)]))denied(result);
    expect((await send('status')).json()).toMatchObject({phase:'starting'});
    const stop=send('stop').then(r=>r);
    await vi.waitFor(()=>expect(signal.aborted).toBe(true));
    gate.resolve(child);
    for(const r of await Promise.all([first,stop]))expect(r.body).not.toContain(childCode);
    expect(child.stop).toHaveBeenCalledTimes(1);denied(await send('start',{ticket}));expect(f.start).toHaveBeenCalledTimes(1);
  } finally {gate.resolve(child);await first;}
});

it('requires a fresh ticket to reopen the same saved choices and never replays a lost launch receipt',async()=>{
  const f=await open({modelAvailable:true});const {send}=await f.pair();
  const first=(await send('preview',selection)).json().preview;
  const r=await send('start',{ticket:first.ticket});expect(r.json()).toMatchObject({phase:'running',child:{code:childCode}});
  denied(await send('start',{ticket:first.ticket}));expect(f.start).toHaveBeenCalledTimes(1);
  const stopped=await send('stop');expect(stopped.body).not.toContain(childCode);expect(stopped.json()).toMatchObject({phase:'idle',saved:selection});
  const g=await open({saved:selection,modelAvailable:true});const reopened=await g.pair();
  expect((await reopened.send('status')).json()).toMatchObject({phase:'idle',saved:selection});
  denied(await reopened.send('start',{ticket:first.ticket}));
  for(const patch of [{mode:'questions'},{mode:'commission'},{username:'Other'},{world:'another'}])denied(await reopened.send('preview',{...selection,...patch}));
  const ticket=(await reopened.send('preview',selection)).json().preview.ticket;expect(ticket).not.toBe(first.ticket);
  expect(g.start).not.toHaveBeenCalled();expect((await reopened.send('start',{ticket})).json().phase).toBe('running');
  expect(g.start).toHaveBeenCalledTimes(1);await reopened.send('stop');
});

it('will not issue login or reveal a child after an ambiguous stop or dirty reopen',async()=>{
  const child=fakeChild();child.stop.mockRejectedValue(Error(privateValue));
  const f=await open({start:async()=>child});const {send}=await f.pair();
  const ticket=(await send('preview',selection)).json().preview.ticket;
  expect((await send('start',{ticket})).json().phase).toBe('running');
  denied(await send('stop'));
  for(const {send:request} of [{send},await (await open({blocked:true,saved:selection})).pair()]) {
    const status=await request('status');expect(status.json().phase).toBe('blocked');
    expect(status.body).not.toContain(childCode);expect(status.body).not.toContain(privateValue);
    denied(await request('preview',selection));denied(await request('start',{ticket}));
  }
  expect(child.stop).toHaveBeenCalledTimes(1);expect(f.start).toHaveBeenCalledTimes(1);
});

it('rechecks installation fingerprint and never serializes internal exceptions or leaves reusable authority',async()=>{
  let fingerprint='before';const f=await open({prepare:()=>{if(!fingerprint)throw Error(privateValue);return fingerprint;}});
  const {send}=await f.pair();const ticket=(await send('preview',selection)).json().preview.ticket;
  fingerprint='after';denied(await send('start',{ticket}));fingerprint='before';denied(await send('start',{ticket}));
  fingerprint='';const r=await send('preview',selection);expect(r.body).not.toContain(privateValue);
  expect(f.start).not.toHaveBeenCalled();
});
