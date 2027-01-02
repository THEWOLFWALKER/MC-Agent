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

export type GoalDraft = { id: string; createOnly?: boolean; revision?: number; conflict?: boolean };

// Bound on ID input (or the first edit of the default ID), never on refresh.
export function bindDraft(goals: readonly Goal[], id: string): GoalDraft {
  const rows = goals.filter(goal => goal.goal_id === id);
  if (!rows.length) return { id, createOnly: true };
  const { revision } = rows[0];
  if (rows.length !== 1 || !Number.isSafeInteger(revision) || revision < 0) return { id, createOnly: false, conflict: true };
  return { id, createOnly: false, revision };
}

type GoalReply = { requestId: string; status: number; body: Record<string, unknown> };

// Neither a list refresh nor a terminal response for a different command may
// move a draft's base. The service returns a flat goal row for both commands.
function advanceDraft(draft: GoalDraft, command: 'goal.set' | 'goal.revise', reply: GoalReply, base: number): GoalDraft {
  const { body, status, requestId } = reply;
  if (draft.conflict || !requestId || body?.requestId !== requestId || body.command !== command) return draft;
  if (body.state === 'conflict') return { ...draft, conflict: true };
  const goal = body.result as Partial<Goal> | undefined;
  const revision = base + 1;
  return status === 200 && body.state === 'terminal' && goal?.goal_id === draft.id
    && Number.isSafeInteger(revision) && goal.revision === revision ? { id: draft.id, createOnly: false, revision } : draft;
}

export function afterGoalWrite(draft: GoalDraft, command: 'goal.set' | 'goal.revise', reply: GoalReply): GoalDraft {
  if (draft.createOnly) return command === 'goal.set' ? advanceDraft(draft, command, reply, 0) : draft;
  return draft.revision === undefined ? draft : advanceDraft(draft, command, reply, draft.revision);
}

// Preserve the original create-only helper's return shape for existing callers.
export function afterCreate(draft: GoalDraft, reply: GoalReply): GoalDraft {
  if (!draft.createOnly) return draft;
  const next = afterGoalWrite(draft, 'goal.set', reply);
  return next.createOnly ? next : { id: next.id, createOnly: false };
}
