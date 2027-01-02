import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN', launchOptions: { executablePath: process.env.FEC_SETUP_TEST_CHROMIUM, args: [
  '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
] } });

for (const mode of ['gather', 'explore', 'both', 'absent']) test(`local note: ${mode} is reference only`, async ({ page }) => {
  const sentinel = `private-${randomUUID()}`;
  const code = randomUUID();
  const flags = ['--workspace-note-stdin', '--note-server-profile', 'loopback-player', '--note-account', 'fixture', '--note-world', 'world-1', '--note-dimension', 'overworld'];
  const child = spawn(process.execPath, ['dist/cli/main.js', 'serve', '--loopback-player', '--port', '0', ...(mode === 'absent' ? [] : flags)], {
    env: { PATH: process.env.PATH, MINECRAFT_AGENT_PAIRING_CODE: code }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, 'exit');
  try {
    child.stdin.end(`${sentinel}\nwalk 0 4\nactivity: ${mode === 'both' ? 'gather\nactivity: explore' : mode}\n`);
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    const ready = JSON.parse(line);
    expect(ready).toMatchObject({ fixture: 'loopback-player', db: ':memory:', pairing: true });
    expect(ready.listening).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const requests: unknown[] = [];
    page.on('request', request => { if (request.url().endsWith('/commands')) requests.push(request.postDataJSON()); });
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button('控制').click();
    await expect(button('暂停')).toBeEnabled();
    const config = await (await page.request.get(`${ready.listening}/api/v1/config`)).json();
    expect([config.workspaceHint, config.profile, config.cliAccess, config.pairing]).toEqual([mode === 'absent' ? undefined : true, 'loopback-player', 'not-configured', true]);
    const read = button('查阅本次便签');
    expect(requests).toEqual([]);
    if (mode === 'absent') await expect(read).toHaveCount(0);
    else {
      await read.click();
      const result = page.getByText(`便签类别：${mode === 'both' ? '未指定' : mode === 'gather' ? '采集' : '探索'}。仅供参考，未执行。`, { exact: true });
      await expect(result).toBeVisible();
      expect(requests).toEqual([{ requestId: expect.stringMatching(/^workspace-consult:/), command: 'workspace.consult', payload: {} }]);
      await expect(page.locator('body')).not.toContainText(sentinel);
      await expect(page.getByLabel('发送给智能体的消息')).toHaveValue('');
      await button('任务').click(); await button('控制').click();
      await expect(result).toHaveCount(0);
      expect(requests).toHaveLength(1);
    }
    await button('停止').click(); await button('确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exit;
  }
});
