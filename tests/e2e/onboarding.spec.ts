import { expect, test, type Page } from '@playwright/test';
import { cleanupAll, startServer } from './support.js';

test.afterEach(cleanupAll);

async function pairBrowser(page: Page) {
  const server = await startServer();
  await page.goto(server.url);
  await page.getByLabel('Pairing code').fill(server.pairingCode);
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('paired offline runtime cannot submit a candidate goal', async ({ page }) => {
  await pairBrowser(page);
  await expect(page.getByText(/Offline fixture · contract-ready/)).toBeVisible();
  await expect(page.getByLabel('Configured model')).toBeDisabled();
  await expect(page.getByLabel('Game connection')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Run goal' })).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Run a goal' })).toContainText(/unavailable/i);
});

// Synthetic HTTP envelopes: exercise the built GUI, not a game, model or external connection.
async function candidate(page: Page) {
  const profile = 'minecraft-26.1-candidate';
  const provider = { provider: 'openai', model: 'fixture-model', configured: true, networkEnabled: true, transport: 'network' };
  const capabilities = { profile, provider, skills: ['fixture-gather'], inputsEnabled: true };
  const status = {
    state: 'running', paused: false, stopping: false, session: { state: 'running' },
    context: { serverProfileId: profile, connectionEpoch: 'c1', bodyEpoch: 'b1', dimension: 'minecraft:overworld' },
    observation: { source: 'observed-server', freshness: 'current', gap: false },
  };
  const writes: Array<{ command: string; payload: unknown }> = [];
  const goals: Array<{ goal_id: string; text: string; status: string; revision: number }> = [];
  const executions: Array<{ execution_id: string; skill_id: string; goal_id: string; status: string }> = [];
  const reply = { state: 'terminal', result: { response: { text: 'I found wood.', stopReason: 'end_turn' } } };
  let release: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  await page.route('**/api/v1/**', async route => {
    const endpoint = new URL(route.request().url()).pathname.slice('/api/v1/'.length);
    if (endpoint === 'events/stream') return route.fulfill({ status: 204 });
    if (endpoint === 'commands') {
      const { command, payload, requestId } = route.request().postDataJSON();
      writes.push({ command, payload });
      if (command === 'message') await pending;
      if (command === 'pause') { status.paused = true; release?.(); }
      return route.fulfill({ json: { command, requestId, ...(command === 'message' ? reply : { state: 'terminal' }) } });
    }
    const responses: Record<string, unknown> = { provider, capabilities, status, config: { profile }, effects: { items: [] }, goals, executions, places: [] };
    if (!(endpoint in responses)) return route.abort();
    return route.fulfill({ json: responses[endpoint] });
  });
  const server = await startServer();
  await page.goto(server.url);
  const model = page.getByLabel('Configured model');
  const body = page.getByLabel('Game connection');
  const goal = page.getByLabel('Describe your goal');
  const run = page.getByRole('button', { name: 'Run goal' });
  await expect(model).toBeEnabled();
  return { model, body, goal, run, status, provider, capabilities, writes, reply, goals, executions,
    hold: () => { pending = new Promise<void>(resolve => { release = resolve; }); },
    choose: async () => { await model.check(); await body.check(); },
  };
}

