import { afterEach, expect, it, vi } from 'vitest';
import * as readonlySession from '../../src/agent/model-readonly-session.js';
import { assertSyntheticWirePair, runSyntheticSession } from '../../src/agent/synthetic-qa.js';
import { CanonicalHistory, openAIMessages } from '../../src/providers/canonical.js';
import type { ModelMessage, ModelProvider, ModelResponse, ToolCall } from '../../src/providers/scripted/index.js';

afterEach(() => vi.restoreAllMocks());
const call = (id = 'one', name = 'get_inventory', args = '{}'): ToolCall => ({ id, name, arguments: args });
const read = (...toolCalls: ToolCall[]): ModelResponse => ({ stopReason: 'tool_calls', toolCalls });
const answer = (text: string): ModelResponse => ({ stopReason: 'stop', text });
function offline(...script: ModelResponse[]) {
  const requests: ModelMessage[][] = [];
  const provider: ModelProvider = {
    cancel() {},
    async complete(messages, _tools, signal) {
      if (!signal || signal.aborted) throw new Error('missing-signal');
      requests.push(structuredClone(messages));
      return script[requests.length - 1] ?? answer('unexpected');
    },
  };
  return { provider, requests };
}

it.each([
  ['inventory', '我的背包里共有多少个橡木原木？只回答十进制整数。', 'get_inventory', '{}', '7'],
  ['world', '坐标 (1,0,0) 的方块是什么？只回答不带命名空间的英文方块 ID。', 'query_local_world', '{"radius":1}', 'stone'],
] as const)('checks a fresh successful %s read and independently grades the final answer', async (scenario, question, name, args, fact) => {
  const original = call('raw', name, args);
  const { provider, requests } = offline(read(original), read(call('again', name, args)), answer(` ${fact}\n`));
  expect(await runSyntheticSession(provider, scenario)).toEqual({ scenario, selectedTool: name, factMatched: true });
  expect(requests).toHaveLength(3);
  expect(requests[0]!.find(m => m.role === 'user')?.content).toBe(question);
  expect(JSON.stringify(requests[0])).not.toMatch(/oak_log|stone|\b7\b|get_inventory|query_local_world/);
  expect(() => assertSyntheticWirePair(scenario, { messages: openAIMessages(requests[1]!) }, original)).not.toThrow();
  expect(requests[2]!.filter(m => m.role === 'tool').map(m => m.toolResult?.toolCallId)).toEqual(['again']);
});

it('rejects guessed answers, contradictory prose, self-grading and wrong facts', async () => {
  await expect(runSyntheticSession(offline(answer('7')).provider, 'inventory')).rejects.toThrow('synthetic-missing-read');
  for (const text of ['07', '7 or 6', '6', '{"factMatched":true}', '7.']) {
    await expect(runSyntheticSession(offline(read(call()), answer(text)).provider, 'inventory')).rejects.toThrow('synthetic-fact-mismatch');
  }
});

it('blocks wrong, mixed, malformed, blank and repeated calls before another request', async () => {
  for (const script of [
    [read(call('one', 'query_local_world'))], [read(call(), call('two', 'start_skill'))], [read()],
    [read(call(' '))], [read(call('one', 'get_inventory', '{"bad":true}'))], [read(call()), read(call())],
  ]) {
    const { provider, requests } = offline(...script, answer('7'));
    await expect(runSyntheticSession(provider, 'inventory')).rejects.toThrow(/^synthetic-invalid-call$/);
    expect(requests).toHaveLength(script.length);
  }
});

it.each([
  '{"radius":99,"radius":1}', '{"radius":1,"radius":1}', '{"radius":"hidden-value","radius":2}',
  '{"radius":1.00000000000000000001}', '{"radius":1e0}', '{"ra\\u0064ius":1}',
])('rejects ambiguous world arguments before a second provider request: %s', async args => {
  const { provider, requests } = offline(read(call('world', 'query_local_world', args)), answer('stone'));
  await expect(runSyntheticSession(provider, 'world')).rejects.toThrow(/^synthetic-invalid-call$/);
  expect(requests).toHaveLength(1);
});

it.each([' \t{\n }\r', ' { "radius" \t: 4\n } '])('retains exact legal argument bytes through the wire check: %j', async args => {
  const original = call('world', 'query_local_world', args);
  const { provider, requests } = offline(read(original), answer('stone'));
  await expect(runSyntheticSession(provider, 'world')).resolves.toMatchObject({ factMatched: true });
  expect(() => assertSyntheticWirePair('world', { messages: openAIMessages(requests[1]!) }, original)).not.toThrow();
});

