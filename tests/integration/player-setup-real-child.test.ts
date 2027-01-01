import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { expect, it, vi } from 'vitest';
import { installInboundFixture } from './player-setup-wire.js';

// Opt in on a clean Node 22 build with the trusted, locked *test* dependency tree.
// No package installation or browser download is performed. The operator supplies neither a game nor credentials.
const install = process.env.FEC_SETUP_TEST_INSTALL;
it.skipIf(!install).each(['bag','disconnected','inventory', 'questions', 'commission', 'landmark', 'fixed'] as const)('opens and reopens a managed %s child; only the wizard may end it', async scenario => {
  const bag = scenario === 'bag' || scenario === 'disconnected' ? true : undefined;
  const injury = !!bag || scenario === 'inventory';
  const fixed = scenario === 'fixed';
  const mode = scenario === 'landmark' || scenario === 'bag' || scenario === 'disconnected' ? 'inventory' : scenario;
  expect(process.versions.node.split('.')[0]).toBe('22');
  const dist = realpathSync('dist'), webRoot = join(dist, 'web');
  const built = (name: string) => import(pathToFileURL(join(dist, 'launcher', name + '.js')).href);
  const { openSetupHost }: typeof import('../../src/launcher/player-child.js') = await built('player-child');
  const { createSetupHttp }: typeof import('../../src/launcher/player-http.js') = await built('player-http');
  const { createSetupController }: typeof import('../../src/launcher/player-controller.js') = await built('player-controller');
  const parent = realpathSync(tmpdir()), dir = mkdtempSync(join(parent, 'fec-inbound-'));
  const state = join(dir, 'state'), root = join(dir, 'install'), log = join(dir, 'wire');
  mkdirSync(state, { mode: 0o700 });
  const events = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  const port = 12435;
  function inspectStopped(expected?: 'observed' | 'unclaimed') {
    const before = () => [state,...readdirSync(state).sort().map(name=>join(state,name))].map(path=>{
      const stat=lstatSync(path,{bigint:true});
      return [stat.ino,stat.ctimeNs,stat.mode,stat.size];
    });
    const files=before();
    const result=spawnSync(process.execPath,['stopped-commission.mjs','--root',root,'--state',state,'--target-port',String(port)],
      {env:{},encoding:'utf8',timeout:5000});
    expect(before()).toEqual(files);
    expect(result.status).toBe(expected?0:1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({scope:'local-record-only',launchAuthorized:false,gameResult:'unverified',state:expected??'unavailable'});
  }
  const selection = { version: '26.1', auth: 'offline', port, username: 'Observer', world: 'fixture', mode, approach: false };
  const apiKeyFile = mode === 'inventory' || fixed ? undefined : join(dir, 'fixture-only');
  if (apiKeyFile) writeFileSync(apiKeyFile, 'synthetic-noncredential-do-not-send', { mode: 0o600, flag: 'wx' });
  const browser = await chromium.launch({ executablePath: process.env.FEC_SETUP_TEST_CHROMIUM, headless: true,
    args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    installInboundFixture(install!, root, log, fixed, injury);
    let priorEpoch = '', priorCode = '', priorTicket = '', priorSession = '', database = 0;
    // Same dedicated DB, three independent launches. The middle launch deliberately stays opted out.
    const launches = scenario === 'landmark' ? ['save', undefined, 'distance'] : [undefined, undefined];
    const landmarkPath = '/api/v1/player-landmark/';
    for (const [round, op] of launches.entries()) {
      const reopen = round > 0;
      const previous = Array.from({ length: round }, () => fixed ? ['joined', 'start', 'finish', 'quit'] : scenario==='disconnected' ? ['joined','hurt','disconnected'] : bag ? ['joined','hurt','healed','quit'] : injury ? ['joined','hurt','quit'] : ['joined', 'quit']).flat();
      const action = fixed && !reopen ? ['start','finish'] : [];
      const fixedWrites: string[] = [];
      const requests: string[] = [];
      if (op === 'distance') {
        // Only change the generated local stub after two clean stops. Fractional offsets distinguish floor from truncation.
        expect(events()).toEqual(['joined', 'quit', 'joined', 'quit']);
        const stub = join(root, 'node_modules/mineflayer/index.js');
        expect(realpathSync(stub)).toBe(stub);
        expect(lstatSync(stub).nlink).toBe(1);
        const source = readFileSync(stub, 'utf8');
        const spawn = 'position: new Vec3(.5, 5, .5)', support = 'position.y === 4';
        expect(source.split(spawn)).toHaveLength(2);
        expect(source.split(support)).toHaveLength(2);
        writeFileSync(stub, source.replace(spawn, 'position: new Vec3(-1.25, 8, -5.75)').replace(support, 'position.y === (returned ? 4 : 7)'));
      }
      const started = performance.now();
      const host = openSetupHost({ state, root, port, webRoot, ...(apiKeyFile ? {apiKeyFile} : {}) },bag);
      const code = randomBytes(20).toString('hex');
      const app = await createSetupHttp({ controller: createSetupController(host,bag), code, webRoot });
      const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
      try {
        const addr = app.server.address();
        if (!addr || typeof addr === 'string') throw Error('no setup listener');
        const setup = `http://127.0.0.1:${addr.port}`;
        const allowed = new Set([setup]);
        let unexpectedRequest = false;
        await context.route('**/*', route => {
          const request = route.request(), url = new URL(request.url());
          if (fixed && allowed.has(url.origin) && url.origin !== setup && request.method() === 'POST' && url.pathname.startsWith('/api/v1/player-commission/')) {
            fixedWrites.push(url.pathname.split('/').at(-1)!);
            if (!reopen && fixedWrites.length <= 2 && fixedWrites.at(-1) === ['propose','approve'][fixedWrites.length-1]) return route.continue();
            unexpectedRequest = true;
            return route.abort();
          }
          if (url.pathname.startsWith(landmarkPath)) {
            requests.push(request.method() + ' ' + url.pathname + url.search);
            if (op && requests.length <= (op==='distance'?2:1) && allowed.has(url.origin) && url.origin !== setup &&
              requests.at(-1) === `POST ${landmarkPath}${op}`) return route.continue();
            unexpectedRequest = true;
            return route.abort();
          }
          if (allowed.has(url.origin) && (url.origin === setup || request.method() === 'GET' || url.pathname === '/api/v1/pair')) return route.continue();
          unexpectedRequest = true;
          return route.abort();
        });
        context.setDefaultTimeout(8000);
        const wizard = await context.newPage();
        await wizard.goto(setup);
        const paired = wizard.waitForResponse(setup + '/setup/v1/pair');
        await wizard.locator('input[type=password]').fill(code);
        await wizard.getByRole('button', { name: /^Pair$|^配对$/ }).click();
        const { session } = await (await paired).json();
        const post = (op: string, data: object, token = session) => context.request.post(`${setup}/setup/v1/${op}`, {
          headers: { origin: setup, 'sec-fetch-site': 'same-origin', 'x-setup-session': token }, data, maxRedirects: 0,
        });
        const name = wizard.locator('[aria-describedby=player-hint]');
        await name.waitFor();
        if (reopen) {
          expect(await name.isDisabled()).toBe(true);
          expect(await name.inputValue()).toBe('Observer');
          expect((await post('status', {}, priorSession)).status()).toBe(403);
          expect((await post('start', { ticket: priorTicket })).status()).toBe(409);
        } else {
          await name.fill(selection.username);
          await wizard.locator('[aria-describedby=world-hint]').fill(selection.world);
          if (!bag) await wizard.locator('[aria-describedby=port-hint]').fill(String(port));
          if (!bag) await wizard.locator('select').selectOption(mode);
        }
        priorSession = session;
        expect((await post('preview', { ...selection, version: '26.3' })).status()).toBe(409);
        if (!apiKeyFile) expect((await post('preview', { ...selection, mode: 'questions' })).status()).toBe(409);
        const enable = wizard.getByRole('checkbox', { name: 'Enable landmark and distance for this launch only', exact: true });
        if (scenario === 'landmark') {
          expect(await enable.isChecked()).toBe(false);
          if (op) await enable.check();
        } else if (mode !== 'inventory') expect(await enable.count()).toBe(0);
        const preview = wizard.waitForResponse(setup + '/setup/v1/preview');
        await wizard.getByRole('button', { name: /^Preview$|^预览$/ }).click();
        const previewView = await (await preview).json();
        expect(previewView.phase).toBe('preview');
        expect(previewView.preview.selection).toEqual(op ? { ...selection, landmark: true } : selection);
        expect(events()).toEqual(previous);
        expect(readdirSync(state).sort()).toEqual(reopen ? ['player.sqlite', 'profile.json', 'stopped.json'] : []);
        priorTicket = previewView.preview.ticket;
        const start = wizard.waitForResponse(setup + '/setup/v1/start', { timeout: 40_000 });
        await wizard.getByRole('button', { name: reopen ? /^Reconnect$|^重新连接$/ : /^Start$|^开始$/ }).click();
        const launched = await (await start).json();
        expect(launched.error).toBeUndefined();
        expect(launched.phase).toBe('running');
        expect((await post('start', { ticket: priorTicket })).status()).toBe(409);
        const player = launched.child.url;
        expect(player).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d+$/);
        expect(player).not.toBe(setup);
        allowed.add(player);
        expect(await wizard.getByRole('link').getAttribute('href')).toBe(player);
        await wizard.getByRole('button', { name: /Show pairing code|显示配对码/ }).click();
        const childCode = await wizard.locator('code').innerText();
        expect(childCode !== priorCode && childCode !== code && childCode === launched.child.code).toBe(true);
        const api = player + '/api/v1/';
        expect((await context.request.get(api + 'status?view=inventory')).status()).toBe(401);
        if (reopen) expect((await context.request.post(api + 'pair', { data: { code: priorCode }, headers: { origin: player } })).status()).toBe(401);
        priorCode = childCode;
        const popup = context.waitForEvent('page');
        await wizard.getByRole('link').click();
        const page = await popup;
        const reads:string[]=[];
        page.on('request',req=>{ if(req.url()===api+'status?view=inventory') reads.push(req.method()); });
        await page.waitForLoadState('domcontentloaded');
        expect(await page.locator('html').getAttribute('data-setup-managed')).toBe('true');
        await page.locator('input[type=password]').fill(childCode);
        const childPaired = page.waitForResponse(api + 'pair');
        await page.locator('.pairing-form button').click();
        const { csrfToken, fixedToken } = await (await childPaired).json();
        expect(typeof fixedToken === 'string' && /^[0-9a-f]{48}$/.test(fixedToken)).toBe(fixed && !reopen);
        const headers = { origin: player, 'x-csrf-token': csrfToken, ...(fixedToken ? {'x-fixed-token':fixedToken} : {}) };
        await page.locator('.pairing-form').waitFor({ state: 'hidden' });
        await page.getByText(/Stop .*?on the setup page|停止会话|设置页点击“停止”/i).first().waitFor();
        expect(await page.getByRole('button', { name: /^(Stop|Quit|停止|退出)$/ }).count()).toBe(0);
        const inventory = mode === 'inventory' ? page.waitForResponse(api + 'status?view=inventory') : context.request.get(api + 'status?view=inventory');
        if (mode === 'inventory') await page.getByRole('button', { name: /View inventory|查看背包/ }).click();
        const status = await (await inventory).json();
        const dirt = reopen ? 11 : 9; // Distinguish a new inbound sample from a cached first-session view.
        expect(status.inventoryView).toMatchObject({ state: 'complete', scope: 'player-5-45', items: [{ item: 'dirt', count: dirt }] });
        if (mode === 'inventory' && !reopen) expect(status.inventoryView.vitals).toEqual({health:20,food:17});
        else expect(status.inventoryView).not.toHaveProperty('vitals');
        if (mode === 'inventory') {
          const offhand = injury && !reopen ? { item:'dirt',count:3 } : null;
          expect(status.inventoryView.equipment).toEqual({head:null,chest:null,legs:null,feet:null,offhand});
          const line = page.locator('.equipment [data-slot="offhand"]');
          await line.waitFor({timeout:2000});
          expect(await line.innerText()).toMatch(offhand ? /dirt[\s\S]*3/ : /Empty|空/);
          expect(await page.locator('.vitals .kv-value').allTextContents()).toEqual(reopen ? ['Unknown','Unknown'] : ['20','17']);
          expect((await (await context.request.get(api+'status')).json()).inventoryView).toBeUndefined();
        } else expect(status.inventoryView).not.toHaveProperty('equipment');
        expect(status.context).toMatchObject({ accountId: 'Observer', worldGenerationId: 'fixture', dimension: 'minecraft:overworld' });
        expect(status.context.connectionEpoch).not.toBe(priorEpoch);
        priorEpoch = status.context.connectionEpoch;
        if (mode === 'inventory') {
          expect(await page.locator('.inventory li').filter({ hasText: 'dirt' }).locator('strong').innerText()).toBe(String(dirt));
          console.info(`synthetic ${reopen ? 'reopen' : 'fresh'} to visible inventory: ${Math.round(performance.now() - started)} ms`);
        }
        const response = await context.request.post(api + 'commands', { headers,
          data: { requestId: 'operator-1', command: 'operator.gather', payload: { ...status.context, block: 'dirt', count: 1 } } });
        expect(response.status()).toBe(403);
        expect(await response.json()).toEqual(fixed && reopen ? {error:{code:'csrf-failed'}} : { state: 'rejected', code: `player-${mode === 'questions' ? 'readonly' : fixed ? 'commission' : mode}-command-disabled` });
        const config = await (await context.request.get(api + 'config')).json();
        expect(config).toMatchObject({ setupManaged: true, cliAccess: 'not-configured', provider: { networkEnabled: false } });
        expect(Object.keys(config).filter(k => k.startsWith('player')).sort()).toEqual([
          mode === 'inventory' ? 'playerInventory' : mode === 'questions' ? 'playerReadonly' : 'playerCommission',
          ...(op ? ['playerLandmark'] : []),
        ]);
        const panel = page.getByRole('region', { name: 'Landmark and distance', exact: true });
        expect(requests).toEqual([]);
        if (!op) expect(await panel.count()).toBe(0);
        else {
          expect(config.playerLandmark).toBe(true);
          const confirm = panel.getByRole('checkbox', { name: /same server and save.*this request only/i });
          const save = panel.getByRole('button', { name: 'Save current foot cell' });
          const distance = panel.getByRole('button', { name: 'Check distance' });
          expect(await confirm.isChecked()).toBe(false);
          expect(await save.isDisabled()).toBe(true);
          expect(await distance.isDisabled()).toBe(true);
          await confirm.check();
          expect(requests).toEqual([]);
          const result = page.waitForResponse(player + landmarkPath + op);
          await (op === 'save' ? save : distance).click();
          const reply = await result;
          expect(reply.status()).toBe(200);
          const { accountId, serverProfileId, worldGenerationId, dimension, connectionEpoch, bodyEpoch } = status.context;
          expect(reply.request().postDataJSON()).toEqual({ confirmSameSave: true,
            context: { accountId, serverProfileId, worldGenerationId, dimension, connectionEpoch, bodyEpoch } });
          // Independent oracle: foot cells (0, 5, 0) and (-2, 8, -6), not raw poses or horizontal distance.
          const blocks = Math.hypot(-2, 3, -6);
          expect(blocks).toBe(7);
          expect.soft(await reply.json()).toEqual(op === 'save' ? { state: 'saved' } : { state: 'distance', blocks });
          const message = panel.getByRole('status');
          await message.filter({ hasText: /^(Saved\.|At query time, estimated 3D distance: .* blocks\.)$/ }).waitFor();
          expect.soft(await message.innerText()).toBe(op === 'save' ? 'Saved.' : `At query time, estimated 3D distance: ${blocks} blocks.`);
          if (op==='distance') {
            writeFileSync(log+'.return','',{flag:'wx',mode:0o600});
            await vi.waitFor(()=>expect(events().at(-1)).toBe('returned'),{timeout:2000});
            action.push('returned');
            await message.filter({hasText:/7 blocks/}).waitFor({state:'hidden',timeout:5000});
            expect(requests).toEqual([`POST ${landmarkPath}distance`]);
            expect(await save.count()).toBe(0);
            expect(await distance.isDisabled()).toBe(true);
            await confirm.check();
            const current = page.waitForResponse(player+landmarkPath+op);
            await distance.click();
            expect(await (await current).json()).toEqual({state:'distance',blocks:0});
            await message.filter({hasText:/At query time, estimated 3D distance: 0 blocks\./}).waitFor();
          }
          expect(await confirm.isChecked()).toBe(false);
          expect(await save.count()).toBe(0);
          expect(await distance.isDisabled()).toBe(true);
        }
        if (fixed) {
          expect(config.playerCommission).toEqual({fixed:true});
          expect(JSON.stringify(config)).not.toMatch(/laneai|deepseek|openai/);
          const section = page.getByRole('region', {name:'Fixed goal · No model'});
          await section.waitFor();
          expect(await section.locator('textarea').count()).toBe(0);
          const preview = section.getByRole('button',{name:'Preview fixed goal'});
          const approve = section.getByRole('button',{name:'Approve once'});
          const url = api+'player-commission';
          if (!reopen) {
            const consent = section.getByRole('checkbox',{name:'Allow one preview only'});
            await consent.waitFor();
            const other = context.waitForEvent('page');
            await page.evaluate(() => { window.open(location.href, '_blank'); });
            const copy = await other;
            await copy.getByRole('region', {name:'Fixed goal · No model'}).waitFor();
            expect(await copy.getByRole('button',{name:'Preview fixed goal'}).count()).toBe(0);
            expect(await copy.evaluate(token => Object.values(sessionStorage).some(s => s.includes(token)),fixedToken)).toBe(false);
            await copy.close();
            await page.bringToFront();
            expect(await preview.isDisabled()).toBe(true);
            await consent.check();
            expect(events()).toEqual(['joined']);
            const proposed = page.waitForResponse(url+'/propose');
            await preview.click();
            const answer = await proposed;
            expect(Object.keys(answer.request().postDataJSON()).sort()).toEqual(['allowPreview','context','fixed','requestId']);
            const plan = await answer.json();
            expect(plan).toMatchObject({state:'preview',plan:{block:'grass_block', dirtBefore:9}});
            expect(await approve.isDisabled()).toBe(true);
            await section.getByRole('checkbox',{name:'Allow only this game action once'}).check();
            expect(events()).toEqual(['joined']);
            const approved = page.waitForResponse(url+'/approve');
            await approve.click();
            expect(await (await approved).json()).toEqual({state:'observed',requestId:plan.requestId,plan:plan.plan});
          } else {
            expect(await (await context.request.get(url)).json()).toMatchObject({state:'observed'});
            expect(await preview.count()+await approve.count()).toBe(0);
          }
        }
        for (const command of ['stop', 'quit']) {
          const denied = await context.request.post(api + 'commands', { headers,
            data: { requestId: 'child-' + command, command, payload: {} } });
          expect(denied.status()).toBe(403);
          expect(await denied.json()).toEqual(fixed && reopen ? {error:{code:'csrf-failed'}} : { state: 'rejected', code: 'setup-managed-stop-required' });
        }
        expect((await (await post('status', {})).json()).phase).toBe('running');
        if (fixed) inspectStopped();
        expect(await (await context.request.get(api + 'status')).json()).toMatchObject({ stopping: false, context: status.context });
        expect(events()).toEqual([...previous, 'joined', ...action]);
        if (injury && !reopen) {
          writeFileSync(log+'.hurt','', {flag:'wx',mode:0o600});
          await vi.waitFor(()=>expect(events().at(-1)).toBe('hurt'),{timeout:2000});
          action.push('hurt');
          const hurt = await context.request.get(api+'status?view=inventory');
          if (bag) {
            const ordinary = await hurt.json();
            expect(ordinary.inventoryView).toEqual({state:'unknown'});
            expect(ordinary).not.toHaveProperty('bagRead');
            expect(status).not.toHaveProperty('bagRead');
            for (const kind of ['injured','normal']) {
              if (kind === 'normal') {
                writeFileSync(log+'.heal','',{flag:'wx',mode:0o600});
                await vi.waitFor(()=>expect(events().at(-1)).toBe('healed'),{timeout:2000});
                action.push('healed');
              }
              const poll = await (await context.request.get(api+'status')).json();
              expect(poll).not.toHaveProperty('bagRead');
              expect(poll).not.toHaveProperty('inventoryView');
              if (kind === 'injured') {
                expect(poll.observation).toMatchObject({freshness:'unknown',gap:true,revision:'unknown'});
                expect(poll).not.toHaveProperty('inventory');
                expect(poll.body).not.toHaveProperty('pose');
              }
              const hand = page.locator('.equipment [data-slot="offhand"]');
              await hand.waitFor({state:'hidden',timeout:6000});
              expect(reads).toHaveLength(kind==='injured'?1:2);
              const result = page.waitForResponse(api+'status?view=inventory');
              await page.getByRole('button',{name:/View inventory/}).click();
              const actual = await (await result).json();
              if (kind === 'injured') {
                expect(actual.bagRead).toEqual({kind,revision:actual.inventoryView.revision,total:9,remainingMs:expect.any(Number)});
                expect(actual.bagRead.remainingMs).toBeGreaterThan(0);
                expect(actual.bagRead.remainingMs).toBeLessThanOrEqual(10000);
              } else expect(actual).not.toHaveProperty('bagRead');
              expect(actual.inventoryView).toMatchObject({state:'complete',items:[{item:'dirt',count:9}],equipment:{offhand:kind==='injured'?null:{item:'dirt',count:3}}});
              if(kind==='injured') expect(actual.inventoryView).not.toHaveProperty('vitals');
              expect(await hand.innerText()).toMatch(kind==='injured'?/Empty/:/dirt[\s\S]*3/);
              if (scenario==='disconnected') {
                writeFileSync(log+'.disconnect','',{flag:'wx',mode:0o600});
                await vi.waitFor(()=>expect(events().at(-1)).toBe('disconnected'),{timeout:2000});
                action.push('disconnected');
                for(const endpoint of ['status','status?view=inventory']) {
                  const unavailable = await context.request.get(api+endpoint);
                  expect(unavailable.status()).toBe(503);
                  expect(await unavailable.json()).toEqual({state:'unavailable'});
                }
                await hand.waitFor({state:'hidden',timeout:5000});
                expect(await wizard.getByRole('button',{name:'Stop'}).isEnabled()).toBe(true);
                break;
              }
            }
            expect(reads).toEqual(scenario==='disconnected'?['GET','GET']:['GET','GET','GET']);
          } else {
            expect((await hurt.json()).inventoryView).toEqual({state:'unknown'});
            await page.locator('.vitals').waitFor({state:'hidden',timeout:6000});
            expect(await page.getByText(/cannot monitor injuries/).count()).toBe(1);
          }
        }
        const stopping = wizard.waitForResponse(setup + '/setup/v1/stop', { timeout: 18_000 });
        await wizard.getByRole('button', { name: /^Stop$|^停止$/ }).click();
        const stopped = await (await stopping).json();
        expect(stopped.error).toBeUndefined();
        expect(stopped.phase).toBe('idle');
        expect(stopped.saved).toEqual(selection);
        expect(stopped.child === undefined).toBe(true);
        expect(readdirSync(state).sort()).toEqual(['player.sqlite', 'profile.json', 'stopped.json']);
        const inode = lstatSync(join(state, 'player.sqlite')).ino;
        if (reopen) expect(inode).toBe(database);
        database = inode;
        inspectStopped(fixed ? 'observed' : mode === 'commission' ? 'unclaimed' : undefined);
        expect(events()).toEqual([...previous, 'joined', ...action, ...(action.includes('disconnected') ? [] : ['quit'])]);
        expect(fixedWrites).toEqual(fixed && !reopen ? ['propose','approve'] : []);
        expect(requests).toEqual(op ? Array(op==='distance'?2:1).fill(`POST ${landmarkPath}${op}`) : []);
        if (scenario === 'landmark') {
          expect(JSON.parse(readFileSync(join(state, 'stopped.json'), 'utf8')).saved).toEqual(selection);
          expect(readFileSync(join(state, 'profile.json'), 'utf8')).not.toMatch(/landmark/i);
        }
        expect(unexpectedRequest).toBe(false);
      } finally {
        await context.close();
        try { await app.close(); } finally { host.close(); }
      }
    }
  } finally {
    await browser.close();
    if (dirname(dir) !== parent || realpathSync(dir) !== dir || !dir.startsWith(join(parent, 'fec-inbound-'))) throw Error('unsafe temp path');
    rmSync(dir, { recursive: true });
  }
}, 120_000);

it.skipIf(!install)('leaves stop and quit available on an unmanaged paired simulated runtime', async () => {
  const { createRuntime }: typeof import('../../src/execution/factory.js') = await import(pathToFileURL(realpathSync('dist/execution/factory.js')).href);
  const { createControlServer }: typeof import('../../src/server/index.js') = await import(pathToFileURL(realpathSync('dist/server/index.js')).href);
  const runtime = createRuntime({ profile: 'simulated-3d' });
  const code = randomBytes(20).toString('hex');
  const app = createControlServer(runtime, { pairing: true, pairingCode: code });
  try {
    await runtime.start();
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const pair = await fetch(origin + '/api/v1/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code }), redirect: 'error' });
    expect(pair.status).toBe(200);
    const cookie = pair.headers.get('set-cookie')!.split(';')[0];
    const { csrfToken } = await pair.json();
    const config = await fetch(origin + '/api/v1/config', { headers: { cookie }, redirect: 'error' });
    expect(config.status).toBe(200);
    expect(await config.json()).not.toHaveProperty('setupManaged');
    for (const command of ['stop', 'quit']) {
      const response = await fetch(origin + '/api/v1/commands', { method: 'POST', redirect: 'error',
        headers: { origin, cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'unmanaged-' + command, command, payload: {} }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ command, state: 'accepted' });
    }
  } finally { await app.close(); await runtime.close(); }
}, 20_000);
