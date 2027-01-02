import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN', launchOptions: { executablePath: process.env.FEC_SETUP_TEST_CHROMIUM, args: [
  '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
] } });

test('配对回环：撤销旧聊天预览，跨代迟到的成功回执不能解锁本页', async ({ page }) => {
  const code = randomBytes(20).toString('hex');
  const child = spawn(process.execPath, ['dist/cli/main.js', 'serve', '--loopback-player', '--port', '0'], {
    env: { PATH: process.env.PATH, MINECRAFT_AGENT_PAIRING_CODE: code }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    const ready = JSON.parse(line);
    expect(ready).toMatchObject({ fixture: 'loopback-player', profile: 'simulated', db: ':memory:', pairing: true });
    expect(ready.listening).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const api = `${ready.listening}/api/v1/`;
    const commands: string[] = [];
    page.on('request', request => {
      if (request.url() === `${api}commands` && request.method() === 'POST') commands.push(request.postDataJSON().command);
    });
    // Native SSE connections; only the error/gap events below are injected.
    await page.addInitScript(() => {
      const Native = window.EventSource;
      window.EventSource = class extends Native {
        constructor(url: string | URL, init?: EventSourceInit) {
          super(url, init);
          Object.assign(window, { retirementStream: this });
        }
      };
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const open = button('游戏聊天');
    const send = button('发送到游戏聊天');
    const field = page.getByRole('textbox', { name: '游戏聊天内容', exact: true });
    const consent = page.getByRole('checkbox', { name: '我确认发送到游戏聊天', exact: true });
    const preview = page.getByRole('group', { name: '游戏聊天', exact: true }).locator('bdi');
    const arm = async (value: string) => {
      await open.click();
      await expect(field).toHaveValue('');
      await field.fill(value);
      await button('预览游戏聊天').click();
      await expect(preview).toHaveText(value);
      await expect(consent).not.toBeChecked();
      await consent.check();
      await expect(send).toBeEnabled();
    };
    const retired = async () => {
      await expect(preview).toHaveCount(0);
      await expect(send).toHaveCount(0);
      await expect(consent).toHaveCount(0);
      await expect(field).toHaveCount(0);
    };
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button('控制').click();
    await arm('切页前');
    await button('任务').click(); await button('控制').click();
    await retired();
    await arm('暂停前');
    await button('暂停').click();
    await expect(page.locator('.app-bar')).toContainText('已暂停');
    await retired();
    await button('继续').click();
    await arm('隐藏前');
    // Synthetic visibility loss and return in the same browser task.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await retired();
    for (const kind of ['error', 'gap']) {
      await arm(`事件流中断前${kind}`);
      await page.evaluate(type => {
        const stream = (window as Window & { retirementStream?: EventSource }).retirementStream;
        if (!stream || stream.readyState !== EventSource.OPEN) throw Error('expected live SSE');
        stream.dispatchEvent(type === 'error' ? new Event('error') : new MessageEvent('gap', { data: '{"gap":true}' }));
      }, kind);
      await retired();
      await expect(open).toHaveCount(0);
      await button('设置').click(); await button('重新连接事件流').click(); await button('控制').click();
    }
    await arm('失联前');
    // Only the browser's status reads are altered. No actual game connection
    // or server restart is claimed; pause/resume and the chat below are real CLI requests.
    const response = await page.request.get(`${api}status`);
    expect(response.status()).toBe(200);
    const status = await response.json();
    expect(status.session.clientState).toBe('ready');
    let frame = { ...status, session: { ...status.session, clientState: 'disconnected' } };
    await page.route(`${api}status`, route => route.fulfill({ json: frame }));
    await button('刷新').click();
    await expect(page.locator('.app-bar')).toContainText('已断开');
    await retired();
    frame = status;
    await button('刷新').click();
    await arm('换代前');
    frame = { ...status, context: { ...status.context, bodyEpoch: randomUUID() } };
    await button('刷新').click();
    await retired();
    frame = status;
    await button('刷新').click();
    await button('世界').click();
    await expect(page.getByText(`${status.context.connectionEpoch} / ${status.context.bodyEpoch}`, { exact: true })).toBeVisible();
    await button('控制').click();
    expect(commands).toEqual(['pause', 'resume']);
    const late = '仅送一次的回环消息';
    await arm(late);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let received: unknown;
    await page.route(`${api}commands`, async route => {
      const result = await route.fetch({ maxRetries: 0 });
      received = await result.json();
      await hold;
      await route.fulfill({ response: result });
    }, { times: 1 });
    const reply = page.waitForResponse(r => r.url() === `${api}commands`);
    const started = performance.now();
    try {
      await send.click();
      await expect.poll(() => received, { timeout: 3000 }).toMatchObject({ command: 'chat', state: 'terminal', result: { ok: true } });
      frame = { ...status, context: { ...status.context, connectionEpoch: randomUUID() } };
      await button('世界').click();
      await expect(page.getByText(`${frame.context.connectionEpoch} / ${frame.context.bodyEpoch}`, { exact: true })).toBeVisible({ timeout: 4000 });
      // Return to the original identity BEFORE releasing the real receipt.
      // Comparing only the final identity would incorrectly accept it here.
      frame = status;
      await expect(page.getByText(`${status.context.connectionEpoch} / ${status.context.bodyEpoch}`, { exact: true })).toBeVisible({ timeout: 3500 });
      expect(performance.now() - started).toBeLessThan(8000);
    } finally { release(); }
    expect((await reply).status()).toBe(200);
    const warning = page.getByRole('alert').filter({ hasText: '游戏聊天发送结果未确认，请勿重发' });
    await expect(warning).toBeVisible();
    await page.unroute(`${api}status`);
    await button('控制').click();
    const restored = page.waitForResponse(r => r.url() === `${api}status` && r.status() === 200);
    await button('刷新').click(); await restored;
    await button('任务').click(); await button('控制').click();
    await expect(warning).toBeVisible();
    await retired();
    await expect(open).toHaveCount(0);
    await expect(page.getByText(late, { exact: false })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /重试|重发|重新发送/ })).toHaveCount(0);
    const runs = await page.request.get(`${api}executions`);
    expect(await runs.json()).toMatchObject([{ skillId: 'send_chat', status: 'succeeded' }]);
    await button('停止').click(); await button('确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
    expect(commands).toEqual(['pause', 'resume', 'chat', 'stop']);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
