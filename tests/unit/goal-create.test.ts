import { expect, it, vi } from 'vitest';
import { createRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';

it('keeps explicit creation distinct from a revision-zero update', async () => {
  const bridge = new FakeClientBridge(12, { context: { accountId: 'creation-fixture' } });
  const runtime = createRuntime({ bridge, db: ':memory:' });
  runtime.scheduler.pause();
  try {
    const create = (goalId: string, expectedRevision?: number, createOnly = true) => runtime.control.command({
      requestId: `add-${goalId}-${expectedRevision}-${createOnly}`, command: 'goal.set',
      payload: { goalId, text: 'draft', createOnly }, expectedRevision,
    });
    expect(await create('new', 0)).toMatchObject({ state: 'terminal' });
    expect(runtime.store.getGoal('new')).toMatchObject({ revision: 1, spec: { text: 'draft' } });
    runtime.goalManager.propose({ goalId: 'existing', text: 'keep' });
    expect(await create('existing', 0)).toMatchObject({ state: 'conflict' });
    expect(runtime.store.getGoal('existing')).toMatchObject({ revision: 0, spec: { text: 'keep' } });
    const update = { command: 'goal.set' as const, payload: { goalId: 'existing', text: 'draft' }, expectedRevision: 0 };
    expect(await runtime.control.command({ ...update, requestId: 'add-existing-0-true' })).toMatchObject({ state: 'conflict', code: 'command-payload-conflict' });
    expect(await runtime.control.command({ ...update, requestId: 'legacy' })).toMatchObject({ state: 'terminal' });
    expect(runtime.store.getGoal('existing')).toMatchObject({ revision: 1, spec: { text: 'draft' } });
    runtime.store.saveGoal({ goalId: 'foreign', revision: 0, status: 'paused', text: 'other', context: { ...bridge.context, accountId: 'another' } });
    expect(await create('foreign', 0)).toMatchObject({ state: 'rejected' });
    expect(runtime.store.getGoal('foreign')).toMatchObject({ revision: 0, status: 'paused', spec: { text: 'other' } });
    for (const result of [await create('wrong', 1), await create('wrong'), await create('wrong', 0, false)]) {
      expect(result.state).not.toBe('terminal');
    }
    expect(runtime.store.getGoal('wrong')).toBeFalsy();
  } finally { await runtime.close(); }
});

it('does not overwrite or claim success if another row appears after both checks', async () => {
  const bridge = new FakeClientBridge(12, { context: { accountId: 'race-fixture' } });
  const runtime = createRuntime({ bridge, db: ':memory:' });
  runtime.scheduler.pause();
  try {
    const { store } = runtime;
    for (const revision of [0, 1]) {
      const goalId = `claimed-${revision}`;
      const spy = vi.spyOn(store, 'getGoal');
      spy.mockImplementationOnce(() => {
        spy.mockRestore();
        store.saveGoal({ goalId, revision, text: 'winner', status: 'paused', context: bridge.context });
        return undefined;
      });
      expect(() => store.saveGoal({ goalId, revision: 1, status: 'active', text: 'loser', context: bridge.context }, true)).toThrow(/goal-revision-conflict/);
      expect(store.getGoal(goalId)).toMatchObject({ revision, status: 'paused', spec: { text: 'winner' } });
    }
  } finally { await runtime.close(); }
});
