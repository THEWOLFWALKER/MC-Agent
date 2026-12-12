import { describe, expect, it } from 'vitest';
import { KnowledgeSource, type KnowledgePartitionPort } from '../../src/harness/core/knowledge-source.js';
import { authorizedSourceSearch, assembleAuthorizedKnowledgeContext } from '../../src/autonomous/context.js';

describe('offline knowledge provenance and lexical retrieval', () => {
  const partition: KnowledgePartitionPort = {
    binding: () => ({ corpusId: 'self', workspaceId: 'w', version: '1', namespace: 'rules', maxEntries: 2 }),
    entries: () => [
      { id: 'rule-1', title: 'Mining iron', text: 'Iron ore requires a stone pickaxe.', source: 'self-authored', version: '1', namespace: 'rules', workspaceId: 'w', evidence: 'verified', knowledgeClass: 'rule' },
    ],
    lookup: id => id === 'rule-1' ? { id: 'rule-1', title: 'Mining iron', text: 'Iron ore requires a stone pickaxe.', source: 'self-authored', version: '1', namespace: 'rules', workspaceId: 'w', evidence: 'verified', knowledgeClass: 'rule' } : undefined,
  };
  it('uses the authorized source and bounded canonical context', async () => {
    const source = new KnowledgeSource({ partition, maxResults: 2 });
    const context = await assembleAuthorizedKnowledgeContext(authorizedSourceSearch(source), 'iron', { maxBytes: 1000, maxTokens: 200 });
    expect(context.citations[0]?.evidence).toBe('verified');
    expect(context.text).toContain('stone pickaxe');
  });
  it('keeps source scope fixed and uses lexical retrieval by default', () => {
    const source = new KnowledgeSource({ partition });
    const result = source.search({ query: 'iron' });
    expect(result.items[0]?.source).toBe('self-authored');
    expect(source.semanticSummary().configured).toBe(false);
    expect(() => source.search({ query: 'iron', cursor: 'k1.invalid' })).toThrow('knowledge/invalid-cursor');
  });
});
