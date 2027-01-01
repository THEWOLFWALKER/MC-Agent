import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN' });

for (const mode of ['saved', 'revise', 'paused', 'uncertain', 'mixed', 'gather']) test(`offline loopback: ${mode}`, async ({ page }) => {
  const revise = mode === 'revise';
  const hold = mode === 'paused' || mode === 'uncertain';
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
    if (mode === 'gather') {
      expect(before).not.toHaveProperty('inventory');
      const ask = async () => {
        await page.getByRole('textbox', { name: '发送给智能体的消息' }).fill('gather stone');
        const receipt = page.waitForResponse(res => res.url().endsWith('/api/v1/commands') && res.request().method() === 'POST');
        await button('发送消息').click();
        const reply = await (await receipt).json();
        expect(reply.state).toBe('terminal');
        return reply.result.trace[0].toolCalls[0].id;
      };
      const first = await ask();
      const [run] = await read('executions');
      expect(run).toMatchObject({ skillId: 'gather_blocks', status: 'suspended', reason: 'inventory-delta-unconfirmed' });
      expect(run.proposalId).toBe(first);
      expect(run.proposal_id).toBe(first);
      expect(run.execution_id).toBe(run.executionId);
      const second = await ask();
      expect(second).not.toBe(first);
      const next = (await read('executions')).find((row: { proposalId: string }) => row.proposalId === second);
      expect(next).toMatchObject({ status: 'failed', reason: 'no-observed-block:stone' });
      expect((await read('effects')).items).toMatchObject([{ executionId: run.executionId, status: 'partial', evidence: { observedFree: true, inventoryEvidence: 'missing' } }]);
      expect(await read('status')).not.toHaveProperty('inventory');
      const links = page.getByRole('button', { name: '查看本次采集', exact: true });
      await expect(links).toHaveCount(2);
      for (const [index, execution] of [next, run].entries()) {
        await links.nth(1-index).click();
        await expect(page.locator('.selectable.selected')).toContainText(execution.executionId);
        await expect(page.locator('.selectable.selected')).toContainText(index === 0 ? '未观察到可采集的石头' : '目标格已空，未确认拾取');
        await expect(button('取消执行')).toBeDisabled();
        if (index === 1) {
          await page.locator('.selectable.selected').click();
          await expect(button('取消执行')).toBeEnabled();
        }
        await button('控制').click();
      }
      // Deliberately replay the first call inside a fresh envelope. Neither copy should link.
      await page.route('**/api/v1/commands', async route => {
        const response = await route.fetch();
        const json = await response.json();
        const call = json.result.trace[0].toolCalls[0];
        call.arguments = call.arguments.replace(call.id, first);
        call.id = first;
        await route.fulfill({ response, json });
      }, { times: 1 });
      expect(await ask()).toBe(first);
      await expect(links).toHaveCount(1);
      await links.click();
      await expect(page.locator('.selectable.selected')).toContainText(next.executionId);
      await button('控制').click();
      // Crop the first entry, then the second, leaving the replayed third in view.
      // All filler messages are answered locally; no helper actions or new executions.
      const send = button('发送消息');
      await page.getByRole('textbox', { name: '发送给智能体的消息' }).fill('no action');
      for (let i = 0; i < 39; i++) {
        await expect(send).toBeEnabled();
        await send.click();
      }
      await expect(send).toBeEnabled();
      await expect(page.getByText('gather stone', { exact: true }).filter({ visible: true })).toHaveCount(2);
      await expect(links).toHaveCount(1);
      await send.click();
      await expect(send).toBeEnabled();
      await expect(links).toHaveCount(0);
      expect(await read('executions')).toHaveLength(3);
      await button('停止').click(); await button('确认停止').click();
      await expect.poll(() => child.exitCode).toBe(0);
      expect(commands).toEqual([...Array(43).fill('message'), 'stop']);
      return;
    }
    const id = page.getByRole('textbox', { name: '目标编号' });
    const text = page.getByRole('textbox', { name: '目标内容' });
    if (mode === 'mixed') {
      // Seed a paused goal that sorts before the running route. Only the fixture
      // request adds this status; all subsequent commands use the normal UI.
      await page.route('**/api/v1/commands', route => {
        const request = route.request().postDataJSON();
        request.payload.status = 'paused';
        return route.continue({ postData: JSON.stringify(request) });
      }, { times: 1 });
      await id.fill('a-paused'); await text.fill('walk 0 1'); await button('保存目标').click();
      await expect.poll(() => read('goals')).toMatchObject([{ goal_id: 'a-paused', status: 'paused' }]);
    }
    await id.fill('walk-test'); await text.fill('walk 0 3'); await button('保存目标').click();
    await expect(button('恢复会话')).toBeEnabled();
    expect((await read('status')).session.clientState).toBe('disconnected');
    await expect.poll(async () => (await read('events')).events.map((e: { kind: string }) => e.kind)).toContain('fixture.input-released');
    await expect.poll(() => read('executions')).toMatchObject([{ goalId: 'walk-test', status: 'canceled' }]);
    const [old] = await read('executions');
    if (mode !== 'mixed') await expect(button('修改目标')).toBeEnabled();
    await text.fill('   ');
    await expect(button('修改目标')).toBeDisabled();
    await id.fill('walk-test '); await text.fill('walk 0 2');
    await expect(button('修改目标')).toBeDisabled();
    await id.fill('other-goal'); await text.fill('walk 0 2');
    await expect(button('修改目标')).toBeDisabled();
    await expect(page.locator('.app-bar')).toContainText('离线模拟 · 已断开');
    const notice = page.getByRole('alert').filter({ hasText: '离线模拟已断开' });
    if (mode === 'mixed') {
      expect(await read('goals')).toMatchObject([{ goal_id: 'a-paused', status: 'paused' }, { goal_id: 'walk-test', status: 'active' }]);
      expect(await read('status')).not.toHaveProperty('soleLoopbackGoal');
      await expect(notice).not.toContainText('a-paused', { timeout: 1200 });
      await expect(notice).not.toContainText('walk-test');
      await expect(notice).toContainText('核对已保存目标');
      await button('会话').click();
      await expect(page.getByRole('heading', { name: 'walk 0 1' })).toHaveCount(0);
      await button('控制').click();
    } else await expect(notice).toContainText('walk-test');
    if (revise) {
      await id.fill('walk-test');
      const sent = page.waitForRequest(req => req.url().endsWith('/api/v1/commands') && req.method() === 'POST');
      await button('修改目标').click();
      expect((await sent).postDataJSON()).toMatchObject({ command: 'goal.revise', payload: {
        goalId: 'walk-test', expectedRevision: 1, change: 'walk 0 2',
      } });
      await expect(page.getByText('revision 2 · walk 0 2', { exact: true })).toBeVisible();
    }
    if (hold) {
      if (mode === 'uncertain') await page.route('**/api/v1/commands', async route => {
        if (route.request().postDataJSON().command !== 'pause') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({ response, json: { ...body, state: 'unknown', code: 'execution-settlement-timeout', result: { paused: true, settled: false, releaseUncertain: false } } });
      });
      await button('暂停').click();
      await expect(page.locator('.app-bar')).toContainText('离线模拟 · 已暂停 · 已断开');
      await expect(page.getByRole('alert').filter({ hasText: '恢复会话' })).toContainText('不会解除暂停');
      await expect(page.getByRole('alert').filter({ hasText: '恢复会话' })).toContainText('walk-test');
      await button('恢复会话').click();
      await expect.poll(() => read('status')).toMatchObject({ paused: true, session: { clientState: 'ready' } });
      const held = await read('status');
      expect(held.context.connectionEpoch).not.toBe(before.context.connectionEpoch);
      expect(held.body.z).toBeGreaterThan(0);
      await page.waitForTimeout(300);
      expect((await read('status')).body.z).toBe(held.body.z);
      await expect(page.getByText('已连接，仍处于暂停状态。')).toContainText('walk-test');
      await expect(page.getByText('尚未确认在途操作已停止。')).toHaveCount(mode === 'uncertain' ? 1 : 0);
      await page.waitForTimeout(1100);
      expect(await read('executions')).toEqual([old]);
      await expect(button('停止')).toBeEnabled();
      if (mode === 'uncertain') {
        await button('任务').click();
        await button('控制').click();
        await expect(page.getByText('尚未确认在途操作已停止。')).toBeVisible();
        await button('停止').click(); await button('确认停止').click();
        await expect.poll(() => child.exitCode).toBe(0);
        expect(commands).toEqual(['goal.set', 'pause', 'recover', 'stop']);
        return;
      }
    }
    await button(revise || hold ? '继续' : '恢复会话').click();
    await expect.poll(async () => (await read('executions')).map((e: { status: string }) => e.status),
      { intervals: [40, 60, 80] }).toContain('succeeded');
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
    expect(commands).toEqual(hold ? ['goal.set', 'pause', 'recover', 'resume', 'stop'] : revise ? ['goal.set', 'goal.revise', 'resume', 'stop']
      : mode === 'mixed' ? ['goal.set', 'goal.set', 'recover', 'stop'] : ['goal.set', 'recover', 'stop']);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