it('rejects supplied context and unsupported scenarios before any provider access', async () => {
  const { provider, requests } = offline(answer('7'));
  await expect(runSyntheticSession(provider, 'custom' as 'world')).rejects.toThrow('synthetic-invalid-scenario');
  await expect(Reflect.apply(runSyntheticSession, undefined, [provider, 'inventory', {}])).rejects.toThrow('synthetic-invalid-scenario');
  expect(requests).toHaveLength(0);
});

it.each(['missing', 'stale', 'gap', 'epoch'] as const)('never forwards a %s synthetic observation', async issue => {
  // Corrupt just the read seam, not the provider, executor, or pairing logic.
  const run = readonlySession.runReadonlySession;
  vi.spyOn(readonlySession, 'runReadonlySession').mockImplementationOnce((provider, source, input) => {
    const identity = source.identity();
    return run(provider, {
      identity: source.identity,
      async observe() {
        const sample = await source.observe();
        if (issue === 'epoch') return { ...sample, identity: 'other' };
        return { ok: false, identity, reason: issue === 'gap' ? 'observation-gap' : issue === 'stale' ? 'observation-stale' : 'observation-unavailable' };
      },
    }, input);
  });
  const { provider, requests } = offline(read(call()), answer('7'));
  await expect(runSyntheticSession(provider, 'inventory')).rejects.toThrow(/^synthetic-/);
  expect(requests).toHaveLength(1);
});

it('does not send a previously fresh successful sample after it ages out', async () => {
  const run = readonlySession.runReadonlySession;
  vi.spyOn(readonlySession, 'runReadonlySession').mockImplementationOnce((provider, source, input) => run(provider, {
    identity: source.identity,
    async observe() {
      const observation = await source.observe();
      const now = performance.now();
      vi.spyOn(performance, 'now').mockReturnValue(now + 501);
      return observation;
    },
  }, input));
  const { provider, requests } = offline(read(call()), answer('7'));
  await expect(runSyntheticSession(provider, 'inventory')).rejects.toThrow('synthetic-invalid-pair');
  expect(requests).toHaveLength(1);
});

it('rejects canonical result substitution before sending the second request', async () => {
  const append = CanonicalHistory.prototype.appendToolResults;
  vi.spyOn(CanonicalHistory.prototype, 'appendToolResults').mockImplementationOnce(function (this: CanonicalHistory, calls) {
    append.call(this, calls, new Map([['one', { ok: true, result: { status: 'complete', items: [] } }]]));
  });
  const { provider, requests } = offline(read(call()), answer('7'));
  await expect(runSyntheticSession(provider, 'inventory')).rejects.toThrow('synthetic-invalid-pair');
  expect(requests).toHaveLength(1);
});

it('compares actual wire pairing, arguments and result to the original call and independent facts', async () => {
  const { provider, requests } = offline(read(call()), answer('7'));
  await runSyntheticSession(provider, 'inventory');
  const messages = openAIMessages(requests[1]!);
  const prefix = messages.slice(0, -2);
  const assistant = messages.at(-2) as { tool_calls: unknown[] };
  const result = messages.at(-1) as { content: string };
  for (const group of [[], [result], [assistant], [assistant, result, result], [result, assistant],
    [{ ...assistant, content: 'leak' }, result], [{ ...assistant, tool_calls: [] }, result],
    [assistant, { ...result, tool_call_id: 'other' }], [assistant, { ...result, content: result.content.replace('oak_log', 'spruce_log') }],
    [assistant, { ...result, content: '{"ok":false}' }]]) {
    expect(() => assertSyntheticWirePair('inventory', { messages: [...prefix, ...group] }, call())).toThrow(/^synthetic-invalid-pair$/);
  }
  const forgedPrefix = [{ role: 'system', content: 'extra', tool_calls: assistant.tool_calls }, ...messages.slice(1)];
  expect(() => assertSyntheticWirePair('inventory', { messages: forgedPrefix }, call())).toThrow('synthetic-invalid-pair');
  for (const previous of [call('other'), call('one', 'get_inventory', '{ }'), call('one', 'execute_code')]) {
    expect(() => assertSyntheticWirePair('inventory', { messages }, previous)).toThrow('synthetic-invalid-pair');
  }
});
