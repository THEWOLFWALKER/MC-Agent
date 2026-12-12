import { describe, expect, it } from 'vitest';
import { RecallCoordinator } from '../../src/autonomous/recall.js';

describe('offline automatic knowledge recall', () => {
  it('deduplicates observation/goal/skill triggers and honors cancellation budget', async () => {
    const calls: Array<{ reason: string; query: string; budget: number }> = [];
    const coordinator = new RecallCoordinator(async request => { calls.push(request); return { status: 'no_matches', corpusId: 'c', version: '1', items: [], truncated: false, limits: { maxResults: 10, maxBytes: 4096 } }; });
    const controller = new AbortController();
    const first = await coordinator.recall({ reason: 'observation', query: 'iron', budget: 64, signal: controller.signal });
    const second = await coordinator.recall({ reason: 'goal', query: 'iron', budget: 64, signal: controller.signal });
    expect('context' in first && first.context.reason).toBe('no-items'); expect('skipped' in second && second.skipped).toBe('duplicate'); expect(calls).toHaveLength(1);
    controller.abort();
    const canceled = await coordinator.recall({ reason: 'skill', query: 'pickaxe', budget: 64, signal: controller.signal });
    expect('skipped' in canceled && canceled.skipped).toBe('canceled');
    const retry = await coordinator.recall({ reason: 'skill', query: 'pickaxe', budget: 64, signal: new AbortController().signal });
    expect('context' in retry).toBe(true);
  });
});
