import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { observePosts,expectedPost } from './observed-posts.js';
import { commissionFailure, proposeDirtGain, type ReadonlyModelOptions } from '../../src/providers/model-readonly.js';
import { ProviderError } from '../../src/providers/shared.js';

const model = 'deepseek-v4.1-flash-1214';
const text = '  再采集一块泥土。\n';
const call = { id: 'fake-id', type: 'function', function: { name: 'propose_dirt_gain', arguments: '{}' } };
const message = { role: 'assistant', content: null, tool_calls: [call] };
const choice = { finish_reason: 'tool_calls', message };
const proposal = { model, choices: [choice] };
const withMessage = (changes: object) => ({ model, choices: [{ ...choice, message: { ...message, ...changes } }] });
const invalid = /^commission-provider-failed$/;

describe.skipIf(process.platform !== 'linux')('one text-only commission decision', () => {
  const send = vi.fn<typeof fetch>();
  let dir: string, config: ReadonlyModelOptions, controller: AbortController;
  const run = (question = text, current = () => true) => proposeDirtGain(config, question, current, controller.signal);
  async function failure(pending: Promise<unknown>) {
    const error: unknown = await pending.catch(e => e);
    expect(error).toEqual(new Error('commission-provider-failed'));
    expect(JSON.stringify(error)).toBe('{}');
    expect(error).not.toHaveProperty('cause');
    return error;
  }
  beforeEach(() => {
    vi.stubGlobal('fetch', send.mockReset().mockRejectedValue(new Error('unexpected fixture request')));
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NODE_USE_ENV_PROXY']) vi.stubEnv(key, undefined);
    dir = mkdtempSync(join(tmpdir(), 'commission-provider-'));
    config = { provider: 'openai', model, baseUrl: 'https://laneai.dev/v1', allowModelNetwork: true, apiKeyFile: join(dir, 'fixture') };
    writeFileSync(config.apiKeyFile, 'fixture-only', { mode: 0o600 });
    controller = new AbortController();
  });
  afterEach(() => {
    vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('recognizes only its own wrappers by identity without inspecting untrusted errors', async () => {
    const trap = vi.fn(() => { throw Error('private'); });
    const hostile = new Proxy({}, { get: trap, getPrototypeOf: trap });
    const local = await failure(run(' '));
    const denied = await failure(run(text, () => false));
    expect(commissionFailure(denied)).toBe('revoked');
    expect(commissionFailure(local)).toBe('preflight');
    for (const other of [null, undefined, 'revoked', hostile, new Error('commission-provider-failed'), Object.create(local as object)]) {
      expect(commissionFailure(other)).toBeUndefined();
    }
    expect(trap).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('does not infer receipt from HTTP-like errors or an incomplete body', async () => {
    const impostor = new ProviderError('provider-invalid-response', 503);
    send.mockRejectedValueOnce(impostor).mockResolvedValueOnce(new Response('private', { status: 503 }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ start(c) { c.error(impostor); } })))
      .mockResolvedValueOnce(new Response('x'.repeat(65537)));
    for (let i = 0; i < 4; i++) expect(commissionFailure(await failure(run()))).toBe('transport-unconfirmed');
    expect(commissionFailure(impostor)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(4);
  });
  it('leaves a throwing authority check unclassified before and after transport', async () => {
    const fail = () => { throw new ProviderError('provider-invalid-response', 503); };
    expect(commissionFailure(await failure(run(text, fail)))).toBeUndefined();
    send.mockResolvedValueOnce(Response.json(proposal));
    const guard = vi.fn<() => boolean>(fail).mockReturnValueOnce(true);
    expect(commissionFailure(await failure(run(text, guard)))).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('distinguishes complete invalid JSON, invalid envelope and strict choice rejection from lost authority', async () => {
    send.mockResolvedValueOnce(new Response('private')).mockResolvedValueOnce(Response.json({ ...proposal, model: 'other' }))
      .mockResolvedValueOnce(Response.json(withMessage({ reasoning_content: 'private' })));
    for (let i = 0; i < 3; i++) expect(commissionFailure(await failure(run()))).toBe('response-invalid');
    let live = true;
    send.mockImplementationOnce(async () => { live = false; return Response.json(proposal); });
    expect(commissionFailure(await failure(run(text, () => live)))).toBe('revoked');
    expect(send).toHaveBeenCalledTimes(4);
  });
  it.each([
    ['empty', new Uint8Array()], ['bad UTF-8', new Uint8Array([0xc3, 0x28])],
    ['unfinished JSON', '{"choices":['], ['no choice', '{}'],
    ['empty reasoning', JSON.stringify(withMessage({ reasoning_content: '' }))],
    ['extra metadata', JSON.stringify(withMessage({ annotations: [] }))],
    ['additional intent', JSON.stringify(withMessage({ tool_calls: [call, call] }))],
    ['non-empty arguments', JSON.stringify(withMessage({ tool_calls: [{ ...call, function: { ...call.function, arguments: '{"count":1}' } }] }))],
  ] as const)('never assumes a usable intent from a completed response: %s', async (_, raw) => {
    send.mockResolvedValueOnce(new Response(raw));
    expect(commissionFailure(await failure(run()))).toBe('response-invalid');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('does not retry a bad request or fall back to another request shape', async () => {
    send.mockResolvedValueOnce(new Response('private', { status: 400 }));
    expect(commissionFailure(await failure(run()))).toBe('transport-unconfirmed');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('makes one unforced POST containing only fixed instructions, the verbatim question and one empty tool', async () => {
    send.mockResolvedValueOnce(Response.json(proposal));
    await expect(run()).resolves.toBe('proposed');
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe('https://laneai.dev/v1/chat/completions');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: 'Bearer fixture-only' } });
    expect(init!.body).toBeInstanceOf(ReadableStream);
    const encoded = await new Response(init!.body).text();
    expect(init).toMatchObject({ duplex: 'half', headers: { 'content-length': String(Buffer.byteLength(encoded)) } });
    const body = JSON.parse(encoded);
    expect(body).toEqual({ model, max_tokens: 2048, messages: [
      { role: 'system', content: expect.any(String) }, { role: 'user', content: text },
    ], tools: [{ type: 'function', function: { name: 'propose_dirt_gain', description: expect.any(String),
      parameters: { type: 'object', properties: {}, additionalProperties: false } } }] });
    expect(body.messages[0].content).toContain('decline');
    expect(Buffer.byteLength(encoded)).toBeLessThanOrEqual(32768);
    send.mockResolvedValueOnce(Response.json({ model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'private refusal' } }] }));
    const other = '🙂'.repeat(256);
    await expect(run(other)).resolves.toBe('declined');
    body.messages[1].content = other;
    expect(await new Response(send.mock.calls[1]![1]!.body).json()).toEqual(body);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it.each([421, 307, 503, 408, 0])('uses a non-replayable request source on loopback even on %i', async status => {
    vi.unstubAllGlobals();
    const native = globalThis.fetch;
    vi.stubGlobal('fetch', send);
    let requests = 0, connections = 0, complete = 0;
    const server = createServer((req, res) => {
      requests++;
      req.resume().on('end', () => {
        complete++;
        if (!status) req.socket.destroy();
        else res.writeHead(status, { location: '/same' }).end('{}');
      });
    });
    const observed=observePosts(server);
    server.on('connection', () => { connections++; });
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error();
      let result: number | undefined;
      send.mockImplementationOnce(async (_, init) => {
        const response = await native(`http://127.0.0.1:${address.port}/`, init);
        result = response.status;
        return response;
      });
      expect(commissionFailure(await failure(run()))).toBe('transport-unconfirmed');
      expect(send).toHaveBeenCalledTimes(1);
      expect(result).toBe(status === 307 || status === 0 ? undefined : status);
      expect({ requests, complete, connections }).toEqual({ requests: 1, complete: 1, connections: 1 });
      if(status===421) expect(await observed()).toEqual([expectedPost]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  it('accepts whitespace within an empty argument object and empty assistant content', async () => {
    send.mockResolvedValueOnce(Response.json(withMessage({ content: '', tool_calls: [{ ...call, function: { ...call.function, arguments: ' {\n }\t' } }] })));
    await expect(run()).resolves.toBe('proposed');
  });
  it.each([
    ['wrong model', { ...proposal, model: 'other' }], ['extra choice', { ...proposal, choices: [choice, choice] }],
    ['top error', { ...proposal, error: 'private' }], ['truncated', { model, choices: [{ ...choice, finish_reason: 'length' }] }],
    ['wrong stop', { model, choices: [{ ...choice, finish_reason: 'stop' }] }], ['role', withMessage({ role: 'user' })],
    ['extra tool', withMessage({ tool_calls: [call, call] })], ['missing call', withMessage({ tool_calls: [] })],
    ['blank id', withMessage({ tool_calls: [{ ...call, id: ' ' }] })], ['mixed text', withMessage({ content: 'private' })],
    ['reasoning', withMessage({ reasoning_content: 'private' })], ['refusal', withMessage({ refusal: 'private' })],
    ['legacy', withMessage({ function_call: call.function })], ['extra argument', withMessage({ tool_calls: [{ ...call, function: { ...call.function, arguments: '{"x":1}' } }] })],
    ['other tool', withMessage({ tool_calls: [{ ...call, function: { ...call.function, name: 'start_skill' } }] })],
    ['invalid arguments', withMessage({ tool_calls: [{ ...call, function: { ...call.function, arguments: '[]' } }] })],
    ['usage', { ...proposal, usage: { completion_tokens: 2049 } }], ['oversize', { ...proposal, padding: '汉'.repeat(22000) }],
    ['oversize message', withMessage({ tool_calls: [{ ...call, id: 'x'.repeat(2049) }] })],
    ['oversize untrimmed id', withMessage({ tool_calls: [{ ...call, id: ' '.repeat(2049) + 'x' }] })],
    ['wrong choice index', { model, choices: [{ ...choice, index: 1 }] }],
    ['contradictory usage', { ...proposal, usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 119 } }],
  ])('does not accept or echo a malformed envelope: %s', async (_, response) => {
    send.mockResolvedValueOnce(Response.json(response));
    await expect(run()).rejects.toThrow(invalid);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('sends nothing for non-verbatim input, over-budget text, or extra configuration', async () => {
    for (const q of [' ', '\ud800', '汉'.repeat(341) + '  ']) await expect(run(q)).rejects.toThrow(invalid);
    for (const change of [{ provider: 'other' }, { model: 'other' }, { baseUrl: 'https://other.invalid' }, { allowModelNetwork: false }, { transport: {} }]) {
      await expect(proposeDirtGain({ ...config, ...change } as ReadonlyModelOptions, text, () => true, controller.signal)).rejects.toThrow(invalid);
    }
    vi.stubEnv('HTTPS_PROXY', 'invalid');
    await expect(run()).rejects.toThrow(invalid);
    vi.stubEnv('HTTPS_PROXY', undefined);
    chmodSync(config.apiKeyFile, 0o644);
    await expect(run()).rejects.toThrow(invalid);
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects lost authority, including synchronous abort inside the send gate', async () => {
    await expect(run(text, () => false)).rejects.toThrow(invalid);
    await expect(run(text, () => { controller.abort(); return true; })).rejects.toThrow(invalid);
    await expect(run()).rejects.toThrow(invalid);
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects a valid response after revocation', async () => {
    let live = true;
    send.mockImplementationOnce(async () => { live = false; return Response.json(proposal); });
    await expect(run(text, () => live)).rejects.toThrow(invalid);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('propagates cancellation even if the pending fetch never acknowledges abort', async () => {
    send.mockImplementationOnce(() => new Promise(() => {}));
    const pending = run();
    expect(send).toHaveBeenCalledTimes(1);
    controller.abort('private');
    expect(commissionFailure(await failure(pending))).toBe('revoked');
    expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  });
  it('aborts a non-cooperative request at 30 seconds with no retry', async () => {
    vi.useFakeTimers();
    send.mockImplementationOnce(() => new Promise(() => {}));
    const pending = expect(run()).rejects.toThrow(invalid);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  });
  it('never retries or forwards arbitrary provider failures', async () => {
    send.mockResolvedValueOnce(new Response('private', { status: 503 })).mockRejectedValueOnce(new Error('private fixture-only'));
    await expect(run()).rejects.toThrow(invalid);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(run()).rejects.toThrow(invalid);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
