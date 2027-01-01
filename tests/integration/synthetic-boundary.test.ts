import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../src/cli/main.js';
import * as candidate from '../../src/adapters/minecraft/candidate.js';
import * as factory from '../../src/execution/factory.js';
import { runSyntheticQA, validateReadonlyModelOptions } from '../../src/providers/model-readonly.js';

const scenarios = [
  { scenario: 'inventory', question: '我的背包里共有多少个橡木原木？只回答十进制整数。', tool: 'get_inventory', answer: '7' },
  { scenario: 'world', question: '坐标 (1,0,0) 的方块是什么？只回答不带命名空间的英文方块 ID。', tool: 'query_local_world', answer: 'stone' },
] as const;
const key = 'synthetic-fixture-only';
const model = 'deepseek-v4.1-flash-1214';
const call = (id: string, name = 'get_inventory') => ({ id, type: 'function', function: { name, arguments: '{}' } });
const read = (...calls: ReturnType<typeof call>[]) => ({ model, choices: [{ finish_reason: 'tool_calls',
  message: { role: 'assistant', content: null, tool_calls: calls } }] });
const answer = (content: string) => ({ model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
type Wire = {
  messages: { role: string; content: string; tool_call_id?: string }[];
  tools: { function: { name: string } }[];
};

describe.skipIf(process.platform !== 'linux')('synthetic QA offline wire boundary', () => {
  let dir: string, apiKeyFile: string;
  const fetchSpy = vi.fn<typeof fetch>();
  const exit = process.exitCode;
  beforeEach(() => {
    process.exitCode = 0;
    vi.stubGlobal('fetch', fetchSpy.mockReset().mockRejectedValue(new Error('unexpected POST')));
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NODE_USE_ENV_PROXY']) {
      vi.stubEnv(name, undefined);
    }
    dir = mkdtempSync(join(tmpdir(), 'fec-synthetic-'));
    apiKeyFile = join(dir, 'fixture');
    writeFileSync(apiKeyFile, key, { mode: 0o600 });
  });
  afterEach(() => {
    process.exitCode = exit;
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('changes only the question on first POST and pairs each selected read with independently checked facts', async () => {
    const runtime = vi.spyOn(factory, 'createRuntime').mockImplementation(() => { throw new Error('unexpected runtime'); });
    const minecraft = vi.spyOn(factory, 'createMinecraftRuntime').mockRejectedValue(new Error('unexpected runtime'));
    const connect = vi.spyOn(candidate, 'connectMinecraft').mockRejectedValue(new Error('unexpected game'));
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const openings: unknown[] = [];
    for (const test of scenarios) {
      const selected = call(`private-id-${test.scenario}`, test.tool);
      fetchSpy.mockClear().mockResolvedValueOnce(Response.json(read(selected))).mockResolvedValueOnce(Response.json(answer(test.answer)));
      await main(['node', 'fec', 'model-readonly', 'synthetic', '--scenario', test.scenario, '--allow-model-network', '--api-key-file', apiKeyFile]);
      expect(process.exitCode).toBe(0);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const requests = fetchSpy.mock.calls.map(([url, init]) => {
        expect(url).toBe('https://laneai.dev/v1/chat/completions');
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`);
        const text = String(init?.body);
        expect(text).not.toContain(key);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(32768);
        const body: Wire = JSON.parse(text);
        expect(body).toMatchObject({ model, max_tokens: 2048 });
        expect(body.tools.map(t => t.function.name).sort()).toEqual(['get_inventory', 'query_local_world']);
        return body;
      });
      const first = requests[0]!;
      expect(first).not.toHaveProperty('tool_choice');
      expect(first.messages.filter(m => m.role !== 'system')).toEqual([{ role: 'user', content: test.question }]);
      expect(JSON.stringify(first.messages)).not.toMatch(/get_inventory|query_local_world/);
      expect(JSON.stringify(first)).not.toMatch(/oak_log|stone|dirt|\b7\b|overworld/);
      openings.push({ ...first, messages: first.messages.filter(m => m.role !== 'user') });
      const pairs = requests[1]!.messages.filter(m => m.role === 'assistant' || m.role === 'tool');
      expect(pairs).toMatchObject([{ role: 'assistant', tool_calls: [selected] }, { role: 'tool', tool_call_id: selected.id }]);
      const projection = JSON.parse(pairs[1]!.content);
      expect(projection.ok).toBe(true);
      if (test.scenario === 'inventory') {
        expect(projection.result.status).toBe('complete');
        expect(projection.result.items).toHaveLength(2);
        expect(projection.result.items).toEqual(expect.arrayContaining([
          { item: 'oak_log', count: 7 }, { item: 'dirt', count: 2 },
        ]));
      } else {
        expect(projection.result.cells).toContainEqual(expect.objectContaining({ x: 1, y: 0, z: 0, block: 'stone' }));
      }
      expect(output.mock.calls.map(([line]) => JSON.parse(line))).toEqual([{
        scenario: test.scenario, selectedTool: test.tool, factMatched: true, evidenceKind: 'unverified-transport', requests: 2,
      }]);
      output.mockClear();
    }
    expect(openings[0]).toEqual(openings[1]);
    for (const spy of [error, runtime, minecraft, connect]) expect(spy).not.toHaveBeenCalled();
  });

  it('does not print raw provider IDs, arguments or answer text on CLI failure', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchSpy.mockResolvedValueOnce(Response.json(read(call('private-id'))))
      .mockResolvedValueOnce(Response.json(answer('7 private-answer')));
    await main(['node', 'fec', 'model-readonly', 'synthetic', '--scenario', 'inventory', '--allow-model-network', '--api-key-file', apiKeyFile]);
    expect(process.exitCode).not.toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(output).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/private-|synthetic-fixture-only|oak_log|dirt|arguments|背包/);
    expect(JSON.parse(error.mock.calls[0]![0])).toMatchObject({ error: 'synthetic-fact-mismatch', requests: 2 });
  });

  it('can finish on the third POST with a fresh read ID without claiming verified evidence', async () => {
    const config = validateReadonlyModelOptions({ allowModelNetwork: true, apiKeyFile });
    const replies = [read(call('first')), read(call('second')), answer(' 7 ')];
    const posts: Wire[] = [];
    const result = await runSyntheticQA({ scenario: 'inventory', config, transport: {
      async post(_url, body) { posts.push(structuredClone(body) as Wire); return replies.shift(); },
    } });
    expect(result).toEqual({ scenario: 'inventory', selectedTool: 'get_inventory', factMatched: true, requests: 3, evidenceKind: 'done-offline' });
    expect(posts).toHaveLength(3);
    expect(posts[2]!.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['second']);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    { reason: 'guessed answer', replies: [answer('7')], failure: 'synthetic-missing-read' },
    { reason: 'mixed write', replies: [read(call('a'), call('private-write', 'execute_code'))], failure: 'provider-invalid-response' },
    { reason: 'reused raw ID', replies: [read(call('a')), read(call('a'))], failure: 'synthetic-invalid-call' },
    { reason: 'contradictory conclusion', replies: [read(call('a')), answer('7, actually 9')], failure: 'synthetic-fact-mismatch' },
    { reason: 'exhausted POST budget', replies: [read(call('a')), read(call('b')), read(call('c'))],
      failure: expect.stringMatching(/^(synthetic-session-failed|readonly-max-turns|readonly-request-budget)$/) },
  ])('rejects $reason even if the next reply would give the expected answer', async ({ replies, failure }) => {
    const config = validateReadonlyModelOptions({ allowModelNetwork: true, apiKeyFile });
    const headers: Record<string, string>[] = [];
    const attempt = runSyntheticQA({ scenario: 'inventory', config, transport: {
      async post(_url, _body, sent) {
        headers.push(sent);
        return replies[headers.length - 1] ?? answer('7');
      },
    } });
    await expect(attempt).rejects.toMatchObject({ requests: replies.length, message: failure });
    expect(headers).toHaveLength(replies.length);
    expect(JSON.stringify(headers)).not.toMatch(/authorization|synthetic-fixture-only/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
