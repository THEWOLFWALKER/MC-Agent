import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { open } from './commission-port-fixture.js';
import { createControlServer } from '../../src/server/index.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';

it('uses fresh connections across pairing, status, and a rejected approval',async()=>{
  const { runtime, port, root, wire } = await open({factory:true});
  const webRoot=join(root,'public'), apiKeyFile=join(root,'dummy');
  mkdirSync(webRoot);writeFileSync(join(webRoot,'index.html'),'offline');
  writeFileSync(apiKeyFile,'synthetic',{mode:0o600});
  const app=createControlServer(runtime!,{webRoot,pairing:true,pairingCode:'local',
    playerCommission:{config:{...READONLY_PROVIDER,allowModelNetwork:true,apiKeyFile},port}});
  const sockets=new Set();
  app.server.on('request',r=>sockets.add(r.socket));
  try {
    const origin=await app.listen({host:'127.0.0.1',port:0});
    const connections=[];
    let auth:Record<string,string>={};
    for(const [endpoint,method,body] of [['pair','POST','{"code":"local"}'],['player-commission','GET'],['player-commission/approve','POST','{}']] as const){
      const res=await fetch(`${origin}/api/v1/${endpoint}`,{method,body,headers:{origin,...auth,...(body && {'content-type':'application/json'})},redirect:'error'});
      const data=await res.json();connections.push(res.headers.get('connection'));
      if(endpoint==='pair') auth={cookie:res.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token':data.csrfToken};
      else if(method==='GET') expect(data).toEqual({state:'ready'});
      else expect(res.status).toBe(400);
    }
    expect(connections).toEqual(['close','close','close']);expect(sockets.size).toBe(3);expect(wire).not.toHaveBeenCalled();
  } finally {await app.close();}
});
