import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { constants, openSync, unlinkSync, chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { readModelKeyFile, validateReadonlyModelOptions, probeReadonlyProvider, READONLY_PROVIDER, READONLY_PROBE_PROMPT, redactReadonlyFailure, type ProbeSummary, type ReadonlyModelOptions } from '../../src/providers/model-readonly.js';
import { ScriptedModelProvider } from '../../src/providers/scripted/index.js';
import { ProviderError, type HttpTransport } from '../../src/providers/shared.js';

import { FetchTransport } from '../../src/providers/openai/index.js';
import { main } from '../../src/cli/main.js';
import * as factory from '../../src/execution/factory.js';
import * as candidate from '../../src/adapters/minecraft/candidate.js';

vi.mock('node:fs', async load => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

it('CLI denies an unauthorized probe before opening a key, fetching, or starting a runtime', async () => {
  const exit = process.exitCode;
  const fetch = vi.fn().mockRejectedValue(new Error('unexpected fetch'));
  vi.stubGlobal('fetch', fetch);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const runtime = vi.spyOn(factory, 'createRuntime').mockImplementation(() => { throw new Error('unexpected runtime'); });
  const minecraft = vi.spyOn(factory, 'createMinecraftRuntime').mockRejectedValue(new Error('unexpected runtime'));
  const connect = vi.spyOn(candidate, 'connectMinecraft').mockRejectedValue(new Error('unexpected game'));
  vi.mocked(openSync).mockClear();
  try {
    await main(['node', 'fec', 'model-readonly', 'probe', '--api-key-file', '/private/fixture-secret']);
    expect(process.exitCode).toBe(2);
    expect(error.mock.calls).toEqual([[JSON.stringify({ status: 'failed', error: 'model-network-disabled' })]]);
    for (const spy of [openSync, fetch, output, runtime, minecraft, connect]) expect(spy).not.toHaveBeenCalled();
  } finally {
    process.exitCode = exit; vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

it.skipIf(process.platform === 'linux')('fails closed without descriptor-relative key access', () => {
  expect(() => readModelKeyFile('fixture')).toThrow('model-api-key-file-insecure');
});

let dir: string;
let config: ReadonlyModelOptions;
const fetchSpy = vi.fn<typeof fetch>();

/** A fake transport whose post() runs the supplied behavior; asserts tools=[] / fixed prompt. */
function fakeTransport(post: (body: any, signal?: AbortSignal) => Promise<unknown> | unknown): HttpTransport & { calls: any[] } {
  const calls: any[] = [];
  return {
    calls,
    async post(_url, body, _headers, signal) {
      calls.push(body);
      return post(body, signal);
    },
  };
}

const okResponse = () => ({ model: 'deepseek-v4.1-flash-1214', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'READY' } }], usage: { prompt_tokens: 5, completion_tokens: 1 } });

describe.skipIf(process.platform !== 'linux')('task93 read-only provider probe (offline injected transport)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchSpy.mockReset().mockRejectedValue(new Error('unexpected fetch')));
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NODE_USE_ENV_PROXY']) vi.stubEnv(key, undefined);
    dir = mkdtempSync(join(tmpdir(), 'readonly-probe-'));
    const apiKeyFile = join(dir, 'key');
    writeFileSync(apiKeyFile, 'fixture-key-not-real\n', { mode: 0o600 });
    config = validateReadonlyModelOptions({ allowModelNetwork: true, apiKeyFile });
  });
  afterEach(() => {
    vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([{ allowModelNetwork: false }, { provider: 'scripted' }, { baseUrl: 'https://invalid.invalid' },
    { model: 'another' }, { model: undefined }, { apiKeyFile: '' }, { apiKey: 'inline-secret' }])('rejects forged direct probe config %j before POST', async change => {
    const bad = { ...config, ...change } as ReadonlyModelOptions;
    const transport = fakeTransport(okResponse);
    await expect(probeReadonlyProvider({ config: bad })).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(probeReadonlyProvider({ config: bad, transport })).rejects.toThrow();
    expect(transport.calls).toHaveLength(0);
  });

  it('does not serialize credentials, rechecks key permissions before sending and withholds secrets from injection', async () => {
    expect(JSON.stringify(config)).not.toContain('fixture-key-not-real');
    const post = vi.fn(async () => okResponse());
    await probeReadonlyProvider({ config, transport: { post } });
    expect(JSON.stringify(post.mock.calls)).not.toContain('fixture-key-not-real');
    chmodSync(config.apiKeyFile, 0o644);
    await expect(probeReadonlyProvider({ config })).rejects.toThrow('model-api-key-file-insecure');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([0o700, 0o640, 0o604, 0o200, 0o4600])('rejects unsafe mode %i', mode => {
    chmodSync(config.apiKeyFile, mode);
    expect(() => readModelKeyFile(config.apiKeyFile)).toThrow('model-api-key-file-insecure');
  });

  it('rejects missing, empty, oversized, multiline and non-regular keys', () => {
    expect(() => readModelKeyFile(join(dir, 'missing'))).toThrow('model-api-key-file-missing');
    expect(() => readModelKeyFile(dir)).toThrow('model-api-key-file-insecure');
    const fifo = join(dir, 'fifo'); execFileSync('mkfifo', [fifo]);
    expect(() => readModelKeyFile(fifo)).toThrow('model-api-key-file-insecure');
    for (const data of ['', '   ', 'a'.repeat(8193), 'first\nsecond']) {
      writeFileSync(config.apiKeyFile, data);
      expect(() => readModelKeyFile(config.apiKeyFile)).toThrow(/^model-api-key-file-/);
    }
  });

  it('does not block or send if a FIFO replaces the regular file immediately before open', async () => {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    let swapped = false;
    vi.mocked(openSync).mockImplementation((path, flags, mode) => {
      if (String(path).endsWith('/key')) {
        // Refuse to run a blocking syscall even if the implementation regresses.
        if (!(Number(flags) & constants.O_NONBLOCK)) throw new Error('blocking open');
        unlinkSync(config.apiKeyFile);
        execFileSync('mkfifo', [config.apiKeyFile]);
        swapped = true;
      }
      return fs.openSync(path, flags, mode);
    });
    try {
      await expect(probeReadonlyProvider({ config })).rejects.toThrow('model-api-key-file-insecure');
      expect(swapped).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { vi.mocked(openSync).mockImplementation(fs.openSync); }
  });

  it('rejects a file owned by another user', () => {
    const uid = process.getuid!();
    const getuid = vi.spyOn(process as { getuid(): number }, 'getuid').mockReturnValue(uid + 1);
    try { expect(() => readModelKeyFile(config.apiKeyFile)).toThrow('model-api-key-file-insecure'); }
    finally { getuid.mockRestore(); }
  });

  it('rejects aliases, untrusted ancestors, hard links and keys inside repositories', () => {
    symlinkSync(config.apiKeyFile, join(dir, 'link'));
    expect(() => readModelKeyFile(join(dir, 'link'))).toThrow('model-api-key-file-insecure');
    symlinkSync(dir, join(dir, 'alias'));
    expect(() => readModelKeyFile(join(dir, 'alias', 'key'))).toThrow('model-api-key-file-insecure');
    chmodSync(dir, 0o777);
    expect(() => readModelKeyFile(config.apiKeyFile)).toThrow('model-api-key-file-insecure');
    chmodSync(dir, 0o700);
    linkSync(config.apiKeyFile, join(dir, 'hard'));
    expect(() => readModelKeyFile(config.apiKeyFile)).toThrow('model-api-key-file-insecure');
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'other'), 'fixture', { mode: 0o400 });
    expect(() => readModelKeyFile(join(dir, 'other'))).toThrow('model-api-key-file-insecure');
  });

  it.each([['NODE_TLS_REJECT_UNAUTHORIZED', '0'], ['HTTPS_PROXY', 'https://invalid.invalid'], ['http_proxy', 'x'],
    ['ALL_PROXY', 'x'], ['NODE_USE_ENV_PROXY', '1'], ['NODE_EXTRA_CA_CERTS', 'x'], ['NODE_OPTIONS', '--use-env-proxy']])('blocks unsafe %s before fetch', async (key, value) => {
    vi.stubEnv(key, value);
    await expect(probeReadonlyProvider({ config })).rejects.toThrow('model-network-insecure');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([408, 429, 503])('does not retry HTTP %i, even if a second attempt would succeed', async status => {
    fetchSpy.mockResolvedValueOnce(new Response('secret', { status })).mockResolvedValueOnce(Response.json(okResponse()));
    await expect(probeReadonlyProvider({ config })).rejects.toThrow(`provider-http-${status}`);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects a broken response stream once without forwarding diagnostics', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(new ReadableStream({ start(c) { c.error(new TypeError('secret', { cause: { code: 'ECONNRESET' } })); } })));
    await expect(probeReadonlyProvider({ config })).rejects.toThrow(/^model-provider-network-error$/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('caps timeout overrides at 30s even when a transport ignores abort', async () => {
    vi.useFakeTimers();
    let active: AbortSignal | undefined;
    const transport = fakeTransport((_, signal) => { active = signal; return new Promise(() => {}); });
    const attempt = probeReadonlyProvider({ config, transport, timeoutMs: 60_000 }).catch(e => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(active?.aborted).toBe(true);
    expect(await attempt).toMatchObject({ message: 'provider-request-aborted' });
  });

  it('pins wire URL, bearer source, redirect denial and a 2K ceiling; counts original bytes', async () => {
    const wire = JSON.stringify(okResponse(), null, 2);
    fetchSpy.mockResolvedValueOnce(new Response(wire));
    const result = await probeReadonlyProvider({ config });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://laneai.dev/v1/chat/completions');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: 'Bearer fixture-key-not-real' } });
    expect(JSON.parse(String(init?.body))).toEqual({ model: 'deepseek-v4.1-flash-1214', messages: [{ role: 'user', content: 'Reply with the single word READY.' }], tools: [], max_tokens: 2048 });
    expect(result.responseBytes).toBe(Buffer.byteLength(wire));
  });

  it('does not treat a stubbed global fetch result as verified network evidence', async () => {
    fetchSpy.mockResolvedValueOnce(Response.json(okResponse()));
    expect(await probeReadonlyProvider({ config })).toMatchObject({ evidenceKind: 'unverified-transport', networkEnabled: true });
  });

  it('counts BOM bytes before decoding and rejects malformed UTF-8', async () => {
    const body = JSON.stringify(okResponse());
    fetchSpy.mockResolvedValueOnce(new Response('\uFEFF' + body.padEnd(65536)));
    await expect(probeReadonlyProvider({ config })).rejects.toThrow('provider-response-limit');
    fetchSpy.mockResolvedValueOnce(new Response(Buffer.concat([Buffer.from('{"x":"'), Buffer.from([255]), Buffer.from('",' + body.slice(1))])));
    await expect(probeReadonlyProvider({ config })).rejects.toThrow('provider-invalid-response');
  });

  it('never weakens the shared default byte ceiling via invalid overrides', async () => {
    for (const limit of [Number.NaN, Infinity, 10_000_000]) {
      fetchSpy.mockResolvedValueOnce(new Response(' '.repeat(8 * 1024 * 1024) + '{}'));
      const transport = new FetchTransport({ allowModelNetwork: true, maxResponseBytes: limit });
      await expect(transport.post('https://invalid.invalid', {}, {})).rejects.toThrow('provider-response-limit');
    }
  });

  it('rejects excess raw bytes even when the parsed JSON is small', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(' '.repeat(65536) + JSON.stringify(okResponse())));
    await expect(probeReadonlyProvider({ config })).rejects.toThrow('provider-response-limit');
  });

  it.each([{ model: 'wrong' }, { model: undefined }, { error: { message: 'secret' } }, { usage: { completion_tokens: 2049 } },
    { choices: [...okResponse().choices, ...okResponse().choices] }])('refuses a misleading response envelope %j', async patch => {
    await expect(probeReadonlyProvider({ config, transport: fakeTransport(() => ({ ...okResponse(), ...patch })) })).rejects.toThrow(/^provider-/);
  });

  it.each([{ content: '' }, { content: ' ' }, { content: 'READY!' }, { role: 'user' }, { refusal: 'no' }, { function_call: {} },
    { tool_calls: [{ id: 'a', function: { name: 'start_skill', arguments: '{}' } }] }])('refuses non-READY or tool response %j', async patch => {
    const message = { role: 'assistant', content: 'READY', ...patch };
    const choices = [{ finish_reason: 'tool_calls' in patch ? 'tool_calls' : 'stop', message }];
    await expect(probeReadonlyProvider({ config, transport: fakeTransport(() => ({ ...okResponse(), choices })) })).rejects.toThrow(/^provider-/);
  });

  it('only includes recognizable safe provider response IDs', async () => {
    for (const id of ['chatcmpl-AbC123456789', '2fba8ca2-87a0-4ea8-9c1f-ded915b41e09', 'chatcmpl-fixture-key-not-real', 'Bearer secret']) {
      const transport = fakeTransport(() => ({ ...okResponse(), id }));
      const summary = await probeReadonlyProvider({ config, transport });
      expect(Reflect.get(summary, 'responseId')).toBe(id.includes('secret') || id.includes('fixture') ? undefined : id);
    }
  });

  it('does not forward exception text from injected callbacks', async () => {
    await expect(probeReadonlyProvider({ config, transport: fakeTransport(okResponse), now: () => { throw new Error('fixture-key-not-real'); } })).rejects.toThrow(/^model-provider-request-failed$/);
  });

  it('sends exactly one bounded, tool-less READY request and returns a redacted structural summary', async () => {
    const transport = fakeTransport(() => okResponse());
    const summary = await probeReadonlyProvider({ config, transport });

    expect(transport.calls).toHaveLength(1);
    const body = transport.calls[0];
    expect(body.tools).toEqual([]);
    expect(body.model).toBe(READONLY_PROVIDER.model);
    expect(body.messages).toEqual([{ role: 'user', content: READONLY_PROBE_PROMPT }]);

    // Summary is structural only: no prompt/response body, no key, no response id.
    expect(Object.keys(summary).sort()).toEqual(
      ['endpointHost', 'evidenceKind', 'latencyBucketMs', 'model', 'networkEnabled', 'provider', 'responseBytes', 'status', 'stopReason'].sort(),
    );
    expect(summary).toMatchObject({
      status: 'provider-responded', evidenceKind: 'done-offline', networkEnabled: false,
      provider: 'openai', model: READONLY_PROVIDER.model, endpointHost: 'laneai.dev', stopReason: 'stop',
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('fixture-key-not-real');
    expect(serialized).not.toContain('READY'); // provider response text never leaks
    expect(serialized).not.toContain('chatcmpl'); // response id never leaks
  });

  it('injects offline and can never claim real-provider / networkEnabled=true', async () => {
    const summary = await probeReadonlyProvider({ config, transport: fakeTransport(() => okResponse()) });
    expect(summary.networkEnabled).toBe(false);
    expect(summary.evidenceKind).toBe('done-offline');
  });

  it('rejects 401 as an explicit failure, never ok', async () => {
    const transport = fakeTransport(() => { throw new ProviderError('provider-http-401', 401, undefined, false); });
    await expect(probeReadonlyProvider({ config, transport })).rejects.toThrow('provider-http-401');
  });

  it('rejects a refused connection (transport TypeError) as an explicit failure', async () => {
    const transport = fakeTransport(() => { const e = new TypeError('fetch failed'); (e as any).cause = { code: 'ECONNREFUSED' }; throw e; });
    await expect(probeReadonlyProvider({ config, transport })).rejects.toThrow('model-provider-network-error');
  });

  it('aborts a hung request at the probe timeout instead of hanging or succeeding', async () => {
    const transport = fakeTransport(() => new Promise<never>(() => { /* never resolves; relies on abort */ }));
    await expect(probeReadonlyProvider({ config, transport, timeoutMs: 50 })).rejects.toThrow('provider-request-aborted');
  });

  it('rejects a truncated answer as an explicit failure', async () => {
    const transport = fakeTransport(() => ({ model: 'deepseek-v4.1-flash-1214', choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'REA' } }] }));
    await expect(probeReadonlyProvider({ config, transport })).rejects.toThrow('provider-response-truncated');
  });

  it('rejects a malformed response body as an explicit failure', async () => {
    const transport = fakeTransport(() => ({ not: 'a chat completion' }));
    await expect(probeReadonlyProvider({ config, transport })).rejects.toThrow('provider-invalid-response');
  });

  it('never routes a scripted provider into the probe as real network', async () => {
    // A ScriptedModelProvider is a ModelProvider, not an injectable HttpTransport; the probe
    // has no path that turns it into networkEnabled=true evidence.
    const scripted = new ScriptedModelProvider([{ stopReason: 'stop', text: 'READY' }]);
    expect(scripted).not.toHaveProperty('post');
    // No transport and no explicit allow => fail closed before any request.
    const disabled: ReadonlyModelOptions = { ...config, allowModelNetwork: false as unknown as true };
    await expect(probeReadonlyProvider({ config, transport: scripted as unknown as HttpTransport })).rejects.toThrow();
    await expect(probeReadonlyProvider({ config: disabled })).rejects.toThrow('model-network-disabled');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('redactReadonlyFailure never forwards an arbitrary message body', () => {
    expect(redactReadonlyFailure(new Error('provider-http-503'))).toBe('provider-http-503');
    expect(redactReadonlyFailure(new Error('boom secret=abc'))).toBe('model-provider-request-failed');
    expect(redactReadonlyFailure(new DOMException('aborted', 'AbortError'))).toBe('provider-request-aborted');
  });
});

// Never discover a host credential: both the gate and an explicit external path are mandatory.
const realPath = process.env.TASK93_REAL_KEY_FILE;
const realEnabled = process.env.TASK93_REAL_PROBE === '1' && Boolean(realPath);

describe.skipIf(!realEnabled)('task93 gated real provider probe (explicit opt-in)', () => {
  it('sends one minimal non-game request and reports only redacted structure', async () => {
    const realConfig = validateReadonlyModelOptions({ allowModelNetwork: true, apiKeyFile: realPath });
    const summary: ProbeSummary = await probeReadonlyProvider({ config: realConfig });
    expect(summary.status).toBe('provider-responded');
    expect(summary.evidenceKind).toBe('unverified-transport');
    expect(summary.model).toBe(READONLY_PROVIDER.model);
    expect(summary.endpointHost).toBe('laneai.dev');
    expect(JSON.stringify(summary)).not.toMatch(/sk-|Bearer/i);
  }, 35_000);
});
