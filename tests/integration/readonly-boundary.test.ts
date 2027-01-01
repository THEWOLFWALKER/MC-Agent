import { expect, it, vi } from 'vitest';
import { createBodyReadonlyFrameSource, runReadonlySession } from '../../src/agent/model-readonly-session.js';
import { ManualClock } from '../../src/contracts/index.js';
import { createSimulatedBodyAdapter } from '../../src/fixtures/body-adapter.js';
import { OpenAIProvider } from '../../src/providers/openai/index.js';

const call = (id: string, name: string, args = '{}') => ({ id, type: 'function', function: { name, arguments: args } });
type WireRequest = {
  tools: { function: { name: string } }[];
  messages: { role: string; tool_call_id?: string; content: string }[];
};

// Offline only: exercise both provider conversions and the session against a stamped simulator frame.
function fixture(calls: ReturnType<typeof call>[]) {
  const body = createSimulatedBodyAdapter({
    serverProfileId: 'fixture', worldGenerationId: 'world-1', connectionEpoch: 'conn-1',
    bodyEpoch: 'body-1', dimension: 'overworld', accountId: 'fixture',
  }, new ManualClock());
  const source = createBodyReadonlyFrameSource(body);
  const observe = vi.spyOn(source, 'observe');
  const requests: WireRequest[] = [];
  const provider = new OpenAIProvider({
    async post(_url, payload) {
      if (!requests.length) observe.mockClear(); // Count tool reads, not any initial frame validation.
      requests.push(structuredClone(payload) as WireRequest);
      return { choices: [requests.length === 1
        ? { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls } }
        : { finish_reason: 'stop', message: { role: 'assistant', content: 'Finished.' } }] };
    },
  }, 'https://offline.invalid/v1', 'deepseek-v4.1-flash-1214');
  return { body, observe, requests, run: () => runReadonlySession(provider, source, 'Inspect nearby blocks and inventory.') };
}

it('keeps mixed read, write and malformed calls paired by ID without expanding the next wire tool list', async () => {
  const { body, requests, run } = fixture([
    call('inventory', 'get_inventory'),
    call('write', 'start_skill', '{"skill":"mine"}'),
    call('bad-radius', 'query_local_world', '{"radius":99}'),
    call('code', 'execute_code', '{"code":"fixture"}'),
    call('nearby', 'query_local_world', '{"radius":1}'),
  ]);
  await run();
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request.tools.map(tool => tool.function.name).sort()).toEqual(['get_inventory', 'query_local_world']);
  }
  const results = requests[1]!.messages.filter(message => message.role === 'tool');
  expect(results.map(message => [message.tool_call_id, JSON.parse(message.content)])).toMatchObject([
    ['inventory', { ok: true, result: { status: 'unknown' } }],
    ['write', { ok: false, code: 'forbidden' }],
    ['bad-radius', { ok: false, code: 'invalid-arguments' }],
    ['code', { ok: false, code: 'forbidden' }],
    ['nearby', { ok: true, result: { dimension: 'overworld' } }],
  ]);
  expect(body.counters).toMatchObject({ submitted: 0, releases: 0 });
});

it('rejects a write aliasing a read ID before any tool dispatch or follow-up request', async () => {
  const { body, observe, requests, run } = fixture([
    call('shared', 'get_inventory'), call('shared', 'start_skill', '{"skill":"mine"}'),
  ]);
  await expect(run()).rejects.toThrow('readonly-provider-failed');
  expect(requests).toHaveLength(1);
  expect(observe).not.toHaveBeenCalled();
  expect(body.counters).toMatchObject({ submitted: 0, releases: 0 });
});
