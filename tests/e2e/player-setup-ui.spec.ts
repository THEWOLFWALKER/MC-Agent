import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Built local assets only. All setup requests use in-memory dummy responses.
const origin = 'http://127.0.0.1:34798';
const code = 'a'.repeat(40), session = 'b'.repeat(48), childCode = 'c'.repeat(40);
const child = { url: 'http://127.0.0.1:34799', code: childCode };
const selection = { version:'26.1', auth:'offline', username:'Player_123456789', world:'w'.repeat(64), port:25565, mode:'inventory', approach:false };
const base = { port:25565, modelAvailable:true };
const button = (page: Page, name:string) => page.getByRole('button',{name,exact:true});
async function fixture(page: Page, scenario = '', zh = false) {
  const posts:string[] = [];
  let state: Record<string,unknown> = { ...base, phase:'idle' }, n = 0;
  if(scenario==='blocked')state={...base,phase:'blocked',modelAvailable:false};
  let finish = () => {};
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    expect(url.origin).toBe(origin); expect(url.search).toBe('');
    if(req.method()==='GET') {
      if(url.pathname==='/favicon.ico') return route.fulfill({status:204});
      expect(url.pathname).toMatch(/^\/(setup\.html|assets\/[\w-]+\.(js|css))$/);
      const type = url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.css')?'text/css':'text/html; charset=utf-8';
      return route.fulfill({contentType:type,body:readFileSync(resolve('dist/web',url.pathname.slice(1)))});
    }
    expect(req.method()).toBe('POST'); expect(req.headers().cookie).toBeUndefined();
    expect(req.headers().origin).toBe(origin);
    const op = url.pathname.split('/').pop()!; posts.push(op);
    const payload = req.postDataJSON();
    if(op==='pair') {
      expect(payload).toEqual({code}); expect(req.headers()['x-setup-session']).toBeUndefined();
      return route.fulfill({json:{session}});
    }
    expect(req.headers()['x-setup-session']).toBe(session);
    if(op==='preview') {
      const expected = scenario==='commission' ? {...selection,mode:'commission',approach:true} : scenario==='questions'?{...selection,mode:'questions'}:selection;
      expect(payload).toEqual(expected);
      if(scenario==='preflight')return route.fulfill({status:400,json:{error:'setup-preflight-failed'}});
      state = {...base,phase:'preview',saved:state.saved,preview:{selection:scenario==='swap'?{...expected,username:'Wrong'}:expected,ticket:String(++n).repeat(48),expiresAt:Date.now()+(scenario==='expire'?1300:59000)}};
    } else if(op==='start') {
      expect(payload).toEqual({ticket:String(n).repeat(48)});
      state = {...base,phase:'running',saved:selection,child:scenario==='bad-url'?{...child,url:child.url+'/?code=unsafe'}:child};
      if(scenario==='lost')return route.abort();
      if(scenario==='delay'){const late=state;await delayed;return route.fulfill({json:late});}
    } else if(op==='cancel') {
      expect(payload).toEqual({ticket:String(n).repeat(48)});state={...base,phase:'idle'};
    } else {
      expect(payload).toEqual({});expect(['status','stop']).toContain(op);
      if(op==='stop')state={...base,phase:'idle',saved:selection};
    }
    return route.fulfill({json:state});
  });
  await page.goto(origin+'/setup.html');
  await expect(page.locator('select')).toHaveCount(0);
  await page.getByLabel(zh?'设置配对码':'Setup code',{exact:true}).fill(code);
  await button(page,zh?'配对':'Pair').click();
  if(scenario==='blocked')return {posts,finish};
  await expect(page.locator('select')).toHaveValue('inventory');
  await page.getByLabel(zh?'玩家名':'Player name',{exact:true}).fill(selection.username);
  await page.getByLabel(zh?'世界标签':'World label',{exact:true}).fill(selection.world);
  return { posts, finish };
}

