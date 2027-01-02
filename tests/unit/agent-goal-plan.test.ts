import { expect, it } from 'vitest';
import { createRuntime } from '../../src/execution/factory.js';
import { classifyToolCall } from '../../src/providers/tools.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { ProviderSession } from '../../src/providers/session.js';
import { AgentGoalPlan } from '../../src/agent/agent-goal-plan.js';

const tool = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const plan = (id: string, expectedRevision: number, subgoal: string) => tool(id, 'set_subgoal', { expectedRevision, subgoal });
const answer = (calls: ReturnType<typeof tool>[] = []) => ({ choices: [{ message: calls.length ? { content: null, tool_calls: calls } : { content: 'OK' }, finish_reason: calls.length ? 'tool_calls' : 'stop' }] });
type Wire = { tools: { function: { name: string } }[]; messages: { role: string; content: string }[] };

it('allows the same provider id on consecutive user turns while resetting the plan revision', async () => {
  let n = 0;
  const runtime = createRuntime({ modelProvider: 'openai', transport: { async post() {
    return ++n % 2 ? answer([plan('constant-id', 0, `step-${n}`)]) : answer();
  } } });
  try {
    await runtime.start();
    for (const id of ['1', '3']) {
      const receipt = await runtime.control.command({ requestId: `ask-${id}`, command: 'message', payload: { text: `intent-${id}` } });
      expect(receipt).toMatchObject({ state: 'terminal', result: { plan: { revision: 1, subgoal: `step-${id}`, executed: false } } });
    }
  } finally { await runtime.close(); }
});

it.each(['old-only', 'new-pair', 'duplicate', 'goal', 'revision', 'error', 'orphan'])('validates only an unambiguous pair after the newest user input: %s', mode => {
  const call = { id: 'fixed', ...plan('fixed', 0, 'same').function };
  const active = new AgentGoalPlan('a', 1);
  const fresh = active.update(call);
  const user = { role: 'user' as const, content: 'intent' };
  const assistant = { role: 'assistant' as const, toolCalls: [call] };
  const result = (content: unknown) => ({ role: 'tool' as const, toolResult: { toolCallId: call.id, content, isError: mode === 'error' } });
  const old = mode === 'new-pair' ? new AgentGoalPlan('z', 1).update(call) : fresh;
  const newer = mode === 'goal' ? new AgentGoalPlan('z', 1).update(call)
    : mode === 'revision' ? new AgentGoalPlan('a', 2).update(call) : fresh;
  const history = [user, assistant, result(old), user];
  if (mode !== 'old-only') {
    if (mode !== 'orphan') history.push(assistant);
    history.push(result(newer));
    if (mode === 'duplicate') history.push(assistant, result(newer));
  }
  expect(active.revisionIn(history)).toBe(mode === 'new-pair' ? 1 : 'expired');
});

it('plans and adjusts in the canonical message loop, not as an execution or a new root', async () => {
  const requests: Wire[] = [];
  const runtime = createRuntime({ modelProvider: 'openai', transport: { async post(_url, body) {
    requests.push(structuredClone(body) as Wire);
    if (requests.length === 1) return answer([plan('first', 0, '确认木材数量')]);
    if (requests.length === 2) return answer([plan('second', 1, '确认安全路线'), plan('stale', 1, '重复规划')]);
    return answer();
  } } });
  try {
    await runtime.start();
    const result = await runtime.control.command({ requestId: 'plan', command: 'message', payload: { text: '规划补充木材' } });
    expect(result).toMatchObject({ state: 'terminal', result: { plan: { kind: 'agent-plan', revision: 2, subgoal: '确认安全路线', executed: false } } });
    expect(classifyToolCall({ name: 'set_subgoal', arguments: '{}' })).toBe('control-write');
    const names = requests[0]!.tools.map(t => t.function.name);
    expect(names).toContain('set_subgoal');
    expect(names).not.toContain('revise_goal');
    expect(names).not.toContain('send_chat');
    expect(requests[0]!.messages[0]!.content).not.toContain('send_chat');
    expect(JSON.parse(requests[1]!.messages.at(-1)!.content)).toMatchObject({ ok: true, result: { revision: 1, subgoal: '确认木材数量', executed: false } });
    expect(JSON.parse(requests[2]!.messages.at(-1)!.content)).toMatchObject({ ok: false, error: 'plan-revision-conflict' });
    expect(runtime.store.listEffects()).toEqual([]);
    expect(runtime.control.executions()).toEqual([]);
    const next = await runtime.control.command({ requestId: 'next', command: 'message', payload: { text: '你好' } });
    expect(next.result).not.toHaveProperty('plan');
    expect(requests.map(r => r.messages.find(m => m.role === 'system' && m.content.startsWith('Current turn plan'))?.content.split('.')[0]))
      .toEqual([0, 1, 2, 0].map(revision => `Current turn plan revision: ${revision}`));
    expect(requests.map(r => r.messages.filter(m => m.role === 'system').some(m => m.content.includes('确认木材数量')))).toEqual([false, false, false, false]);
  } finally { await runtime.close(); }
});

