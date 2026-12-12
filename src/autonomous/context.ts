import { assembleKnowledgeContext, type KnowledgeContext } from '../harness/core/knowledge-context.js';
export type { KnowledgeContext } from '../harness/core/knowledge-context.js';
import type { KnowledgeSearchHit, KnowledgeSearchResult, KnowledgeSource } from '../harness/core/knowledge-source.js';

/** P5 adapter: automatic recall uses the existing authorized KnowledgeSource partition and
 * the canonical bounded context assembler. No second index, vector path, or destination exists. */
export type AutonomousKnowledgeContext = KnowledgeContext;
export type AutonomousRecallSearch = (query: string, options?: { limit?: number; cursor?: string; signal?: AbortSignal }) => Promise<KnowledgeSearchResult>;

export async function assembleAuthorizedKnowledgeContext(
  search: AutonomousRecallSearch,
  query: string,
  options: { maxBytes: number; maxTokens: number; minScore?: number; limit?: number; signal?: AbortSignal },
): Promise<AutonomousKnowledgeContext> {
  options.signal?.throwIfAborted();
  const result = await search(query, { limit: options.limit, signal: options.signal });
  options.signal?.throwIfAborted();
  return assembleKnowledgeContext({ items: result.items, maxBytes: options.maxBytes, maxTokens: options.maxTokens, minScore: options.minScore });
}

/** Bind the existing source; callers cannot provide workspace/version/namespace. */
export function authorizedSourceSearch(source: KnowledgeSource): AutonomousRecallSearch {
  return async (query, options = {}) => {
    options.signal?.throwIfAborted();
    const result = source.search({ query, limit: options.limit, cursor: options.cursor });
    options.signal?.throwIfAborted();
    return result;
  };
}

/** Kept as a named type for evidence consumers without copying source rows. */
export type AuthorizedKnowledgeHit = KnowledgeSearchHit;
