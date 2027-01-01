import { expect, test as base, type Page } from '@playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';

// A synthetic *already paired* API, not evidence of a game or server authorization.
// Use a real loopback EventSource so that stream loss and reconnection exercise the browser.
const profile = 'minecraft-26.1-candidate';
const longId = `rare_${'a'.repeat(59)}`;
const items = [{ item: 'cobblestone', count: 5 }, { item: longId, count: 2 }];
const complete = { state: 'complete', scope: 'player-5-45', revision: 'r1', items };

async function fixture(page: Page) {
  const status = {
    state: 'running', paused: false, stopping: false, session: { state: 'running' }, inventory: 7,
    context: { serverProfileId: profile, accountId: 'p1', worldGenerationId: 'w1', dimension: 'minecraft:overworld', connectionEpoch: 'c1', bodyEpoch: 'b1' },
    observation: { source: 'observed-server', freshness: 'current', gap: false, revision: 'r1', threeDimensional: true, mode: '3d' },
  };
  const provider = { configured: false, networkEnabled: false, transport: 'fixture' };
  const api: Record<string, unknown> = {
    provider, status, config: { profile }, capabilities: { profile, provider, inputsEnabled: false, skills: [] },
    effects: { items: [] }, goals: [], executions: [], places: [],
  };
  const state = { reads: 0, plain: 200, code: 200, view: complete as unknown, hold: false, connections: 0 };
  const unexpected: string[] = [];
  let stream: ServerResponse;
  let release: () => void = () => { throw Error('No pending read'); };
  let seq = 0;
  const snapshot = (boot = 'boot1', gap = false) => {
    const cursor = String(++seq);
    stream.write(`id: ${boot}:${cursor}\nevent: snapshot\ndata: ${JSON.stringify({ ...status, capabilities: api.capabilities, cursor, gap, executionsTotal: 0 })}\n\n`);
  };
  const server = createServer((req, res) => {
    const path = req.url!;
    if (req.method === 'GET') {
      if (path === '/' || /^\/assets\/[\w-]+\.(js|css)$/.test(path)) {
        res.setHeader('Content-Type', path === '/' ? 'text/html; charset=utf-8' : path.endsWith('.js') ? 'text/javascript' : 'text/css');
        return res.end(readFileSync(new URL(`../../dist/web${path === '/' ? '/index.html' : path}`, import.meta.url)));
      }
      if (path === '/favicon.ico') return res.writeHead(204).end();
      if (path.startsWith('/api/v1/events/stream?cursor=')) {
        stream = res;
        state.connections++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        return res.write('retry: 500\n\n');
      }
      res.setHeader('Content-Type', 'application/json');
      if (path === '/api/v1/status?view=inventory') {
        state.reads++;
        const body = JSON.stringify({ ...status, inventoryView: state.view });
        const code = state.code;
        const send = () => res.writeHead(code, { 'Cache-Control': 'no-store' }).end(body);
        if (state.hold) { release = send; return; }
        return send();
      }
      const key = path === '/api/v1/effects?limit=100' ? 'effects' : path.slice('/api/v1/'.length);
      if (path.startsWith('/api/v1/') && Object.hasOwn(api, key)) {
        return res.writeHead(key === 'status' ? state.plain : 200).end(JSON.stringify(api[key]));
      }
    }
    unexpected.push(`${req.method} ${path}`);
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No loopback listener');
  const origin = `http://127.0.0.1:${address.port}`;
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unexpected.push('non-loopback request');
    return route.abort();
  });
  return {
    state, status, snapshot, unexpected,
    close: async () => { await page.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); },
    disconnect: () => stream.end(),
    retentionGap: () => {
      const frame = { gap: true, reason: 'retention-gap', cursor: String(seq), availableFrom: String(seq + 1), head: String(seq + 1) };
      stream.write(`event: gap\ndata: ${JSON.stringify(frame)}\n\n`);
      status.observation.revision = 'r2';
      snapshot('boot1', true);
    },
    release: () => { state.hold = false; release(); },
    load: async () => {
      await page.goto(origin);
      await expect(page.locator('.stream-state')).toBeVisible();
      await expect(page.locator('.refresh-button')).toBeEnabled();
      expect(state.reads).toBe(0);
    },
    open: page.getByRole('button', { name: /^(View inventory|查看背包)$/ }),
    refresh: page.getByRole('button', { name: /^(Refresh inventory|刷新背包)$/ }),
    panel: page.getByRole('region', { name: /^(Inventory|背包)$/ }),
  };
}

