import { expect } from '@playwright/test';
import { test, answer, identity } from './player-readonly-fixture.js';

const inventory = 'How many oak planks are in my inventory?';
const world = 'What block am I standing on?';
for(const cause of ['undo','late-ime']) test(`retired draft ${cause}`,async({ui,page})=>{
  await ui.pair();ui.state.pending=true;await ui.ask(inventory);
  await ui.question.pressSequentially('privateNext');
  const element=await ui.question.elementHandle();
  ui.status.paused=true;ui.snapshot();await expect(ui.question).toHaveValue('');
  ui.status.paused=false;ui.snapshot();await expect(ui.question).toBeEnabled();
  if(cause==='undo') await ui.question.press('Control+z');
  else await element!.evaluate(el=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(el,'privateNext');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data:'privateNext'}));
  });
  await expect(ui.question).toHaveValue('',{timeout:500});
});

for(const finish of ['answer','cancel','error','denied']) test(`local draft during pending question: ${finish}`,async({ui,page})=>{
  await ui.pair();
  ui.state.pending=true;
  if(finish==='error') ui.state.code=503;
  if(finish==='denied') ui.state.code=403;
  await ui.ask(inventory);
  await expect(ui.question).toBeEditable({timeout:600});
  await ui.question.fill(world);
  await ui.question.press('Control+Enter');
  await expect(ui.cancel).toBeEnabled();await expect(ui.send).toHaveCount(0);
  await expect(ui.consent).toBeDisabled();await expect(ui.consent).not.toBeChecked();
  await ui.refresh();
  expect(ui.requests.map(r=>r.question)).toEqual([inventory]);
  if(finish==='cancel') {
    await ui.cancel.click();await expect.poll(()=>ui.state.closed).toBe(1);ui.state.pending=false;
  } else ui.release();
  await expect(ui.send).toBeDisabled();await expect(ui.consent).not.toBeChecked();
  if(finish==='denied') {await expect(ui.question).toHaveValue('');await expect(ui.question).toBeDisabled();return;}
  await expect(ui.question).toHaveValue(world);
  if(finish==='answer') await expect(ui.reply).toContainText(answer.text);
  await expect(ui.panel).toContainText(/previous question/i);
  expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))).not.toContain(world);
  expect(ui.requests).toHaveLength(1);
  ui.state.code=200;ui.state.result={...answer,text:'Stone.',reads:['world']};
  await ui.consent.check();await ui.send.click();
  await expect(ui.reply).toContainText('Stone.');
  expect(ui.requests.map(r=>r.question)).toEqual([inventory,world]);
  expect(ui.requests[0].requestId).not.toBe(ui.requests[1].requestId);
  await expect(ui.question).toHaveValue('');await expect(ui.consent).not.toBeChecked();
});

test('a canceled reply cannot replace the answer to the independently approved draft',async({ui,page})=>{
  await page.addInitScript(()=>{
    const send=window.fetch.bind(window);
    window.fetch=(url,options)=>String(url).endsWith('/api/v1/player-readonly')
      ?send(url,{...options,signal:undefined}):send(url,options);
  });
  await ui.pair();ui.state.pending=true;
  await ui.ask(inventory);await ui.question.fill(world);await ui.cancel.click();
  await expect(ui.question).toHaveValue(world);await expect(ui.send).toBeDisabled();
  ui.state.pending=false;ui.state.result={...answer,text:'Stone.',reads:['world']};
  await ui.consent.check();await ui.send.click();await expect(ui.reply).toContainText('Stone.');
  const late=page.waitForResponse(r=>r.url().endsWith('/api/v1/player-readonly'));
  ui.release();expect(await (await late).json()).toEqual(answer);
  await page.evaluate(()=>new Promise<void>(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))));
  await expect(ui.reply).toContainText('Stone.');await expect(ui.panel).not.toContainText(answer.text);
  expect(ui.requests.map(r=>r.question)).toEqual([inventory,world]);
});