test('a selected model and connection send free text once; a model reply is not game evidence', async ({ page }) => {
  const c = await candidate(page);
  const text = '先看周围，再决定去哪儿。';
  await c.goal.fill(text);
  await expect(c.run).toBeDisabled();
  await expect(page.getByText(/may change the game world/)).toBeVisible();
  await expect(page.locator('.hero-status')).toHaveText('Awaiting confirmation');
  await c.choose();
  await expect(page.locator('.hero-status')).toHaveText('Game actions enabled');
  await expect(page.getByText(/fixture-gather/)).not.toBeVisible();
  const details = page.getByText('Session details', { exact: true });
  await details.focus(); await page.keyboard.press('Enter');
  await expect(page.getByText(/fixture-gather/)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/fixture-gather/)).not.toBeVisible();
  await expect(page.getByText(/may change the game world/)).not.toBeVisible();
  await expect(page.getByText(/Describe your goal in your own words/)).not.toBeVisible();
  await expect(page.getByText('Overworld', {exact: true})).toBeVisible();
  for (const width of [360, 768, 1024]) {
    await page.setViewportSize({ width, height: 820 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  }
  await c.run.click();
  const result = page.getByRole('region', { name: 'Goal response' });
  await expect(result).toContainText('I found wood.');
  await expect(result).toContainText(/not verified/i);
  expect(c.writes).toEqual([{ command: 'message', payload: { text } }]);
  c.reply.state = 'unknown';
  await c.goal.fill('改为观察水源');
  await c.run.click();
  await expect(result).toContainText('unknown');
  await expect(result).not.toContainText(/not verified/i);
  await expect(result).not.toContainText('I found wood.');
  expect(c.writes[1]).toEqual({ command: 'message', payload: { text: '改为观察水源' } });
});

test('stale selection cannot write, read-only, stale observation and fixture model stay blocked', async ({ page }) => {
  const c = await candidate(page);
  await c.choose();
  await c.goal.fill('Look around');
  c.status.context.bodyEpoch = 'b2';
  await c.run.click();
  await expect(c.run).toBeDisabled();
  expect(c.writes).toEqual([]);
  await expect(page.getByRole('alert')).toContainText('No goal was sent');
  await expect(page.getByRole('log')).not.toContainText(/Checking the selected connection|Check Tasks for the prior turn/);
  const refresh = () => page.getByRole('button', { name: 'Refresh' }).click();
  c.capabilities.inputsEnabled = false;
  await refresh();
  await expect(c.body).toBeDisabled();
  await expect(page.getByText('Read only', { exact: true })).toBeVisible();
  await expect(page.getByText(/Game actions are disabled by the service/)).not.toBeVisible();
  await expect(page.getByText('Confirm the model and connection first')).not.toBeVisible();
  c.capabilities.inputsEnabled = true;
  c.status.observation.gap = true;
  await refresh();
  await expect(page.getByRole('region', { name: 'Run a goal' })).toContainText(/observation/i);
  await expect(c.body).toBeDisabled();
  c.status.observation.gap = false;
  c.provider.transport = 'fixture';
  await refresh();
  await expect(c.model).toBeDisabled();
  await expect(c.run).toBeDisabled();
  await page.getByRole('button', { name: 'Conversation' }).click();
  await page.getByLabel('Message to agent').fill('No bypass');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
});

test('only active work is prominent, opens the correct execution and disappears when paused', async ({ page }) => {
  const c = await candidate(page);
  c.goals.push({ goal_id: 'g1', text: '修补屋顶', status: 'active', revision: 2 });
  c.executions.push({ execution_id: 'e1', skill_id: 'place_one', goal_id: 'g1', status: 'running' });
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('修补屋顶', { exact: true })).toBeVisible();
  await expect(page.getByText('What’s next?')).not.toBeVisible();
  const action = page.getByRole('button', { name: 'Placing a block' });
  c.executions[0]!.goal_id = 'other';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(action).not.toBeVisible();
  c.executions[0]!.goal_id = 'g1';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await action.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.row.selected')).toContainText('e1');
  await page.getByRole('button', { name: 'Overview' }).click();
  c.status.paused = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('button', { name: 'Resume session' })).toBeVisible();
  await expect(action).not.toBeVisible();
  c.status.paused = false; c.goals[0]!.status = 'completed'; c.executions[0]!.status = 'succeeded';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('What’s next?')).toBeVisible();
  await expect(page.getByText('修补屋顶', { exact: true })).not.toBeVisible();
  expect(c.writes).toEqual([]);
});

test('pause cancels active work while a turn is pending; a late reply cannot imply success', async ({ page }) => {
  const c = await candidate(page);
  await c.choose();
  c.hold();
  await c.goal.fill('Find a safe spot');
  await c.run.click();
  await expect.poll(() => c.writes.length).toBe(1);
  await page.getByRole('button', { name: 'Pause and cancel active work' }).click();
  await expect.poll(() => c.writes.map(w => w.command)).toEqual(['message', 'pause']);
  await expect(page.locator('.hero-status')).toContainText('Paused');
  await expect(page.getByRole('region', { name: 'Goal response' })).not.toContainText('I found wood.');
  await expect(c.run).toBeDisabled();
});

test('large text in a shallow window keeps the full model identity, reply and interruption accessible', async ({ page }) => {
  const c = await candidate(page);
  const long = '测试目标和记录'.repeat(12) + 'unbroken-model-id'.repeat(10);
  c.provider.model = long;
  c.reply.result.response.text = long;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText(`openai · ${long}`, { exact: true })).toBeVisible();
  await c.choose();
  await c.goal.fill(long);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await page.setViewportSize({ width: 360, height: 380 });
  expect(await page.locator('.brand-name').evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBeTruthy();
  await c.run.click();
  await expect(page.getByRole('region', { name: 'Goal response' })).toContainText(long);
  await expect(page.getByText(`openai · ${long}`, { exact: true }).filter({visible: true})).toBeVisible();
  await expect(page.getByText('Minecraft 26.1 · candidate', {exact: true})).toBeVisible();
  await expect(page.getByRole('link', { name: 'Skip to workspace' })).not.toBeInViewport();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 380 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.getByRole('button', { name: 'Pause and cancel active work' }).click({ trial: true });
  }
});

test('inconsistent service and capability readings cannot authorize a model turn', async ({ page }) => {
  const c = await candidate(page);
  await c.choose();
  await c.goal.fill('Review the inventory');
  c.capabilities.provider = { ...c.provider, model: 'another-model' };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(c.model).toBeDisabled();
  await expect(c.run).toBeDisabled();
  expect(c.writes).toEqual([]);
});

test('keyboard selects the current session and sends only on an explicit shortcut, not IME input', async ({ page }) => {
  const c = await candidate(page);
  await c.model.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(c.body).toBeFocused();
  await page.keyboard.press('Space');
  await c.goal.fill('寻找最近的树');
  await c.goal.dispatchEvent('keydown', { isComposing: true, ctrlKey: true, key: 'Enter' });
  await page.keyboard.press('Enter');
  expect(c.writes).toEqual([]);
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('region', {name: 'Goal response'})).toContainText('I found wood.');
  expect(c.writes).toEqual([{command: 'message', payload: { text: '寻找最近的树' }}]);
  await c.goal.fill('再看看周围');
  await c.run.click();
  await expect(page.getByRole('log')).toContainText('寻找最近的树');
  await expect(page.getByRole('region', {name: 'Goal response'})).toContainText('再看看周围');
});
