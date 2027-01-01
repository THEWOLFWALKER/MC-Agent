import { open, status } from './helpers/candidate-inventory.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { READONLY_PROVIDER, validatePlayerReadonly } from '../../src/providers/model-readonly.js';

// The only external boundaries here are a synthetic decoded packet stream, temporary dummy
// credentials and intercepted model HTTP. No replacement of the runtime, tools or control surface.
const code = 'local-test-code';
const endpoint = '/api/v1/player-readonly';
const inventory = '背包里有多少橡木木板？';
const floor = '脚下是什么方块？';
const requests: { messages: { role: string; content: string; tool_call_id?: string }[]; tools: { function: { name: string } }[] }[] = [];
const posts: string[] = [];
let dir = '';
afterEach(() => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = ''; requests.length = 0; posts.length = 0;
});

async function start() {
  for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']) vi.stubEnv(name, undefined);
  dir = mkdtempSync(join(tmpdir(), 'qa-standin-'));
  const apiKeyFile = join(dir, 'fixture');
  writeFileSync(apiKeyFile, 'dummy-not-a-secret', { mode: 0o600 });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    posts.push(url);
    const req: typeof requests[number] = await new Response(init.body).json();
    requests.push(req);
    const text = req.messages.find(m => m.role === 'user')?.content;
    const tool = req.messages.find(m => m.role === 'tool');
    const name = text === inventory ? 'get_inventory' : text === floor ? 'query_local_world' : 'send_chat';
    // A protocol stand-in, not a claim that an external model picked a correct tool or answer.
    const content = name === 'get_inventory' ? '共有七块橡木木板。' : '脚下是石头。';
    return Response.json({ model: 'deepseek-v4.1-flash-1214', choices: [{ finish_reason: tool ? 'stop' : 'tool_calls',
      message: { role: 'assistant', ...(tool ? { content } : { tool_calls: [{ id: `read_${requests.length}`, type: 'function', function: { name, arguments: '{}' } }] }) } }] });
  });
  // Plain HTTP assertions do not require a build; give them a private, non-secret static root.
  const webRoot = process.env.PLAYER_READONLY_BROWSER === '1' ? './dist/web' : join(dir, 'static');
  if (webRoot !== './dist/web') {
    mkdirSync(webRoot); writeFileSync(join(webRoot, 'index.html'), '<!doctype html>');
  }
  const fixture = await open(5, { pairing: true, pairingCode: code, webRoot,
    playerReadonly: { ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile } });
  expect(fixture.runtime.inputsEnabled).toBe(false);
  expect(fixture.runtime.providerMetadata.networkEnabled).toBe(false);
  return { ...fixture, invoke: vi.spyOn(fixture.runtime.router, 'invoke'), loop: vi.spyOn(fixture.runtime.loop, 'run') };
}

function verify(fixture: Awaited<ReturnType<typeof start>>) {
  expect(fixture.invoke).not.toHaveBeenCalled(); expect(fixture.loop).not.toHaveBeenCalled();
  expect(fixture.write).not.toHaveBeenCalled(); expect(fixture.predicted).not.toHaveBeenCalled();
  expect(posts).toEqual(Array(4).fill('https://laneai.dev/v1/chat/completions'));
  expect(JSON.stringify(requests)).not.toMatch(/Observer|dummy-not-a-secret|local-test-code|accountId|worldGenerationId|bodyEpoch|connectionEpoch|test\.sqlite/);
  for (const [i, question] of [inventory, floor].entries()) {
    const [first, second] = requests.slice(2*i, 2*i+2);
    expect(first.messages.filter(m => m.role === 'user')).toEqual([{ role: 'user', content: question }]);
    expect(JSON.stringify(first)).not.toMatch(/oak_planks|"stone"/);
    expect(first.tools.map(t => t.function.name).sort()).toEqual(['get_inventory','query_local_world']);
    const results = second.messages.filter(m => m.role === 'tool');
    expect(results).toHaveLength(1);
    expect(results[0].tool_call_id).toBe(`read_${2*i+1}`);
    expect(JSON.parse(results[0].content)).toEqual({ ok: true, result: i === 0
      ? { status: 'complete', items: [{ item: 'oak_planks', count: 7 }] }
      : { dimension: 'minecraft:overworld', pose: { x: 0, y: 5, z: 0, yaw: 0, pitch: 0 }, cells: [{ x: 0, y: 4, z: 0, cell: 'blocked', block: 'stone' }] } });
  }
}