const test = base.extend<{ ui: Awaited<ReturnType<typeof fixture>> }>({
  ui: async ({ page }, use) => {
    const ui = await fixture(page);
    try { await use(ui); } finally { await ui.close(); expect(ui.unexpected).toEqual([]); }
  },
});

for (const locale of ['en-US', 'zh-CN']) test.describe(locale, () => {
  test.use({ locale, reducedMotion: 'reduce' });
  test('manual, read-only inventory remains legible with long IDs and large text', async ({ page, ui }) => {
    const zh = locale === 'zh-CN';
    await ui.load();
    await expect(ui.open).toBeEnabled();
    await ui.open.focus();
    await page.keyboard.press('Enter');
    await expect(ui.panel).toContainText(zh ? '上次核验快照' : 'Last verified snapshot');
    await expect(ui.panel).toContainText(zh ? '圆石' : 'Cobblestone');
    await expect(ui.panel).toContainText(longId);
    await expect(ui.panel.getByRole('listitem').filter({ hasText: 'cobblestone' })).toContainText('5');
    await expect(ui.panel).toContainText(zh ? '不含容器' : 'Excludes containers');
    await expect(ui.panel.locator('time')).toHaveText(/\d+:\d+/);
    await expect(ui.panel).not.toContainText('player-5-45');
    await expect(page.getByRole('log')).not.toContainText(longId);
    await expect(page.getByRole('checkbox')).toHaveCount(2);
    for (const choice of await page.getByRole('checkbox').all()) await expect(choice).toBeDisabled();
    for (const [width, height, size] of [[1024, 768, 16], [768, 420, 16], [360, 740, 16], [360, 360, 24]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(px => { document.documentElement.style.fontSize = `${px}px`; }, size);
      await ui.refresh.scrollIntoViewIfNeeded();
      await expect(ui.refresh).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      const overflow = await ui.panel.evaluate(e => [...e.querySelectorAll('*')]
        .filter(x => x.clientWidth > 0 && x.scrollWidth > x.clientWidth + 1).map(x => x.tagName));
      expect(overflow).toEqual([]);
    }
    expect(ui.state.reads).toBe(1);
    await page.getByRole('button', { name: zh ? '收起背包' : 'Hide inventory' }).click();
    await expect(page.locator('body')).not.toContainText(longId);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(longId);
  });
});

test('denial, failure, incomplete and inconsistent reads never display stale holdings or imply empty', async ({ ui }) => {
  await ui.load();
  await ui.open.click();
  for (const [code, view, message] of [
    [401, complete, 'Access denied'], [403, complete, 'Access denied'], [503, complete, 'Connection lost'],
    [200, { state: 'unknown' }, 'Unable to verify'],
    [200, { ...complete, revision: 'other' }, 'Unable to verify'],
    [200, { ...complete, items: [] }, 'Unable to verify'],
  ] as const) {
    await expect(ui.panel).toContainText(longId);
    Object.assign(ui.state, { code, view });
    await ui.refresh.click();
    await expect(ui.panel.getByRole('status')).toContainText(message);
    await expect(ui.panel).not.toContainText('Inventory is empty');
    await expect(ui.panel.getByRole('listitem')).toHaveCount(0);
    Object.assign(ui.state, { code: 200, view: complete });
    await ui.refresh.click();
  }
  await expect(ui.panel).toContainText(longId);
  ui.status.inventory = 0;
  ui.snapshot();
  await expect(ui.panel).not.toContainText(longId);
  ui.state.view = { ...complete, items: [] };
  await ui.refresh.click();
  await expect(ui.panel).toContainText('Inventory is empty');
  expect(ui.state.reads).toBe(14);
});

test('retention gap needs a new ordinary read after gap:true and a manual inventory request, not another snapshot', async ({ page, ui }) => {
  // Keep the 2.5 s background poll from acknowledging the gap during assertions.
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await ui.load();
  await ui.open.click();
  await expect(ui.panel).toContainText(longId);
  const field = (key: string) => page.locator('.kv-row').filter({ has: page.getByText(key, { exact: true }) }).locator('.kv-value');
  const total = field('UI / inventory');
  await expect(total).toHaveText('— / 7');

  // Hold a successful same-scope status request made *before* the gap. Its
  // completion cannot acknowledge the server's later resynchronization.
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let started = false;
  await page.route('**/api/v1/status', async route => {
    const response = await route.fetch();
    started = true;
    await waiting;
    await route.fulfill({ response });
  }, { times: 1 });
  const regular = page.locator('.refresh-button');
  const warning = page.getByText(/Live updates were interrupted/);
  try {
    await regular.click();
    await expect.poll(() => started).toBe(true);
    ui.retentionGap();
    await expect(warning).toBeVisible();
    await expect(field('Revision')).toHaveText('r2');
    await expect(total).toHaveText('— / —');
    await expect(ui.panel).not.toContainText(longId);
  } finally { release(); }
  await expect(regular).toBeEnabled();
  await ui.refresh.click();
  await expect(ui.panel).not.toContainText(longId);
  await expect(total).toHaveText('— / —');
  expect(ui.state.reads).toBe(1);

  // The stream stays open but sends no more snapshots. History must remain
  // visible even when this fresh HTTP check allows a new manual read.
  ui.state.view = { ...complete, revision: 'r2' };
  const acknowledge = async () => {
    const successfulRead = page.waitForResponse(r => r.url().endsWith('/api/v1/status') && r.ok());
    await regular.click();
    await successfulRead;
    await expect(regular).toBeEnabled();
  };
  ui.status.context.accountId = 'other-player';
  await acknowledge();
  await ui.refresh.click();
  await expect(total).toHaveText('— / —');
  expect(ui.state.reads).toBe(1);
  ui.status.context.accountId = 'p1';
  await acknowledge();
  await expect(warning).toBeVisible();
  await expect(total).toHaveText('— / —');
  expect(ui.state.reads).toBe(1);
  await ui.refresh.click();
  await expect(ui.panel).toContainText(longId, { timeout: 3000 });
  await expect(total).toHaveText('— / 7');
  await expect(warning).toBeVisible();
  expect(ui.state.reads).toBe(2);
});

test('boot restart, same-total body change and failed ordinary refresh each revoke a visible snapshot', async ({ page, ui }) => {
  await ui.load();
  ui.snapshot();
  const plainRefresh = async () => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/v1/status'));
    await page.locator('.refresh-button').click();
    await response;
    await expect(page.locator('.refresh-button')).toBeEnabled();
  };
  await plainRefresh();
  await ui.open.click();
  await expect(ui.panel).toContainText(longId);
  ui.snapshot('boot2');
  await expect(ui.panel).not.toContainText(longId);
  await plainRefresh();
  await ui.refresh.click();
  await expect(ui.panel).toContainText(longId);
  ui.status.context.bodyEpoch = 'b2';
  ui.snapshot('boot2');
  await expect(ui.panel).not.toContainText(longId);
  await ui.refresh.click();
  await expect(ui.panel).toContainText(longId);
  ui.state.plain = 503;
  await plainRefresh();
  await expect(ui.panel).not.toContainText(longId);
  ui.state.plain = 200;
  await plainRefresh();
  await expect(ui.panel).not.toContainText(longId);
  expect(ui.state.reads).toBe(3);
});

