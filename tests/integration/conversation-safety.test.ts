import { expect, it, vi } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import type { ModelMessage, ModelResponse } from '../../src/providers/scripted/index.js';

it.each(['legacy', 'canonical'])('never lets an ordinary %s message authorize public chat by either spelling', async path => {
  const bridge = new FakeClientBridge();
  const send = vi.spyOn(bridge, 'dispatchChat');
  const calls = ['send_chat', 'start_skill'].map((name, i) => ({ id: `call-${i}`, name,
    arguments: JSON.stringify({ text: 'private question', ...(i && { skill: 'send_chat' }) }) }));
  const complete = vi.fn(async (): Promise<ModelResponse> => complete.mock.calls.length === 1
    ? { stopReason: 'tool_calls', toolCalls: calls } : { stopReason: 'end_turn', text: 'done' });
  const post = vi.fn(async () => ({ choices: [post.mock.calls.length === 1 ? { finish_reason: 'tool_calls', message: {
    content: null, tool_calls: calls.map(({ id, ...fn }) => ({ id, type: 'function', function: fn })),
  } } : { finish_reason: 'stop', message: { content: 'done' } }] }));
  const runtime = createRuntime({ bridge, ...(path === 'canonical' ? { modelProvider: 'openai' as const, transport: { post } }
    : { provider: { complete, cancel() {} } }) });
  try {
    await runtime.start();
    const request = { requestId: 'ask', command: 'message', payload: { text: 'How are you?' } };
    const result = await runtime.control.command(request);
    expect(result.state).toBe('terminal');
    expect(send).not.toHaveBeenCalled();
    expect(runtime.store.listEffects()).toHaveLength(0);
    expect(await runtime.control.command(request)).toEqual(result);
    expect(path === 'canonical' ? post : complete).toHaveBeenCalledTimes(2);
    const explicit = await runtime.control.command({ requestId: 'public', command: 'chat', payload: { text: 'public' } });
    expect(explicit.state).toBe('terminal');
    expect(send).toHaveBeenCalledOnce();
  } finally { await runtime.close(); }
});

it('rejects slash-prefixed messages before calling the model, including replay', async () => {
  const complete = vi.fn(async () => ({ stopReason: 'end_turn', text: 'not called' }));
  const runtime = createRuntime({ provider: { complete, cancel() {} } });
  try {
    await runtime.start();
    for (const [i, text] of ['/unrecognized', ' \n /say hello', '\u200b/command', '／chat', '∕say', '⁄chat',
      '\u034f/ghost', ' \u3164\u200b\u0001／ghost', '\u{E0100}⁄ghost', '\uFE0F∕ghost'].entries()) {
      const request = { requestId: `slash-${i}`, command: 'message', payload: { text } };
      const denied = await runtime.control.command(request);
      expect(denied).toMatchObject({ state: 'rejected', code: 'unknown-slash-command' });
      expect(await runtime.control.command(request)).toEqual(denied);
    }
    expect(complete).not.toHaveBeenCalled();
    expect(runtime.store.listEffects()).toHaveLength(0);
    expect(await runtime.control.command({ requestId: 'ordinary', command: 'message', payload: { text: '\u034f解释 /ghost 的含义' } }))
      .toMatchObject({ state: 'terminal' });
    expect(complete).toHaveBeenCalledOnce();
  } finally { await runtime.close(); }
});

it('rejects non-primary, paused, and incomplete goal bindings before any provider work', async () => {
  const complete = vi.fn(async () => ({ stopReason: 'end_turn', text: 'not called' }));
  const runtime = createRuntime({ bridge: new FakeClientBridge(12, { context: { accountId: 'goal-test' } }), provider: { complete, cancel() {} } });
  try {
    await runtime.start();
    for (const goalId of ['a', 'b', 'c']) {
      expect((await runtime.control.command({ requestId: goalId, command: 'goal.set',
        payload: { goalId, text: 'initial', status: goalId === 'c' ? 'paused' : 'active' } })).state).toBe('terminal');
    }
    for (const [i, binding] of [{ goalId: 'b' }, { goalId: 'c' }, { goalId: '' }, { goalRevision: 1 }].entries()) {
      expect(await runtime.control.command({ requestId: `bad-${i}`, command: 'message', payload: { text: 'act', ...binding } }))
        .toMatchObject({ state: 'conflict', code: 'goal-revision-conflict' });
    }
    expect(complete).not.toHaveBeenCalled();
  } finally { await runtime.close(); }
});

