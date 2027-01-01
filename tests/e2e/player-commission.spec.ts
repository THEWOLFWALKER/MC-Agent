import { expect } from '@playwright/test';
import { test as base, identity } from './player-readonly-fixture.js';

// The paired loopback fixture serves the real bundle and native SSE. Only the
// dedicated HTTP contract below is synthetic, not a provider or game result.
const root = '/api/v1/player-commission';
const previewId = 'b49be708-5943-4cbc-9833-6676d313fb29';
const plan = { block: 'grass_block', from: { x: 12, y: 64, z: -5 }, stand: { x: 13, y: 64, z: -5 },
  target: { x: 14, y: 64, z: -5 }, dirtBefore: 9 };
const text = '  请帮我再挖一块泥土。  ';
const test = base.extend<{ flow: Flow }>({
  flow: async ({ ui, page }, use) => {
    const panel = page.getByRole('region', { name: /^(One-time commission|单次委托)$/ });
    const question = panel.getByRole('textbox');
    const consent = panel.getByRole('checkbox');
    const propose = panel.getByRole('button', { name: /^(Send request|发送委托)$/ });
    const approve = panel.getByRole('button', { name: /^(Approve once|授权一次)$/ });
    const posts: { path: string; body: Record<string, unknown> }[] = [];
    const state = { record: { state: 'ready' } as Record<string, unknown>, decision: 'preview', drop: false, approved: 'observed',
      conflict: false, delay: Promise.resolve(), action: Promise.resolve(), plan, lifetime: 60000, reads: 0, auth: false };
    await page.route('**/api/v1/config', async route => {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const config = await response.json();
      config.playerCommission = config.playerReadonly;
      if (!state.conflict) delete config.playerReadonly;
      await route.fulfill({ response, json: config });
    });
    await page.route('**/api/v1/player-commission**', async route => {
      const req = route.request();
      const { pathname, search, origin } = new URL(req.url());
      if (origin !== new URL(page.url()).origin || search || !ui.state.paired) return route.fallback();
      if (req.method() === 'GET' && pathname === root) {
        state.reads++;
        return route.fulfill({ json: state.record });
      }
      const headers = req.headers();
      if (req.method() !== 'POST' || headers['x-csrf-token'] !== 'c'.repeat(48) || headers.authorization ||
        !headers['content-type']?.startsWith('application/json')) return route.fallback();
      const path = pathname.slice(root.length);
      const body = req.postDataJSON();
      posts.push({ path, body });
      const { requestId } = body;
      if (state.auth) return route.fulfill({ status: 403, json: {} });
      if (path === '/propose') {
        state.record = { state: state.decision === 'preview' ? 'pending' : state.decision, requestId };
        const json = state.decision === 'preview' ? { state: 'preview', requestId, previewId, plan: state.plan, expiresAt: Date.now() + state.lifetime } : state.record;
        await state.delay;
        return route.fulfill({ json });
      }
      if (path === '/approve') {
        await state.action;
        state.record = { state: state.approved, requestId, ...(state.approved === 'observed' ? { plan: state.plan } : {}) };
        return state.drop ? route.abort() : route.fulfill({ json: state.record });
      }
      if (path === '/cancel') {
        state.record = { state: 'unknown', requestId };
        return route.fulfill({ json: state.record });
      }
      return route.fallback();
    });
    await use({ panel, question, consent, propose, approve, posts, state, start: async () => {
      await ui.pair();
      await question.fill(text);
      await expect(propose).toBeDisabled();
      await consent.check();
      await propose.click();
      await expect.poll(() => posts.length).toBe(1);
    } });
    expect(ui.requests).toEqual([]);
  },
});

type Flow = {
  panel: import('@playwright/test').Locator; question: Flow['panel']; consent: Flow['panel']; propose: Flow['panel']; approve: Flow['panel'];
  posts: { path: string; body: Record<string, unknown> }[];
  state: { record: Record<string, unknown>; decision: string; approved: string; drop: boolean; conflict: boolean; delay: Promise<void>; action: Promise<void>; plan: typeof plan; lifetime: number; reads: number; auth: boolean };
  start(): Promise<void>;
};