test('one explicit disclosure per question, no generic model or game action', async ({ ui, page }) => {
  await ui.pair();
  await expect(ui.panel).toBeVisible();
  await expect(page.getByLabel('Describe your goal')).toHaveCount(0);
  for (const detail of ['laneai.dev', 'deepseek-v4.1-flash-1214', 'question as written', 'item IDs and counts',
    'dimension', 'absolute position', 'orientation', 'observed blocks', 'radius 4', '64', '3 model requests',
    '2 reads', 'charges may apply', 'cannot recall']) {
    await expect(ui.panel).toContainText(detail, { ignoreCase: true });
  }
  await ui.question.fill('橡'.repeat(342)); // 1026 UTF-8 bytes, but only 342 characters.
  await expect(ui.panel).toContainText('1024');
  await expect(ui.send).toBeDisabled();
  await ui.question.fill(inventory);
  await expect(ui.send).toBeDisabled();
  await ui.question.press('Control+Enter');
  await expect(ui.consent).not.toBeChecked();
  await ui.consent.check();
  await expect(ui.send).toBeEnabled();
  await ui.question.fill(world);
  await expect(ui.consent).not.toBeChecked();
  await expect(ui.send).toBeDisabled();
  await ui.consent.check();
  await ui.consent.uncheck();
  await expect(ui.send).toBeDisabled();
  expect(ui.requests).toEqual([]);
  await ui.ask(inventory);
  await expect(ui.consent).not.toBeChecked();
  await expect(ui.reply).toContainText(answer.text);
  await expect(ui.reply).toContainText('Inventory');
  await expect(ui.reply).toContainText(/not proof/i);
  const untrusted = 'Stone. ![pixel](/probe) <img src="/pixel"> <a href="/click">click</a>';
  ui.state.result = { ...answer, reads: ['world'], text: untrusted };
  await ui.ask(world);
  await expect(ui.reply).toContainText('Nearby blocks');
  await expect(ui.reply).toContainText(untrusted);
  await expect(ui.reply.locator('a,img,iframe')).toHaveCount(0);
  await expect(ui.reply).not.toContainText(answer.text);
  const uuid = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  expect(ui.requests).toEqual([inventory, world].map(question => ({ requestId: uuid, question, allowDisclosure: true, context: identity })));
  expect(ui.requests[0].requestId).not.toEqual(ui.requests[1].requestId);
  expect(ui.state.inventory).toBe(0);
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  for (const privateText of [inventory, world, answer.text, 'allowDisclosure', '/pixel']) expect(storage).not.toContain(privateText);
});

test('ordinary candidate has local inventory but no question route, cookie alone cannot grant disclosure', async ({ page, ui }) => {
  const mode = ui.config.playerReadonly;
  ui.config.playerReadonly = undefined;
  await ui.pair();
  await expect(ui.panel).toHaveCount(0);
  await page.getByRole('button', { name: 'View inventory' }).click();
  await expect(page.getByRole('region', { name: 'Inventory' })).toContainText('Oak Planks');
  ui.config.playerReadonly = mode;
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator('.stream-state')).toBeVisible();
  await expect(ui.panel).toContainText(/restart the service and pair again/i);
  await expect(ui.send).toBeDisabled();
  await page.getByRole('button', { name: 'View inventory' }).click();
  await expect(page.getByRole('region', { name: 'Inventory' })).toContainText('Oak Planks');
  expect(ui.state.inventory).toBe(2);
  expect(ui.requests).toEqual([]);
});

test('losing the pairing token immediately before click prevents dispatch without waiting for the next poll', async ({ ui, page }) => {
  await ui.pair();
  await ui.question.fill(inventory);
  await ui.consent.check();
  await expect(ui.send).toBeEnabled();
  await ui.send.evaluate(button => {
    sessionStorage.clear();
    (button as HTMLButtonElement).click();
  });
  await expect(ui.panel).toContainText(/restart the service and pair again/i);
  await expect(ui.consent).not.toBeChecked();
  await expect(ui.send).toBeDisabled();
  expect(ui.requests).toHaveLength(0);
});

