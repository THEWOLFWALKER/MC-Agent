import { expect, it } from 'vitest';
import { createRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';

it.each(['nominal', 'long-id', 'long-text', 'epoch', 'account', 'checkpoint'] as const)('keeps a scheduler decision bound to the complete current intent: %s', async fault => {
  const goalId = fault === 'long-id' ? 'z'.repeat(97) : 'g';
  const text = 'a'.repeat(fault === 'long-text' ? 1024 : 1000) + ' 不要执行';
  const bridge = new FakeClientBridge(12, { context: { accountId: 'id', serverProfileId: 'fixture' } });
  const requests: string[] = [];
  const runtime = createRuntime({ bridge, inputsEnabled: false, modelProvider: 'openai', transport: { async post(_url, body) {
    requests.push(JSON.stringify(body));
    if (requests.length === 1) {
      if (fault === 'epoch') bridge.context.connectionEpoch = 'another';
      if (fault === 'account') bridge.context.accountId = 'another';
      return { choices: [{ message: { content: null, tool_calls: [{ id: 'test', type: 'function', function: { name: 'set_subgoal', arguments: JSON.stringify({ expectedRevision: 0, subgoal: 'read' }) } }] }, finish_reason: 'tool_calls' }] };
    }
    return { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] };
  } } });
  try {
    await runtime.start();
    runtime.store.saveGoal({ goalId, text, revision: 1, status: 'active', context: bridge.context });
    if (fault === 'checkpoint') runtime.store.hasTurnCheckpoint = () => true;
    runtime.scheduler.wake('fixture');
    await runtime.scheduler.flush();
    expect(requests).toHaveLength(fault === 'nominal' ? 2 : ['epoch','account'].includes(fault) ? 1 : 0);
    if (requests.length) expect(requests[0]).toContain('不要执行');
    if (fault === 'nominal') expect(requests[1]).toContain('agent-plan');
    expect(runtime.store.getGoal(goalId)?.spec.text).toBe(text);
    expect(runtime.store.listEffects()).toEqual([]);
  } finally { await runtime.close(); }
});
