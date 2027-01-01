import { describe, expect, it } from 'vitest';
import { fixtureScope, miningCall, miningResult, miningRun, rememberCall } from '../../web/src/fixtureMining.js';

const id = '11223344-5566-4789-8901-112233445566';
const context = { serverProfileId: 'loopback-player', accountId: 'test', worldGenerationId: 'world', dimension: 'overworld', connectionEpoch: 'A', bodyEpoch: '1' };
const status = { session: { clientState: 'ready' }, context };
const scope = fixtureScope(status)!;
const run = { execution_id: 'mine', proposal_id: id, skill_id: 'gather_blocks', status: 'suspended', outcome: 'partial', reason: 'inventory-delta-unconfirmed', context };
const effect = { effect_id: 'dig', execution_id: 'mine', status: 'partial', evidenceLevel: 'synthetic-contract', context,
  intent: { kind: 'dig', block: 'stone' }, evidence: { observedFree: true, inventoryEvidence: 'missing' } };

describe('offline mining links', () => {
  it('does not forget duplicate call IDs after the conversation rolls over', () => {
    const seen = new Map<string, boolean>();
    expect(rememberCall(seen, id)).toBe(true);
    for (let i = 0; i < 63; i++) expect(rememberCall(seen, String(i))).toBe(true);
    expect(rememberCall(seen, id)).toBe(false);
    expect(rememberCall(seen, id)).toBe(false);
    expect(rememberCall(seen, 'overflow')).toBe(false);
    expect(seen.size).toBe(64);
  });
  it('accepts just this request’s one fixed call, never a returned status as proof of pickup', () => {
    const call = { name: 'start_skill', id, arguments: JSON.stringify({ skill: 'gather_blocks', block: 'stone', count: 1, proposalId: id }) };
    const trace = [{ stopReason: 'tool_calls', toolCalls: [call] }, { stopReason: 'end_turn' }];
    const body = { requestId: 'first', command: 'message', state: 'terminal', result: { trace } };
    const response = { status: 200, requestId: 'first', body };
    expect(miningCall(response)).toBe(id);
    expect(miningCall({ ...response, requestId: 'second' })).toBeUndefined();
    expect(miningCall({ ...response, status: 400 })).toBeUndefined();
    expect(miningCall({ ...response, body: { ...body, state: 'unknown' } })).toBeUndefined();
    for (const calls of [[call, call], [{ ...call, id: 'other' }], [{ ...call, name: 'chat' }], [{ ...call, arguments: '{}' }]]) {
      expect(miningCall({ ...response, body: { ...body, result: { trace: [{ ...trace[0], toolCalls: calls }, trace[1]] } } })).toBeUndefined();
    }
  });
  it('requires exactly one visible execution with a matching body, proposal and skill', () => {
    const other = { ...run, proposal_id: 'other', execution_id: 'other' };
    expect(miningRun(id, [other, run], scope)).toBe(run);
    const wrongAlias = { ...run, proposalId: 'other' };
    expect(miningRun(id, [wrongAlias], scope)).toBeUndefined();
    expect(fixtureScope({ ...status, session: { clientState: 'disconnected' } })).toBeUndefined();
    for (const rows of [[other], [run, run], [run, { ...other, execution_id: 'mine' }], [run, { ...other, proposal_id: id }],
      [{ ...run, context: { ...context, bodyEpoch: '2' } }], [{ ...run, skill_id: 'send_chat' }], [{ ...run, status: 'running' }],
      [...Array(20).fill(other), run]]) expect(miningRun(id, rows, scope)).toBeUndefined();
  });
  it('does not infer a free cell from absent, ambiguous, stale or unrelated evidence', () => {
    expect(miningResult(run, [effect], true)).toContain('目标格已空，未确认拾取');
    expect(miningResult({ ...run, status: 'failed', reason: 'no-observed-block:stone' }, [effect], true)).toBeUndefined();
    for (const rows of [[], [effect, effect], [{ ...effect, execution_id: 'other' }], [{ ...effect, evidenceLevel: 'unknown' }],
      [{ ...effect, context: { ...context, connectionEpoch: 'B' } }], [{ ...effect, intent: { kind: 'chat' } }],
      [{ ...effect, evidence: { ...effect.evidence, observedFree: false } }]]) {
      expect(miningResult(run, rows, true)).toBe('模拟：未确认背包变化。');
    }
  });
});
