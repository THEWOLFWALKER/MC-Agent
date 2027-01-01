import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { afterEach, expect, it, vi } from 'vitest';
import { open } from './commission-port-fixture.js';
import { commissionLedger } from '../../src/persistence/player-commission.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';
import { createControlServer } from '../../src/server/index.js';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

// Build dist/web and opt in with PLAYER_COMMISSION_BROWSER=1. Real HTTP, cookies, SSE and built UI;
// the game and records are synthetic. No provider, real key, or action dispatch is needed.
const root = '/api/v1/player-commission';
const panel = (page: Page) => page.getByRole('region', { name: 'One-time commission', exact: true });
const tokenPresent = (page: Page) => page.evaluate(() => !!sessionStorage.getItem('furevercraft.csrf'));

it.runIf(process.platform === 'linux' && process.env.PLAYER_COMMISSION_BROWSER === '1').each([true, false])(
  'an openerless tab can read history but cannot restore commission or control authority (managed=%s)', async managed => {
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch({ executablePath: process.env.FEC_SETUP_TEST_CHROMIUM ?? '/usr/bin/chromium',
      args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
      const send = vi.fn(() => { throw Error('unexpected provider request'); });
      vi.stubGlobal('fetch', send);
      for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']) vi.stubEnv(name, undefined);
      const f = await open({ factory: true }), runtime = f.runtime!;
      const apiKeyFile = join(f.root, 'fake-reference');
      writeFileSync(apiKeyFile, 'synthetic-noncredential', { flag: 'wx', mode: 0o600 });
      let now = Date.now();
      const server = createControlServer(runtime, { pairing: true, pairingCode: 'history-test', webRoot: './dist/web',
        ...(managed && { setupManaged: true as const }), sessionTtlMs: 60000, now: () => now,
        playerCommission: { port: f.port, config: { ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile } } });
      let overlay: 'pending' | 'denied' | undefined;
      const requestId = randomUUID();
      const plan = { block: 'grass_block', from: { x: 0, y: 5, z: 0 }, stand: { x: 0, y: 5, z: 0 },
        target: { x: 1, y: 5, z: 0 }, dirtBefore: 9 } as const;
      const heartbeat = setInterval(() => f.packet('keep_alive', {}), 100);
      try {
        await runtime.start();
        const origin = await server.listen({ host: '127.0.0.1', port: 0 });
        const writes: string[] = [], reads: string[] = [];
        async function isolated() {
          const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
          context.setDefaultTimeout(5000);
          await context.route('**/*', async route => {
            const req = route.request(), url = new URL(req.url());
            if (url.origin !== origin) return route.abort();
            if (req.method() !== 'GET') {
              writes.push(req.method() + ' ' + url.pathname);
              if (writes.length !== 1 || url.pathname !== '/api/v1/pair') return route.abort();
            } else if (url.pathname === root) {
              reads.push(req.headers()['x-csrf-token'] ? 'with-token' : 'cookie-only');
              // Overlay only after the real server authenticates the HttpOnly session.
              if (overlay) {
                const response = await route.fetch({ maxRedirects: 0 });
                if (response.status() !== 200) return route.fulfill({ response });
                return overlay === 'denied' ? route.fulfill({ status: 403, json: {} })
                  : route.fulfill({ response, json: { state: 'pending', requestId, plan } });
              }
            }
            return route.continue();
          });
          return context;
        }
        async function withoutAuthority(page: Page) {
          expect(await page.evaluate(() => window.opener === null)).toBe(true);
          expect(await tokenPresent(page)).toBe(false);
          expect(await panel(page).locator('textarea, input[type=checkbox]').count()).toBe(0);
          expect(await panel(page).getByRole('button', { name: /Send request|Approve once|Cancel commission/ }).count()).toBe(0);
        }
        async function noGlobalCommands(page: Page) {
          const active = () => page.getByRole('button', { name: /^(Pause and cancel active work|Pause|Resume session|Resume|Stop|Confirm stop)$/ })
            .evaluateAll(buttons => buttons.filter(b => !(b as HTMLButtonElement).disabled).map(b => b.textContent));
          expect(await active()).toEqual([]);
          await page.getByRole('button', { name: 'Conversation', exact: true }).click();
          await page.getByRole('heading', { name: 'Goal and control' }).waitFor();
          expect(await active()).toEqual([]);
          expect(await tokenPresent(page)).toBe(false);
        }
        async function refused(context: BrowserContext) {
          const page = await context.newPage();
          await page.goto(origin);
          await page.getByRole('dialog').locator('input').waitFor();
          expect((await context.request.get(origin + root, { maxRedirects: 0 })).status()).toBe(403);
          expect(await page.getByText(/9 → 10|Saved history|No saved commission/i).count()).toBe(0);
          await withoutAuthority(page);
          await page.close();
        }
        const paired = await isolated();
        const original = await paired.newPage();
        await original.goto(origin);
        await original.getByRole('dialog').locator('input').fill('history-test');
        await original.getByRole('dialog').getByRole('button').click();
        await panel(original).getByRole('textbox').fill('synthetic text stays on the original page');
        expect(await tokenPresent(original)).toBe(true);
        expect((await paired.cookies(origin)).some(c => c.httpOnly)).toBe(true);
        const propose = panel(original).getByRole('button', { name: 'Send request' });
        expect(await propose.isEnabled()).toBe(false);
        await panel(original).getByRole('checkbox').check();
        expect(await propose.isEnabled()).toBe(true);
        expect(await original.getByRole('button', { name: 'Pause and cancel active work' }).isEnabled()).toBe(true);
        await original.reload();
        await panel(original).locator('textarea:enabled').waitFor();
        expect(await tokenPresent(original)).toBe(true);
        expect(await panel(original).getByRole('checkbox').isChecked()).toBe(false);
        expect(await propose.isEnabled()).toBe(false);
        await original.close();
        expect(paired.pages()).toHaveLength(0);
        reads.length = 0;

        const ledger = commissionLedger(runtime.store, runtime.ownership!, runtime.bridge.context);
        for (const state of ['ready', 'pending', 'observed'] as const) {
          const tab = await paired.newPage();
          overlay = state === 'pending' ? 'pending' : undefined;
          if (state === 'observed') {
            ledger.claimModel(requestId); ledger.prepare(requestId, plan);
            ledger.claimAction(requestId); ledger.finish(requestId, 'observed');
            // Exercise Resume in the toolbar too; pause the synthetic runtime outside the browser.
            await runtime.control.command({ requestId: 'before-history', command: 'pause', payload: {} });
            expect(runtime.control.pausedValue).toBe(true);
          }
          const result = tab.waitForResponse(origin + root);
          await tab.goto(origin);
          const response = await result;
          expect(response.status()).toBe(200);
          expect((await response.json()).state).toBe(state);
          const message = state === 'observed' ? /Saved history.*cannot confirm.*current inventory/i
            : state === 'pending' ? /Commission pending/i : /No saved commission/i;
          await panel(tab).getByText(message).waitFor();
          expect(await panel(tab).innerText()).toMatch(/read.only history/i);
          expect(await panel(tab).innerText()).not.toMatch(/9 → 10|back at the start|synthetic text/i);
          await withoutAuthority(tab);
          if (state === 'observed') await tab.getByRole('button', { name: 'Resume session', exact: true }).waitFor();
          if (state !== 'observed') {
            const again = tab.waitForResponse(origin + root);
            await panel(tab).getByRole('button', { name: 'Check result' }).click();
            expect((await again).status()).toBe(200);
            await panel(tab).getByText(message).waitFor();
            await withoutAuthority(tab);
          }
          if (state === 'pending') {
            overlay = 'denied';
            const rejected = tab.waitForResponse(origin + root);
            await panel(tab).getByRole('button', { name: 'Check result' }).click();
            expect((await rejected).status()).toBe(403);
            await panel(tab).getByText(/Commission unavailable/i).waitFor();
            expect(await panel(tab).innerText()).not.toMatch(/Saved history|Commission pending/i);
            await withoutAuthority(tab);
          }
          await noGlobalCommands(tab);
          await tab.close();
        }
        await refused(await isolated());
        now += 60001;
        await refused(paired);
        expect(reads).toEqual(Array(6).fill('cookie-only'));
        expect(writes).toEqual(['POST /api/v1/pair']);
        expect(send).not.toHaveBeenCalled();
        expect(f.wire).not.toHaveBeenCalled();
      } finally { clearInterval(heartbeat); await browser.close(); await server.close(); }
    } finally { if (browser.isConnected()) await browser.close(); }
  }, 45000);