// Emulate an unabortable transport, so a stale response actually reaches the
// production generation check instead of just being dropped by Chromium.
async function allowLateResponse(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, options) => String(input).endsWith('/status?view=inventory')
      ? original(input, { ...options, signal: undefined }) : original(input, options);
  });
}

async function deliverLate(page: Page, ui: Awaited<ReturnType<typeof fixture>>) {
  const late = page.waitForResponse(r => r.url().endsWith('/status?view=inventory'));
  ui.release();
  const response = await late;
  expect((await response.json()).inventoryView.items).toEqual(items);
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(page.locator('body')).not.toContainText(longId);
}

test('a superseded read cannot replace newer items with the same total or reappear after pairing loss', async ({ page, ui }) => {
  await allowLateResponse(page);
  await ui.load();
  ui.state.hold = true;
  await ui.open.click();
  await expect.poll(() => ui.state.reads).toBe(1);
  ui.state.hold = false;
  ui.state.view = { ...complete, items: [{ item: 'dirt', count: 7 }] };
  await ui.refresh.click();
  await expect(ui.panel).toContainText('Dirt');
  await deliverLate(page, ui);
  await expect(ui.panel).toContainText('Dirt');
  ui.state.hold = true;
  ui.state.view = complete;
  await ui.refresh.click();
  await expect.poll(() => ui.state.reads).toBe(3);
  ui.state.plain = 401;
  await page.locator('.refresh-button').click();
  await expect(page.getByRole('dialog', { name: 'Pair this browser' })).toBeVisible();
  await deliverLate(page, ui);
  await expect(page.locator('body')).not.toContainText(longId);
  expect(ui.state.reads).toBe(3);
});

