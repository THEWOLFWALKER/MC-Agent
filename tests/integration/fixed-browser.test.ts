import { expect, it, vi } from 'vitest';
import { open } from './commission-port-fixture.js';
import { createControlServer } from '../../src/server/index.js';

// Faults on the response leg only. An interrupted approval can have already crossed the dispatch gate.
it.runIf(process.platform==='linux' && process.env.PLAYER_COMMISSION_BROWSER==='1').each([
  ['propose','first'],['propose','full'],['propose','half'],
  ['approve','first'],['approve','full'],['approve','half'],
] as const)('fixed %s loses %s response: one receipt, no reissue', async (endpoint, fault)=>{
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({executablePath:process.env.FEC_SETUP_TEST_CHROMIUM ?? '/usr/bin/chromium', args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  const send = vi.fn(async()=>{throw Error('unexpected model transport')});
  vi.stubGlobal('fetch',send);
  try {
    const f = await open({factory:true,fixed:true});
    const app = createControlServer(f.runtime!,{pairing:true,pairingCode:'a'.repeat(40),setupManaged:true,webRoot:'./dist/web',playerCommission:{port:f.port,config:{fixed:true}}});
    const prefix='/api/v1/player-commission/', stop=prefix+endpoint;
    const clients:string[]=[],receipts:string[]=[];
    let lost=0;
    app.server.on('request',(req,res)=>{
      if(req.url?.startsWith(prefix) && req.method==='POST')receipts.push(req.url.slice(prefix.length));
      if(req.url===stop && fault==='first') { lost++; res.destroy(); }
    });
    app.addHook('onSend',(req,reply,payload,next)=>{
      if(req.url!==stop || fault==='first') return next(null,payload);
      expect(reply.statusCode).toBe(200);
      lost++;
      reply.hijack();
      const raw=reply.raw;
      if(fault==='full')raw.destroy();
      else {
        const bytes=Buffer.from(String(payload));
        raw.writeHead(200,{'content-type':'application/json','content-length':String(bytes.length)});
        raw.write(bytes.subarray(0,Math.floor(bytes.length/2)),()=>raw.destroy());
      }
    });
    const pulse=setInterval(()=>f.packet('keep_alive',{}),100);
    try {
      await f.runtime!.start();
      const origin=await app.listen({host:'127.0.0.1',port:0});
      const page=await browser.newPage({locale:'zh-CN',serviceWorkers:'block'});
      page.setDefaultTimeout(6000);
      page.on('request',request=>{const path=new URL(request.url()).pathname;if(path.startsWith(prefix))clients.push(path.slice(prefix.length));});
      await page.goto(origin);
      await page.getByLabel('配对码',{exact:true}).fill('a'.repeat(40));
      await page.getByRole('dialog').getByRole('button').click();
      const panel=page.getByRole('region',{name:'固定目标 · 非模型'});
      await page.getByRole('button',{name:'更新状态（不重载）',exact:true}).waitFor();
      const warning=page.getByText(/整页刷新.*即使未使用/).first();
      await warning.waitFor();
      await panel.getByRole('checkbox').check();
      await panel.getByRole('button',{name:'预览固定目标'}).click();
      if(endpoint==='approve') {
        const approve=panel.getByRole('button',{name:'授权一次'});
        await approve.waitFor();
        expect(await approve.isDisabled()).toBe(true);
        expect(await warning.isVisible()).toBe(true);
        expect(f.wire).not.toHaveBeenCalled();
        await panel.getByRole('checkbox').check();
        await approve.click();
      }
      await panel.getByRole('status').filter({hasText:'请查询委托记录，不要重复发送'}).waitFor();
      expect(await warning.isVisible()).toBe(true);
      expect(await panel.getByRole('checkbox').count()).toBe(0);
      expect(lost).toBe(1);
      await page.close();
      const expected=endpoint==='approve'?['propose','approve']:['propose'];
      for(const seen of [clients,receipts]){
        expect(seen.filter(s=>s!=='cancel')).toEqual(expected);
        expect(seen.filter(s=>s==='cancel').length).toBeLessThanOrEqual(1);
      }
      expect(send).not.toHaveBeenCalled();
      const sent=f.wire.mock.calls.map(([n,p])=>[n,p.status]);
      if(endpoint==='propose') expect(sent).toEqual([]);
      else if(fault!=='first') expect(sent).toEqual([['block_dig',0],['block_dig',2]]);
      else expect(sent.length).toBeLessThanOrEqual(2);
      expect(f.runtime!.store.listEffects().length).toBeLessThanOrEqual(1);
    } finally { clearInterval(pulse);await app.close(); }
  } finally {vi.unstubAllGlobals();await browser.close();}
},20000);

// Keep the status feed live; stall only one read on the original document.
it.runIf(process.platform==='linux' && process.env.PLAYER_COMMISSION_BROWSER==='1').each(['initial','after approval'])(
  'fixed record %s: stalled body unlocks manual lookup but never another write', async phase=>{
    const { chromium }=await import('@playwright/test');
    const browser=await chromium.launch({executablePath:process.env.FEC_SETUP_TEST_CHROMIUM ?? '/usr/bin/chromium',
      args:['--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const send=vi.fn(async()=>{throw Error('unexpected model transport')});
    vi.stubGlobal('fetch',send);
    try {
      const f=await open({factory:true,fixed:true});
      const app=createControlServer(f.runtime!,{pairing:true,pairingCode:'a'.repeat(40),setupManaged:true,webRoot:'./dist/web',playerCommission:{port:f.port,config:{fixed:true}}});
      const path='/api/v1/player-commission', initial=phase==='initial', stalled=initial?1:2;
      const writes:string[]=[];
      let reads=0,polls=0,closed=false;
      app.addHook('onSend',(req,reply,payload,next)=>{
        if(req.url==='/api/v1/status' && reply.statusCode===200 && reads===stalled) polls++;
        if(req.url.startsWith(path+'/')) writes.push(req.url.slice(path.length+1));
        if(req.url===path+'/approve') {reply.hijack();reply.raw.destroy();return;}
        if(req.url!==path || ++reads!==stalled) return next(null,payload);
        expect(reply.statusCode).toBe(200);
        reply.hijack();
        reply.raw.on('close',()=>{closed=true;});
        reply.raw.writeHead(200,{'content-type':'application/json','content-length':Buffer.byteLength(String(payload))});
        reply.raw.write('{');
      });
      const pulse=setInterval(()=>f.packet('keep_alive',{}),100);
      try {
        await f.runtime!.start();
        const origin=await app.listen({host:'127.0.0.1',port:0});
        const page=await browser.newPage({locale:'zh-CN',serviceWorkers:'block'});
        page.setDefaultTimeout(6500);
        await page.goto(origin);
        await page.getByLabel('配对码',{exact:true}).fill('a'.repeat(40));
        await page.getByRole('dialog').getByRole('button').click();
        const panel=page.getByRole('region',{name:'固定目标 · 非模型'});
        const check=panel.getByRole('button',{name:'查询结果'});
        if(!initial) {
          await panel.getByRole('checkbox').check();
          await panel.getByRole('button',{name:'预览固定目标'}).click();
          await panel.getByRole('checkbox').check();
          await panel.getByRole('button',{name:'授权一次'}).click();
          await check.click();
        }
        await panel.getByRole('status').filter({hasText:'正在查询委托记录'}).waitFor();
        await page.getByRole('button',{name:'更新状态（不重载）',exact:true}).click();
        await page.waitForTimeout(4800);
        expect(reads).toBe(stalled);expect(polls).toBeGreaterThan(0);
        expect(await check.isVisible()).toBe(true);expect(closed).toBe(true);
        expect(await panel.getByRole('status').innerText()).toContain('结果未确认');
        expect(await panel.getByRole('checkbox').count()).toBe(0);
        await check.click();
        if(initial) {
          await panel.getByRole('checkbox').waitFor();
          expect(await panel.getByRole('button',{name:'预览固定目标'}).isDisabled()).toBe(true);
        } else {
          await panel.getByRole('status').filter({hasText:'协议记录显示泥土'}).waitFor();
          expect(await panel.getByRole('checkbox').count()).toBe(0);
        }
        expect(reads).toBe(stalled+1);
        expect(writes).toEqual(initial?[]:['propose','approve']);
        expect(f.wire.mock.calls.map(([n,p])=>[n,p.status])).toEqual(initial?[]:[['block_dig',0],['block_dig',2]]);
        expect(send).not.toHaveBeenCalled();
      } finally {clearInterval(pulse);await browser.close();app.server.closeAllConnections();await app.close();}
    } finally {vi.unstubAllGlobals();await browser.close();}
  },20000);
