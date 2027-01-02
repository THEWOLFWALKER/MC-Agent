import { expect, test, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN', launchOptions: { executablePath: process.env.FEC_SETUP_TEST_CHROMIUM, args: [
  '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
] } });

test('同编号草稿不自动跟进另一页的修订；核对重输后可连续修改和保存', async ({ page }) => {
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
    const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
    const id = (p: Page) => p.getByRole('textbox', { name: '目标编号' });
    const text = (p: Page) => p.getByRole('textbox', { name: '目标内容' });
    const commands: string[] = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/v1/commands')) commands.push(request.postDataJSON().command);
    });
    const write = async (p: Page, value: string, rev: number, revise = false) => {
      await text(p).fill(value);
      const reply = p.waitForResponse(r => r.url().endsWith('/api/v1/commands'));
      await button(p, revise ? '修改目标' : '保存目标').click();
      const response = await reply;
      const body = response.request().postDataJSON();
      expect(body).toMatchObject(revise ? { command: 'goal.revise', payload: { expectedRevision: rev, change: value } }
        : { command: 'goal.set', expectedRevision: rev, payload: { text: value } });
      expect(await response.json()).toMatchObject({ command: body.command, state: 'terminal', requestId: body.requestId,
        result: { goal_id: 'goal-main', revision: rev + 1 } });
      await expect(p.getByText(`revision ${rev + 1} · ${value}`, { exact: true })).toBeVisible();
    };
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button(page, '控制').click();
    await write(page, '初始内容', 0);
    const opened = page.waitForEvent('popup');
    await page.evaluate(() => { window.open(location.href); });
    const peer = await opened;
    await button(peer, '控制').click();
    await expect(peer.getByText('revision 1 · 初始内容', { exact: true })).toBeVisible();
    await text(peer).fill('未完成的草稿');
    await expect(button(peer, '修改目标')).toBeEnabled();
    await write(page, '第一页先改', 1);
    await expect(peer.getByText('revision 2 · 第一页先改', { exact: true })).toBeVisible();
    await text(peer).fill('草稿仍在编写');
    const blocked = async (p: Page) => {
      await expect(button(p, '保存目标')).toBeDisabled();
      await expect(button(p, '修改目标')).toBeDisabled();
      await expect(button(p, '保存目标')).toHaveAttribute('title', /重新输入编号/);
    };
    await blocked(peer);
    await id(peer).clear(); await id(peer).fill('goal-main');
    await write(peer, '核对后修改', 2, true);
    await write(peer, '继续保存', 3);
    await expect(page.getByText('revision 4 · 继续保存', { exact: true })).toBeVisible();
    await blocked(page);
    await id(page).clear(); await id(page).fill('goal-main');
    await expect(button(page, '修改目标')).toBeEnabled();
    await write(peer, '再改一次', 4, true);
    await expect(page.getByText('revision 5 · 再改一次', { exact: true })).toBeVisible();
    await blocked(page);
    expect(commands).toEqual(['goal.set', 'goal.set']);
    await peer.close();
    await button(page, '停止').click(); await button(page, '确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
