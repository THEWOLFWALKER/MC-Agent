import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN', launchOptions: { executablePath: process.env.FEC_SETUP_TEST_CHROMIUM, args: [
  '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
] } });

test('Save only updates the current goal, never a history fallback or another visible ID', async ({ page }) => {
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
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const id = page.getByRole('textbox', { name: '目标编号' });
    const text = page.getByRole('textbox', { name: '目标内容' });
    const save = button('保存目标');
    const commands: string[] = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/v1/commands')) commands.push(request.postDataJSON().command);
    });
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button('控制').click();
    const submit = async (goalId: string, value: string, expectedRevision: number, seed?: string) => {
      await id.fill(goalId); await text.fill(value);
      // Only fixtures need a status not offered by the form. Preserve the browser's CAS.
      if (seed) await page.route('**/api/v1/commands', route => {
        const body = route.request().postDataJSON();
        body.payload.status = seed;
        return route.continue({ postData: JSON.stringify(body) });
      }, { times: 1 });
      const sent = page.waitForRequest(r => r.url().endsWith('/api/v1/commands'));
      await save.click();
      expect((await sent).postDataJSON().expectedRevision).toBe(expectedRevision);
      await expect(page.getByText(`revision ${expectedRevision + 1} · ${value}`, { exact: true })).toBeVisible();
    };
    const refused = async (goalId: string) => {
      await id.fill(goalId); await text.fill('must not overwrite');
      await expect(save).toBeDisabled();
      await expect(save).toHaveAttribute('title', /不能覆盖/);
      await save.evaluate(el => (el as HTMLButtonElement).click());
    };
    await submit('history', 'done', 0, 'completed');
    await refused('history');
    await submit('a-paused', 'held', 0, 'paused');
    await submit('b-active', 'another', 0);
    await refused('b-active');
    await refused('history');
    await submit('a-paused', 'explicit save', 1);
    await submit('a-paused', 'still paused', 2);
    await text.fill('explicit revision');
    const revision = page.waitForRequest(r => r.url().endsWith('/api/v1/commands'));
    await button('修改目标').click();
    expect((await revision).postDataJSON()).toMatchObject({ command: 'goal.revise', payload: {
      goalId: 'a-paused', expectedRevision: 3, change: 'explicit revision',
    } });
    await expect(page.getByText('revision 4 · explicit revision', { exact: true })).toBeVisible();
    const goals = await page.request.get(`${ready.listening}/api/v1/goals`);
    const rows = await goals.json();
    expect(rows).toMatchObject([
      { goal_id: 'a-paused', status: 'paused', revision: 4 },
      { goal_id: 'b-active', status: 'active', revision: 1 },
      { goal_id: 'history', status: 'completed', revision: 1 },
    ]);
    const status = await page.request.get(`${ready.listening}/api/v1/status`);
    expect((await status.json()).goal).toMatchObject({ goal_id: 'b-active', status: 'active', revision: 1 });
    // Keep the real service and commands, simulating only a saturated goals page.
    const extra = Array.from({ length: 97 }, (_, i) => ({ goal_id: `old-${i}`, status: 'completed', revision: 1 }));
    await page.route('**/api/v1/goals', route => route.fulfill({ json: [...rows, ...extra] }));
    await id.fill('unlisted');
    await button('刷新').click();
    await expect(save).toHaveAttribute('title', /无法确认该编号是否可用/);
    await expect(save).toBeDisabled();
    await id.fill('a-paused');
    await expect(save).toBeEnabled();
    await page.unroute('**/api/v1/goals');
    await button('停止').click(); await button('确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
    expect(commands).toEqual([...Array(5).fill('goal.set'), 'goal.revise', 'stop']);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
