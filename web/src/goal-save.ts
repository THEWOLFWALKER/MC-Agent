import type { Goal } from './api.js';

// HTTP and SSE both use control.goals() with the default 100-row page and
// no truncation flag. Even a short page is not an atomic absence check:
// a concurrent autonomous goal can start at revision zero.
const goalPageSize = 100;
export function goalSaveRevision(goals: readonly Goal[], current: Goal | undefined, id: string) {
  const matches = goals.filter(goal => goal.goal_id === id);
  if (!matches.length) return goals.length >= goalPageSize ? undefined : 0;
  if (matches.length !== 1 || !current || matches[0] !== current
    || (current.status !== 'active' && current.status !== 'paused')
    || !Number.isSafeInteger(current.revision) || current.revision < 0) return;
  return current.revision;
}