test('ordinary model, game inputs or changed destination block a previously prepared question', async ({ ui }) => {
  await ui.pair();
  const mode = ui.config.playerReadonly!;
  for (const [target, field, value] of [
    [ui.capabilities, 'inputsEnabled', true], [ui.capabilities.provider, 'networkEnabled', true],
    [ui.capabilities.provider, 'configured', true], [mode, 'endpointHost', 'invalid.localhost'],
  ] as const) {
    await ui.question.fill(world);
    await ui.consent.check();
    await expect(ui.send).toBeEnabled();
    const previous = Reflect.get(target, field);
    Reflect.set(target, field, value);
    await ui.refresh();
    await expect(ui.send).toBeDisabled();
    await expect(ui.consent).not.toBeChecked();
    Reflect.set(target, field, previous);
    await ui.refresh();
    await expect(ui.send).toBeDisabled();
  }
  expect(ui.requests).toHaveLength(0);
});

for (const code of [401, 403]) test(`${code} on submit clears authority even when ordinary reads still succeed`, async ({ ui }) => {
  ui.state.code = code;
  await ui.pair();
  await ui.ask(inventory);
  await expect(ui.panel).toContainText(/restart the service and pair again/i);
  await ui.refresh();
  await expect(ui.send).toBeDisabled();
  await expect(ui.reply).toHaveCount(0);
  await expect(ui.consent).not.toBeChecked();
  expect(ui.requests).toHaveLength(1);
});

test('cancel closes the HTTP request and failure never retries, falls back, or reuses a prior answer', async ({ ui, page }) => {
  await ui.pair();
  await ui.ask(inventory);
  await expect(ui.reply).toContainText(answer.text);
  ui.state.pending = true;
  await ui.ask(world);
  await expect(ui.reply).toHaveCount(0);
  await ui.cancel.click();
  await expect.poll(() => ui.state.closed).toBe(1);
  await expect(ui.panel).toContainText('Question canceled');
  await expect(ui.question).toHaveValue('');
  await expect(ui.consent).not.toBeChecked();
  ui.state.pending = false;
  ui.state.result = { state: 'unknown', code: 'unknown', text: 'internal diagnostics' };
  await ui.ask(world);
  await expect(ui.panel).toContainText('No verified answer');
  await expect(page.locator('body')).not.toContainText('internal diagnostics');
  await ui.refresh();
  await expect(ui.reply).toHaveCount(0);
  expect(ui.requests).toHaveLength(3);
});

test('pause, identity change, failed refresh, navigation and config withdrawal revoke grants and answers', async ({ ui, page }) => {
  await ui.pair();
  await ui.question.fill(inventory);
  await ui.consent.check();
  ui.status.paused = true;
  ui.snapshot();
  await expect(ui.consent).not.toBeChecked();
  await expect(ui.send).toBeDisabled();
  ui.status.paused = false;
  ui.snapshot();
  await ui.ask(world);
  await expect(ui.reply).toContainText(answer.text);
  ui.status.context.bodyEpoch = 'b2';
  ui.snapshot();
  await expect(ui.reply).toHaveCount(0);
  await ui.refresh();
  await ui.question.fill(world);
  await ui.consent.check();
  ui.state.http = 503;
  await ui.refresh();
  ui.state.http = 200;
  await ui.refresh();
  await expect(ui.consent).not.toBeChecked();
  await ui.ask(inventory);
  await expect(ui.reply).toContainText(answer.text);
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(ui.reply).toHaveCount(0);
  await ui.question.fill(inventory);
  await ui.consent.check();
  ui.config.playerReadonly = undefined;
  await ui.refresh();
  await expect(ui.panel).toHaveCount(0);
  expect(ui.requests).toHaveLength(2);
});

for (const interruption of ['stream loss', 'gap', 'boot restart', 'connection epoch']) {
  test(`${interruption} discards late HTTP success after service recovery`, async ({ page, ui }) => {
    // The transport still resolves despite cancellation; exercise the generation guard too.
    await page.addInitScript(() => {
      const original = window.fetch.bind(window);
      window.fetch = (url, options) => String(url).endsWith('/api/v1/player-readonly')
        ? original(url, { ...options, signal: undefined }) : original(url, options);
    });
    await ui.pair();
    ui.snapshot();
    await ui.refresh();
    ui.state.pending = true;
    await ui.ask(world);
    await expect(ui.cancel).toBeVisible();
    await ui.question.fill(inventory);
    if (interruption === 'stream loss') ui.disconnect();
    if (interruption === 'gap') ui.snapshot('boot1', true);
    if (interruption === 'boot restart') ui.snapshot('boot2');
    if (interruption === 'connection epoch') { ui.status.context.connectionEpoch = 'c2'; ui.snapshot(); }
    await expect(ui.cancel).toHaveCount(0);
    await expect(page.locator('.stream-state')).toBeVisible();
    await ui.refresh();
    const delivered = page.waitForResponse(r => r.url().endsWith('/api/v1/player-readonly'));
    ui.release();
    const response = await delivered;
    expect(await response.json()).toEqual(answer);
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(page.locator('body')).not.toContainText(answer.text);
    await expect(ui.question).toHaveValue('');
    await expect(ui.consent).not.toBeChecked();
    await expect(ui.send).toBeDisabled();
    expect(ui.requests).toHaveLength(1);
  });
}

