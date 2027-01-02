import { expect, it } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { goalSaveRevision } from '../../web/src/goal-save.js';

it('only accepts a single exact match to the current active or paused row', () => {
  for (const status of ['active', 'paused']) {
    const current = { goal_id: 'current', status, revision: 4 };
    const other = { goal_id: 'other', status, revision: 1 };
    expect(goalSaveRevision([current, other], current, 'current')).toBe(4);
    expect(goalSaveRevision([current, other], current, 'other')).toBeUndefined();
    expect(goalSaveRevision([current, current], current, 'current')).toBeUndefined();
    expect(goalSaveRevision([current], current, 'new')).toBe(0);
    for (const revision of [NaN, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const bad = { ...current, revision };
      expect(goalSaveRevision([bad], bad, 'current')).toBeUndefined();
    }
  }
  for (const status of ['completed', 'canceled', 'unknown']) {
    const historical = { goal_id: 'old', status, revision: 0 };
    expect(goalSaveRevision([historical], undefined, 'old')).toBeUndefined();
    expect(goalSaveRevision([historical], historical, 'old')).toBeUndefined();
  }
});

it('refuses unlisted IDs on a full page without blocking the current goal or ordinary creates', () => {
  const current = { goal_id: 'current', status: 'active', revision: 3 };
  const rows = [current, ...Array.from({ length: 100 }, (_, i) => ({ goal_id: `old-${i}`, status: 'completed', revision: 1 }))];
  expect(goalSaveRevision(rows.slice(0, 99), current, 'new')).toBe(0);
  for (const page of [rows.slice(0, 100), rows]) {
    expect(goalSaveRevision(page, current, 'new')).toBeUndefined();
    expect(goalSaveRevision(page, current, current.goal_id)).toBe(3);
  }
});

it('does not offer a write beyond the first page: zero is not proof of absence', async () => {
  const bridge = new FakeClientBridge(12, { context: { accountId: 'goal-save-fixture' } });
  const runtime = createRuntime({ bridge, db: ':memory:' });
  try {
    runtime.scheduler.pause();
    for (let i = 0; i < 100; i++) runtime.store.saveGoal({
      goalId: `a-${i}`, revision: 1, status: 'completed', text: 'history', context: bridge.context,
    });
    runtime.store.saveGoal({ goalId: 'hidden', revision: 1, status: 'canceled', text: 'keep', context: bridge.context });
    runtime.goalManager.propose({ goalId: 'zero', text: 'autonomous' });
    const page = runtime.control.goals();
    expect(page).toHaveLength(100);
    expect(page.every(row => row.goal_id.startsWith('a-'))).toBe(true);
    expect(goalSaveRevision(page, undefined, 'zero')).toBeUndefined();
    expect(goalSaveRevision(page, undefined, 'hidden')).toBeUndefined();
    // Counterexample to relying on CAS alone: bypass the browser with a raw 0.
    const save = (goalId: string) => runtime.control.command({
      requestId: `save-${goalId}`, command: 'goal.set', payload: { goalId, text: 'draft' },
      expectedRevision: 0,
    });
    expect(await save('hidden')).toMatchObject({ state: 'conflict' });
    expect(runtime.store.getGoal('hidden')).toMatchObject({ status: 'canceled', revision: 1, spec: { text: 'keep' } });
    expect(runtime.store.getGoal('zero')?.revision).toBe(0);
    expect(await save('zero')).toMatchObject({ state: 'terminal' });
    expect(runtime.store.getGoal('zero')).toMatchObject({ revision: 1, spec: { text: 'draft' } });
  } finally { await runtime.close(); }
});
