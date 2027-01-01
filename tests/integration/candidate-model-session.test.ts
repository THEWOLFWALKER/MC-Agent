import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as candidate from '../../src/adapters/minecraft/candidate.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { SystemClock } from '../../src/contracts/index.js';
import { createMinecraftRuntime, createRuntime } from '../../src/execution/factory.js';
import { createSimulatedBodyAdapter } from '../../src/fixtures/body-adapter.js';

// Offline protocol contract only: synthetic body, named slots and HTTP replies.
// Neither candidate login nor model service nor any physical effect is evidenced here.
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const config = { modelProvider: 'openai', model: 'fixture-model', apiKey: 'fixture-only',
  baseUrl: 'https://offline.invalid/v1', allowModelNetwork: true } as const;
const message = { command: 'message', requestId: 'candidate-message', payload: { text: '看看背包，泥土不够两块再采集。' } };

async function withBody(enabled: boolean, run: (runtime: Awaited<ReturnType<typeof createMinecraftRuntime>>) => Promise<void>) {
  const clock = new SystemClock();
  const body = Object.assign(new FakeClientBridge(2, { context: { accountId: 'FixturePlayer', serverProfileId: candidate.minecraftProfile } }), { shutdown: async () => {} });
  const bodyAdapter = createSimulatedBodyAdapter(body.context, clock, { radius: 2 });
  bodyAdapter.body.collect(2);
  vi.spyOn(candidate, 'approvedMinecraft').mockImplementation((b, a) =>
    (b === body || b === bodyAdapter) && (!a || a === bodyAdapter));
  vi.spyOn(candidate, 'minecraftReady').mockImplementation(b => b === body);
  vi.spyOn(candidate, 'minecraftBudget').mockImplementation((b, block) =>
    (b === body || b === bodyAdapter) && (!block || block === 'grass_block') ? 1 : 0);
  vi.spyOn(candidate, 'minecraftInventory').mockReturnValue([{ slot: 12, item: 'dirt', count: 2 }]);
  const dir = mkdtempSync(join(tmpdir(), 'candidate-model-'));
  try {
    const runtime = await createMinecraftRuntime({ db: join(dir, 'state.sqlite'), ...(enabled ? config : {}) },
      async () => ({ body, bodyAdapter, clock, inputsEnabled: true }));
    try { await runtime.start(); await run(runtime); } finally { await runtime.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

it('rejects default-off messages and refuses missing credentials or scripted substitution before login', async () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  const connect = vi.fn(async () => { throw Error('unexpected login'); });
  for (const bad of [{ apiKey: ' ' }, { modelProvider: 'scripted' as const }, { allowModelNetwork: false }]) {
    await expect(createMinecraftRuntime({ db: join(tmpdir(), 'unused.sqlite'), ...config, ...bad }, connect))
      .rejects.toThrow('candidate-model-configuration');
  }
  expect(connect).not.toHaveBeenCalled();
  await withBody(false, async runtime => {
    expect(await runtime.control.command(message, () => true)).toMatchObject({ state: 'rejected', code: 'model-provider-not-configured' });
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('routes a message through the configured OpenAI session, discovery and guarded gather, then pairs results on the wire', async () => {
  const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const responses = [
    [call('discover', 'find_skills', { query: 'gather_blocks' }), call('slots', 'get_inventory', {})],
    [call('floor', 'start_skill', { skill: 'gather_blocks', block: 'grass_block', count: 1, minimum: 2 }),
      call('denied', 'start_skill', { skill: 'gather_blocks', block: 'oak_log', count: 1 })],
  ];
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
    const calls = responses.shift();
    return Response.json({ choices: [calls ? { finish_reason: 'tool_calls', message: { tool_calls: calls } }
      : { finish_reason: 'stop', message: { content: '库存已足够。' } }] });
  });
  vi.stubGlobal('fetch', fetch);
  await withBody(true, async runtime => {
    const dig = vi.spyOn(runtime.dependencies.bodyAdapter!, 'digBlock');
    expect(runtime.canonicalProviderPath).toBe(true);
    const receipt = await runtime.control.command(message, () => true);
    expect(receipt).toMatchObject({ state: 'terminal', result: { response: { text: '库存已足够。' } } });
    expect(JSON.stringify(receipt)).not.toContain(config.apiKey);
    expect(dig).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(3);
    const [first, second, third] = fetch.mock.calls.map(([url, init]) => {
      expect(url).toBe('https://offline.invalid/v1/chat/completions');
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture-only');
      return JSON.parse(String(init.body));
    });
    expect(first.model).toBe('fixture-model');
    expect(first.messages).toContainEqual({ role: 'user', content: message.payload.text });
    expect(first.tools).toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: 'start_skill',
      parameters: expect.objectContaining({ properties: expect.objectContaining({ minimum: expect.anything() }) }) }) }));
    const result = (messages: { role: string; tool_call_id: string; content: string }[], id: string) =>
      JSON.parse(messages.find(m => m.role === 'tool' && m.tool_call_id === id)!.content);
    expect(result(second.messages, 'slots')).toMatchObject({ ok: true, result: { slots: [{ item: 'dirt', count: 2 }] } });
    expect(result(third.messages, 'floor')).toMatchObject({ ok: true, result: { skipped: 'inventory-sufficient', item: 'dirt', collected: 0 } });
    expect(result(third.messages, 'denied')).toMatchObject({ ok: false, error: 'candidate-input-disabled' });
    expect(result(second.messages, 'discover')).toMatchObject({ ok: true, result: [{ id: 'gather_blocks', parameters: {
      required: ['block'], properties: { count: { minimum: 1, maximum: 16 }, minimum: { type: 'integer', minimum: 1, maximum: 1024 } },
    } }] });
  });
});

it('does not offer a named inventory floor in simulated gathering', async () => {
  const runtime = createRuntime({ profile: 'simulated-3d' });
  try {
    await runtime.start();
    const discovery = await runtime.router.invoke({ id: 'discover', name: 'find_skills', arguments: '{"query":"gather_blocks"}' });
    expect(discovery).toMatchObject({ ok: true, result: [{ id: 'gather_blocks' }] });
    expect(discovery).not.toHaveProperty('result.0.parameters.properties.minimum');
    expect(await runtime.router.invoke({ id: 'deny', name: 'start_skill', arguments: '{"skill":"gather_blocks","block":"grass_block","minimum":2}' }))
      .toMatchObject({ ok: false, error: 'candidate-input-disabled' });
  } finally { await runtime.close(); }
});