for (const locale of ['en-US', 'zh-CN']) test.describe(locale, () => {
  test.use({ locale, reducedMotion: 'reduce' });
  test('settings and session details distinguish per-question disclosure from disabled general networking', async ({ ui, page }) => {
    const zh = locale === 'zh-CN';
    const disclosure = [
      zh ? '通用模型已关闭' : 'General model off',
      zh ? '只读提问 · 每题需单独授权外发' : 'Read-only questions · Permission required for each question',
      'laneai.dev · deepseek-v4.1-flash-1214',
    ];
    Object.assign(ui.capabilities.provider, { provider: 'scripted', transport: 'unavailable' });
    await ui.pair();
    await ui.question.fill(zh ? '附近有什么方块？' : world);
    await ui.consent.check();
    await expect(ui.send).toBeEnabled();
    const summary = page.getByText(zh ? '会话详情' : 'Session details', { exact: true });
    await summary.click();
    const details = page.locator('details').filter({ has: summary });
    const sessionText = await details.innerText();
    await page.getByRole('button', { name: zh ? '设置' : 'Settings', exact: true }).click();
    const settings = page.locator('section').filter({ has: page.getByRole('heading', { name: zh ? '模型与配置' : 'Provider and config' }) });
    const settingsText = await settings.innerText();
    for (const text of disclosure) {
      expect.soft(sessionText).toContain(text);
      expect.soft(settingsText).toContain(text);
    }
    await expect(settings.getByText(zh ? '网络访问' : 'Network', { exact: true })).toHaveCount(0);
    const generalNetwork = settings.getByText(zh ? '通用模型网络' : 'General model network', { exact: true });
    await expect(generalNetwork).toBeVisible();
    await expect(generalNetwork.locator('..')).toContainText(/disabled|off|关闭|禁用/i);
    await page.getByRole('button', { name: zh ? '会话' : 'Overview', exact: true }).click();
    await expect(ui.consent).not.toBeChecked();
    await expect(ui.send).toBeDisabled();
    expect(ui.requests).toHaveLength(0);
  });

  test('disclosure, keyboard choice and unbroken answer remain usable at narrow, short and enlarged sizes', async ({ ui, page }) => {
    await ui.pair();
    const zh = locale === 'zh-CN';
    const content = 'oak_planks_'.repeat(40);
    ui.state.result = { ...answer, text: content };
    await expect(ui.panel).toContainText('laneai.dev');
    await expect(ui.panel).toContainText(zh ? '绝对位置' : 'absolute position');
    await expect(ui.panel).toContainText(zh ? '可能计费' : 'charges may apply');
    await ui.question.fill(zh ? '背包里有多少橡木木板？' : inventory);
    await ui.consent.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await expect(ui.send).toBeFocused();
    await expect(ui.send).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Enter');
    await expect(ui.reply).toContainText(content);
    for (const [width, height, size] of [[1280, 800, 16], [768, 420, 16], [360, 740, 16], [360, 360, 24]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(px => { document.documentElement.style.fontSize = `${px}px`; }, size);
      await ui.send.scrollIntoViewIfNeeded();
      await expect(ui.send).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      const overflow = await ui.panel.evaluate(e => [...e.querySelectorAll('*')]
        .filter(x => x.clientWidth > 0 && x.scrollWidth > x.clientWidth + 1).map(x => x.tagName));
      expect(overflow).toEqual([]);
    }
    expect(ui.requests).toHaveLength(1);
  });
});