test('two explicit permissions, exact target and no duplicate dispatch; depleted history survives refresh', async ({ flow: f, ui, page }) => {
  await ui.pair();
  await expect(f.panel).toBeVisible();
  await expect(page.getByLabel('Describe your goal')).toHaveCount(0);
  for (const part of ['laneai.dev', 'deepseek-v4.1-flash-1214', 'text only', 'charges']) await expect(f.panel).toContainText(part, { ignoreCase: true });
  await f.question.fill(' '.repeat(1024) + 'x');
  await expect(f.consent).toBeDisabled();
  await f.question.fill('other'); await f.consent.check(); await f.question.fill(text);
  await expect(f.consent).not.toBeChecked();
  await f.consent.check();
  await f.propose.evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
  await expect(f.approve).toBeDisabled();
  await expect(f.consent).not.toBeChecked();
  for (const part of ['Grass block', '12, 64, -5', '13, 64, -5', '14, 64, -5', '9', '10', 'tool', 'terrain', 'return', 'pickup']) await expect(f.panel).toContainText(part, { ignoreCase: true });
  const requestId = f.posts[0].body.requestId;
  expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(f.posts).toEqual([{ path: '/propose', body: { requestId, question: text, context: identity, allowDisclosure: true } }]);
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  for (const key of [text, previewId, 'allowDisclosure', 'allowAction']) expect(storage).not.toContain(key);
  await f.consent.check();
  await f.approve.evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
  await expect(f.panel).toContainText(/protocol.*not independently verified/i);
  ui.status.observation.freshness = 'stale'; ui.snapshot();
  await expect(f.panel).toContainText(/not independently verified/i);
  await page.reload();
  await expect(f.panel).toContainText(/not independently verified/i);
  expect(f.posts.slice(1)).toEqual([{ path: '/approve', body: { requestId, context: identity, previewId, allowAction: true } }]);
  await expect(f.propose).toHaveCount(0);
  ui.status.observation.freshness = 'current'; ui.snapshot();
  await page.getByRole('button', { name: 'View inventory' }).click();
  await expect(page.getByRole('region', { name: 'Inventory' })).toContainText('Oak Planks');
});

for (const reason of ['disconnect', 'identity', 'pause', 'hide', 'dismiss', 'edit', 'expire'] as const) {
  test(`revokes a preview on ${reason}, no authority from later reads`, async ({ flow: f, page, ui }) => {
    if (reason === 'expire') f.state.lifetime = 1500;
    await f.start(); await f.consent.check(); await expect(f.approve).toBeEnabled();
    if (reason === 'disconnect') ui.disconnect();
    if (reason === 'identity') { ui.status.context.bodyEpoch = 'b2'; ui.snapshot(); }
    if (reason === 'pause') { ui.status.paused = true; ui.snapshot(); ui.status.paused = false; ui.snapshot(); }
    if (reason === 'hide') await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    if (reason === 'dismiss') await f.panel.getByRole('button', { name: 'Cancel commission' }).click();
    if (reason === 'edit') await f.question.fill('new request');
    await expect.poll(() => f.posts.length).toBe(2);
    expect(f.posts[1]).toEqual({ path: '/cancel', body: { requestId: f.posts[0].body.requestId, context: identity } });
    await expect(f.approve).toHaveCount(0);
    await expect(f.panel).toContainText(/cannot undo/i);
    f.state.record = { state: 'pending', requestId: f.posts[0].body.requestId, plan };
    await page.reload();
    await expect(f.panel).toContainText(/pending/i);
    await expect(f.approve).toHaveCount(0);
    await expect(f.propose).toHaveCount(0);
  });
}

test('disconnect during a delayed proposal prevents late preview', async ({ flow: f, ui }) => {
  let release!: () => void;
  f.state.delay = new Promise<void>(done => { release = done; });
  await f.start(); ui.disconnect();
  await expect.poll(() => f.posts.map(p => p.path)).toEqual(['/propose', '/cancel']);
  release(); await ui.refresh();
  await expect(f.approve).toHaveCount(0);
});

