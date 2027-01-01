import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { Selection, SetupHost } from '../../src/launcher/player-contract.js';
import { createSetupController } from '../../src/launcher/player-controller.js';
import { createSetupHttp } from '../../src/launcher/player-http.js';

// Real built React, real HTTP/parser and real controller. No game, credentials, model or spawned process.
const saved: Selection = { auth:'offline', username:'OfflineTest', version:'26.1', world:'qa', port:25132, mode:'inventory', approach:false };
const dummyCode='d'.repeat(40),childCode='e'.repeat(40);
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
test.use({locale:'en-US',serviceWorkers:'block'});

async function wizard(page:Page, reopen:boolean, lost:boolean, exercise:(stats:{posts:string[];starts:Selection[];stops:string[]})=>Promise<void>) {
  const starts:Selection[]=[],stops:string[]=[],posts:string[]=[],unexpected:string[]=[];
  const host:SetupHost={ port:saved.port,modelAvailable:false,...(reopen?{saved}:{}),prepare:()=> 'local-only',
    async start(selection){
      starts.push({...selection});
      return {url:'http://127.0.0.1:25133',code:childCode,exited:new Promise<never>(()=>{}),async stop(){stops.push(selection.username);}};
    } };
  const controller=createSetupController(host);
  const app=await createSetupHttp({controller,code:dummyCode,webRoot:resolve('dist/web')});
  try {
    const addr=app.server.address();
    if(!addr||typeof addr==='string'||addr.address!=='127.0.0.1') throw Error('not local setup');
    const origin=`http://127.0.0.1:${addr.port}`;
    // The browser must send its own Origin and Sec-Fetch-Site. Only hide the response
    // from the app after HTTP success; a failed authorization is not a lost receipt.
    if(lost)await page.addInitScript(()=>{
      const send=window.fetch.bind(window);
      window.fetch=async(input,init)=>{
        const response=await send(input,init);
        if(response.url===location.origin+'/setup/v1/start' && response.ok)throw new TypeError('response lost');
        return response;
      };
    });
    await page.context().route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===origin && !url.search && !url.hash && !url.username && !url.password) {
        if(req.method()==='GET' && /^\/(?:assets\/[\w-]+\.(?:css|js)|favicon\.ico)?$/.test(url.pathname))return route.continue();
        const match=/^\/setup\/v1\/(pair|status|preview|cancel|start|stop)$/.exec(url.pathname);
        if(req.method()==='POST' && match && !req.headers().cookie) {
          posts.push(match[1]);
          return route.continue();
        }
      }
      unexpected.push(req.resourceType());return route.abort();
    });
    await page.goto(origin+'/');
    await expect(page.getByLabel('Setup code',{exact:true})).toBeVisible();
    expect(posts).toEqual([]);expect(starts).toEqual([]);
    await page.getByLabel('Setup code',{exact:true}).fill(dummyCode);await button(page,'Pair').click();
    await expect(page.getByRole('combobox',{name:'Mode',exact:true})).toHaveValue('inventory');
    expect(posts).toEqual(['pair','status']);expect(starts).toEqual([]);
    await exercise({posts,starts,stops});
    expect(unexpected).toEqual([]);expect(await page.context().cookies()).toEqual([]);
    expect(await page.evaluate(()=>[localStorage.length,sessionStorage.length])).toEqual([0,0]);
    expect(page.url()).toBe(origin+'/');
  } finally {await controller.stop().catch(()=>{});await app.close();}
}

test('manual offline join: a lost receipt permits status, not replay; reload grants no authority',async({page})=>{
  await wizard(page,false,true,async({posts,starts,stops})=>{
    await page.getByLabel('Player name',{exact:true}).fill(saved.username);
    await page.getByLabel('World label',{exact:true}).fill(saved.world);
    await button(page,'Preview').click();await button(page,'Cancel').click();
    await button(page,'Preview').click();await expect(button(page,'Start')).toBeEnabled();expect(starts).toEqual([]);
    await button(page,'Start').click();await expect(page.getByRole('alert')).toBeVisible();
    await expect(button(page,'Start')).toHaveCount(0);expect(starts).toEqual([saved]);
    await button(page,'Check status').click();await expect(page.getByRole('link')).toHaveAttribute('href','http://127.0.0.1:25133');
    await expect(page.locator('body')).not.toContainText(childCode);
    await button(page,'Stop').click();await expect(button(page,'Preview')).toBeEnabled();
    expect(stops).toEqual([saved.username]);expect(starts).toEqual([saved]);
    await page.reload();await expect(page.getByLabel('Setup code',{exact:true})).toHaveValue('');
    await expect(page.getByLabel('Player name',{exact:true})).toHaveCount(0);
    expect(posts).toEqual(['pair','status','preview','cancel','preview','start','status','stop']);
  });
});

test('a new wizard with saved identity does not join until explicit reconnect',async({page})=>{
  await wizard(page,true,false,async({posts,starts,stops})=>{
    await expect(page.getByLabel('Player name',{exact:true})).toHaveValue(saved.username);
    await expect(page.getByLabel('World label',{exact:true})).toBeDisabled();
    await button(page,'Preview').click();await expect(button(page,'Reconnect')).toBeEnabled();
    expect(starts).toEqual([]);await button(page,'Reconnect').click();
    await expect(page.getByRole('link')).toHaveAttribute('href','http://127.0.0.1:25133');
    await button(page,'Show pairing code').click();await expect(page.locator('body')).toContainText(childCode);
    await button(page,'Stop').click();await expect(button(page,'Preview')).toBeEnabled();
    await expect(page.locator('body')).not.toContainText(childCode);
    expect(starts).toEqual([saved]);expect(stops).toEqual([saved.username]);
    expect(posts).toEqual(['pair','status','preview','start','stop']);
  });
});
