import { describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import type { ModelResponse } from '../../src/providers/scripted/index.js';
import { SQLiteStore } from '../../src/persistence/store.js';
import { EventHub } from '../../src/diagnostics/events.js';
import { GoalManager, TaskScheduler } from '../../src/autonomous/tasks.js';
import { MemoryService } from '../../src/autonomous/memory.js';
import { AuthCoordinator, SessionSupervisor } from '../../src/autonomous/session.js';
import { BoundedHistory } from '../../src/autonomous/bounds.js';

describe('A01-A05 autonomous modules', () => {
  it('validates goals and coalesces bounded wakeups', async () => {
    const store = new SQLiteStore(':memory:'); const events = new EventHub(32, store);
    const manager = new GoalManager(store, events); const goal = manager.propose({ text: 'explore', nodes: [{ id: 'a', skill: 'explore_area', args: {} }] });
    expect(store.getGoal(goal.goalId)?.revision).toBe(0);
    const wake = vi.fn(); const scheduler = new TaskScheduler(events, wake, 1); scheduler.wake('goal'); scheduler.wake('observation'); await new Promise(resolve => setTimeout(resolve, 5));
    expect(wake).toHaveBeenCalledOnce(); expect(wake.mock.calls[0][0]).toContain('goal'); scheduler.close(); store.close();
  });
  it('cannot dispatch an old scheduled model response after human control changes its generation', async () => {
    const bridge = new FakeClientBridge(12, { context: { accountId: 'generation-fixture' } });
    const send = vi.spyOn(bridge, 'dispatchChat');
    const place = vi.spyOn(bridge, 'place');
    let invoked!: () => void;
    const started = new Promise<void>(resolve => { invoked = resolve; });
    let finish!: (value: ModelResponse) => void;
    const runtime = createRuntime({ bridge, provider: {
      complete: async () => {
        invoked();
        return new Promise<ModelResponse>(resolve => { finish = resolve; });
      },
      cancel: () => undefined,
    } });
    try {
      const goal = await runtime.control.command({ requestId: 'scheduled-goal', command: 'goal.set', payload: { goalId: 'scheduled-goal', text: 'place one stone' } });
      expect(goal.state).toBe('terminal');
      runtime.scheduler.wake('fixture-wake');
      await started;
      runtime.scheduler.humanControl('operator-steering');
      finish({ stopReason: 'tool_calls', toolCalls: [{ id: 'old', name: 'start_skill', arguments: '{"skill":"place_one","x":1,"y":0}' }] });
      await runtime.loop.whenIdle();
      expect(send).not.toHaveBeenCalled();
      expect(place).not.toHaveBeenCalled();
      expect(runtime.store.listEffects()).toHaveLength(0);
    } finally { await runtime.close(); }
  });

  it('keeps memory domains and pagination separate', () => {
    const store = new SQLiteStore(':memory:'); store.savePlace({ placeId: 'p', context: 'simulated', status: 'known', payload: { x: 1 } }); store.saveEpisode({ episodeId: 'e', context: 'simulated', eventRefs: ['x'], summary: { outcome: 'failed' } });
    const memory = new MemoryService(store); expect(memory.querySpatial().items).toHaveLength(1); expect(memory.queryEpisodic().items).toHaveLength(1); expect(memory.queryKnowledge().items).toHaveLength(0); store.close();
  });
  it('does not expose secrets and bounds history', async () => {
    const auth = new AuthCoordinator([{ id: 'login', promptPattern: /password/i, response: 'secretRef', allowed: true }]);
    expect(auth.authorize('Password?')).toMatchObject({ status: 'waiting-configuration' }); expect(auth.authorize('Password?', { ref: 'secret://mc', configured: true })).toMatchObject({ status: 'ready', secretRef: 'secret://mc' });
    const history = new BoundedHistory(2, 10000); history.push({ role: 'user', content: 'a' }); history.push({ role: 'assistant', content: 'b' }); history.push({ role: 'user', content: 'c' }); expect(history.size).toBe(2);
    const events = new EventHub(); const adapter = { connect: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined), observe: vi.fn(async () => ({ context: { serverProfileId: 'fixture', connectionEpoch: '1', bodyEpoch: '1', dimension: 'overworld' } })) }; const supervisor = new SessionSupervisor(events, adapter); await supervisor.start(); expect(supervisor.state).toBe('ready');
  });
  it('invalidates a superseded auth prompt and bounds valid credential attempts', () => {
    const auth = new AuthCoordinator([{ id: 'login', promptPattern: /^password$/gi, response: 'secretRef', allowed: true }], { maxAttempts: 3 });
    const secretRef = { ref: 'fixture-reference', configured: true };
    expect(auth.observe('password', secretRef).status).toBe('ready');
    expect(auth.observe('unclassified prompt', secretRef).status).toBe('waiting-configuration');
    expect(auth.nextCommand()).toBeUndefined();
    expect(auth.observe('password', secretRef).status).toBe('ready');
    expect(auth.nextCommand()?.templateId).toBe('login');
    expect(auth.observe('password', secretRef)).toMatchObject({ status: 'blocked', reason: 'attempt-budget-exhausted' });
    expect(auth.nextCommand()).toBeUndefined();
  });

  it('expires login requests while waiting on a slow session', () => {
    let now = 50;
    const auth = new AuthCoordinator([{ id: 'login', promptPattern: /^login$/, response: 'secretRef', allowed: true }],
      { now: () => now, maxPromptAgeMs: 20 });
    const secret = { ref: 'fixture-secret-ref', configured: true };
    expect(auth.observe('login', secret).status).toBe('ready');
    now += 21;
    expect(auth.nextCommand()).toBeUndefined();
    expect(auth.observe('login', secret).status).toBe('ready');
    expect(auth.nextCommand()?.templateId).toBe('login');
  });

  it('does not overlap reconnect or accept an observation from a timed-out session', async () => {
    const context = (epoch: string) => ({ serverProfileId: 'fixture', connectionEpoch: epoch, bodyEpoch: epoch, dimension: 'overworld' });
    let release!: (value: { context: ReturnType<typeof context> }) => void;
    const first = new Promise<{ context: ReturnType<typeof context> }>(resolve => { release = resolve; });
    const adapter = {
      connect: vi.fn(async () => undefined),
      observe: vi.fn(async () => ({ context: context('fresh') })).mockReturnValueOnce(first),
      disconnect: vi.fn(async () => undefined),
    };
    const accepted = vi.fn(() => true);
    const supervisor = new SessionSupervisor(new EventHub(), adapter, 3, accepted, { openMs: 20, shutdownMs: 20 });
    await expect(supervisor.start()).rejects.toThrow('session-observation-deadline');
    expect(supervisor.state).toBe('disconnected');
    await expect(supervisor.recover()).rejects.toThrow('session-connect-deadline');
    expect(adapter.connect).toHaveBeenCalledOnce();
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    release({ context: context('old') });
    await expect(supervisor.recover()).resolves.toBe(true);
    expect(accepted.mock.calls).toHaveLength(1);
    expect(accepted).toHaveBeenCalledWith(context('fresh'), expect.any(AbortSignal));
    await supervisor.stop();
  });

  it('reports shutdown uncertainty when a noncooperative connect has not exited', async () => {
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    const adapter = {
      connect: () => { started(); return new Promise<void>(() => undefined); },
      observe: vi.fn(), disconnect: vi.fn(async () => undefined),
    };
    const supervisor = new SessionSupervisor(new EventHub(), adapter, 3, undefined, { openMs: 100, shutdownMs: 20 });
    const run = supervisor.start().catch(error => error);
    await startedPromise;
    await expect(supervisor.stop()).rejects.toThrow('session-shutdown-deadline');
    expect(await run).toMatchObject({ name: 'AbortError' });
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(adapter.observe).not.toHaveBeenCalled();
  });

  it.each([false, true])('reports the actual pause state after a failed resume (paused=%s)', async paused => {
    const bridge = new FakeClientBridge();
    const connect = vi.fn(async () => undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('fixture-offline'));
    const runtime = createRuntime({ bridge, autoReconnect: false, clientLifecycle: {
      connect, async disconnect() {}, async observe() { return { context: bridge.context }; },
    } });
    try {
      await runtime.start();
      if (paused) await runtime.control.command({ requestId: 'pause-first', command: 'pause', payload: {} });
      runtime.sessionSupervisor.invalidate();
      expect(runtime.control.status().paused).toBe(paused);
      const receipt = await runtime.control.command({ requestId: 'failed-resume', command: 'resume', payload: {} });
      expect(connect).toHaveBeenCalledTimes(2);
      expect(runtime.control.status()).toMatchObject({ paused, session: { clientState: 'disconnected' } });
      expect(runtime.scheduler.pausedValue).toBe(paused);
      expect(runtime.observationAvailable()).toBe(false);
      expect(receipt).toMatchObject({ state: 'rejected', code: 'fixture-offline', result: { paused } });
    } finally { await runtime.close(); }
  });

  it.each(['running', 'paused', 'past deadline'])('a newer pause wins while resume reconnects: %s', async mode => {
    const bridge = new FakeClientBridge(12, { context: { accountId: 'pause-fixture' } });
    const send = vi.spyOn(bridge, 'dispatchChat');
    const place = vi.spyOn(bridge, 'place');
    const complete = vi.fn(async (): Promise<ModelResponse> => ({ stopReason: 'end_turn' }));
    complete.mockResolvedValueOnce({ stopReason: 'tool_calls', toolCalls: [{ id: 'synthetic', name: 'start_skill', arguments: '{"skill":"place_one","x":1,"y":0}' }] });
    let begin!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { begin = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const connect = vi.fn(async () => {}).mockImplementationOnce(async () => {}).mockImplementationOnce(async () => { begin(); await blocked; bridge.context.connectionEpoch = 'reconnected'; });
    const runtime = createRuntime({ bridge, provider: { complete, cancel: () => {} }, autoReconnect: false, clientLifecycle: {
      connect, async disconnect() {}, async observe() { return { context: bridge.context }; },
    } });
    const command = (requestId: string, command: string) => runtime.control.command({ requestId, command, payload: {} });
    try {
      await runtime.start();
      if (mode === 'paused') await command('first', 'pause');
      runtime.sessionSupervisor.invalidate();
      const resume = command('old', 'resume');
      await started;
      const goal = await runtime.control.command({ requestId: 'fixture-goal', command: 'goal.set', payload: { goalId: 'fixture', text: 'place one stone' } });
      expect(goal.state).toBe('terminal');
      const pause = command('new', 'pause');
      expect(runtime.control.pausedValue).toBe(true);
      if (mode === 'past deadline') expect((await pause).state).toBe('unknown');
      release();
      const [earlier, later] = await Promise.all([resume, pause]);
      expect(later).toMatchObject({ state: mode === 'past deadline' ? 'unknown' : 'terminal', result: { paused: true } });
      await runtime.scheduler.flush();
      await runtime.loop.whenIdle();
      expect(send).not.toHaveBeenCalled();
      expect(place).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
      expect(runtime.store.listEffects()).toHaveLength(0);
      expect(runtime.control.status().paused).toBe(true);
      expect(runtime.scheduler.pausedValue).toBe(true);
      expect(earlier).toMatchObject({ state: 'rejected', code: 'pause-superseded-resume' });
      expect(runtime.sessionSupervisor.state).toBe('ready');
      expect(await command('old', 'resume')).toEqual(earlier);
      expect(runtime.scheduler.pausedValue).toBe(true);
      expect(runtime.control.pausedValue).toBe(true);
      expect((await command('fresh', 'resume')).state).toBe('terminal');
      expect(runtime.control.status().paused).toBe(false);
      await runtime.scheduler.flush();
      await runtime.loop.whenIdle();
      expect(place).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      expect(bridge.cell(1, 0)).toBe('blocked');
      expect(runtime.store.listEffects().map(effect => effect.status)).toEqual(['confirmed']);
    } finally { release(); await runtime.close(); }
  });

  it('rejects new resumes until both overlapping pauses finish draining', async () => {
    const runtime = createRuntime({ bridge: new FakeClientBridge() });
    const gate = () => {
      let enter!: () => void, release!: () => void;
      const started = new Promise<void>(resolve => { enter = resolve; });
      const blocked = new Promise<void>(resolve => { release = resolve; });
      return { started, release, settle: () => { enter(); return blocked; } };
    };
    const a = gate(), b = gate();
    const command = (requestId: string, command: string) => runtime.control.command({ requestId, command, payload: {} });
    try {
      await runtime.start();
      vi.spyOn(runtime, 'whenActionsSettle').mockImplementationOnce(a.settle).mockImplementationOnce(b.settle);
      const reopen = vi.spyOn(runtime.scheduler, 'resume');
      const first = command('p1', 'pause');
      await a.started;
      const denied = { state: 'rejected', code: 'pause-in-progress' };
      expect(await command('r1', 'resume')).toMatchObject(denied);
      const second = command('p2', 'pause');
      await b.started;
      a.release();
      expect((await first).state).toBe('terminal');
      expect(await command('r2', 'resume')).toMatchObject(denied);
      expect(reopen).not.toHaveBeenCalled();
      b.release();
      expect((await second).state).toBe('terminal');
      expect(runtime.control.pausedValue && runtime.scheduler.pausedValue).toBe(true);
      expect(await command('r2', 'resume')).toMatchObject(denied);
      expect((await command('r3', 'resume')).state).toBe('terminal');
      expect(reopen).toHaveBeenCalledTimes(1);
    } finally { a.release(); b.release(); await runtime.close(); }
  });

  it.each(['stop', 'quit'])('keeps %s terminal across a late successful connection', async terminal => {
    const bridge = new FakeClientBridge(12, { context: { accountId: 'stop-fixture' } });
    let begin!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { begin = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const connect = vi.fn(async () => {}).mockImplementationOnce(async () => {}).mockImplementationOnce(async () => {
      begin(); await blocked; bridge.context.connectionEpoch = 'new-connection';
    });
    const runtime = createRuntime({ bridge, autoReconnect: false, clientLifecycle: {
      connect, async disconnect() {}, async observe() { return { context: bridge.context }; },
    } });
    try {
      await runtime.start();
      const reopen = vi.spyOn(runtime.scheduler, 'resume');
      runtime.sessionSupervisor.invalidate();
      const old = runtime.control.command({ requestId: 'old', command: 'resume', payload: {} });
      await started;
      const stopping = runtime.control.command({ requestId: 'later', command: terminal, payload: {} });
      expect(runtime.control.stoppingValue).toBe(true);
      release();
      expect((await old).state).toBe('rejected');
      await stopping;
      expect(reopen).not.toHaveBeenCalled();
      expect(runtime.scheduler.stoppedValue).toBe(true);
      expect(runtime.control.pausedValue).toBe(true);
    } finally { release(); await runtime.close(); }
  });

  it('keeps the runtime available for diagnosis and retries a failed first connection', async () => {
    const bridge = new FakeClientBridge();
    const connect = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('fixture-upstream-unavailable'));
    const runtime = createRuntime({ bridge, autoReconnect: true, clientLifecycle: {
      connect, async disconnect() {}, async observe() { return { context: bridge.context }; },
    } });
    let unsubscribe: (() => void) | undefined;
    try {
      const recovered = new Promise<void>(resolve => {
        unsubscribe = runtime.session.events.subscribe(event => { if (event.kind === 'runtime.recovered') resolve(); });
      });
      await runtime.start();
      expect(runtime.sessionSupervisor.state).toBe('disconnected');
      expect(runtime.observationAvailable()).toBe(false);
      await recovered;
      expect(connect).toHaveBeenCalledTimes(2);
      expect(runtime.observationAvailable()).toBe(true);
    } finally { unsubscribe?.(); await runtime.close(); }
  });
});
