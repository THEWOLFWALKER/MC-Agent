import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { open, V } from './commission-port-fixture.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';
import { createControlServer } from '../../src/server/index.js';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
// Requires a built player UI and a local headless Chromium, not a server or provider.
it.runIf(process.platform === 'linux' && process.env.PLAYER_COMMISSION_BROWSER === '1')('gates an entire synthetic commission through the built UI, checks history after reload', async () => {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const send = vi.fn(async () => Response.json({ model: 'deepseek-v4.1-flash-1214', choices: [{ finish_reason: 'tool_calls', message: {
      role: 'assistant', tool_calls: [{ id: 'intent', type: 'function', function: { name: 'propose_dirt_gain', arguments: '{}' } }],
    } }] }));
    vi.stubGlobal('fetch', send);
    for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']) vi.stubEnv(name, undefined);
    const f = await open({ factory: true, step: true });
    const apiKeyFile = join(f.root, 'test-only');
    writeFileSync(apiKeyFile, 'dummy-not-a-secret', { mode: 0o600 });
    const server = createControlServer(f.runtime!, { pairing: true, pairingCode: 'commission-test', webRoot: './dist/web',
      playerCommission: { port: f.port, config: { ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile } } });
    const ticking = setInterval(() => {
      f.packet('keep_alive', {});
      if (f.bot.listenerCount('physicsTick')) {
        f.bot.entity.position = new V(f.wire.mock.calls.length ? .5 : 1.5, 5, .5);
        f.bot.emit('physicsTick');
      }
    }, 50);
    try {
      await f.runtime!.start();
      const origin = await server.listen({ host: '127.0.0.1', port: 0 });
      const posts: string[] = [];
      await page.route('**/*', route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.method() === 'POST') posts.push(url.pathname);
        return route.continue();
      });
      await page.goto(origin);
      await page.getByLabel('配对码', { exact: true }).fill('commission-test');
      await page.getByRole('dialog').getByRole('button').click();
      const panel = page.getByRole('region', { name: '单次委托' });
      await panel.getByRole('textbox').fill('请再收一块泥土');
      expect(send).not.toHaveBeenCalled();
      await panel.getByRole('checkbox').check();
      await panel.getByRole('button', { name: '发送委托' }).click();
      await panel.getByText(/草方块.*2, 5, 0/).waitFor();
      const approval = panel.getByRole('button', { name: '授权一次' });
      expect(await approval.isEnabled()).toBe(false);
      expect(f.wire).not.toHaveBeenCalled();
      await panel.getByRole('checkbox').check();
      await approval.click();
      const history = panel.getByText(/协议记录显示泥土 9 → 10.*未经过独立服侧核验/);
      await history.waitFor();
      await page.reload();
      await panel.getByText(/保存的历史记录.*无法核实原连接代次.*未经过独立服侧核验/).waitFor();
      expect(await history.count()).toBe(0);
      await page.close();
      const reopened = await context.newPage();
      try {
        reopened.setDefaultTimeout(6000);
        await reopened.route('**/*', route => {
          const request = route.request(), url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (request.method() === 'POST') posts.push(url.pathname);
          return route.continue();
        });
        await reopened.goto(origin);
        const record = reopened.getByRole('region', { name: '单次委托' });
        await record.getByText(/本页仅可查询历史记录/).waitFor();
        await record.getByText(/保存的历史记录.*无法核实原连接代次/).waitFor();
        expect(await record.getByRole('button').count()).toBe(0);
        expect(await record.getByRole('textbox').count()).toBe(0);
      } finally { await reopened.close(); }
      expect(send).toHaveBeenCalledTimes(1);
      expect(posts).toEqual(['/api/v1/pair','/api/v1/player-commission/propose','/api/v1/player-commission/approve']);
      expect(f.wire.mock.calls.map(([name,p]) => [name,p.status])).toEqual([['block_dig',0],['block_dig',2]]);
      expect(f.runtime!.store.listEffects()).toHaveLength(1);
    } finally { clearInterval(ticking); await context.close(); await server.close(); }
  } finally { await browser.close(); }
}, 30000);
