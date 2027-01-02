import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN', launchOptions: { executablePath: process.env.FEC_SETUP_TEST_CHROMIUM, args: [
  '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
] } });

for (const foreign of [true, false]) test(foreign ? '异域便签不可查阅' : '拒绝或过期的查阅回执不得显示类别、原文或触发动作', async ({ page }) => {
  const sentinel = `private-${randomUUID()}`;
  const code = randomUUID();
  const child = spawn(process.execPath, ['dist/cli/main.js', 'serve', '--loopback-player', '--port', '0',
    '--workspace-note-stdin', '--note-server-profile', 'loopback-player', '--note-account', 'fixture',
    '--note-world', foreign ? 'world-2' : 'world-1', '--note-dimension', 'overworld'], {
    env: { PATH: process.env.PATH, MINECRAFT_AGENT_PAIRING_CODE: code }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  try {
    child.stdin.end(`${sentinel}\nwalk 0 4\nactivity: explore\n`);
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    const ready = JSON.parse(line);
    expect(ready).toMatchObject({ fixture: 'loopback-player', profile: 'simulated', db: ':memory:', pairing: true });
    expect(ready.listening).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const api = `${ready.listening}/api/v1/`;
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const read = button('查阅本次便签');
    const unavailable = page.getByText('未能确认便签类别。', { exact: true });
    const get = async (path: string) => {
      const response = await page.request.get(api + path);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const writes: string[] = [];
    const requests: { requestId: string }[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`);
      if (request.url() === `${api}commands`) requests.push(request.postDataJSON());
    });
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button('控制').click();
    await expect(button('暂停')).toBeEnabled();
    expect(requests).toEqual([]);
    const clean = async () => {
      await expect(page.getByText(/便签类别：/)).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(sentinel);
      await expect(page.locator('body')).not.toContainText('walk 0 4');
      await expect(page.getByLabel('发送给智能体的消息')).toHaveValue('');
      await expect(page.getByLabel('目标内容')).toHaveValue('');
    };
    const switchBack = async () => {
      await button('任务').click(); await button('控制').click();
      await expect(read).toBeEnabled();
      await expect(unavailable).toHaveCount(0);
    };
    expect((await get('config')).workspaceHint).toBe(foreign ? undefined : true);
    let expected = 0;
    if (foreign) {
      await button('刷新').click(); await button('任务').click(); await button('控制').click();
      await expect(read).toHaveCount(0);
    } else {
      // All requests reach the paired CLI. Only alter the browser-visible reply.
      for (const mode of ['wrong-id', 'extra', 'nested', 'activity', 'rejected', 'denied']) {
        await page.route(`${api}commands`, async route => {
          const response = await route.fetch({ maxRetries: 0 });
          const body = await response.json();
          expect(body).toMatchObject({ requestId: route.request().postDataJSON().requestId,
            command: 'workspace.consult', state: 'terminal', result: { activity: 'explore' } });
          expect(JSON.stringify(body)).not.toContain(sentinel);
          if (mode === 'wrong-id') body.requestId = `workspace-consult:${randomUUID()}`;
          if (mode === 'extra') body.note = sentinel;
          if (mode === 'nested') body.result.note = sentinel;
          if (mode === 'activity') body.result.activity = sentinel;
          if (mode === 'rejected') body.state = 'rejected';
          await route.fulfill({ status: mode === 'denied' ? 403 : 200, json: body });
        }, { times: 1 });
        await read.click();
        await expect(unavailable).toBeVisible();
        await expect(read).toHaveCount(0);
        await clean();
        await switchBack();
        expect(requests).toHaveLength(++expected);
      }
      // Delay JSON delivery *after* the actual response was read. This makes
      // the late continuation run even when switching tabs aborts the fetch.
      await page.evaluate(() => {
        const original = window.fetch;
        window.fetch = async (url, init) => {
          const response = await original(url, init);
          if (!response.url.endsWith('/api/v1/commands')) return response;
          window.fetch = original;
          const json = response.json.bind(response);
          response.json = async () => {
            const reply = await json();
            if (reply.state !== 'terminal' || reply.result?.activity !== 'explore') throw Error('missing real receipt');
            document.documentElement.dataset.held = 'true';
            await new Promise<void>(resolve => window.addEventListener('release-note', () => resolve(), { once: true }));
            document.documentElement.dataset.retired = String(init?.signal?.aborted);
            return reply;
          };
          return response;
        };
      });
      await read.click();
      await expect(page.locator('html')).toHaveAttribute('data-held', 'true');
      await expect(page.getByText('正在查阅本地便签…')).toBeVisible();
      await switchBack();
      await page.evaluate(() => window.dispatchEvent(new Event('release-note')));
      await expect(page.locator('html')).toHaveAttribute('data-retired', 'true');
      await button('刷新').click();
      await expect(read).toBeEnabled();
      await expect(unavailable).toHaveCount(0);
      expected++;
    }
    await clean();
    expect(await get('goals')).toEqual([]);
    expect(await get('executions')).toEqual([]);
    expect((await get('effects')).items).toEqual([]);
    expect(writes).toEqual([`POST ${api}pair`, ...Array(expected).fill(`POST ${api}commands`)]);
    expect(requests).toEqual(Array(expected).fill({ requestId: expect.stringMatching(/^workspace-consult:/), command: 'workspace.consult', payload: {} }));
    expect(new Set(requests.map(request => request.requestId)).size).toBe(expected);
    // The sole non-consult command is explicit fixture teardown.
    await button('停止').click(); await button('确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
    expect(requests).toHaveLength(expected + 1);
    expect(requests.at(-1)).toMatchObject({ command: 'stop' });
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