test.use({locale:'en-US'});
test('blocked setup explains possible causes without diagnosing corruption',async({page})=>{
  const {posts}=await fixture(page,'blocked');const alert=page.getByRole('alert');
  await expect(alert).toContainText('--api-key-file');await expect(alert).toContainText('runtime');
  await expect(alert).not.toContainText(/corrupt|damaged/i);await expect(button(page,'Start')).toHaveCount(0);
  expect(posts).toEqual(['pair','status']);
});
test('question preview names both disclosures before login',async({page})=>{
  const {posts}=await fixture(page,'questions');await page.locator('select').selectOption('questions');
  await button(page,'Preview').click();await expect(button(page,'Start')).toBeEnabled();
  await expect(page.locator('body')).toContainText('all inventory item IDs and counts');
  await expect(page.locator('body')).toContainText('absolute position');
  expect(posts).toEqual(['pair','status','preview']);
});
test('movement has a separate opt-in and preview cannot authorize digging',async({page})=>{
  const {posts}=await fixture(page,'commission');
  await page.locator('select').selectOption('commission');
  await expect(page.getByRole('checkbox')).not.toBeChecked();await page.getByRole('checkbox').check();
  await button(page,'Preview').click();await expect(button(page,'Start')).toBeEnabled();
  await expect(page.locator('body')).toContainText('Digging needs separate approval');
  await expect(page.locator('body')).toContainText('only your exact text');
  await expect(page.locator('body')).toContainText('Return may fail');
  expect(posts).toEqual(['pair','status','preview']);
});
for(const scenario of ['preflight','swap'])test(`no launch on ${scenario}`,async({page})=>{
  const {posts}=await fixture(page,scenario);
  await button(page,'Preview').click();await expect(page.getByRole('alert')).toBeVisible();
  await expect(button(page,'Start')).toHaveCount(0);
  if(scenario==='swap')await expect(button(page,'Check status')).toBeVisible();
  expect(posts).toEqual(['pair','status','preview']);
});
test('single-use, explicit reopen and no persistent credential',async({page})=>{
  const {posts}=await fixture(page);
  await page.locator('select').selectOption('commission');
  await page.getByRole('checkbox').check();
  await page.locator('select').selectOption('inventory');
  await button(page,'Preview').click();await button(page,'Cancel').click();
  await button(page,'Preview').click();await button(page,'Start').click();
  await expect(page.getByRole('link')).toHaveAttribute('href',child.url);
  await expect(page.locator('body')).not.toContainText(childCode);
  await button(page,'Show pairing code').click();await expect(page.locator('body')).toContainText(childCode);
  expect(await page.evaluate(()=>localStorage.length+sessionStorage.length)).toBe(0);
  await button(page,'Stop').click();await expect(page.locator('body')).not.toContainText(childCode);
  await expect(page.getByLabel('Player name')).toBeDisabled();
  await button(page,'Preview').click();await expect(button(page,'Reconnect')).toBeEnabled();
  expect(posts).toEqual(['pair','status','preview','cancel','preview','start','stop','preview']);
  await button(page,'Reconnect').click();await expect(page.getByRole('link')).toBeVisible();
  expect(posts.filter(x=>x==='start')).toHaveLength(2);
});
for(const scenario of ['lost','bad-url','delay','expire']) test(scenario,async({page})=>{
  const {posts,finish}=await fixture(page,scenario);
  await button(page,'Preview').click();await expect(button(page,'Start')).toBeVisible();
  if(scenario==='expire'){
    await expect(button(page,'Start')).toHaveCount(0);expect(posts).not.toContain('start');return;
  }
  await button(page,'Start').click();await expect.poll(()=>posts.includes('start')).toBe(true);
  if(scenario==='delay'){
    await button(page,'Stop').click();finish();await expect(button(page,'Preview')).toBeVisible();
  }else{
    await expect(page.getByRole('alert')).toBeVisible();await expect(button(page,'Start')).toHaveCount(0);
    await expect(page.getByRole('link')).toHaveCount(0);
    if(scenario==='lost'){await button(page,'Check status').click();await expect(page.getByRole('link')).toHaveAttribute('href',child.url);}
  }
  expect(posts.filter(x=>x==='start')).toHaveLength(1);
});
for(const locale of ['zh-CN','en-US'])test.describe(locale,()=>{
  test.use({locale});
  test('long fields fit and stop remains reachable',async({page},info)=>{
    const zh=locale==='zh-CN';await fixture(page,'',zh);
    await button(page,zh?'预览':'Preview').click();await expect(button(page,zh?'开始':'Start')).toBeVisible();
    for(const [width,height,font] of [[1024,768,16],[768,420,16],[360,740,16],[360,360,24]]){
      await page.setViewportSize({width,height});await page.evaluate(px=>document.documentElement.style.fontSize=px+'px',font);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      if(process.env.SETUP_LAYOUT_CAPTURE)await page.screenshot({path:info.outputPath(`${locale}-${width}-${height}.png`)});
    }
    await button(page,zh?'开始':'Start').click();await page.getByRole('link').waitFor();
    await button(page,zh?'显示配对码':'Show pairing code').click();await page.evaluate(()=>scrollTo(0,document.body.scrollHeight));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await expect(button(page,zh?'停止':'Stop')).toBeInViewport({ratio:1});
  });
});
