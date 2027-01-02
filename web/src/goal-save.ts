import type { Goal } from './api.js';

// HTTP and SSE both use control.goals() with the default 100-row page and
// no truncation flag. Even a short page needs createOnly: an autonomous
// goal can start at revision zero between the read and the write.
const goalPageSize = 100;
export function goalSaveRevision(goals: readonly Goal[], current: Goal | undefined, id: string) {
  const matches = goals.filter(goal => goal.goal_id === id);
  if (!matches.length) return goals.length >= goalPageSize ? undefined : 0;
  if (matches.length !== 1 || !current || matches[0] !== current
    || (current.status !== 'active' && current.status !== 'paused')
    || !Number.isSafeInteger(current.revision) || current.revision < 0) return;
  return current.revision;
}

export type GoalDraft = { id: string; createOnly?: boolean; conflict?: boolean };

// Bound on ID input (or the first edit of the default ID), never on refresh.
export function bindDraft(goals: readonly Goal[], id: string): GoalDraft {
  return { id, createOnly: !goals.some(goal => goal.goal_id === id) };
}

export function afterCreate(draft: GoalDraft, reply: { requestId: string; status: number; body: Record<string, unknown> }): GoalDraft {
  const { body, status, requestId } = reply;
  if (!draft.createOnly || !requestId || body?.requestId !== requestId || body.command !== 'goal.set') return draft;
  if (body.state === 'conflict') return { ...draft, conflict: true };
  const goal = body.result as Partial<Goal> | undefined;
  return status === 200 && body.state === 'terminal' && goal?.goal_id === draft.id && goal.revision === 1
    ? { id: draft.id, createOnly: false } : draft;
}