it.each(['goal.set', 'goal.revise'])('a successful %s supersedes the old goal without interrupting on a failed edit', async command => {
  let release!: (value: ModelResponse) => void;
  const reply = new Promise<ModelResponse>(resolve => { release = resolve; });
  const signals: AbortSignal[] = [];
  const runtime = createRuntime({ bridge: new FakeClientBridge(12, { context: { accountId: 'goal-test' } }), provider: {
    async complete(_messages: ModelMessage[], _tools: unknown[], signal?: AbortSignal) { signals.push(signal!); return reply; }, cancel() {},
  } });
  try {
    await runtime.start();
    const set = (goalId: string) => runtime.control.command({ requestId: `set-${goalId}`, command: 'goal.set', payload: { goalId, text: 'initial' } });
    expect((await set('a')).state).toBe('terminal');
    const pending = runtime.control.command({ requestId: 'ask', command: 'message', payload: { text: 'next?', goalId: 'a', goalRevision: 1 } });
    const running = runtime.scheduler.flush();
    await vi.waitFor(() => expect(signals.length).toBe(2));
    const edit = (revision: number) => runtime.control.command({ requestId: `update-${revision}`, command, expectedRevision: revision,
      payload: { goalId: 'a', ...(command === 'goal.revise' ? { change: 'new' } : { text: 'new' }) } });
    expect((await edit(0)).state).toBe('conflict');
    expect((await set('z')).state).toBe('terminal');
    expect(signals.every(signal => !signal.aborted)).toBe(true);
    expect((await edit(1)).state).toBe('terminal');
    const canceled = signals.map(signal => signal.aborted);
    release({ stopReason: 'end_turn', text: 'stale answer' });
    await running;
    const result = await pending;
    expect(canceled).toEqual([true, true]);
    expect(result.state).not.toBe('terminal');
    expect(runtime.store.getGoal('a').revision).toBe(2);
    await runtime.control.command({ requestId: 'pause', command: 'pause', payload: {} });
    expect((await edit(2)).state).toBe('terminal');
    expect(runtime.scheduler.pausedValue).toBe(true);
    expect(signals).toHaveLength(2);
  } finally { release({ stopReason: 'end_turn' }); await runtime.close(); }
});

it('rejects new goals that would lose instructions at the model boundary, including redaction expansion', async () => {
  const runtime = createRuntime({ bridge: new FakeClientBridge(12, { context: { accountId: 'size-test' } }) });
  try {
    await runtime.start();
    const goalId = 'a'.repeat(96), text = '护'.repeat(1024);
    const set = (id: string, value: string) => ({ command: 'goal.set', payload: { goalId: id, text: value } });
    expect((await runtime.control.command({ requestId: 'exact', ...set(goalId, text) })).state).toBe('terminal');
    for (const [i, input] of [set(goalId + 'b', text), set('other', text + '禁止操作'), set('x', 'a'.repeat(1017) + 'token=x'),
      { command: 'goal.revise', expectedRevision: 1, payload: { goalId, change: text + '禁止操作' } }].entries()) {
      const request = { requestId: `long-${i}`, ...input };
      const rejected = await runtime.control.command(request);
      expect(rejected).toMatchObject({ state: 'rejected', code: i === 0 ? 'goal-id-too-long' : 'goal-text-too-long' });
      expect(await runtime.control.command(request)).toEqual(rejected);
    }
    expect(runtime.store.listGoals()).toMatchObject([{ goal_id: goalId, revision: 1, spec: { text } }]);
  } finally { await runtime.close(); }
});

it.each(['long-id', 'long-text'])('allows only exact CAS retirement or a bounded repair of a historical %s', async kind => {
  const runtime = createRuntime({ bridge: new FakeClientBridge(12, { context: { accountId: 'history-test' } }) });
  try {
    await runtime.start();
    const goalId = kind === 'long-id' ? 'g'.repeat(97) : 'g', text = 'x'.repeat(1025);
    runtime.store.saveGoal({ goalId, text, revision: 1, status: 'active', context: runtime.bridge.context });
    const set = (requestId: string, status: string, expectedRevision?: number, value = text) => runtime.control.command({
      requestId, command: 'goal.set', expectedRevision, payload: { goalId, text: value, status },
    });
    expect((await set('no-cas', 'paused')).state).toBe('rejected');
    expect((await set('stale', 'paused', 0)).state).toBe('conflict');
    expect((await set('different', 'paused', 1, text + '!')).state).toBe('rejected');
    expect((await set('pause', 'paused', 1)).state).toBe('terminal');
    expect((await set('activate', 'active', 2)).state).toBe('rejected');
    const revise = await runtime.control.command({ requestId: 'repair', command: 'goal.revise', expectedRevision: 2,
      payload: { goalId, change: 'short and safe' } });
    expect(revise.state).toBe(kind === 'long-id' ? 'rejected' : 'terminal');
    expect(runtime.store.getGoal(goalId)).toMatchObject({ status: 'paused', revision: kind === 'long-id' ? 2 : 3 });
  } finally { await runtime.close(); }
});
