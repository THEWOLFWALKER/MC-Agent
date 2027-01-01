import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { afterEach, expect, it, vi } from 'vitest';
import { open } from './commission-port-fixture.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';
import { createControlServer } from '../../src/server/index.js';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

// Opt in with PLAYER_COMMISSION_BROWSER=1 after building dist/web. Only the game and model are doubles.
const root = '/api/v1/player-commission';
const panel = (page: Page) => page.getByRole('region', { name: 'One-time commission', exact: true });
const privateReply = 'PRIVATE_INVALID_REPLY_7c81';
const question = 'Please collect one more dirt block. PRIVATE_REQUEST_15d4';
it.runIf(process.platform === 'linux' && process.env.PLAYER_COMMISSION_BROWSER === '1')(
  'a rejected proposal exposes only a bounded checkpoint on manual GET, never another attempt or tab authority', async () => {
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch({ executablePath: process.env.FEC_SETUP_TEST_CHROMIUM ?? '/usr/bin/chromium',
      args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
      const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
      context.setDefaultTimeout(6000);
      // HTTP completes normally, but the response has no valid classifier result.
      const classify = vi.fn(() => Promise.resolve(Response.json({ choices: [], privateReply }, { status: 200 })));
      vi.stubGlobal('fetch', classify);
      for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']) vi.stubEnv(name, undefined);
      const f = await open({ factory: true }), runtime = f.runtime!;
      const apiKeyFile = join(f.root, 'fake-model-reference');
      writeFileSync(apiKeyFile, 'synthetic-noncredential', { flag: 'wx', mode: 0o600 });
      const server = createControlServer(runtime, { pairing: true, pairingCode: 'breakpoint-test', setupManaged: true, webRoot: './dist/web',
        playerCommission: { port: f.port, config: { ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile } } });
      const heartbeat = setInterval(() => f.packet('keep_alive', {}), 100);
      try {
        await runtime.start();
        const origin = await server.listen({ host: '127.0.0.1', port: 0 });
        const writes: string[] = [], reads: string[] = [], logs: string[] = [];
        const allowed = ['POST /api/v1/pair', `POST ${root}/propose`, `POST ${root}/cancel`];
        context.on('console', entry => logs.push(entry.text()));
        const replies: unknown[] = [];
        await context.route('**/*', async route => {
          const r = route.request(), u = new URL(r.url());
          if (u.origin !== origin) return route.abort();
          if (r.method() !== 'GET') {
            writes.push(`${r.method()} ${u.pathname}`);
            if (writes.at(-1) !== allowed[writes.length - 1]) return route.abort();
            if (u.pathname.startsWith(root + '/')) {
              // The client may discard a non-2xx body before CDP can read it.
              const upstream = await route.fetch({ maxRedirects: 0 });
              replies.push(await upstream.json());
              return route.fulfill({ response: upstream });
            }
          } else if (u.pathname === root) reads.push(u.pathname + u.search);
          return route.continue();
        });
        const page = await context.newPage();
        await page.goto(origin);
        await page.getByRole('dialog').locator('input').fill('breakpoint-test');
        await page.getByRole('dialog').getByRole('button').click();
        await panel(page).getByRole('textbox').fill(question);
        await panel(page).getByRole('checkbox').check();
        expect(classify).not.toHaveBeenCalled();
        const proposal = page.waitForResponse(origin + root + '/propose');
        const cancel = page.waitForResponse(origin + root + '/cancel');
        await panel(page).getByRole('button', { name: 'Send request' }).click();
        const response = await proposal;
        expect(response.status()).toBe(503);
        const requestId = response.request().postDataJSON().requestId;
        expect(requestId).toEqual(expect.any(String));
        const revoked = await cancel;
        expect(revoked.request().postDataJSON().requestId).toBe(requestId);
        expect(replies).toEqual([{ state: 'unknown', code: 'commission-unavailable' }, { state: 'unknown' }]);
        await panel(page).getByText(/Outcome unconfirmed/i).first().waitFor();
        expect(classify).toHaveBeenCalledTimes(1);
        expect(reads).toEqual([root]);
        const lookup = page.waitForResponse(origin + root);
        await panel(page).getByRole('button', { name: 'Check result' }).click();
        const record = { state: 'unknown', requestId, checkpoint: 'response-invalid' };
        const checked = await lookup;
        expect(checked.status()).toBe(200);
        expect(await checked.json()).toEqual(record);
        async function checkView(tab: Page) {
          const section = panel(tab);
          await section.getByText(/reply to the intent check did not pass validation/i).waitFor();
          expect(await section.innerText()).toMatch(/unconfirmed|not confirmed|cannot confirm/i);
          expect(await section.innerText()).toMatch(/do not (?:send|resubmit|retry)|instead of sending|don.t send/i);
          expect(await section.locator('textarea, input[type=checkbox]').count()).toBe(0);
          expect(await section.getByRole('button', { name: /Send request|Approve once|Cancel commission/ }).count()).toBe(0);
          const visible = await tab.locator('body').innerText();
          for (const text of [visible, ...logs]) {
            expect(text).not.toContain(privateReply);
            expect(text).not.toContain('PRIVATE_REQUEST_15d4');
          }
        }
        await checkView(page);
        await page.close();
        const tab = await context.newPage();
        const history = tab.waitForResponse(origin + root);
        await tab.goto(origin);
        expect(await (await history).json()).toEqual(record);
        await panel(tab).getByText(/read.only history/i).first().waitFor();
        await checkView(tab);
        expect(await tab.evaluate(() => window.opener === null && !sessionStorage.getItem('furevercraft.csrf'))).toBe(true);
        await tab.close();
        expect(reads).toEqual([root, root, root]);
        expect(writes).toEqual(allowed);
        expect(classify).toHaveBeenCalledTimes(1);
        expect(f.wire).not.toHaveBeenCalled();
        expect(runtime.store.listEffects()).toHaveLength(0);
      } finally { clearInterval(heartbeat); await context.close(); await server.close(); }
    } finally { await browser.close(); }
  }, 30000);