test('same identity after real EventSource reconnection cannot revive an earlier pending refresh', async ({ page, ui }) => {
  await allowLateResponse(page);
  await ui.load();
  await ui.open.click();
  await expect(ui.panel).toContainText(longId);
  ui.state.hold = true;
  await ui.refresh.click();
  await expect.poll(() => ui.state.reads).toBe(2);
  await expect(ui.panel).toContainText('Checking inventory');
  await expect(ui.panel).not.toContainText(longId);
  ui.disconnect();
  await expect(ui.panel).toContainText('Connection lost');
  await expect.poll(() => ui.state.connections).toBeGreaterThan(1);
  await expect(page.locator('.stream-state')).toBeVisible();
  await deliverLate(page, ui);
  expect(ui.state.reads).toBe(2);
  await ui.refresh.click();
  await expect(ui.panel).toContainText(longId);
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(ui.open).toBeVisible();
  await expect(page.locator('body')).not.toContainText(longId);
  expect(ui.state.reads).toBe(3);
});

test('hidden page and ten-second deadline from request start discard snapshots and late responses', async ({ page, ui }) => {
  await allowLateResponse(page);
  await page.clock.install();
  await ui.load();
  await ui.open.click();
  await expect(ui.panel).toContainText(longId);
  // Synthetic Page Visibility events; no dependence on headless tab scheduling.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(ui.panel).not.toContainText(longId);
  await page.clock.fastForward(10_001);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(ui.panel).not.toContainText(longId);
  ui.state.hold = true;
  await ui.refresh.click();
  await expect.poll(() => ui.state.reads).toBe(2);
  await page.clock.fastForward(10_001);
  await expect(ui.panel).toContainText('Snapshot expired');
  await deliverLate(page, ui);
  await ui.refresh.click();
  await expect(ui.panel).toContainText(longId);
  await page.clock.fastForward(10_001);
  await expect(ui.panel).toContainText('Snapshot expired');
  await expect(ui.panel).not.toContainText(longId);
  expect(ui.state.reads).toBe(3);
});
