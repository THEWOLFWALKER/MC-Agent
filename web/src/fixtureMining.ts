import type { Effect, Execution, Status } from './api.js';

export function fixtureScope(status?: Status) {
  return status?.session?.clientState === 'ready' ? identity(status.context) : undefined;
}

function identity(c: Status['context']) {
  if (c?.serverProfileId !== 'loopback-player') return;
  const fields = [c.accountId, c.worldGenerationId, c.dimension, c.connectionEpoch, c.bodyEpoch];
  if (fields.every(f => typeof f === 'string' && f.length > 0)) return JSON.stringify(fields);
}

export function miningCall({ requestId, status, body }: { requestId: string; status: number; body: Record<string, unknown> }) {
  if (status !== 200 || body?.requestId !== requestId || body.command !== 'message' || body.state !== 'terminal') return;
  const trace = (body.result as { trace?: unknown } | undefined)?.trace;
  if (!Array.isArray(trace) || trace.length !== 2 || trace[0]?.stopReason !== 'tool_calls'
    || trace[1]?.stopReason !== 'end_turn' || trace[1]?.toolCalls !== undefined) return;
  const calls = trace[0]?.toolCalls;
  if (!Array.isArray(calls) || calls.length !== 1 || calls[0]?.name !== 'start_skill') return;
  const id: unknown = calls[0].id;
  if (typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
    && calls[0].arguments === JSON.stringify({ skill: 'gather_blocks', block: 'stone', count: 1, proposalId: id })) return id;
}

// The visible conversation is cropped. Never let a duplicate become clickable
// again just because the first message fell out of the window. Bound tab memory.
export function rememberCall(seen: Map<string, boolean>, id: string) {
  if (seen.has(id)) seen.set(id, false);
  else if (seen.size < 64) seen.set(id, true);
  return seen.get(id) === true;
}

function consistent(row: Execution | Effect) {
  return (!('executionId' in row) || row.executionId === row.execution_id)
    && (!('proposalId' in row) || ('proposal_id' in row && row.proposalId === row.proposal_id))
    && (!('skillId' in row) || ('skill_id' in row && row.skillId === row.skill_id));
}

export function miningRun(id: string, executions: Execution[], scope: string) {
  const matches = executions.filter(e => e.proposal_id === id);
  const e = matches[0];
  if (matches.length === 1 && e?.skill_id === 'gather_blocks' && consistent(e) && identity(e.context) === scope && e.execution_id && executions.indexOf(e) < 20
    && executions.filter(row => row.execution_id === e.execution_id).length === 1
    && (e.status === 'failed' || e.status === 'suspended')) return e;
}

export function miningResult(run: Execution, effects: Effect[], zh: boolean) {
  if (run.skill_id !== 'gather_blocks' || !consistent(run) || !identity(run.context)) return;
  const rows = effects.filter(e => e.execution_id === run.execution_id);
  if (run.status === 'failed' && run.reason === 'no-observed-block:stone' && !rows.length) return zh
    ? '该次模拟记录：未观察到可采集的石头。' : 'Simulation record: no stone was observed to gather.';
  if (run.status !== 'suspended' || run.outcome !== 'partial' || run.reason !== 'inventory-delta-unconfirmed') return;
  const effect = rows[0];
  const intent = effect?.intent as { kind?: unknown; block?: unknown } | undefined;
  if (rows.length === 1 && effect?.status === 'partial' && consistent(effect) && effect.evidenceLevel === 'synthetic-contract'
    && identity(run.context) && identity(effect.context) === identity(run.context) && intent?.kind === 'dig' && intent.block === 'stone'
    && effect.evidence?.observedFree === true && effect.evidence.inventoryEvidence === 'missing') return zh
    ? '该次模拟记录：目标格已空，未确认拾取。缺少完整背包对照。' : 'Simulation record: the cell was clear. Pickup unverified without a complete inventory comparison.';
  return zh ? '模拟：未确认背包变化。' : 'Simulation: inventory change unverified.';
}
