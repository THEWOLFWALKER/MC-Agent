import { expect, it } from 'vitest';
import { afterCreate, bindDraft } from '../../web/src/goal-save.js';

const draft = bindDraft([], 'new');
const result = { goal_id: 'new', revision: 1 };
const body = { command: 'goal.set', requestId: 'first', state: 'terminal', result };
const receipt = { requestId: 'first', status: 200, body };

it('distinguishes an existing revision zero from a previously unlisted ID', () => {
  const zero = { goal_id: 'new', status: 'active', revision: 0 };
  expect(bindDraft([zero], 'new').createOnly).toBe(false);
  expect(draft.createOnly).toBe(true);
  expect(afterCreate(draft, receipt)).toEqual({ id: 'new', createOnly: false });
});

it('unlocks only for the matching terminal creation and keeps conflicts explicit', () => {
  for (const change of [{ state: 'unknown' }, { requestId: 'other' }, { command: 'goal.revise' },
    { result: undefined }, { result: { ...result, goal_id: 'other' } }, { result: { ...result, revision: 2 } }]) {
    expect(afterCreate(draft, { ...receipt, body: { ...body, ...change } })).toBe(draft);
  }
  expect(afterCreate(draft, { ...receipt, status: 400 })).toBe(draft);
  expect(afterCreate(draft, { ...receipt, status: 409, body: { ...body, state: 'conflict' } }))
    .toEqual({ id: 'new', createOnly: true, conflict: true });
});
