import { expect, test, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN', launchOptions: { executablePath: process.env.FEC_SETUP_TEST_CHROMIUM, args: [
  '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
] } });

test('a new draft cannot become an update when another tab wins the ID', async ({ page }) => {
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
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button(page, '控制').click();
    await id(page).fill('draft'); await text(page).fill('my draft');
    await expect(button(page, '保存目标')).toBeEnabled();
    const opened = page.waitForEvent('popup');
    await page.evaluate(() => { window.open(location.href); });
    const peer = await opened;
    await button(peer, '控制').click();
    await id(peer).fill('draft'); await text(peer).fill('their goal');
    const posted = peer.waitForRequest(r => r.url().endsWith('/api/v1/commands'));
    await button(peer, '保存目标').click();
    expect((await posted).postDataJSON()).toMatchObject({ command: 'goal.set', expectedRevision: 0,
      payload: { goalId: 'draft', text: 'their goal', createOnly: true } });
    await expect(page.getByText('revision 1 · their goal', { exact: true })).toBeVisible();
    await text(page).fill('still my draft');
    await expect(button(page, '保存目标')).toBeDisabled();
    await expect(button(page, '修改目标')).toBeDisabled();
    expect(commands).toEqual([]);
    await text(peer).fill('their update');
    const update = peer.waitForRequest(r => r.url().endsWith('/api/v1/commands'));
    await button(peer, '保存目标').click();
    expect((await update).postDataJSON()).toMatchObject({ command: 'goal.set', expectedRevision: 1 });
    expect((await update).postDataJSON().payload).not.toHaveProperty('createOnly');
    await expect(page.getByText('revision 2 · their update', { exact: true })).toBeVisible();
    // Race after the first browser has already submitted. The server, not
    // the next poll, must prevent overwrite; the draft stays locked on 409.
    await id(page).fill('a-race');
    await id(peer).fill('a-race'); await text(peer).fill('winner');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/v1/commands', async route => { await held; await route.continue(); }, { times: 1 });
    const pending = page.waitForRequest(r => r.url().endsWith('/api/v1/commands'));
    const reply = page.waitForResponse(r => r.url().endsWith('/api/v1/commands'));
    await button(page, '保存目标').click();
    try {
      expect((await pending).postDataJSON()).toMatchObject({ expectedRevision: 0, payload: { goalId: 'a-race', createOnly: true } });
      await button(peer, '保存目标').click();
      await expect(peer.getByText('revision 1 · winner', { exact: true })).toBeVisible();
    } finally { release(); }
    expect((await reply).status()).toBe(409);
    await expect(button(page, '保存目标')).toHaveAttribute('title', /不能覆盖/);
    await expect(button(page, '修改目标')).toBeDisabled();
    await expect(page.getByText('revision 1 · winner', { exact: true })).toBeVisible();
    expect(commands).toEqual(['goal.set']);
    await peer.close();
    await button(page, '停止').click(); await button(page, '确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