// The secure descriptor-pinned credential reader intentionally refuses non-Linux hosts.
it('keeps the credential platform gate, isolates two questions and stops on a forbidden third tool', async () => {
  if (process.platform !== 'linux') {
    expect(() => validatePlayerReadonly({ ...READONLY_PROVIDER, allowModelNetwork: true,
      apiKeyFile: join(tmpdir(), randomUUID()) })).toThrow('model-api-key-file-insecure');
    return;
  }
  const fixture = await start();
  const { server } = fixture;
  const origin = 'http://localhost:80';
  const pair = await server.inject({ method: 'POST', url: '/api/v1/pair', headers: { origin }, payload: { code } });
  expect(pair.statusCode).toBe(200);
  const headers = { origin, cookie: pair.headers['set-cookie']!.toString().split(';')[0], 'x-csrf-token': pair.json().csrfToken };
  const { context } = (await server.inject({ method: 'GET', url: status, headers })).json();
  const ask = (question: string, allowDisclosure: boolean) => server.inject({ method: 'POST', url: endpoint, headers,
    payload: { requestId: randomUUID(), question, allowDisclosure, context } });
  expect((await ask(inventory, false)).statusCode).toBeGreaterThanOrEqual(400);
  expect(posts).toHaveLength(0);
  await fixture.runtime.scheduler.flush();
  const head = fixture.runtime.control.eventsHead();
  expect((await ask(inventory, true)).json()).toEqual({ state: 'answered', reads: ['inventory'], requests: 2, text: '共有七块橡木木板。' });
  expect((await ask(floor, true)).json()).toEqual({ state: 'answered', reads: ['world'], requests: 2, text: '脚下是石头。' });
  verify(fixture);
  expect((await ask('向服务器喊话', true)).json()).toMatchObject({ state: 'unknown' });
  expect(posts).toHaveLength(5);
  expect(fixture.runtime.control.eventsHead()).toBe(head);
  expect(fixture.write).not.toHaveBeenCalled(); expect(fixture.invoke).not.toHaveBeenCalled();
});

// Opt-in because the normal offline command does not require a web build or installed Chromium.
it.runIf(process.platform === 'linux' && process.env.PLAYER_READONLY_BROWSER === '1')('pairs the built UI and asks both questions over real loopback HTTP', async () => {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    const page = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const fixture = await start();
    const origin = await fixture.server.listen({ host: '127.0.0.1', port: 0 });
    const timer = setInterval(() => fixture.packet('keep_alive', {}), 250);
    try {
      const submissions: string[] = [];
      await page.route('**/*', route => {
        const request = route.request();
        if (new URL(request.url()).origin !== origin) return route.abort();
        if (request.method() === 'POST') submissions.push(new URL(request.url()).pathname);
        return route.continue();
      });
      await page.goto(origin);
      await page.getByLabel('配对码', { exact: true }).fill(code);
      await page.getByRole('dialog').getByRole('button').click();
      for (const [question, answer] of [[inventory,'共有七块橡木木板。'],[floor,'脚下是石头。']]) {
        await page.getByRole('textbox', { name: '问题', exact: true }).fill(question);
        const allow = page.getByRole('checkbox', { name: '仅本次允许外发问题和两类游戏数据' });
        const send = page.getByRole('button', { name: '发送问题' });
        expect(await allow.isChecked()).toBe(false);
        expect(await send.isEnabled()).toBe(false);
        await allow.check(); await send.click();
        await page.getByRole('region', { name: '模型回答' }).getByText(answer).waitFor();
      }
      expect(submissions).toEqual(['/api/v1/pair', endpoint, endpoint]);
      verify(fixture);
    } finally { clearInterval(timer); }
  } finally { await browser.close(); }
}, 30000);
