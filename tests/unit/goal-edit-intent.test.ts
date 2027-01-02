import { expect, it } from 'vitest';
import { afterGoalWrite, bindDraft } from '../../web/src/goal-save.js';

const row = { goal_id: 'a', revision: 1, status: 'active' };
const draft = bindDraft([row], 'a');
const receipt = { requestId: 'one', status: 200, body: {
  requestId: 'one', command: 'goal.revise', state: 'terminal', result: { ...row, revision: 2 },
} };

it('binds revision zero as an edit, rejects ambiguous bases and advances a matching create to revision one', () => {
  expect(bindDraft([{ ...row, revision: 0 }], 'a')).toEqual({ id: 'a', revision: 0, createOnly: false });
  expect(bindDraft([row, row], 'a').conflict).toBe(true);
  expect(bindDraft([{ ...row, revision: Number.NaN }], 'a').conflict).toBe(true);
  const created = afterGoalWrite(bindDraft([], 'a'), 'goal.set', {
    ...receipt, body: { ...receipt.body, command: 'goal.set', result: row },
  });
  expect(created).toEqual({ id: 'a', createOnly: false, revision: 1 });
});

it('only advances a matching command, request, exact ID and one-step terminal revision', () => {
  expect(afterGoalWrite(draft, 'goal.revise', receipt)).toEqual({ ...draft, revision: 2 });
  expect(afterGoalWrite(draft, 'goal.set', receipt)).toBe(draft);
  expect(afterGoalWrite(draft, 'goal.revise', { ...receipt, status: 400 })).toBe(draft);
  for (const change of [{ requestId: 'other' }, { state: 'rejected' }, { result: undefined }, { result: row },
    { result: { ...row, revision: 3 } }, { result: { ...row, revision: 2, goal_id: 'b' } }]) {
    expect(afterGoalWrite(draft, 'goal.revise', { ...receipt, body: { ...receipt.body, ...change } })).toBe(draft);
  }
  const conflict = afterGoalWrite(draft, 'goal.revise', { ...receipt, status: 409, body: { ...receipt.body, state: 'conflict' } });
  expect(conflict).toEqual({ ...draft, conflict: true });
  expect(afterGoalWrite(conflict, 'goal.revise', receipt)).toBe(conflict);
});
