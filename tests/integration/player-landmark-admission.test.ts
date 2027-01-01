import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { open } from './helpers/candidate-inventory.js';
import { createControlServer, type ControlServerOptions } from '../../src/server/index.js';

it('rejects ambient, invalid or non-inventory landmark permission', async () => {
  const { runtime } = await open();
  for (const extra of [{}, {setupManaged:true}, {playerInventory:true}, {playerLandmarkPort:0}, {playerLandmarkPort:true}]) {
    expect(() => createControlServer(runtime, { playerLandmarkPort:25565, ...extra } as ControlServerOptions)).toThrow('player-landmark-configuration-invalid');
  }
});

it.each([false,true])('gates the one private slot behind inventory launch=%s and fresh write credentials', async enabled => {
  const { runtime, root, write } = await open();
  const webRoot = join(root,'web'); mkdirSync(webRoot); writeFileSync(join(webRoot,'index.html'),'<html><div id="root"></div></html>');
  const code = '5'.repeat(40), local = {host:'127.0.0.1:4040',origin:'http://127.0.0.1:4040'};
  const options={playerInventory:true,setupManaged:true,webRoot,pairing:true,pairingCode:code} as const;
  if (enabled) expect(()=>createControlServer(runtime,{...options,playerLandmarkPort:25565})).toThrow();
  const app=createControlServer(runtime,{...options,...(enabled && {playerLandmarkPort:12345})});
  try {
    const pair=await app.inject({method:'POST',url:'/api/v1/pair',headers:local,payload:{code}});
    if(enabled) expect(pair.json().landmarkToken).toMatch(/^[a-f0-9]{48}$/);
    else expect(pair.json()).not.toHaveProperty('landmarkToken');
    const token=pair.cookies[0]!, headers={...local,cookie:`${token.name}=${token.value}`,'x-csrf-token':pair.json().csrfToken,
      ...(enabled && {'x-landmark-token':pair.json().landmarkToken})};
    const config=(await app.inject({url:'/api/v1/config',headers})).json();
    expect(config.playerLandmark).toBe(enabled ? true : undefined);
    expect(config).not.toHaveProperty('playerLandmarkPort');
    const post=(op:string, h:Record<string,string|undefined>=headers)=>app.inject({method:'POST',url:'/api/v1/player-landmark/'+op,headers:Object.fromEntries(Object.entries(h).filter(([,value])=>value!==undefined)),
      payload:{context:runtime.bridge.context,confirmSameSave:true}});
    for(const extra of [{origin:undefined},{origin:'http://127.0.0.1:4041'},{authorization:'Bearer fake'},{'x-csrf-token':'abc'},{'x-csrf-token':undefined},
      {'x-landmark-token':undefined},{'x-landmark-token':pair.json().csrfToken}]) {
      expect((await post('save',{...headers,...extra})).statusCode).toBeGreaterThanOrEqual(400);
    }
    if(enabled){
      expect((await post('distance')).json()).toEqual({state:'empty'});
      expect((await post('save')).json()).toEqual({state:'saved'});
      expect((await post('distance')).json()).toEqual({state:'distance',blocks:0});
    }else for (const op of ['distance','save']) expect((await post(op)).statusCode).toBeGreaterThanOrEqual(400);
    expect(write).not.toHaveBeenCalled();
  }finally{await app.close();}
});
