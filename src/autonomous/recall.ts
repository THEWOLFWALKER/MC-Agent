import type { KnowledgeContext } from './context.js';
import type { KnowledgeSearchResult } from '../harness/core/knowledge-source.js';
import { assembleKnowledgeContext } from '../harness/core/knowledge-context.js';
export type RecallReason = 'observation' | 'goal' | 'skill';
export type RecallRequest = { reason: RecallReason; query: string; budget: number; signal?: AbortSignal; authorize?: () => boolean };
export type RecallResult = { context: KnowledgeContext; reason: RecallReason; query: string; budget: number } | { skipped: 'duplicate' | 'canceled' | 'budget' };
export type RecallSearch = (request: RecallRequest) => Promise<KnowledgeSearchResult>;
export class RecallCoordinator {
  private readonly seen = new Set<string>();
  constructor(private readonly search: RecallSearch, private readonly limits: { maxTokens?: number } = {}) {}
  async recall(request: RecallRequest): Promise<RecallResult> {
    if (request.signal?.aborted) return { skipped: 'canceled' };
    if (request.authorize && !request.authorize()) return { skipped: 'canceled' };
    if (!request.query.trim() || request.budget < 1) return { skipped: 'budget' };
    const key = request.query.trim().toLowerCase();
    if (this.seen.has(key)) return { skipped: 'duplicate' };
    this.seen.add(key);
    try {
      const result = await this.search(request);
      request.signal?.throwIfAborted();
      if (request.authorize && !request.authorize()) return { skipped: 'canceled' };
      return { context: assembleKnowledgeContext({ items: result.items, maxBytes: request.budget, maxTokens: this.limits.maxTokens ?? Math.ceil(request.budget / 4) }), reason: request.reason, query: request.query, budget: request.budget };
    } catch (error) { this.seen.delete(key); throw error; }
  }
}
