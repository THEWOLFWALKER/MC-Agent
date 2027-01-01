import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Built client plus synthetic local routes. No real login, provider or game.
const profile='minecraft-26.1-candidate', origin='http://127.0.0.1:32147';
const provider={configured:false,networkEnabled:false};
async function fixture(page:Page, marker=true, managed?:'playerReadonly'|'playerCommission') {
  const context={serverProfileId:profile,accountId:'LocalPlayer',worldGenerationId:'world_'+'w'.repeat(58),dimension:'minecraft:overworld',connectionEpoch:'c1',bodyEpoch:'b1'};
  const status={context,state:'running',session:{state:'running',clientState:'ready'},paused:false,stopping:false,inventory:2,
    observation:{mode:'3d',threeDimensional:true,source:'observed-server',freshness:'current',gap:false,revision:'r1'}};
  const config: Record<string,unknown>={profile,pairing:true,playerInventory:true};
  if(managed){delete config.playerInventory;config.setupManaged=true;config[managed]={provider:'openai',endpointHost:'laneai.dev',model:'deepseek-v4.1-flash-1214'};}
  const api:Record<string,unknown>={config,provider,capabilities:{profile,provider,inputsEnabled:false,skills:[]},status,goals:[],places:[],executions:[],'effects?limit=100':{items:[]}};
  const calls:string[]=[],background:string[]=[];let paired=false;
  const unavailable = new Set<string>();
  const sample:{items:{item:string;count:number}[];equipment?:unknown;vitals?:unknown}={items:[{item:'dirt',count:2}]};
  await page.addInitScript(()=>{window.EventSource=class extends EventTarget {
    constructor(){super();Object.assign(window,{fixtureStream:this});setTimeout(()=>this.dispatchEvent(new Event('init')),5);this.addEventListener('init',()=>this.onopen?.());}
    onopen?:()=>void;close(){}
  } as unknown as typeof EventSource;});
  await page.route('**/*', async route=>{
    const r=route.request(),url=new URL(r.url()),path=url.pathname+url.search;
    expect(url.origin).toBe(origin);
    if(path==='/'){
      const html=readFileSync(resolve('dist/web/index.html'),'utf8');
      const marked=managed?html.replace('<html ','<html data-setup-managed="true" '):html.replace('id="root"','id="root" data-player-inventory="true"');
      return route.fulfill({contentType:'text/html; charset=utf-8',body:marker?marked:html});
    }
    if(/^\/assets\/[\w-]+\.(css|js)$/.test(path))return route.fulfill({contentType:path.endsWith('.js')?'text/javascript':'text/css',body:readFileSync(resolve('dist/web'+path))});
    if(path==='/favicon.ico')return route.fulfill({status:204});
    if (r.method()==='GET' && !url.searchParams.has('view')) background.push(path.slice(8));
    if(r.method()!=='GET'||path.includes('view=')||!Object.hasOwn(api,path.slice(8)))calls.push(path);
    if(path==='/api/v1/pair'){paired=true;return route.fulfill({json:{paired:true,expiresInMs:60000,csrfToken:'a'.repeat(48),...(config.playerLandmark===true && {landmarkToken:'b'.repeat(48)})}});}
    if(!paired)return route.fulfill({status:401,json:{}});
    if (unavailable.has(path.slice(8))) return route.fulfill({status:503,json:{}});
    if(managed && path==='/api/v1/player-commission' && r.method()==='GET')return route.fulfill({json:{state:'ready'}});
    if(path==='/api/v1/status?view=inventory')return route.fulfill({json:{...status,inventoryView:{state:'complete',scope:'player-5-45',revision:status.observation.revision,...sample}}});
    if(Object.hasOwn(api,path.slice(8)))return route.fulfill({json:api[path.slice(8)]});
    return route.abort();
  });
  await page.goto(origin);await page.getByRole('dialog').waitFor();
  return {config,status,calls,sample,background,unavailable,pair:async()=>{const field=page.locator('input[type=password]');await field.fill('dummy');await field.press('Enter');}};
}
const consoleOnly=['goals','places','effects?limit=100','executions'];
test.describe('plank identification',()=>{
  test.use({locale:'zh-CN',viewport:{width:360,height:800}});
  test('matches the Chinese name to its ID in stock, equipment and totals',async({page})=>{
    const f=await fixture(page);f.config.setupManaged=true;
    const pairs=[['spruce','云杉木板'],['birch','白桦木板'],['jungle','丛林木板'],['acacia','金合欢木板'],['dark_oak','深色橡木木板'],
      ['pale_oak','苍白橡木木板'],['oak','橡木木板'],['mangrove','红树木板'],['cherry','樱花木板']];
    f.sample.items=[...pairs.map(([id],i)=>({item:`${id}_planks`,count:i+1})),{item:'test_planks',count:18}];
    f.status.inventory=63;
    f.sample.equipment={head:null,chest:null,legs:null,feet:null,offhand:{item:'dark_oak_planks',count:2}};
    await f.pair();await page.getByRole('button',{name:'查看背包'}).click();
    await page.getByRole('button',{name:'算一张工作台还差多少木板'}).click();
    const report=page.getByRole('region',{name:'木板数量'});
    const area=page.locator('.inventory');
    await expect(report.locator('code')).toHaveCount(9);
    for(const [index,[id,name]] of pairs.entries()) {
      const match=page.getByText(`${id}_planks`,{exact:true});
      await expect(area.locator('li').filter({has:match})).toHaveText(`${name}${id}_planks${index+1}`);
      await expect(report.locator('div').filter({has:match})).toContainText(`${name}${id}_planks`);
    }
    await expect(area.locator('[data-slot="offhand"]')).toContainText('深色橡木木板dark_oak_planks');
    await expect(report).toContainText('dark_oak_planks已有 3 · 还差 1');
    await expect(report).not.toContainText('test_planks');
    await expect(area.locator('li').last()).toHaveText('test_planks18');
    expect(await area.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await page.setViewportSize({width:320,height:660});
    const fit=await area.locator('.kv-row,li').evaluateAll(rows=>rows.every(row=>{
      const [left,right]=Array.from(row.children,el=>el.getBoundingClientRect());
      return left.right<=right.left && right.right<=320 && left.left>=0 && row.scrollWidth<=row.clientWidth;
    }));
    expect(fit).toBe(true);
    expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
  });
});
for(const scenario of ['mixed','offhand','two','logs','missing','stale','pair','revoked']) test(`workbench stock: ${scenario}`,async({page})=>{
  const f=await fixture(page);f.config.setupManaged=true;
  const oak=(count:number)=>({item:'oak_planks',count});
  const birch=(count:number)=>({item:'birch_planks',count});
  const offhand=scenario==='offhand'?oak(1):null;
  if(scenario!=='missing') f.sample.equipment={head:null,chest:null,legs:null,feet:null,offhand};
  f.sample.items=scenario==='mixed'?[oak(2),birch(2)]:scenario==='two'?[oak(4),birch(7)]
    :scenario==='logs'?[{item:'oak_log',count:8}]:[oak(4)];
  f.status.inventory=f.sample.items.reduce((n,i)=>n+i.count,0);
  await f.pair();await page.getByRole('button',{name:'View inventory'}).click();
  const check=page.getByRole('button',{name:'Check planks for one crafting table'});
  const report=page.getByRole('region',{name:'Plank counts'});
  await expect(page.locator('.inventory li')).toHaveCount(f.sample.items.length);
  await expect(report).toHaveCount(0);
  if(scenario==='missing') {await expect(check).toHaveCount(0);return;}
  await expect(check).toBeVisible({timeout:1100});
  if(scenario==='pair') await page.evaluate(()=>sessionStorage.clear());
  await check.click();
  if(scenario==='pair') {await expect(report).toHaveCount(0);return;}
  await expect(report).toContainText('Not a recipe or unlock check');
  if(scenario==='mixed') {await expect(report).toContainText('oak_planks2 · need 2');await expect(report).toContainText('birch_planks2 · need 2');}
  if(scenario==='offhand') {
    await expect(report).toContainText('oak_planks3 · need 1');
    await page.getByRole('button',{name:'Refresh inventory'}).click();
    await expect(report).toHaveCount(0);await expect(check).toBeVisible({timeout:1000});
    await check.click();await expect(report).toContainText('oak_planks3 · need 1');
  }
  if(scenario==='two') {await expect(report).toContainText('oak_planks4 · need 0');await expect(report).toContainText('birch_planks7 · need 0');}
  if(scenario==='logs') await expect(report).toContainText('No listed planks');
  if(scenario==='stale'||scenario==='revoked') {
    if(scenario==='stale') await page.evaluate(()=>{const now=Date.now();Date.now=()=>now+10500;});
    else await page.evaluate(()=>sessionStorage.clear());
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
  } else await page.getByRole('button',{name:'Hide inventory'}).click();
  await expect(report).toHaveCount(0);expect(f.calls).toEqual(['/api/v1/pair',...Array(scenario==='offhand'?2:1).fill('/api/v1/status?view=inventory')]);
});
for (const order of ['crossed','normal','failed','twice']) test(`first bag pairing: HTTP and initial snapshot ${order}`,async({page})=>{
  const f=await fixture(page);
  Object.assign(f.config,{setupManaged:true,firstBag:true});
  const open=page.getByRole('button',{name:'View inventory',exact:true});
  const releases:(()=>void)[]=[];
  let reads=0;
  await page.route('**/api/v1/status',async route=>{
    reads++;
    if(reads<=2) await new Promise<void>(ok=>releases.push(ok));
    await route.fallback();
  });
  await page.evaluate(()=>{Object.assign(window,{beforePair:(window as any).fixtureStream});});
  try {
    await f.pair();
    await page.waitForFunction(()=> (window as any).fixtureStream !== (window as any).beforePair);
    await expect.poll(()=>releases.length).toBe(1);
    const snapshot=(cursor:string)=>page.evaluate(data=>{
      const stream=(window as {fixtureStream?:EventTarget}).fixtureStream!;
      stream.dispatchEvent(new MessageEvent('snapshot',{lastEventId:`boot:${data.cursor}`,data:JSON.stringify(data)}));
    },{...f.status,cursor,gap:false,executionsTotal:0});
    await page.evaluate(()=>{Object.assign(window,{pairedStream:(window as any).fixtureStream});});
    if(order!=='normal') await snapshot('1');
    await expect(open).toHaveCount(0);
    if(order==='failed') f.unavailable.add('status');
    releases[0]();
    if(order==='crossed'||order==='twice') {
      await expect.poll(()=>releases.length,{timeout:900}).toBe(2);
      await expect(open).toHaveCount(0);
      if(order==='twice') await snapshot('2');
      releases[1]();
    }
    if(order==='normal'||order==='crossed') await expect(open).toBeEnabled({timeout:700});
    await page.waitForTimeout(250);
    if(order==='failed'||order==='twice') await expect(open).toHaveCount(0);
    expect(await page.evaluate(()=>(window as any).pairedStream===(window as any).fixtureStream)).toBe(true);
    expect(f.calls).toEqual(['/api/v1/pair']);expect(reads).toBe(order==='normal'||order==='failed'?1:2);
  } finally {for(const release of releases) release();}
});
for(const variant of ['late','moved','aged']) test(`same save landmark ${variant} does not imply current distance`,async({page})=>{
  const f=await fixture(page);
  Object.assign(f.config,{setupManaged:true,playerLandmark:true});
  function pose(x:number,y:number,z:number,revision:string) {
    f.status.observation.revision=revision;
    Object.assign(f.status,{body:{...f.status.observation,legacy2d:false,supported:true,context:f.status.context,dimension:f.status.context.dimension,x,y,z,pose:{x,y,z}}});
  }
  pose(-1.25,8,-5.75,'45');
  let count=0,release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/v1/player-landmark/distance',async route=>{
    const request=++count;
    if(request===1&&variant==='late') await held;
    await route.fulfill({json:{state:'distance',blocks:request===1?7:0}});
  });
  await f.pair();
  const panel=page.getByRole('region',{name:'Landmark and distance'}), confirm=panel.getByRole('checkbox');
  const check=panel.getByRole('button',{name:'Check distance'}), old=panel.getByText(/7 blocks/);
  await confirm.check();await check.click();await expect.poll(()=>count).toBe(1);
  if(variant!=='late') await expect(old).toBeVisible();
  if(variant==='aged') {
    pose(-1.02,8,-5.2,'46');
    const next=page.waitForResponse(origin+'/api/v1/status');await page.getByRole('button',{name:'Refresh',exact:true}).click();await next;
    await expect(old).toBeVisible();
    await page.waitForTimeout(10300);
  }
  else {
    pose(.5,5,.5,'46');
    const refresh=page.getByRole('button',{name:'Refresh',exact:true});
    const next=page.waitForResponse(origin+'/api/v1/status');await refresh.click();await next;await expect(refresh).toBeEnabled();
  }
  release();await page.waitForTimeout(250);
  await expect(old).toHaveCount(0,{timeout:500});expect(count).toBe(1);
  if(variant!=='late') await expect(panel.getByRole('button',{name:'Save current foot cell'})).toHaveCount(0);
  await expect(confirm).not.toBeChecked();await expect(check).toBeDisabled();
  if(variant!=='aged') {
    await confirm.check();await check.click();await expect(panel.getByText(/0 blocks/)).toBeVisible();
    expect(count).toBe(2);
  }
});
test('a working cookie cannot dismiss an unconfirmed pair in this document',async({page})=>{
  const f=await fixture(page);
  await page.route('**/api/v1/pair',async route=>{
    await route.fulfill({status:200,json:{csrfToken:true}});
  });
  for(const name of ['status','capabilities','provider','config']) {
    await page.route(`**/api/v1/${name}`,route=>route.fulfill({json:name==='status'?f.status:name==='config'?f.config:name==='provider'?provider:{profile,provider,inputsEnabled:false,skills:[]}}));
  }
  const tick=page.waitForResponse(`${origin}/api/v1/config`);
  await f.pair();await tick;
  await expect(page.getByRole('alert')).toContainText('Do not resend');
  await expect(page.getByRole('button',{name:'View inventory'})).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem('furevercraft.csrf'))).toBeNull();
});
test('duplicate pairing submissions in one task cannot retire the winning response',async({page})=>{
  const f=await fixture(page);
  const input=page.locator('input[type=password]'); await input.fill('dummy');
  await input.evaluate(node=>{const form=node.closest('form')!; form.requestSubmit();form.requestSubmit();});
  await expect(page.getByRole('button',{name:'View inventory'})).toBeEnabled();
  expect(f.calls).toEqual(['/api/v1/pair']);
});
test('explicit wrong code allows manual correction without retaining the first code',async({page})=>{
  const f=await fixture(page);
  await page.route('**/api/v1/pair',route=>route.fulfill({status:401,json:{error:{code:'pairing-code-invalid'}}}),{times:1});
  await f.pair();
  await expect(page.getByRole('alert')).toContainText('Incorrect pairing code');
  const input=page.locator('input[type=password]');await expect(input).toHaveValue('');await expect(input).toBeEnabled();
  await f.pair();await expect(page.getByRole('button',{name:'View inventory'})).toBeEnabled();
  expect(f.calls).toEqual(['/api/v1/pair']);
});
for(const fault of ['lost','used','expired','redirect','unexpected'] as const) test(`no automatic or accidental pairing replay after ${fault}`,async({page})=>{
  const f=await fixture(page);let requests=0;
  await page.route('**/api/v1/pair',route=>{
    requests++;
    if(fault==='lost')return route.abort();
    if(fault==='redirect')return route.fulfill({status:307,headers:{location:'/api/v1/status'}});
    if(fault==='unexpected')return route.fulfill({status:401,json:{error:{code:'pairing-code-invalid'},extra:true}});
    return route.fulfill({status:fault==='used'?409:410,json:{error:{code:`pairing-${fault}`}}});
  });
  await f.pair();
  await expect(page.getByRole('alert')).toContainText('Do not resend');
  const input=page.locator('input[type=password]');await expect(input).toHaveValue('');await expect(input).toBeDisabled();
  await input.evaluate(node=>node.closest('form')!.requestSubmit());
  expect(requests).toBe(1);expect(f.calls).toEqual([]);
});
test('a broken 200 response body is not a successful readiness read',async({page})=>{
  const f=await fixture(page);await f.pair();
  await page.getByRole('button',{name:'View inventory'}).click();
  await expect(page.locator('.inventory li')).toContainText('dirt');
  await page.route('**/api/v1/provider',route=>route.fulfill({status:200,contentType:'application/json',body:'{"configured":'}));
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await refresh.click();await expect(refresh).toBeEnabled();
  await expect(page.getByRole('status')).toContainText('Inventory unavailable',{timeout:1200});
  await expect(page.locator('.inventory li')).toHaveCount(0);
  expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
});
test('a stalled status read cannot pin a stale bag or require browser reload',async({page})=>{
  const f=await fixture(page);await f.pair();
  await page.getByRole('button',{name:'View inventory'}).click();
  await expect(page.locator('.inventory li')).toContainText('dirt');
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve});
  let pending=0;
  await page.route('**/api/v1/status',async route=>{
    pending++;
    await held;
    await route.fulfill({json:{...f.status,stopping:true}}).catch(()=>{});
  });
  const failed=page.waitForEvent('requestfailed',r=>r.url()===origin+'/api/v1/status');
  try {
    await refresh.click();
    await expect(page.locator('.inventory li')).toHaveCount(0,{timeout:7000});
    await failed;
    expect(pending).toBe(1);
    await expect(page.getByRole('status')).toContainText('Inventory unavailable');
    await page.unroute('**/api/v1/status');
    await refresh.click();
    const load=page.getByRole('button',{name:/^(View|Refresh) inventory$/});
    await expect(load).toBeEnabled();
    expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
    await load.click();await expect(page.locator('.inventory li')).toContainText('dirt');
    release(); await refresh.click(); await expect(refresh).toBeEnabled();
    await expect(page.locator('.inventory li')).toContainText('dirt');
  } finally {release();void failed.catch(()=>{});}
});
test('first bag: ordinary SSE retains HTTP readiness but cannot bypass a stream gap',async({page})=>{
  const f=await fixture(page); Object.assign(f.config,{setupManaged:true,firstBag:true});
  f.status.observation.revision='10';
  const open=page.getByRole('button',{name:'View inventory',exact:true});
  await f.pair();await open.click();
  const list=page.locator('.inventory li');await expect(list).toContainText('dirt');
  // Block later status polling so a bad transition cannot repair itself during the assertion.
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/v1/status',async route=>{await hold;await route.fallback();});
  const send=(cursor:string,gap:boolean)=>page.evaluate(data=>{
    const stream=(window as unknown as {fixtureStream:EventTarget}).fixtureStream;
    stream.dispatchEvent(new MessageEvent('snapshot',{lastEventId:`boot:${data.cursor}`,data:JSON.stringify(data)}));
  },{...f.status,cursor,gap,executionsTotal:0});
  try {
    await send('1',false);await expect(list).toContainText('dirt');
    await send('2',true);await expect(list).toHaveCount(0);await expect(open).toHaveCount(0);
    await send('3',false);await expect(open).toHaveCount(0);
    expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
  } finally {release();}
});
test('first bag: identical totals through injury and recovery revoke delayed responses without another read',async({page})=>{
  const f=await fixture(page);
  Object.assign(f.config,{setupManaged:true,firstBag:true});
  const equipment={head:null,chest:null,legs:null,feet:null,offhand:null};
  const frame=(kind:'normal'|'injured',revision:string)=>{
    const injured=kind==='injured';
    const observation={...f.status.observation,revision:injured?'unknown':revision,freshness:injured?'unknown':'current',gap:injured};
    return {...f.status,inventory:injured?undefined:2,observation,
      body:{...observation,dimension:f.status.context.dimension,context:f.status.context}};
  };
  let current=frame('normal','10'),reads=0;
  await page.route('**/api/v1/status',route=>route.fulfill({json:current}));
  let release!:()=>void;
  const delayed=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/v1/status?view=inventory',async route=>{
    const attempt=++reads, captured=current, injured=captured.observation.gap;
    expect(route.request().headers()['x-csrf-token']).toBe(injured?'a'.repeat(48):undefined);
    if(attempt===2) await delayed;
    const revision=injured?'12':captured.observation.revision;
    const slots=injured?{...equipment,offhand:{item:'stone',count:1}}:equipment;
    await route.fulfill({json:{...captured,...(injured?{bagRead:{kind:'injured',revision,total:2,remainingMs:5000}}:{}),
      inventoryView:{state:'complete',scope:'player-5-45',revision,equipment:slots,
        items:[{item:injured?'stone':'dirt',count:2}],...(!injured?{vitals:{health:20,food:18}}:{})}}});
  });
  const open=page.getByRole('button',{name:'View inventory',exact:true});
  const update=page.getByRole('button',{name:'Refresh',exact:true});
  const items=page.locator('.inventory li');
  await f.pair(); await open.click(); await expect(items).toContainText('dirt');
  current=frame('normal','11');await update.click();await expect(update).toBeEnabled();await expect(items).toHaveCount(1);
  await page.getByRole('button',{name:'Refresh inventory'}).click();
  try {
    await expect.poll(()=>reads).toBe(2);
    current=frame('injured','12');await update.click();
    await expect(page.getByText(/State unconfirmed/)).toBeVisible();
    await expect(page.getByText(/injured/i)).toHaveCount(0);
    await expect(open).toBeVisible();await expect(items).toHaveCount(0);
    await expect(page.locator('.vitals')).toHaveCount(0);
    await open.click();await expect(items).toContainText('stone');
    await expect(page.getByRole('alert')).toContainText('Stop now');
    await expect(page.locator('[data-slot=offhand]')).toContainText('stone');
    await expect(page.locator('.vitals')).toHaveCount(0);
    current=frame('normal','13');await update.click();await expect(open).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally { release(); }
  await update.click();await expect(update).toBeEnabled();
  await expect(items).toHaveCount(0);expect(reads).toBe(3);
  await open.click();await expect(items).toContainText('dirt');
  await expect(page.getByText(/Since the previous manual check/)).toHaveCount(0);
});
test('a denied uncertain read cannot lock out healthy cookie-only inventory',async({page})=>{
  const f=await fixture(page);Object.assign(f.config,{setupManaged:true,firstBag:true});
  const observation={...f.status.observation,freshness:'unknown',revision:'unknown',gap:true};
  const gap={...f.status,inventory:undefined,observation,body:{...observation,dimension:f.status.context.dimension,context:f.status.context}};
  let healthy=false;
  await page.route('**/api/v1/status',route=>route.fulfill({json:healthy?f.status:gap}));
  await page.route('**/api/v1/status?view=inventory',route=>{
    expect(route.request().headers()['x-csrf-token']).toBe(healthy?undefined:'a'.repeat(48));
    return healthy?route.fallback():route.fulfill({status:403,json:{}});
  });
  const open=page.getByRole('button',{name:'View inventory',exact:true});
  await f.pair();await open.click();
  await expect(page.getByRole('alert')).toContainText('Stop for safety');
  await page.evaluate(()=>sessionStorage.removeItem('furevercraft.csrf'));
  healthy=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await open.click();await expect(page.locator('.inventory li')).toContainText('dirt');
});
test('unconfirmed manual checks survive same-scope polling and expire without replay',async({page})=>{
  const f=await fixture(page);Object.assign(f.config,{setupManaged:true,firstBag:true});
  const observation={...f.status.observation,freshness:'unknown',revision:'unknown',gap:true};
  const status={...f.status,inventory:undefined,observation,body:{...observation,dimension:f.status.context.dimension,context:f.status.context}};
  await page.route('**/api/v1/status',route=>route.fulfill({json:status}));
  let reads=0,release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/v1/status?view=inventory',async route=>{
    const attempt=++reads;
    if(attempt===1) await pending;
    await route.fulfill({json:{...status,bagRead:{kind:'injured',revision:'15',total:1,remainingMs:attempt===1?9000:800},
      inventoryView:{state:'complete',scope:'player-5-45',revision:'15',items:[{item:attempt===1?'stone':'dirt',count:1}],
        equipment:{head:null,chest:null,legs:null,feet:null,offhand:null}}}});
  });
  const open=page.getByRole('button',{name:'View inventory',exact:true});
  await f.pair();await open.click();
  try {
    await expect.poll(()=>reads).toBe(1);
    const update=page.getByRole('button',{name:'Refresh',exact:true});
    const poll=page.waitForResponse(`${origin}/api/v1/status`);
    await update.click();await poll;await expect(update).toBeEnabled();
    await expect(page.getByText('Checking inventory…')).toBeVisible({timeout:1000});
  } finally {release();}
  await expect(page.locator('.inventory li')).toContainText('stone');
  await expect(page.getByRole('button',{name:'Check planks for one crafting table'})).toHaveCount(0);
  expect(reads).toBe(1);
  await page.getByRole('button',{name:'Refresh inventory'}).click();await expect(page.locator('.inventory li')).toContainText('dirt');
  await expect(page.locator('.inventory li')).toHaveCount(0);
  await expect(page.getByText(/State unconfirmed/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(reads).toBe(2);
});
test('last received vitals are replaced only on manual reads and cleared with inventory',async({page})=>{
  const f=await fixture(page); f.config.setupManaged=true;
  f.sample.equipment={head:null,chest:null,legs:null,feet:null,offhand:null};
  f.sample.vitals={health:20,food:12};
  await f.pair();
  const panel=page.locator('.inventory .vitals');
  await expect(panel).toHaveCount(0);
  await page.getByRole('button',{name:'View inventory'}).click();
  await expect(panel).toContainText('Last received health and hunger (not live)');
  await expect(panel.locator('.kv-value')).toHaveText(['20','12']);
  delete f.sample.vitals; f.status.observation.revision='r2';
  await page.getByRole('button',{name:'Refresh inventory'}).click();
  await expect(panel.locator('.kv-value')).toHaveText(['Unknown','Unknown']);
  await page.getByRole('button',{name:'Hide inventory'}).click();
  await expect(panel).toHaveCount(0);
  expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory','/api/v1/status?view=inventory']);
});
test('four armor slots plus offhand are a breakdown, not five more stacks',async({page})=>{
  const f=await fixture(page); f.config.setupManaged=true;
  const head={item:'iron_helmet',count:1},feet={item:'leather_boots',count:1};
  f.sample.items=[head,feet]; f.sample.equipment={head,chest:null,legs:null,feet,offhand:null};
  await f.pair();await page.getByRole('button',{name:'View inventory'}).click();
  const slots=page.locator('.equipment [data-slot]');
  await expect(slots).toHaveCount(5);await expect(slots).toHaveText([/iron_helmet/,/Empty/,/Empty/,/leather_boots/,/Empty/]);
  await expect(page.locator('.inventory li strong')).toHaveText(['1','1']);
  f.status.observation.revision='r2';f.sample.equipment={head:null,chest:null,legs:null,feet,offhand:head};
  // Unchanged totals are not a new manual read. Replace the snapshot only on explicit refresh.
  await page.getByRole('button',{name:'Refresh inventory'}).click();
  await expect(slots).toHaveText([/Empty/,/Empty/,/Empty/,/leather_boots/,/iron_helmet/]);
  await expect(page.locator('.inventory li strong')).toHaveText(['1','1']);
  await page.getByRole('button',{name:'Hide inventory'}).click();await expect(slots).toHaveCount(0);
  expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory','/api/v1/status?view=inventory']);
});
test('dedicated inventory can open without the four console history routes',async({page})=>{
  const f=await fixture(page);
  for(const url of consoleOnly) f.unavailable.add(url);
  await f.pair();
  const button=page.getByRole('button',{name:'View inventory'});
  await expect(button).toBeEnabled({timeout:3000});
  await button.click();await expect(page.locator('.inventory li')).toContainText('dirt');
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await expect(refresh).toBeEnabled();
  const required=['capabilities','config','provider','status'];
  expect([...new Set(f.background)].sort()).toEqual(required);
  const first=f.background.length;
  const refreshed=required.map(name=>page.waitForResponse(r=>r.url()===`${origin}/api/v1/${name}` && r.ok()));
  await refresh.click();await Promise.all(refreshed);await expect(refresh).toBeEnabled();
  expect(f.background.slice(first).sort()).toEqual(required);
  expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
});
for(const url of ['status','capabilities','provider','config'])test(`dedicated inventory still blocks on missing ${url}`,async({page})=>{
  const f=await fixture(page);await f.pair();
  await page.getByRole('button',{name:'View inventory'}).click();
  await expect(page.locator('.inventory li')).toContainText('dirt');
  f.unavailable.add(url);
  const failed=page.waitForResponse(r=>r.url()===`${origin}/api/v1/${url}` && r.status()===503);
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await refresh.click();await failed;
  await expect(page.getByRole('status')).toContainText('Inventory unavailable');
  await expect(page.locator('.inventory li')).toHaveCount(0);
  f.unavailable.clear();await refresh.click();
  await expect(page.getByRole('button',{name:/^(View|Refresh) inventory$/})).toBeEnabled();
  await expect(page.locator('.inventory li')).toHaveCount(0);
  expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
});
test('two bounded manual reads show additions and removals without inferring action or carrying across a body change',async({page})=>{
  const f=await fixture(page);await f.pair();
  const open=page.getByRole('button',{name:'View inventory'}),load=page.getByRole('button',{name:'Refresh inventory'});
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  const changes=page.locator('div[role=status]').filter({hasText:'Since the previous manual check'});
  await open.click();await expect(page.locator('.inventory li')).toContainText('dirt');
  await load.click();await expect(page.locator('.inventory li')).toContainText('dirt');await expect(changes).toHaveCount(0);
  f.status.inventory=3;f.status.observation.revision='r2';f.sample.items=[{item:'stone',count:3}];
  await refresh.click();await expect(page.locator('.inventory li')).toHaveCount(0);await load.click();
  await expect(changes).toContainText(/dirt.*[-−]2/);await expect(changes).toContainText(/stone.*\+3/);await expect(changes).toContainText('does not prove');
  f.status.context.bodyEpoch='new';f.status.observation.revision='r3';
  await refresh.click();await expect(changes).toHaveCount(0);await load.click();await expect(page.locator('.inventory li')).toContainText('stone');await expect(changes).toHaveCount(0);
  f.status.observation.revision='r4';await load.click();await expect(changes).toContainText('no quantity changes');
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));await expect(changes).toHaveCount(0);
  expect(f.calls).toEqual(['/api/v1/pair',...Array(5).fill('/api/v1/status?view=inventory')]);
});
for(const mode of ['playerReadonly','playerCommission'] as const) for (const marker of [true,false]) {
  test(`setup managed ${mode}, HTML marker ${marker}`,async({page})=>{
    const f=await fixture(page,marker,mode);
    if(marker){
      await expect(page.getByRole('dialog')).toContainText('setup page');
      await expect(page.getByRole('dialog')).not.toContainText('terminal');
    }
    await f.pair();await expect(page.locator('.player-question')).toBeVisible();
    await expect(page.locator('main')).toContainText(/Ctrl\+C.*original terminal.*stop confirmation.*restart/);
    await expect(page.locator('main')).toContainText('Stop on the setup page');
    await page.getByRole('button',{name:'Conversation',exact:true}).click();
    await expect(page.getByRole('button',{name:/^(Confirm stop|Stop|Quit)$/i})).toHaveCount(0);
    await expect(page.locator('main')).toContainText('Stop on the setup page');
    expect(f.calls).not.toContain('/api/v1/commands');
    if(mode==='playerReadonly'){
      await page.evaluate(()=>sessionStorage.clear());await page.reload();
      await expect(page.locator('main')).toContainText('new player code');
      await expect(page.locator('main')).not.toContainText('restart the service');
    }
  });
}
const noControls = async(page:Page)=>{
  await expect(page.locator('nav,textarea,select,.composer,.player-question,.goal-panel')).toHaveCount(0);
  await expect(page.getByRole('button',{name:/pause|stop|resume|goal|send|model|commission|暂停|停止|模型|委托/i})).toHaveCount(0);
};
for(const locale of ['zh-CN','en-US'])test.describe(locale,()=>{
  test.use({locale});
  test('only local manual inventory, no replay on reload',async({page},info)=>{
    const f=await fixture(page);await noControls(page);await f.pair();
    const open=page.getByRole('button',{name:/^(View inventory|查看背包)$/});
    await expect(page.locator('main')).toContainText(locale==='zh-CN'?/原终端.*Ctrl\+C.*停止确认.*启动/:/Ctrl\+C.*original terminal.*stop confirmation.*restart/);
    await expect(open).toBeVisible();await noControls(page);expect(f.calls).toEqual(['/api/v1/pair']);
    await open.click();await expect(page.locator('li')).toContainText('dirt');await expect(page.locator('body')).toContainText('LocalPlayer');
    for(const [width,height,size] of [[1024,768,16],[768,420,16],[360,740,16],[360,360,24]]){
      await page.setViewportSize({width,height});await page.evaluate(v=>document.documentElement.style.fontSize=v+'px',size);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      if(process.env.INVENTORY_ONLY_CAPTURE)await page.screenshot({path:info.outputPath(`${locale}-${width}-${height}.png`)});
    }
    await page.reload();await expect(open).toBeVisible();await noControls(page);await expect(page.locator('li')).toHaveCount(0);
    expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
  });
});
test('config-only mode remains isolated on conflict and withdrawal',async({page})=>{
  const f=await fixture(page,false);await f.pair();const open=page.getByRole('button',{name:'View inventory'});
  await open.click();await expect(page.locator('li')).toContainText('dirt');await noControls(page);
  f.config.playerCommission={provider:'openai',endpointHost:'laneai.dev',model:'deepseek-v4.1-flash-1214'};
  await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('li')).toHaveCount(0);await noControls(page);
  delete f.config.playerInventory;delete f.config.playerCommission;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();await noControls(page);await expect(open).toHaveCount(0);
  expect(f.calls).toEqual(['/api/v1/pair','/api/v1/status?view=inventory']);
});
test('stale observation removes the snapshot instead of reporting empty',async({page})=>{
  const f=await fixture(page);await f.pair();await page.getByRole('button',{name:'View inventory'}).click();
  await expect(page.locator('li')).toContainText('dirt');f.status.observation.freshness='stale';
  await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(page.locator('li')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Inventory is empty');await noControls(page);
});
