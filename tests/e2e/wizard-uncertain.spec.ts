import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { createSetupController } from '../../src/launcher/player-controller.js';
import { createSetupHttp } from '../../src/launcher/player-http.js';

test.use({locale:'en-US'});
for(const mode of ['lost','half','denied','limited','duplicate','extra','accepted']) test(`wizard receipt ${mode}`,async({page})=>{
  const dummy='1'.repeat(40);const received:string[]=[];const replies:number[]=[];let starts=0;
  const controller=createSetupController({port:25653,modelAvailable:false,prepare:()=>{throw Error();},async start(){starts++;throw Error();}});
  const app=await createSetupHttp({controller,code:dummy,webRoot:resolve('dist/web')});
  const addr=app.server.address(); if(!addr||typeof addr==='string')throw Error();
  const origin=`http://127.0.0.1:${addr.port}`;
  app.server.on('request',(req,res)=>{if(req.method==='POST'){received.push(req.url!);res.once('finish',()=>replies.push(res.statusCode));}});
  try {
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await page.addInitScript(which=>{
      const send=window.fetch.bind(window);
      window.fetch=async(url,options)=>{
        const res=await send(url,options);
        if(res.url.endsWith('/setup/v1/pair')&&res.ok){
          if(which==='lost') throw new TypeError();
          if(which==='half') return new Response('{"session":"',{status:200});
          if(which==='accepted') return new Response(await res.text(),{status:202});
          if(which==='extra') return new Response(JSON.stringify({...await res.json(),other:true}));
          if(which==='duplicate') return new Response(`{"session":"invalid",${(await res.text()).slice(1)}`);
        }
        return res;
      };
    },mode);
    await page.goto(origin);
    if(mode==='limited') {
      const refusals=await page.evaluate(async()=>{
        const statuses=[];
        for(let n=0;n<8;n++) statuses.push((await fetch('/setup/v1/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'2'.repeat(40)})})).status);
        return statuses;
      });
      expect(refusals).toEqual(Array(8).fill(403));expect(received).toHaveLength(8);
      received.length=0;replies.length=0;
    }
    const code=page.getByLabel('Setup code',{exact:true});const pair=page.getByRole('button',{name:'Pair',exact:true});
    const value=mode==='denied'?'2'.repeat(40):dummy;
    await code.fill('wrong-length');await code.press('Enter');await expect(pair).toBeDisabled();expect(received).toHaveLength(0);
    await code.fill(value);await pair.click();await expect(page.getByRole('alert')).toBeVisible();
    await page.waitForTimeout(300);expect(received).toEqual(['/setup/v1/pair']);
    const canEnter=await code.isEditable();
    if(canEnter){await code.fill(value);if(await pair.isEnabled())await pair.click();}
    await page.waitForTimeout(250);
    await expect(page.getByRole('alert')).toContainText(/do not resend.*Ctrl\+C.*Stopped/i);
    await expect(code).toBeDisabled();await expect(pair).toBeDisabled();
    expect(replies).toEqual([mode==='denied'?403:mode==='limited'?429:200]);
    expect(starts).toBe(0);expect(controller.status().phase).toBe('idle');
    await app.close(); expect(app.server.listening).toBe(false);
    expect(received).toEqual(['/setup/v1/pair']);
  } finally {if(app.server.listening)await app.close();}
});
