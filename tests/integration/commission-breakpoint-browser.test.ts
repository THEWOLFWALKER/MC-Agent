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
it.runIf(process.platform === 'linux' && process.env.PLAYER_COMMISSION_BROWSER === '1').each(['native','forwarded','hide-in-getter','hide-in-cancel'])(
  '%s rejected proposal: bounded immediate hint, manual lookup only and no new tab authority', async transport => {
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
            if (transport === 'forwarded' && u.pathname.startsWith(root + '/')) {
              // The client may discard a non-2xx body before CDP can read it.
              const upstream = await route.fetch({ maxRedirects: 0 });
              replies.push(await upstream.json());
              return route.fulfill({ response: upstream });
            }
          } else if (u.pathname === root) reads.push(u.pathname + u.search);
          return route.continue();
        });
        const page = await context.newPage();
        if (transport.startsWith('hide-')) await page.addInitScript(scenario => {
          const hide = () => window.dispatchEvent(new Event('pagehide'));
          const get = Headers.prototype.get;
          Headers.prototype.get = function(name) {
            if (name.toLowerCase() === 'x-commission-checkpoint') {
              document.documentElement.dataset.headerRead = 'yes';
              if (scenario === 'hide-in-getter') hide();
            }
            return get.call(this, name);
          };
          const original = window.fetch;
          window.fetch = (...args) => {
            if (scenario === 'hide-in-cancel' && String(args[0]).endsWith('/player-commission/cancel')) hide();
            return original(...args);
          };
        }, transport);
        if (transport === 'native') await page.addInitScript(path => {
          // Keep fetch native. Trap only attempted application consumption of the failure body.
          for (const key of ['body','json','text','arrayBuffer','blob','bytes','formData','clone']) {
            const descriptor = Object.getOwnPropertyDescriptor(Response.prototype, key);
            if (!descriptor) continue;
            const original = descriptor.get ?? descriptor.value;
            function probe(this: Response, ...args: unknown[]) {
              if (this.url && new URL(this.url).pathname === path) document.documentElement.dataset.proposalRead = 'yes';
              return Reflect.apply(original, this, args);
            }
            Object.defineProperty(Response.prototype, key, {...descriptor, [descriptor.get ? 'get' : 'value']: probe});
          }
        }, root + '/propose');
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
        if (transport === 'forwarded') expect(replies).toEqual([{ state: 'unknown', code: 'commission-unavailable' }, { state: 'unknown' }]);
        else expect(await page.locator('html').getAttribute('data-proposal-read')).toBeNull();
        await panel(page).getByText(/Outcome unconfirmed/i).first().waitFor();
        expect(await response.headerValue('x-commission-checkpoint')).toBe('response-invalid');
        if (transport.startsWith('hide-')) {
          expect(await page.locator('html').getAttribute('data-header-read')).toBe(transport === 'hide-in-getter' ? 'yes' : null);
          expect(await panel(page).innerText()).not.toMatch(/reply to the intent check did not pass validation/i);
        } else await checkView(page);
        if (transport === 'native') expect(await page.locator('html').getAttribute('data-proposal-read')).toBeNull();
        if (transport === 'native') {
          await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
          await panel(page).getByText(/reply to the intent check did not pass validation/i).waitFor({state:'hidden'});
        }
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
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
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
