import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bagFixture } from './helpers/bag-continuity.js';
import { connectMinecraft } from '../../src/adapters/minecraft/candidate.js';
import { createMinecraftRuntime } from '../../src/execution/factory.js';
import { createControlServer } from '../../src/server/index.js';

// Built player surface, synthetic inbound packets only. No mocked HTTP replies,
// injected session, fake permission checks or accelerated browser/lease clocks.
describe.runIf(process.platform === 'linux' && process.env.PLAYER_BAG_BROWSER === '1')('first bag continuity', () => {
  it('refuses an unconfirmed stop before opening setup and preserves the marker', async () => {
    const { root, write } = bagFixture();
    const state = join(root, 'state');
    mkdirSync(state, { mode: 0o700 });
    writeFileSync(join(state, 'active'), 'b'.repeat(32), { mode: 0o600 });
    const entry = pathToFileURL(realpathSync('dist/launcher/first-bag.js')).href;
    const { firstBag } = await import(/* @vite-ignore */ entry) as typeof import('../../src/launcher/first-bag.js');
    const result = await firstBag(['--root', join(root, 'unused'), '--state', state, '--target-port', '12345']);
    expect(result).toBe('stop-unconfirmed');
    expect(readdirSync(state)).toEqual(['active']);
    expect(readFileSync(join(state, 'active'), 'utf8')).toBe('b'.repeat(32));
    expect(write).not.toHaveBeenCalled();
  });

  it('displays only manual current slots and expires without replay or re-pairing', async () => {
    const { chromium } = await import('@playwright/test');
    const { root, packet, health, write } = bagFixture();
    const runtime = await createMinecraftRuntime({ db: join(root, 'bag.sqlite') }, () => connectMinecraft({
      root, username: 'Observer', world: 'offline', port: 12345, maxDigs: 0, materials: [],
    }, undefined, true));
    const heartbeat = setInterval(() => packet('keep_alive', {}), 250);
    const code = 'a'.repeat(40);
    let server: ReturnType<typeof createControlServer> | undefined;
    try {
      server = createControlServer(runtime, {
        host: '127.0.0.1', webRoot: realpathSync(resolve('dist/web')), pairing: true, pairingCode: code,
        setupManaged: true, playerInventory: true, firstBag: true,
      });
      await runtime.start();
      const origin = await server.listen({ host: '127.0.0.1', port: 0 });
      const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: [
        '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--disk-cache-size=1048576', '--disable-gpu-shader-disk-cache',
      ] });
      try {
        const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        const posts: string[] = [], reads: boolean[] = [];
        const inventory = `${origin}/api/v1/status?view=inventory`;
        await context.route('**/*', route => {
          const request = route.request(), url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (request.method() === 'POST') posts.push(url.pathname);
          if (request.url() === inventory) reads.push(Boolean(request.headers()['x-csrf-token']));
          return route.continue();
        });
        const check = async (name: string) => {
          const response = page.waitForResponse(inventory);
          await page.getByRole('button', { name, exact: true }).click();
          const result = await response;
          expect(result.status()).toBe(200);
          expect(result.headers()['cache-control']).toBe('no-store');
          return result.json();
        };
        const hand = page.locator('[data-slot="offhand"] .kv-value');
        const items = page.locator('.inventory li');
        const unconfirmed = page.getByText(/State unconfirmed/);
        const update = (stateId: number, slot: number, itemCount: number) => packet('set_slot', {
          windowId: 0, stateId, slot, item: { itemId: 1, itemCount },
        });
        update(2, 45, 3);
        await page.goto(origin);
        await page.getByLabel('Pairing code', { exact: true }).fill(code);
        await page.getByRole('dialog').getByRole('button').click();
        const normal = await check('View inventory');
        expect(normal).not.toHaveProperty('bagRead');
        expect(normal.inventoryView.equipment.offhand).toEqual({ item: 'stone', count: 3 });
        await hand.getByText('stone').waitFor();

        const beforeInjury = performance.now();
        health(19);
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await unconfirmed.waitFor();
        expect(await items.count()).toBe(0);
        expect(await hand.count()).toBe(0);
        expect(reads).toEqual([false]);
        const injured = await check('View inventory');
        expect(injured.bagRead).toMatchObject({ kind: 'injured', total: 3, revision: injured.inventoryView.revision });
        expect(injured.inventoryView).not.toHaveProperty('vitals');
        await page.getByText(/Player injured at the time/).waitFor();
        await hand.getByText('stone').waitFor();

        // Keep the same total; the new evidence must come from current slots.
        update(3, 45, 0);
        update(4, 9, 3);
        const changed = await check('Refresh inventory');
        expect(changed.inventoryView.equipment.offhand).toBeNull();
        expect(changed.inventoryView.items).toEqual([{ item: 'stone', count: 3 }]);
        expect(changed.bagRead.revision).not.toBe(injured.bagRead.revision);
        expect(changed.bagRead.remainingMs).toBeLessThan(injured.bagRead.remainingMs);
        await hand.getByText('Empty').waitFor();
        await items.getByText('stone').waitFor();
        await unconfirmed.waitFor({ timeout: 12_000 });
        await page.getByText(/No verified inventory/).waitFor();
        // Client time starts at request dispatch. Its conservative lease may
        // expire slightly before the server's; wait for both without re-reading.
        await expect.poll(() => performance.now() - beforeInjury).toBeGreaterThan(10_000);
        expect(await items.count()).toBe(0);
        expect(await hand.count()).toBe(0);
        expect(reads).toEqual([false, true, true]);
        const expired = await check('Refresh inventory');
        expect(expired).not.toHaveProperty('bagRead');
        expect(expired.inventoryView.state).toBe('unknown');
        await page.getByText(/last read-only inventory snapshot expired.*select Stop/).waitFor();
        expect(await items.count()).toBe(0);
        expect(await hand.count()).toBe(0);
        await page.reload();
        await unconfirmed.waitFor();
        expect(await items.count()).toBe(0);
        expect(await hand.count()).toBe(0);
        expect(reads).toEqual([false, true, true, true]);
        expect(posts).toEqual(['/api/v1/pair']);
        expect(runtime.inputsEnabled).toBe(false);
        expect(runtime.store.listEffects()).toHaveLength(0);
        expect(write).not.toHaveBeenCalled();
      } finally { await browser.close(); }
    } finally {
      clearInterval(heartbeat);
      try { await server?.close(); } finally { await runtime.close(); }
    }
  }, 35_000);
});