it('expires the plan when a later read using the same provider id pushes its pair out of budget', async () => {
  const requests: string[] = [];
  const active = new AgentGoalPlan();
  const session = new ProviderSession({ maxRequestBytes: 2100, providers: { local: { cancel() {}, async complete(messages) {
    requests.push(JSON.stringify(messages));
    const name = requests.length === 1 ? 'set_subgoal' : 'get_state';
    return requests.length > 2 ? { stopReason: 'stop' } : { stopReason: 'tool_calls', toolCalls: [{ id: 'reused', name,
      arguments: name === 'get_state' ? '{}' : JSON.stringify({ expectedRevision: 0, subgoal: 'retain-this-plan' }) }] };
  } } }, execute: async call => call.name === 'set_subgoal' ? active.update(call) : 'x'.repeat(550) });
  await session.run('user intent', { planRevision: history => active.revisionIn(history) });
  expect(requests[1]).toContain('retain-this-plan');
  expect(requests[2]).not.toContain('retain-this-plan');
  expect(requests[2]).toContain('plan expired');
  expect(active.latest).toBeUndefined();
  expect(active.update({ id: 'next', name: 'set_subgoal', arguments: '{"expectedRevision":1,"subgoal":"late"}' })).toMatchObject({ ok: false, error: 'plan-expired' });
});

it('refuses a late plan before dispatch or another provider request, even without a goal id', async () => {
  let current = true, calls = 0;
  const runtime = createRuntime({ modelProvider: 'openai', transport: { async post() {
    current = false;
    return ++calls === 1 ? answer([plan('late', 0, '已撤回')]) : answer();
  } } });
  try {
    await runtime.start();
    const run = await runtime.loop.run([{ role: 'user', content: '计划' }], undefined, undefined, { planCurrent: () => current });
    expect(run.response.stopReason).toBe('goal-revision-conflict');
    expect(run).not.toHaveProperty('plan');
    expect(calls).toBe(1);
    expect(runtime.providerSession!.turnCursor).toBe(0);
  } finally { await runtime.close(); }
});

it.each([true, false])('does not let a model edit its own or another user goal (bound=%s)', async bound => {
  const requests: Wire[] = [];
  const bridge = new FakeClientBridge(12, { context: { accountId: 'fixture', serverProfileId: 'fixture' } });
  const runtime = createRuntime({ bridge, modelProvider: 'openai', inputsEnabled: false, transport: { async post(_url, body) {
    requests.push(structuredClone(body) as Wire);
    return requests.length === 1 ? answer([
      ...['a', 'z'].map(goalId => tool(goalId, 'revise_goal', { goalId, expectedRevision: 1, change: 'replacement' })),
      tool('bad', 'set_subgoal', { expectedRevision: 0, subgoal: 'override', goalId: 'z' }),
      plan('good', 0, '检查木材'),
    ]) : answer();
  } } });
  try {
    await runtime.start();
    for (const goalId of ['z', 'a']) {
      const saved = await runtime.control.command({ requestId: goalId, command: 'goal.set', expectedRevision: 0,
        payload: { goalId, text: `user-${goalId}`, status: goalId === 'a' ? 'active' : 'paused', createOnly: true } });
      expect(saved.state).toBe('terminal');
    }
    const root = bound ? { goalId: 'a', goalRevision: 1 } : {};
    const result = await runtime.control.command({ requestId: 'plan', command: 'message', payload: { text: '只规划', ...root } });
    expect(result.state).toBe('terminal');
    expect(result.result).toHaveProperty('plan', { kind: 'agent-plan', revision: 1, subgoal: '检查木材', executed: false, ...root });
    const tools = requests[1]!.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
    expect(tools.map(t => t.error)).toEqual(['model-tool-forbidden', 'model-tool-forbidden', 'invalid-tool-arguments', undefined]);
    for (const id of ['a', 'z']) expect(runtime.store.getGoal(id)).toMatchObject({ revision: 1, spec: { text: `user-${id}` } });
    expect(runtime.store.listEffects()).toEqual([]);
  } finally { await runtime.close(); }
});
