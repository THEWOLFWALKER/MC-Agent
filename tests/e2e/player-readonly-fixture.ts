import { expect, test as base, type Page } from '@playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';

// Real built client and native EventSource, synthetic loopback API. No game or provider.
const profile = 'minecraft-26.1-candidate';
export const identity = {
  serverProfileId: profile, accountId: 'p1', worldGenerationId: 'w1', dimension: 'minecraft:overworld',
  connectionEpoch: 'c1', bodyEpoch: 'b1',
};
const mode = { provider: 'openai', model: 'deepseek-v4.1-flash-1214', endpointHost: 'laneai.dev' };
const token = 'c'.repeat(48);
export const answer = { state: 'answered', reads: ['inventory'], requests: 2, text: 'Seven oak planks.' };

async function fixture(page: Page) {
  const status = {
    state: 'running', paused: false, stopping: false, session: { state: 'running', clientState: 'ready' }, inventory: 7,
    context: { ...identity }, observation: { source: 'observed-server', freshness: 'current', gap: false, revision: 'r1', threeDimensional: true, mode: '3d' },
  };
  const provider = { configured: false, networkEnabled: false };
  const capabilities = { profile, provider, inputsEnabled: false, skills: [] };
  const config = { profile, pairing: true, playerReadonly: { ...mode } as typeof mode | undefined };
  const api: Record<string, unknown> = {
    status, config, capabilities, provider, goals: [], executions: [], places: [], 'effects?limit=100': { items: [] },
  };
  const state = { paired: false, http: 200, code: 200, result: answer as unknown, pending: false, closed: 0, inventory: 0 };
  const requests: Record<string, unknown>[] = [];
  const unexpected: string[] = [];
  let stream: ServerResponse;
  let release: () => void = () => { throw Error('No pending request'); };
  let seq = 0;
  const server = createServer(async (req, res) => {
    const path = req.url!;
    const json = (body: unknown, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
    };
    if (req.method === 'GET' && (path === '/' || /^\/assets\/[\w-]+\.(js|css)$/.test(path))) {
      res.setHeader('Content-Type', path === '/' ? 'text/html; charset=utf-8' : path.endsWith('.js') ? 'text/javascript' : 'text/css');
      return res.end(readFileSync(new URL(`../../dist/web${path === '/' ? '/index.html' : path}`, import.meta.url)));
    }
    if (path === '/favicon.ico') return res.writeHead(204).end();
    if (req.method === 'POST' && path === '/api/v1/pair') {
      state.paired = true;
      res.setHeader('Set-Cookie', 'fixture=paired; HttpOnly; SameSite=Strict; Path=/');
      return json({ paired:true, csrfToken: token, expiresInMs: 60000 });
    }
    if (!state.paired || req.headers.cookie !== 'fixture=paired') {
      if (req.method !== 'GET' || path.includes('view=inventory')) unexpected.push(`before pairing: ${path}`);
      return json({}, 401);
    }
    if (req.method === 'GET' && path.startsWith('/api/v1/events/stream?cursor=')) {
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      return res.write('retry: 500\n\n');
    }
    if (req.method === 'GET' && path === '/api/v1/status?view=inventory') {
      state.inventory++;
      return json({ ...status, inventoryView: { state: 'complete', revision: 'r1', scope: 'player-5-45', items: [{ item: 'oak_planks', count: 7 }] } });
    }
    const key = path.slice('/api/v1/'.length);
    if (req.method === 'GET' && path.startsWith('/api/v1/') && Object.hasOwn(api, key)) return json(api[key], key === 'status' ? state.http : 200);
    if (req.method === 'POST' && path === '/api/v1/player-readonly') {
      if (req.headers['x-csrf-token'] !== token || req.headers.authorization || req.headers.origin !== origin || !req.headers['content-type']?.startsWith('application/json')) {
        unexpected.push('invalid question headers');
        return json({}, 403);
      }
      let text = '';
      for await (const chunk of req) text += chunk;
      try { requests.push(JSON.parse(text)); }
      catch { unexpected.push('invalid question JSON'); return json({}, 400); }
      const { result, code } = state;
      if (!state.pending) return json(result, code);
      res.on('close', () => { if (!res.writableEnded) state.closed++; });
      release = () => { state.pending = false; json(result, code); };
      return;
    }
    unexpected.push(`${req.method} ${path}`);
    return json({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No loopback listener');
  const origin = `http://127.0.0.1:${address.port}`;
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unexpected.push('unexpected external request');
    return route.abort();
  });
  const panel = page.getByRole('region', { name: /^(Read-only question|只读提问)$/ });
  const question = panel.getByRole('textbox', { name: /^(Question|问题)$/ });
  const consent = panel.getByRole('checkbox');
  const send = panel.getByRole('button', { name: /^(Send question|发送问题)$/ });
  return {
    status, config, capabilities, state, requests, unexpected, panel, question, consent, send,
    reply: page.getByRole('region', { name: /^(Model answer|模型回答)$/ }),
    cancel: panel.getByRole('button', { name: /^(Cancel question|取消提问)$/ }),
    snapshot: (boot = 'boot1', gap = false) => {
      const cursor = String(++seq);
      if (gap) stream.write('event: gap\ndata: {"gap":true,"reason":"retention-gap"}\n\n');
      stream.write(`id: ${boot}:${cursor}\nevent: snapshot\ndata: ${JSON.stringify({ ...status, capabilities, provider, cursor, gap, executionsTotal: 0 })}\n\n`);
    },
    disconnect: () => stream.end(), release: () => release(),
    close: async () => { await page.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); },
    refresh: async () => {
      const response = page.waitForResponse(r => r.url().endsWith('/api/v1/status'));
      await page.locator('.refresh-button').click();
      await response;
      await expect(page.locator('.refresh-button')).toBeEnabled();
    },
    ask: async (text: string) => {
      const before = requests.length;
      await question.fill(text);
      await expect(consent).not.toBeChecked();
      await expect(send).toBeDisabled();
      await consent.check();
      await send.click();
      await expect.poll(() => requests.length).toBe(before + 1);
    },
    pair: async () => {
      await page.goto(origin);
      await page.getByRole('dialog').locator('input').fill('fixture-code');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.locator('.stream-state')).toBeVisible();
      await expect(page.locator('.refresh-button')).toBeEnabled();
      expect(requests).toHaveLength(0);
    },
  };
}
export const test = base.extend<{ ui: Awaited<ReturnType<typeof fixture>> }>({
  ui: async ({ page }, use) => {
    const ui = await fixture(page);
    try { await use(ui); } finally { await ui.close(); expect(ui.unexpected).toEqual([]); }
  },
});