test('lost approval reply only checks stored status, never retries or cancels', async ({ flow: f }) => {
  f.state.drop = true;
  await f.start(); await f.consent.check(); await f.approve.click();
  await expect(f.panel).toContainText(/unconfirmed/i);
  await f.panel.getByRole('button', { name: 'Check result' }).click();
  await expect(f.panel).toContainText(/not independently verified/i);
  expect(f.posts.map(p => p.path)).toEqual(['/propose', '/approve']);
});

test('a timed out read cannot overwrite a newer result even if the old transport ignores abort', async ({ flow: f, page }) => {
  f.state.drop = true;
  await f.start(); await f.consent.check(); await f.approve.click();
  const check = f.panel.getByRole('button', { name: 'Check result' });
  await check.waitFor();
  await page.evaluate(path => {
    const original = window.fetch;
    window.fetch = async (url, init) => {
      if (String(url) !== path) return original(url, init);
      window.fetch = original;
      const stale = await original(url, { ...init, signal: undefined });
      await new Promise<void>(resolve => window.addEventListener('release-stale-read', () => resolve(), { once: true }));
      const read = stale.json.bind(stale);
      stale.json = async () => {
        const body = await read();
        document.documentElement.dataset.stale = 'returned';
        return body;
      };
      return stale;
    };
  }, root);
  const observed = f.state.record;
  f.state.record = { state: 'ready' };
  await check.click();
  await expect(check).toBeHidden();
  await expect(check).toBeVisible({ timeout: 6500 });
  expect(f.state.reads).toBe(2);
  f.state.record = observed;
  await check.click();
  await expect(f.panel).toContainText(/not independently verified/i);
  await page.evaluate(() => window.dispatchEvent(new Event('release-stale-read')));
  await expect(page.locator('html')).toHaveAttribute('data-stale', 'returned');
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(f.panel).toContainText(/not independently verified/i);
  await expect(f.consent).toHaveCount(0);
  expect(f.state.reads).toBe(3);
  expect(f.posts.map(p => p.path)).toEqual(['/propose', '/approve']);
});

test('one step down explicitly warns about the drop and return jump', async ({ flow: f }) => {
  f.state.plan = { ...plan, stand: { ...plan.stand, y: 63 } };
  await f.start();
  await expect(f.panel).toContainText(/one-block drop/i);
  await expect(f.panel).toContainText(/jump back/i);
  await expect(f.approve).toBeDisabled();
});

for (const lost of [true, false]) test(`after approval transient observation loss tolerates movement, disconnect=${lost}`, async ({ flow: f, ui }) => {
  let release!: () => void;
  f.state.action = new Promise<void>(done => { release = done; });
  await f.start(); await f.consent.check(); await f.approve.click();
  await expect.poll(() => f.posts.length).toBe(2);
  ui.status.observation.freshness = 'stale'; ui.snapshot();
  await ui.refresh();
  await expect(f.panel).toContainText(/attempting collection/i);
  if (lost) {
    ui.status.session.clientState = 'disconnected'; ui.snapshot();
    await expect.poll(() => f.posts.map(p => p.path)).toEqual(['/propose', '/approve', '/cancel']);
  }
  release();
  await expect(f.panel).toContainText(lost ? /cannot undo/i : /not independently verified/i);
});

for (const decision of ['no-target', 'declined']) test(`no second attempt after ${decision}`, async ({ flow: f }) => {
  f.state.decision = decision;
  await f.start();
  await expect(f.panel).toContainText(decision === 'declined' ? /declined/i : /no safe target/i);
  await expect(f.propose).toHaveCount(0); await expect(f.approve).toHaveCount(0);
});

