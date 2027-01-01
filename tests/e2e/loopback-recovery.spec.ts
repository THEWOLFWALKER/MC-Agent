import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN' });

for (const revise of [false, true]) test(`offline recovery uses the saved goal, explicit matching edit: ${revise}`, async ({ page }) => {
  const code = randomBytes(20).toString('hex');
  const child = spawn(process.execPath, ['dist/cli/main.js', 'serve', '--loopback-player', '--fixture-disconnect-on-walk', '2', '--port', '0'], {
    env: { PATH: process.env.PATH, MINECRAFT_AGENT_PAIRING_CODE: code }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    const ready = JSON.parse(line);
    expect(ready).toMatchObject({ profile: 'simulated', fixture: 'loopback-player', db: ':memory:', pairing: true });
    expect(ready.listening).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const commands: string[] = [];
    page.on('request', req => {
      if (req.url().endsWith('/api/v1/commands') && req.method() === 'POST') commands.push(req.postDataJSON().command);
    });
    const read = async (path: string) => {
      const response = await page.request.get(`${ready.listening}/api/v1/${path}`);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button('控制').click();
    const before = await read('status');
    const id = page.getByRole('textbox', { name: '目标编号' });
    const text = page.getByRole('textbox', { name: '目标内容' });
    await id.fill('walk-test'); await text.fill('walk 0 3'); await button('保存目标').click();
    await expect(button('恢复会话')).toBeEnabled();
    expect((await read('status')).session.clientState).toBe('disconnected');
    await expect.poll(async () => (await read('events')).events.map((e: { kind: string }) => e.kind)).toContain('fixture.input-released');
    await expect.poll(() => read('executions')).toMatchObject([{ goalId: 'walk-test', status: 'canceled' }]);
    const [old] = await read('executions');
    await expect(button('修改目标')).toBeEnabled();
    await text.fill('   ');
    await expect(button('修改目标')).toBeDisabled();
    await id.fill('walk-test '); await text.fill('walk 0 2');
    await expect(button('修改目标')).toBeDisabled();
    await id.fill('other-goal'); await text.fill('walk 0 2');
    await expect(button('修改目标')).toBeDisabled();
    await expect(page.locator('.app-bar')).toContainText('离线模拟 · 已断开');
    await expect(page.getByRole('alert').filter({ hasText: '恢复会话' })).toContainText('walk-test');
    if (revise) {
      await id.fill('walk-test');
      const sent = page.waitForRequest(req => req.url().endsWith('/api/v1/commands') && req.method() === 'POST');
      await button('修改目标').click();
      expect((await sent).postDataJSON()).toMatchObject({ command: 'goal.revise', payload: {
        goalId: 'walk-test', expectedRevision: 1, change: 'walk 0 2',
      } });
      await expect(page.getByText('revision 2 · walk 0 2', { exact: true })).toBeVisible();
    }
    await button(revise ? '继续' : '恢复会话').click();
    await expect.poll(async () => (await read('executions')).some((e: { status: string }) => e.status === 'succeeded'),
      { intervals: [40, 60, 80] }).toBe(true);
    const after = await read('status');
    expect(after.context.connectionEpoch).not.toBe(before.context.connectionEpoch);
    expect(after.body?.source).toBe('simulated');
    expect(Math.abs(after.body.z - (revise ? 2.5 : 3.5))).toBeLessThanOrEqual(0.25);
    const runs = await read('executions');
    expect(runs).toHaveLength(2);
    expect(runs).toContainEqual(expect.objectContaining({ executionId: old.executionId, status: 'canceled' }));
    expect(runs).toContainEqual(expect.objectContaining({ executionId: expect.any(String), goalId: 'walk-test', status: 'succeeded' }));
    expect(runs[0].executionId).not.toBe(runs[1].executionId);
    await button('停止').click(); await button('确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
    expect(commands).toEqual(revise ? ['goal.set', 'goal.revise', 'resume', 'stop'] : ['goal.set', 'recover', 'stop']);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
