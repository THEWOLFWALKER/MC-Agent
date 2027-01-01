import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { open,V } from './commission-port-fixture.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';
import { createControlServer } from '../../src/server/index.js';

// Offline wiring regression: simulated inbound packets and model transport; no game result.
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it.skipIf(process.platform !== 'linux').each([false,true])('step=%s: one authorized request through the dedicated runtime, skill and durable gateway; no second dispatch', async step => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ model:READONLY_PROVIDER.model, choices:[{
    index:0, finish_reason:'tool_calls', message:{role:'assistant',content:null,tool_calls:[{
      type:'function', id:'fixture-only', function:{name:'propose_dirt_gain',arguments:'{}'},
    }]},
  }] }), { status:200, headers:{'Content-Type':'application/json'} }));
  vi.stubGlobal('fetch',fetcher);
  for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','NODE_USE_ENV_PROXY']) vi.stubEnv(name, undefined);
  const fixture = await open({factory:true,step});
  const runtime = fixture.runtime!;
  const root = dirname(runtime.ownership!.databasePath), webRoot = join(root,'web'), apiKeyFile = join(root,'placeholder');
  mkdirSync(webRoot);writeFileSync(join(webRoot,'index.html'),'offline');writeFileSync(apiKeyFile,'not-a-secret',{mode:0o600});
  const server = createControlServer(runtime,{webRoot,pairing:true,pairingCode:'offline',playerCommission:{port:fixture.port,
    config:{...READONLY_PROVIDER,allowModelNetwork:true,apiKeyFile}}});
  try {
    if(runtime.session.state!=='running') await runtime.start();
    const pair = await server.inject({method:'POST',url:'/api/v1/pair',headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000'},payload:{code:'offline'}});
    expect(pair.statusCode).toBe(200);
    const cookie=pair.cookies[0]!;
    const headers = { host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000',cookie:`${cookie.name}=${cookie.value}`,'x-csrf-token':pair.json().csrfToken };
    const url='/api/v1/player-commission', context=runtime.bridge.context, requestId=randomUUID();
    const send=(op:string,args:object)=>server.inject({method:'POST',url:`${url}/${op}`,headers,payload:{context,requestId,...args}});
    const status=async()=> (await server.inject({method:'GET',url,headers})).json();
    expect(await status()).toEqual({state:'ready'});
    const asked = await send('propose',{allowDisclosure:true,question:'再收一块泥土。'});
    const preview = asked.json();
    expect(preview).toMatchObject({state:'preview',requestId,plan:{block:'grass_block',dirtBefore:9}});
    expect(fixture.wire).not.toHaveBeenCalled();
    expect((await send('approve',{previewId:preview.previewId,allowAction:true,target:preview.plan.target})).statusCode).toBe(400);
    const act=()=>send('approve',{previewId:preview.previewId,allowAction:true});
    const physics=setInterval(()=>{
      if(fixture.bot.listenerCount('physicsTick')){
        fixture.bot.entity.position=new V(fixture.wire.mock.calls.length?.5:1.5,5,.5);
        fixture.packet('time',{});fixture.bot.emit('physicsTick');
      }
    },10);
    const result=await act().finally(()=>clearInterval(physics));
    expect(result.json()).toEqual({state:'observed',requestId,plan:preview.plan});
    expect((await act()).statusCode).toBeGreaterThanOrEqual(400);
    await send('propose',{requestId:randomUUID(),allowDisclosure:true,question:'再来一次'});
    expect(await status()).toEqual(result.json());
    expect(fixture.bot.setControlState).toHaveBeenCalledTimes(step?2:0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fixture.wire.mock.calls.map(([name,p])=>[name,p.status])).toEqual([['block_dig',0],['block_dig',2]]);
    expect(runtime.store.listEffects()).toHaveLength(1);
    expect(runtime.store.listEffects()[0]).toMatchObject({status:'confirmed',intent:{kind:'dig',block:'grass_block',...preview.plan.target}});
  } finally { await server.close(); }
});