test('conflicting modes never fall back to generic or read-only composer', async ({ flow: f, ui, page }) => {
  f.state.conflict = true; await ui.pair();
  await expect(f.panel).toContainText(/unavailable/i);
  await expect(ui.panel).toHaveCount(0); await expect(page.getByLabel('Describe your goal')).toHaveCount(0);
  expect(f.state.reads).toBe(0);
});

test('loss of authorization on approval clears the preview and blocks re-use', async ({ flow: f }) => {
  await f.start(); await f.consent.check(); f.state.auth = true;
  await f.approve.click();
  await expect(f.panel).toContainText(/unavailable/i);
  await expect(f.approve).toHaveCount(0);
  await expect.poll(() => f.posts.map(p => p.path)).toEqual(['/propose', '/approve', '/cancel']);
});

test('a nonterminal proposal response cannot be used as a pending action', async ({ flow: f }) => {
  f.state.decision = 'pending';
  await f.start();
  await expect(f.panel).toContainText(/unconfirmed/i);
  await expect(f.approve).toHaveCount(0);
});

for (const state of ['declined', 'no-target', 'pending']) test(`approval cannot report ${state} as a known outcome`, async ({ flow: f }) => {
  f.state.approved = state;
  await f.start(); await f.consent.check(); await f.approve.click();
  await expect(f.panel).toContainText(/outcome unconfirmed/i);
  await expect(f.panel).not.toContainText(/no game action/i);
});

test('a stale ready or unrelated observation after losing approval cannot unlock a second request or claim a gain', async ({ flow: f }) => {
  f.state.drop = true;
  await f.start(); await f.consent.check(); await f.approve.click();
  const check = f.panel.getByRole('button', { name: 'Check result' });
  for (const record of [{ state: 'ready' }, { state: 'observed', requestId: previewId, plan },
    ...['no-target', 'declined'].map(state => ({ state, requestId: f.posts[0].body.requestId })),
    { state: 'pending', requestId: f.posts[0].body.requestId, plan: { ...plan, dirtBefore: 18 } },
    { state: 'observed', requestId: f.posts[0].body.requestId, plan: { ...plan, dirtBefore: 18 } }]) {
    f.state.record = record;
    const next = f.state.reads + 1;
    await check.click();
    await expect.poll(() => f.state.reads).toBe(next);
    await expect(f.panel).toContainText(/unconfirmed/i);
    await expect(f.propose).toHaveCount(0);
    await expect(f.panel).not.toContainText(/protocol/i);
  }
});

for (const locale of ['zh-CN', 'en-US']) test.describe(locale, () => {
  test.use({ locale });
  test('preview and controls fit wide, short, narrow and enlarged windows', async ({ flow: f, ui, page }, info) => {
    await ui.pair();
    await f.question.fill('long request 很长的委托'.repeat(30));
    await f.consent.focus(); await page.keyboard.press('Space'); await page.keyboard.press('Tab');
    await expect(f.propose).toBeFocused(); await page.keyboard.press('Enter');
    await expect(f.approve).toBeDisabled();
    await f.consent.focus(); await page.keyboard.press('Space'); await page.keyboard.press('Tab');
    await expect(f.approve).toBeFocused(); await expect(f.approve).toBeEnabled();
    for (const [width, height, size] of [[1024, 768, 16], [768, 420, 16], [360, 740, 16], [360, 360, 24]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(px => { document.documentElement.style.fontSize = `${px}px`; }, size);
      await f.approve.scrollIntoViewIfNeeded();
      await expect(f.approve).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      expect(await f.panel.evaluate(e => [...e.querySelectorAll('*')].filter(x => x.clientWidth > 0 && x.scrollWidth > x.clientWidth + 1)
        .map(x => x.tagName))).toEqual([]);
      await f.approve.click({ trial: true });
      if (process.env.COMMISSION_LAYOUT_CAPTURE === '1') await page.screenshot({ path: info.outputPath(`${locale}-${width}-${height}.png`) });
      const target = f.panel.locator('.disclosure strong');
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await target.click({ trial: true });
    }
    expect(f.posts.map(p => p.path)).toEqual(['/propose']);
  });
});
