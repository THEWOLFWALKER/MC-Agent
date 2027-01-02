import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN' });

test('paired loopback: keep agent drafts private; do not retry a delivered chat after losing the receipt', async ({ page }) => {
  const code = randomBytes(20).toString('hex');
  const child = spawn(process.execPath, ['dist/cli/main.js', 'serve', '--loopback-player', '--port', '0'], {
    env: { PATH: process.env.PATH, MINECRAFT_AGENT_PAIRING_CODE: code }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    const ready = JSON.parse(line);
    expect(ready).toMatchObject({ profile: 'simulated', fixture: 'loopback-player', db: ':memory:', pairing: true });
    expect(ready.listening).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const api = `${ready.listening}/api/v1/`;
    const commands: { command: string; payload?: unknown }[] = [];
    page.on('request', request => {
      if (request.url() === `${api}commands` && request.method() === 'POST') commands.push(request.postDataJSON());
    });
    const read = async (path: string) => {
      const response = await page.request.get(api + path);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const agent = page.getByRole('textbox', { name: '发送给智能体的消息', exact: true });
    const game = page.getByRole('textbox', { name: '游戏聊天内容', exact: true });
    const preview = button('预览游戏聊天');
    const previewText = page.getByRole('group', { name: '游戏聊天', exact: true }).locator('bdi');
    const send = button('发送到游戏聊天');
    const consent = page.getByRole('checkbox', { name: '我确认发送到游戏聊天', exact: true });
    const noSend = async () => expect(send.and(page.locator(':enabled'))).toHaveCount(0);
    const draft = '只给智能体的草稿，不要公开';
    const publicText = '大家好，我到营地了';
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button('控制').click();
    await agent.fill(draft);
    await expect(button('游戏聊天')).toBeVisible();
    await button('游戏聊天').click();
    await expect(game.and(page.locator('textarea'))).toHaveValue('');
    for (const text of ['/help', '  /help', '第一行\n第二行']) {
      await game.fill(text);
      await expect(game).toHaveValue(text);
      await expect(preview).toBeDisabled();
      await noSend();
    }
    await game.fill('这条会取消');
    await preview.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(send).toBeDisabled();
    await expect(consent).not.toBeChecked();
    expect(commands).toEqual([]);
    await button('取消聊天').click();
    await noSend();
    await expect(agent).toHaveValue(draft);
    await button('游戏聊天').click();
    await expect(game).toHaveValue('');
    await game.fill('不是最终版本');
    await preview.click();
    await expect(previewText).toHaveText('不是最终版本');
    await expect(send).toBeDisabled();
    await consent.check();
    await expect(send).toBeEnabled();
    await game.fill(publicText);
    await noSend();
    await expect(previewText).toHaveCount(0);
    await preview.click();
    await expect(previewText).toHaveText(publicText);
    await expect(previewText).toBeVisible();
    await expect(consent).not.toBeChecked();
    await expect(send).toBeDisabled();
    await consent.check();
    await expect(send).toBeEnabled();
    expect(commands).toEqual([]);
    expect(await read('executions')).toEqual([]);
    expect((await read('effects')).items).toEqual([]);

    // Only discard the browser receipt. The paired service really processes the request.
    let delivered: unknown;
    await page.route(`${api}commands`, async route => {
      const response = await route.fetch({ maxRetries: 0 });
      delivered = await response.json();
      await route.abort('failed');
    }, { times: 1 });
    await send.click();
    await expect.poll(() => delivered).toMatchObject({ state: 'terminal', result: { ok: true } });
    await noSend();
    await expect(page.getByRole('button', { name: /重试|重发|重新发送/ })).toHaveCount(0);
    await expect(agent).toHaveValue(draft);
    expect(commands).toMatchObject([{ command: 'chat', payload: { text: publicText } }]);
    expect(JSON.stringify(commands)).not.toContain(draft);
    const runs = await read('executions');
    expect(runs).toMatchObject([{ executionId: expect.any(String), skillId: 'send_chat', status: 'succeeded', outcome: 'confirmed' }]);
    const effects = (await read('effects')).items;
    expect(effects).toMatchObject([{ executionId: runs[0].executionId, status: 'confirmed', evidenceLevel: 'synthetic-contract',
      evidence: { commandId: expect.any(String), deliveryEvidence: { source: 'passive-observer', observationSequence: expect.stringMatching(/^[1-9]\d*$/) } } }]);
    expect(effects[0].evidence.deliveryEvidence.commandId).toBe(effects[0].evidence.commandId);
    await expect(page.getByRole('alert').filter({ hasText: '请勿重发' })).toBeVisible();
    await expect(button('游戏聊天').and(page.locator(':enabled'))).toHaveCount(0);
    await expect(game).toHaveCount(0);
    await expect(page.getByRole('main')).not.toContainText(publicText);
    await expect(page.getByText(/重试前请先查看任务|请重试|请重新发送|核对连接和任务记录后再试/)).toHaveCount(0);
    await button('停止').click();
    await button('确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
    expect(commands.map(row => row.command)).toEqual(['chat', 'stop']);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
