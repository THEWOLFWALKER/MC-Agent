import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { main } from '../../src/cli/main.js';
import * as candidate from '../../src/adapters/minecraft/candidate.js';
import { READONLY_PROVIDER, runSyntheticQA, type ReadonlyModelOptions } from '../../src/providers/model-readonly.js';
import { ProviderError, type HttpTransport } from '../../src/providers/shared.js';
import type { ModelMessage } from '../../src/providers/scripted/index.js';

vi.mock('node:fs', async load => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});
const wire = vi.hoisted(() => ({ corrupt: '' }));
vi.mock('../../src/providers/canonical.js', async load => {
  const canonical = await load<typeof import('../../src/providers/canonical.js')>();
  return { ...canonical, openAIMessages(messages: ModelMessage[]) {
    const result = canonical.openAIMessages(messages);
    const tool = result.find((m: any) => m.role === 'tool') as any;
    if (wire.corrupt === 'oversize') result.push({ role: 'user', content: '汉'.repeat(12000) });
    if (tool && wire.corrupt) tool[wire.corrupt] = 'corrupt';
    return result;
  } };
});
const fetchSpy = vi.fn<typeof fetch>();
const model = 'deepseek-v4.1-flash-1214';
const call = (id = 'test-id') => ({ id, type: 'function', function: { name: 'get_inventory', arguments: '{}' } });
const response = (message: object, finish_reason = 'stop') => ({ model, choices: [{ finish_reason, message: { role: 'assistant', ...message } }] });
const read = (id?: string) => response({ content: null, tool_calls: [call(id)] }, 'tool_calls');
const final = () => response({ content: '7' });
const exit = process.exitCode;
beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy.mockReset().mockRejectedValue(new Error('unexpected network')));
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NODE_USE_ENV_PROXY']) vi.stubEnv(k, undefined);
  vi.mocked(openSync).mockClear();
});
afterEach(() => {
  wire.corrupt = '';
  process.exitCode = exit;
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

const prefix = ['model-readonly', 'synthetic'];
const args = ['--scenario', 'inventory', '--allow-model-network', '--api-key-file', '/secret-marker'];
it.each([
  ['model-readonly', '--unknown', 'probe', 'synthetic', '--scenario', 'world'],
  ['model-readonly', 'probe', 'synthetic', '--scenario=world'],
  ['--profile', 'x', ...prefix, ...args, 'serve'], ['model-readonly', '--db', 'probe', 'synthetic', ...args],
  ['--unknown', 'secret-marker', ...prefix, ...args], ['secret-marker', ...prefix, ...args],
  ['--db', 'secret-marker', ...prefix, ...args], [...prefix, ...args, '--profile', 'secret-marker'],
  ['model-readonly', '--db', 'secret-marker', 'synthetic', ...args], [...prefix, ...args, '--allow-model-network'],
  [...prefix, ...args, '--scenario', 'world'], [...prefix, ...args, '--api-key-file', 'secret-marker'],
  [...prefix, '--', ...args], [...prefix, '--scenario=inventory', ...args.slice(2)],
  [...prefix, ...args, 'secret-marker'], [...prefix, ...args, '--unknown=secret-marker'],
  [...prefix, ...args, '--api-key', 'secret-marker'], [...prefix, ...args.slice(0, -1)],
  [...prefix, '--scenario', 'secret-marker', ...args.slice(2)], [...prefix, '--scenario', 'inventory', ...args.slice(3)],
  [...prefix, ...args.slice(0, -1), '--db'], [...prefix, '--help'],
].map(argv => ({ argv })))('rejects malformed synthetic argv before any parser or credential access: $argv', async ({ argv }) => {
  const parse = vi.spyOn(Command.prototype, 'parseAsync').mockRejectedValue(new Error('parser reached'));
  const game = vi.spyOn(candidate, 'connectMinecraft').mockRejectedValue(new Error('game reached'));
  const out = vi.spyOn(console, 'log').mockImplementation(() => {});
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  await main(['node', 'fec', ...argv]);
  expect(process.exitCode).toBe(2);
  expect(err.mock.calls).toEqual([[JSON.stringify({ error: 'synthetic-invalid-arguments', requests: 0 })]]);
  for (const spy of [parse, game, openSync, out, fetchSpy]) expect(spy).not.toHaveBeenCalled();
});

it('keeps a probe key filename named synthetic on the disabled probe path', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  await main(['node', 'fec', 'model-readonly', 'probe', '--api-key-file', 'synthetic']);
  expect(err.mock.calls).toEqual([[JSON.stringify({ status: 'failed', error: 'model-network-disabled' })]]);
  expect(openSync).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
});

it('does not intercept other commands with coincidental values', async () => {
  const parse = vi.spyOn(Command.prototype, 'parseAsync').mockResolvedValue(new Command());
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const argv = ['node', 'fec', 'serve', '--profile', 'model-readonly', '--db', 'synthetic'];
  await main(argv);
  expect(parse).toHaveBeenCalledWith(argv);
  const global = ['node', 'fec', '--profile', 'model-readonly', 'serve', '--db', 'synthetic'];
  await main(global);
  expect(parse).toHaveBeenCalledWith(global);
  expect(err).not.toHaveBeenCalled();
});

describe.skipIf(process.platform !== 'linux')('synthetic bounded transport', () => {
  let dir: string;
  let config: ReadonlyModelOptions;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'synthetic-'));
    config = { ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile: join(dir, 'fixture') };
    writeFileSync(config.apiKeyFile, 'fixture-not-actual', { mode: 0o600 });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const run = (transport?: HttpTransport) => runSyntheticQA({ config, scenario: 'inventory', transport });

  it('rejects disabled network, bad scenario and unknown inputs before reading any file', async () => {
    for (const patch of [{ scenario: 'other' }, { text: 'secret-marker' }, { config: { ...config, allowModelNetwork: false } },
      { config: { ...config, baseUrl: 'https://invalid.invalid' } }, { config: { ...config, apiKey: 'secret-marker' } }]) {
      await expect(runSyntheticQA({ config, scenario: 'inventory', ...patch } as Parameters<typeof runSyntheticQA>[0])).rejects.toMatchObject({ requests: 0 });
    }
    expect(openSync).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('pins the endpoint, caps generation and sends no secret to injection', async () => {
    const post = vi.fn<HttpTransport['post']>().mockResolvedValueOnce(read()).mockResolvedValueOnce(final());
    expect(await run({ post })).toEqual({ scenario: 'inventory', selectedTool: 'get_inventory', factMatched: true, requests: 2, evidenceKind: 'done-offline' });
    for (const [url, body, headers, signal] of post.mock.calls) {
      expect(url).toBe('https://laneai.dev/v1/chat/completions');
      expect(body).toMatchObject({ model, max_tokens: 2048 });
      expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(32768);
      expect(headers).toEqual({}); expect(signal).toBeInstanceOf(AbortSignal);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['tool_call_id', 'content'])('blocks a corrupted wire %s before the second POST', async field => {
    wire.corrupt = field;
    const post = vi.fn().mockResolvedValueOnce(read()).mockResolvedValueOnce(final());
    await expect(run({ post })).rejects.toMatchObject({ message: 'synthetic-invalid-pair', requests: 1 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...read(), model: 'other' }, { ...read(), model: undefined }, { ...read(), error: { message: 'secret-marker' } },
    { ...read(), choices: [...read().choices, ...read().choices] }, { ...read(), usage: { completion_tokens: 2049 } },
    { ...read(), usage: { prompt_tokens: 32769 } }, response({ role: 'user', content: '7' }),
    response({ refusal: 'secret-marker', tool_calls: [call()] }, 'tool_calls'), response({ function_call: {}, content: '7' }),
    response({ tool_calls: [call()] }), response({ content: '7' }, 'length'), response({ content: '7' }, 'tool_calls'),
    response({ tool_calls: [{ ...call(), type: 'other' }] }, 'tool_calls'), response({ tool_calls: [call(' ')] }, 'tool_calls'),
    response({ tool_calls: [call(), call('second')] }, 'tool_calls'),
  ].map(raw => ({ raw })))('fails closed on invalid response $raw', async ({ raw }) => {
    const post = vi.fn().mockResolvedValueOnce(raw).mockResolvedValueOnce(final());
    await expect(run({ post })).rejects.toMatchObject({ message: expect.stringMatching(/^(provider-invalid-response|synthetic-invalid-call|provider-response-truncated)$/), requests: 1 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    { total_tokens: 9999999 }, { total_tokens: -1 }, { total_tokens: 1.1 }, { total_tokens: '8' },
    { prompt_tokens: 10, completion_tokens: 3, total_tokens: 12 },
    { prompt_tokens: 10, completion_tokens: 3, total_tokens: 14 },
    { prompt_tokens: 10, total_tokens: 9 }, { completion_tokens: 10, total_tokens: 9 },
    { prompt_tokens: 10, total_tokens: 2059 }, { completion_tokens: 10, total_tokens: 32779 },
  ])('stops after one POST for impossible total usage %j', async usage => {
    const post = vi.fn().mockResolvedValueOnce({ ...read(), usage }).mockResolvedValueOnce(final());
    await expect(run({ post })).rejects.toMatchObject({ message: 'provider-invalid-response', requests: 1 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([{ total_tokens: 34816 }, { prompt_tokens: 10, total_tokens: 2058 },
    { completion_tokens: 10, total_tokens: 32778 }, { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 }])(
    'accepts consistent usage %j', async usage => {
      const post = vi.fn().mockResolvedValueOnce({ ...read(), usage }).mockResolvedValueOnce(final());
      await expect(run({ post })).resolves.toMatchObject({ requests: 2, factMatched: true });
    });

  it('never retries and never forwards raw exception text', async () => {
    const post = vi.fn().mockRejectedValue(new ProviderError('secret-marker', 503, undefined, true));
    await expect(run({ post })).rejects.toMatchObject({ message: 'model-provider-request-failed', requests: 1 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('caps raw bytes on both injected and default response paths', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(' '.repeat(65536) + JSON.stringify(read())));
    await expect(run()).rejects.toMatchObject({ message: 'provider-response-limit', requests: 1 });
    await expect(run({ post: async () => ({ ...read(), extra: 'a'.repeat(65536) }) })).rejects.toMatchObject({ message: 'provider-response-limit', requests: 1 });
  });

  it.each(['permissions', 'proxy'])('rechecks %s before each POST', async kind => {
    fetchSpy.mockImplementationOnce(async () => {
      if (kind === 'permissions') chmodSync(config.apiKeyFile, 0o644);
      else vi.stubEnv('HTTPS_PROXY', 'secret-marker');
      return Response.json(read());
    });
    await expect(run()).rejects.toMatchObject({ message: kind === 'permissions' ? 'model-api-key-file-insecure' : 'model-network-insecure', requests: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not send a projected result that ages out during credential checks', async () => {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    const post = vi.fn().mockImplementationOnce(async () => {
      vi.mocked(openSync).mockImplementationOnce((path, flags, mode) => {
        time += 501;
        return fs.openSync(path, flags, mode);
      });
      return read();
    }).mockResolvedValueOnce(final());
    await expect(run({ post })).rejects.toMatchObject({ requests: 1, message: 'synthetic-invalid-pair' });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('measures the outbound serialized UTF-8 bytes after conversion', async () => {
    wire.corrupt = 'oversize';
    const post = vi.fn().mockResolvedValue(final());
    await expect(run({ post })).rejects.toMatchObject({ message: 'readonly-request-budget', requests: 0 });
    expect(post).not.toHaveBeenCalled();
  });

  it('rejects a malformed tool payload before canonical decoding can mask the cause', async () => {
    const bad = { ...call(), function: { name: 'get_inventory', arguments: 'secret-marker' } };
    const post = vi.fn().mockResolvedValue(response({ tool_calls: [bad] }, 'tool_calls'));
    await expect(run({ post })).rejects.toMatchObject({ message: 'synthetic-invalid-call', requests: 1 });
  });

  it('enforces the 60s total even when each of three POSTs would finish within 30s', async () => {
    vi.useFakeTimers();
    const post = vi.fn<HttpTransport['post']>(() => new Promise(resolve => {
      const round = post.mock.calls.length;
      setTimeout(() => resolve(round < 3 ? read('id-' + round) : final()), 21_000);
    }));
    const attempt = run({ post }).catch(error => error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(post.mock.calls[2][3]?.aborted).toBe(true);
    expect(await attempt).toMatchObject({ requests: 3, message: expect.stringMatching(/timeout|aborted|deadline/) });
  });

  it('aborts an uncooperative transport at 30s', async () => {
    vi.useFakeTimers();
    const post = vi.fn<HttpTransport['post']>(() => new Promise(() => {}));
    const attempt = run({ post }).catch(error => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(post.mock.calls[0][3]?.aborted).toBe(true);
    expect(await attempt).toMatchObject({ requests: 1, message: expect.stringMatching(/timeout|aborted|deadline/) });
  });
});
