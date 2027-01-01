import { open, windowItems } from './helpers/candidate-inventory.js';
import { expect, it, vi } from 'vitest';
import * as candidate from '../../src/adapters/minecraft/candidate.js';
import { askPlayerReadonly } from '../../src/agent/player-readonly.js';
import * as session from '../../src/agent/model-readonly-session.js';
import type { ModelMessage, ModelProvider, ModelResponse } from '../../src/providers/scripted/index.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';

// Only replace the restricted transport factory. Keep candidate packets, stamped adapter,
// readonly tool executor and canonical provider session real. No key file or fetch.
const factory = vi.hoisted(() => vi.fn());
vi.mock('../../src/providers/model-readonly.js', async load => ({
  ...await load<typeof import('../../src/providers/model-readonly.js')>(), createPlayerReadonlyProvider: factory,
}));
const inventory = (id = 'i') => ({ id, name: 'get_inventory', arguments: '{}' });
const world = (args = '{"radius":1}') => ({ id: 'w', name: 'query_local_world', arguments: args });
const read = (...toolCalls: ReturnType<typeof inventory>[]): ModelResponse => ({ stopReason: 'tool_calls', toolCalls });
const answer: ModelResponse = { stopReason: 'stop', text: 'user-facing text' };
const failure = /^player-readonly-unavailable$/;

async function fixture(script: ModelResponse[], itemId = 5) {
  const f = await open(itemId);
  const { runtime } = f;
  const requests: ModelMessage[][] = [];
  const controller = new AbortController();
  const state = { allowed: true, beforeSend: (_i: number) => {}, afterSend: async (_i: number) => {} };
  factory.mockReset().mockImplementation((_config, guard: () => boolean, signal: AbortSignal) => {
    const provider: ModelProvider = {
      cancel() {},
      async complete(messages, _tools, requestSignal) {
        const i = requests.length;
        state.beforeSend(i);
        if (signal.aborted || requestSignal?.aborted || !guard()) throw Error('unsafe-exception');
        requests.push(structuredClone(messages));
        await state.afterSend(i);
        return script[i] ?? answer;
      },
    };
    return { provider, requests: () => requests.length };
  });
  const context = { ...runtime.bridge.context } as Record<string, string>;
  const ask = (question = 'What do I have?') => askPlayerReadonly(runtime, {
    ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile: '/unused-in-test',
  }, question, context, () => state.allowed, controller.signal);
  return { ...f, ask, state, context, controller, requests };
}

it('sends only the requested projection and reports actual reads without writes or history', async () => {
  const f = await fixture([read(inventory()), read(world()), answer]);
  const head = f.runtime.control.eventsHead();
  await expect(f.ask()).resolves.toEqual({ state: 'answered', text: answer.text, requests: 3, reads: ['inventory', 'world'] });
  expect(f.requests).toHaveLength(3);
  expect(f.requests[0]!.map(m => m.role)).toEqual(['system', 'user']);
  expect(JSON.stringify(f.requests[0])).not.toMatch(/stone|oak_planks|minecraft:overworld/);
  expect(f.requests[1]!.at(-1)?.toolResult?.content).toEqual({ ok: true, result: { status: 'complete', items: [{ item: 'oak_planks', count: 7 }] } });
  expect(f.requests[2]!.at(-1)?.toolResult?.content).toMatchObject({ ok: true, result: {
    dimension: 'minecraft:overworld', cells: [{ x: 0, y: 4, z: 0, cell: 'blocked', block: 'stone' }],
  } });
  expect(JSON.stringify(f.requests[2])).not.toContain('oak_planks');
  expect(JSON.stringify(f.requests)).not.toMatch(/Observer|connectionEpoch|bodyEpoch|slot|serverProfileId|offline|apiKeyFile/);
  expect(f.runtime.control.eventsHead()).toBe(head);
  for (const spy of [f.write, f.snapshot, f.observe, f.getter, f.predicted]) expect(spy).not.toHaveBeenCalled();
});

it('distinguishes a verified empty inventory from missing or corrupt slot evidence', async () => {
  const f = await fixture([read(inventory()), answer], 0);
  await expect(f.ask()).resolves.toMatchObject({ reads: ['inventory'], requests: 2 });
  expect(f.requests[1]!.at(-1)?.toolResult?.content).toEqual({ ok: true, result: { status: 'complete', items: [] } });
});

it.each([
  { slots: undefined }, { slots: [] }, { slots: [{ slot: 9, item: 'oak_planks', count: 6 }] },
  { slots: [{ slot: 9, item: 'oak_planks', count: 3 }, { slot: 9, item: 'oak_planks', count: 4 }] },
])('stops before resending unverified slots $slots', async ({ slots }) => {
  const f = await fixture([read(inventory()), answer]);
  vi.spyOn(candidate, 'minecraftInventory').mockReturnValue(slots);
  await expect(f.ask()).rejects.toThrow(failure);
  expect(f.requests).toHaveLength(1);
});

it.each([
  [answer], [read(inventory(), world())], [read({ ...inventory(), name: 'start_skill' })],
  [read(world('{"radius":4,"radius":1}'))], [read(world('{"radius":1.000000000000000001}'))],
  [read(inventory(' '))], [read(inventory()), read(inventory())], [read(inventory()), read(world()), read(inventory('again'))],
].map(script => ({ script })))('rejects guessed, malformed, duplicate or over-budget calls before dispatch %#', async ({ script }) => {
  const f = await fixture(script);
  const slots = vi.spyOn(candidate, 'minecraftInventory');
  await expect(f.ask()).rejects.toThrow(failure);
  expect(f.requests).toHaveLength(script.length);
  expect(slots.mock.calls.length).toBeLessThanOrEqual(script.length - 1);
  expect(f.write).not.toHaveBeenCalled();
});

it('denies absent frames, bad questions, wrong scopes and missing consent before admission', async () => {
  const f = await fixture([read(inventory()), answer]);
  for (const question of [' ', '测'.repeat(342)]) await expect(f.ask(question)).rejects.toThrow(failure);
  f.state.allowed = false;
  await expect(f.ask()).rejects.toThrow(failure);
  f.state.allowed = true;
  f.peek.mockReturnValueOnce(undefined);
  await expect(f.ask()).rejects.toThrow(failure);
  f.context.connectionEpoch = 'retired';
  await expect(f.ask()).rejects.toThrow(failure);
  expect(f.requests).toHaveLength(0);
});

it.each(['age', 'revision', 'authorization', 'aborted'] as const)('rechecks %s of the original sample immediately before actual send', async issue => {
  const f = await fixture([read(inventory()), answer]);
  f.state.beforeSend = i => {
    if (i !== 1) return;
    if (issue === 'age') vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 501);
    if (issue === 'revision') f.packet('window_items', windowItems(8, 2));
    if (issue === 'authorization') f.state.allowed = false;
    if (issue === 'aborted') f.controller.abort();
  };
  await expect(f.ask()).rejects.toThrow(failure);
  expect(f.requests).toHaveLength(1);
});

it('does not forward a world projection with no observed facts', async () => {
  const f = await fixture([read(world()), answer]);
  const source = session.createBodyReadonlyFrameSource;
  vi.spyOn(session, 'createBodyReadonlyFrameSource').mockImplementation((body, capture) => {
    const actual = source(body, capture);
    return { identity: actual.identity, async observe() {
      const sample = await actual.observe();
      if (sample.ok) sample.view.cells = [];
      return sample;
    } };
  });
  await expect(f.ask()).rejects.toThrow(failure);
  expect(f.requests).toHaveLength(1);
});

it('requires a real approved pair with no generic model and no game inputs', async () => {
  const f = await fixture([read(inventory()), answer]);
  for (const runtime of [
    { ...f.runtime, inputsEnabled: true }, { ...f.runtime, canonicalProviderPath: true },
    { ...f.runtime, providerMetadata: { ...f.runtime.providerMetadata, configured: true } },
    { ...f.runtime, observationAvailable: () => false }, { ...f.runtime, bodyAdapter: { ...f.runtime.bodyAdapter! } },
  ]) {
    await expect(askPlayerReadonly(runtime, { ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile: '/unused' },
      'check', f.context, () => true, f.controller.signal)).rejects.toThrow(failure);
  }
  expect(f.requests).toHaveLength(0);
});

it('preserves repeated read kinds and order for two independently sent batches', async () => {
  const f = await fixture([read(inventory()), read(inventory('i2')), answer]);
  await expect(f.ask()).resolves.toMatchObject({ reads: ['inventory', 'inventory'], requests: 3 });
  expect(f.requests[2]!.filter(message => message.role === 'tool').map(message => message.toolResult?.toolCallId)).toEqual(['i2']);
});

it('interrupts an unresponsive provider when the request is revoked', async () => {
  const f = await fixture([read(inventory()), answer]);
  f.state.afterSend = async () => {
    f.controller.abort();
    await new Promise<void>(() => {});
  };
  await expect(f.ask()).rejects.toThrow(failure);
  expect(f.requests).toHaveLength(1);
});

it('allows a slow answer after send with a new current frame of the same identity', async () => {
  const f = await fixture([read(inventory()), answer]);
  f.state.afterSend = async i => {
    if (i === 1) {
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 700);
      f.packet('window_items', windowItems(8, 2));
    }
  };
  await expect(f.ask()).resolves.toMatchObject({ state: 'answered', requests: 2 });
});

it.each(['pause-resume', 'revoked', 'retired'] as const)('discards a late answer after %s', async issue => {
  const f = await fixture([read(inventory()), answer]);
  f.state.afterSend = async i => {
    if (i !== 1) return;
    if (issue === 'revoked') f.state.allowed = false;
    if (issue === 'retired') f.packet('respawn', {});
    if (issue === 'pause-resume') {
      await f.runtime.control.command({ requestId: 'pause', command: 'pause', payload: {} });
      await f.runtime.control.command({ requestId: 'resume', command: 'resume', payload: {} });
    }
  };
  await expect(f.ask()).rejects.toThrow(failure);
  expect(f.requests).toHaveLength(2);
});
