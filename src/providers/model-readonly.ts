import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type BigIntStats } from 'node:fs';
import { resolve } from 'node:path';
import * as tls from 'node:tls';
import { z } from 'zod';
import { OBSERVATION_MAX_AGE_MS } from '../motor/observation-authority.js';
import { assertSyntheticWirePair, runSyntheticSession, type SyntheticResult, type SyntheticScenario } from '../agent/synthetic-qa.js';
import { isDeepStrictEqual } from 'node:util';
import { expectedPlayerWire, validPlayerCall } from './player-readonly.js';
import { commissionBody, commissionDecision, decisionBoundary } from './player-commission.js';
import type { ModelProvider, ToolCall } from './scripted/index.js';
import { decodeBoundary, FetchTransport, OpenAIProvider } from './openai/index.js';
import { parseToolArguments, ProviderRequestRunner, validateResponseStop, type HttpTransport } from './shared.js';

export const READONLY_PROVIDER = Object.freeze({ provider: 'openai', model: 'deepseek-v4.1-flash-1214', baseUrl: 'https://laneai.dev/v1' } as const);
export type ReadonlyModelOptions = typeof READONLY_PROVIDER & { allowModelNetwork: true; apiKeyFile: string };
export const READONLY_PROBE_PROMPT = 'Reply with the single word READY.';
const MAX_KEY_BYTES = 8192;
const MAX_RESPONSE_BYTES = 65536;
const MAX_OUTPUT_TOKENS = 2048;
const MAX_TIMEOUT_MS = 30_000;
const insecure = () => new Error('model-api-key-file-insecure');

function checkKey(stat: BigIntStats, uid: bigint) {
  const mode = stat.mode & 0o7777n;
  if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1n || (mode !== 0o600n && mode !== 0o400n)
    || stat.size > MAX_KEY_BYTES) throw insecure();
}

/** Pin each parent descriptor so renames cannot swap in a symlink between checks.
 * Linux procfs supplies the openat equivalent; fail closed where unavailable. */
function loadKey(path: string) {
  if (process.platform !== 'linux' || !process.getuid || path.split('/').includes('..')) throw insecure();
  const uid = BigInt(process.getuid());
  const names = resolve(path).split('/').slice(1);
  const file = names.pop();
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fds: number[] = [];
  try {
    let directory = '/';
    for (const part of ['', ...names]) {
      const fd = openSync(directory + part, flags | constants.O_DIRECTORY);
      fds.push(fd);
      const parent = fstatSync(fd, { bigint: true });
      // A root-owned sticky ancestor (e.g. /tmp) protects the next owned entry.
      const stickyRoot = parent.uid === 0n && (parent.mode & 0o1000n) !== 0n;
      if ((parent.uid !== uid && parent.uid !== 0n) || ((parent.mode & 0o022n) !== 0n && !stickyRoot)) throw insecure();
      directory = `/proc/self/fd/${fd}/`;
      if (lstatSync(directory + '.git', { throwIfNoEntry: false })) throw insecure();
    }
    const target = directory + file;
    const before = lstatSync(target, { bigint: true });
    checkKey(before, uid);
    const fd = openSync(target, flags);
    fds.push(fd);
    const verify = () => {
      const current = fstatSync(fd, { bigint: true });
      checkKey(current, uid);
      if (current.ino !== before.ino || current.dev !== before.dev || current.ctimeNs !== before.ctimeNs) throw insecure();
    };
    verify();
    const bytes = Buffer.alloc(MAX_KEY_BYTES + 1);
    const length = readSync(fd, bytes);
    verify();
    if (BigInt(length) !== before.size) throw insecure();
    const key = bytes.toString('utf8', 0, length).replace(/\r?\n$/, '');
    if (!key.trim()) throw new Error('model-api-key-file-empty');
    if (!/^[\x21-\x7e]+$/.test(key)) throw insecure();
    return key;
  } finally {
    for (const fd of fds.reverse()) closeSync(fd);
  }
}

export function readModelKeyFile(path: string): string {
  if (typeof path !== 'string' || !path.trim()) throw new Error('model-api-key-file-required');
  try { return loadKey(path); }
  catch (error) {
    if (error instanceof Error && error.message === 'model-api-key-file-empty') throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error('model-api-key-file-missing');
    if (code === 'EACCES') throw new Error('model-api-key-file-unreadable');
    throw insecure();
  }
}

type ModelInput = { allowModelNetwork?: boolean; apiKeyFile?: string; model?: string; provider?: string; baseUrl?: string };
function checkedConfig(input: ModelInput, requirePins: boolean) {
  if (!input || !Object.hasOwn(input, 'allowModelNetwork') || input.allowModelNetwork !== true) throw new Error('model-network-disabled');
  const { provider, model, baseUrl, apiKeyFile } = input;
  if ((requirePins || provider !== undefined) && provider !== READONLY_PROVIDER.provider) throw new Error('model-provider-mismatch');
  if ((requirePins || model !== undefined) && model !== READONLY_PROVIDER.model) throw new Error('model-id-mismatch');
  if ((requirePins || baseUrl !== undefined) && baseUrl !== READONLY_PROVIDER.baseUrl) throw new Error('model-base-url-mismatch');
  if ('apiKey' in input || !Object.hasOwn(input, 'apiKeyFile') || typeof apiKeyFile !== 'string' || !apiKeyFile.trim()) throw new Error('model-api-key-file-required');
  return { apiKeyFile: resolve(apiKeyFile), key: readModelKeyFile(apiKeyFile) };
}

/** Return no secret: the send boundary independently opens and validates the file. */
export function validateReadonlyModelOptions(input: ModelInput): ReadonlyModelOptions {
  const { apiKeyFile } = checkedConfig(input, false);
  return Object.freeze({ ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile });
}

function assertSecureNetwork() {
  const env = process.env;
  const unsafe = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_USE_SYSTEM_CA'];
  // Added in Node 22.15, later than this project's @types/node baseline.
  const runtime = tls as typeof tls & { getCACertificates?: (kind: 'default') => string[] };
  const roots = runtime.getCACertificates?.('default');
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || env.NODE_USE_ENV_PROXY === '1' || unsafe.some(name => env[name])
    || /--(?:use-env-proxy|use-openssl-ca|use-system-ca)/.test(`${env.NODE_OPTIONS ?? ''} ${process.execArgv.join(' ')}`)
    || !roots || roots.length !== tls.rootCertificates.length || roots.some((cert, i) => cert !== tls.rootCertificates[i])) {
    throw new Error('model-network-insecure');
  }
}

export function redactReadonlyFailure(error: unknown): string {
  const message = error instanceof Error && typeof error.message === 'string' ? error.message : '';
  if (/^provider-http-\d{3}$/.test(message)) return message;
  if (message === 'provider-transient-network-error' || error instanceof TypeError) return 'model-provider-network-error';
  for (const known of [
    'model-network-disabled', 'model-network-insecure', 'model-provider-not-configured', 'model-provider-network-error',
    'model-provider-mismatch', 'model-id-mismatch', 'model-base-url-mismatch', 'model-api-key-file-required',
    'model-api-key-file-insecure', 'model-api-key-file-missing', 'model-api-key-file-empty', 'model-api-key-file-unreadable',
    'provider-request-deadline', 'provider-request-aborted', 'provider-response-truncated', 'provider-response-unexpected-stop',
    'provider-stream-truncated', 'provider-stream-no-termination', 'provider-response-limit', 'provider-invalid-response',
  ]) if (message === known || message.startsWith(`${known}:`)) return known;
  if (error instanceof Error && error.name === 'AbortError') return 'provider-request-aborted';
  return 'model-provider-request-failed';
}

export type ProbeSummary = {
  status: 'provider-responded';
  evidenceKind: 'done-offline' | 'unverified-transport';
  networkEnabled: boolean;
  provider: 'openai';
  model: string;
  endpointHost: string;
  latencyBucketMs: number;
  responseBytes: number;
  responseId?: string;
  stopReason: 'stop';
};
export type ProbeOptions = { config: ReadonlyModelOptions; transport?: HttpTransport; timeoutMs?: number; now?: () => number };

// Inspect the raw envelope: the normal chat decoder discards model, role, ID and extra choices.
const envelope = z.object({
  model: z.literal(READONLY_PROVIDER.model), id: z.unknown(), error: z.null().optional(),
  usage: z.object({ completion_tokens: z.number().int().nonnegative().max(MAX_OUTPUT_TOKENS).optional() }).nullish(),
  choices: z.tuple([z.object({
    finish_reason: z.string(),
    message: z.object({ role: z.literal('assistant'), content: z.string(), tool_calls: z.tuple([]).nullish(),
      function_call: z.null().optional(), refusal: z.null().optional() }),
  })]),
});
const safeId = /^(?:chatcmpl-[a-zA-Z0-9]{8,96}|[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12})$/;

/** Single POST, no game or tools. An injected transport never receives the key or counts as network evidence. */
export async function probeReadonlyProvider(options: ProbeOptions): Promise<ProbeSummary> {
  try {
    const { config, transport: injected, timeoutMs = MAX_TIMEOUT_MS, now = Date.now } = options;
    const { key } = checkedConfig(config, true);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('provider-request-deadline');
    const timeout = Math.min(timeoutMs, MAX_TIMEOUT_MS);
    const started = now();
    const networkEnabled = injected === undefined;
    if (networkEnabled) assertSecureNetwork();
    else if (typeof injected?.post !== 'function') throw new Error('model-provider-not-configured');
    let bytes = 0;
    const transport = injected ?? new FetchTransport({ allowModelNetwork: true, maxResponseBytes: MAX_RESPONSE_BYTES, onResponseBytes: n => { bytes = n; } });
    const { baseUrl, model, provider } = READONLY_PROVIDER;
    const runner = new ProviderRequestRunner({ timeoutMs: timeout, maxRetriesPerRequest: 0 });
    const raw = await runner.run(signal => transport.post(`${baseUrl}/chat/completions`, {
      model, messages: [{ role: 'user', content: READONLY_PROBE_PROMPT }], tools: [], max_tokens: MAX_OUTPUT_TOKENS,
    }, networkEnabled ? { authorization: `Bearer ${key}` } : {}, signal));
    if (!networkEnabled) bytes = Buffer.byteLength(JSON.stringify(raw) ?? '');
    if (bytes > MAX_RESPONSE_BYTES) throw new Error('provider-response-limit');
    const parsed = envelope.safeParse(raw);
    if (!parsed.success) throw new Error('provider-invalid-response');
    const { id, choices: [choice] } = parsed.data;
    validateResponseStop(choice.finish_reason, new Set(['stop']), 'openai');
    if (choice.message.content !== 'READY') throw new Error('provider-invalid-response');
    const latency = now() - started;
    return {
      status: 'provider-responded', evidenceKind: networkEnabled ? 'unverified-transport' : 'done-offline', networkEnabled,
      provider, model, endpointHost: new URL(baseUrl).host, latencyBucketMs: Math.max(0, Math.round(latency / 100) * 100),
      responseBytes: bytes, stopReason: 'stop',
      ...(typeof id === 'string' && safeId.test(id) && !id.includes(key) ? { responseId: id } : {}),
    };
  } catch (error) {
    const code = redactReadonlyFailure(error);
    throw new Error(code === 'provider-request-deadline' ? 'provider-request-aborted' : code);
  }
}

const syntheticEnvelope = z.object({
  model: z.literal(READONLY_PROVIDER.model), error: z.null().optional(),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative().max(32768).optional(),
    completion_tokens: z.number().int().nonnegative().max(MAX_OUTPUT_TOKENS).optional(),
    total_tokens: z.number().int().nonnegative().max(32768 + MAX_OUTPUT_TOKENS).optional(),
  }).refine(({ prompt_tokens: input, completion_tokens: output, total_tokens: total }) => {
    // Missing counters may account for any nonnegative amount within their own caps.
    if (total === undefined) return true;
    return total >= (input ?? 0) + (output ?? 0) && total <= (input ?? 32768) + (output ?? MAX_OUTPUT_TOKENS);
  }).nullish(),
  choices: z.tuple([z.object({
    finish_reason: z.string(),
    message: z.object({
      role: z.literal('assistant'), content: z.string().nullish(), refusal: z.null().optional(), function_call: z.null().optional(),
      tool_calls: z.array(z.object({
        id: z.string().refine(value => Boolean(value.trim())), type: z.literal('function'),
        function: z.object({ name: z.string().min(1), arguments: z.string().min(1) }).strict(),
      }).strict()).max(1).nullish(),
    }),
  })]),
});

// Validate before the regular decoder discards wire-level fields or canonicalizes IDs.
function decodeReadonlyEnvelope(raw: unknown) {
  const parsed = syntheticEnvelope.safeParse(raw);
  if (!parsed.success) throw new Error('provider-invalid-response');
  const { finish_reason, message } = parsed.data.choices[0];
  validateResponseStop(finish_reason, new Set(['stop', 'tool_calls']), 'openai');
  const call = message.tool_calls?.[0];
  if (call ? finish_reason !== 'tool_calls' : finish_reason !== 'stop' || !message.content?.trim()) {
    throw new Error('provider-invalid-response');
  }
  if (call) {
    try { parseToolArguments(call.function.arguments); }
    catch { throw new Error('synthetic-invalid-call'); }
  }
  return { data: parsed.data, original: call && { id: call.id, name: call.function.name, arguments: call.function.arguments } };
}

const syntheticFailures = new Set([
  'synthetic-invalid-scenario', 'synthetic-invalid-arguments', 'synthetic-invalid-call', 'synthetic-invalid-pair',
  'synthetic-missing-read', 'synthetic-fact-mismatch', 'synthetic-session-failed', 'readonly-max-turns',
  'readonly-request-budget', 'readonly-output-limit', 'readonly-request-timeout', 'readonly-session-timeout',
]);
function syntheticFailure(error: unknown): string {
  if (error instanceof Error && syntheticFailures.has(error.message)) return error.message;
  return redactReadonlyFailure(error);
}

type SyntheticOptions = { scenario: SyntheticScenario; config: ReadonlyModelOptions; transport?: HttpTransport };
type SyntheticSummary = SyntheticResult & { requests: number; evidenceKind: 'done-offline' | 'unverified-transport' };

/** No arbitrary prompt/provider factory escapes this closed synthetic session. */
export async function runSyntheticQA(options: SyntheticOptions): Promise<SyntheticSummary> {
  let requests = 0;
  let failure: string | undefined;
  try {
    const { scenario, config, transport: injected } = options;
    if (scenario !== 'inventory' && scenario !== 'world') throw new Error('synthetic-invalid-scenario');
    if (Object.keys(options).some(k => !['scenario', 'config', 'transport'].includes(k))
      || Object.keys(config).some(k => !['provider', 'model', 'baseUrl', 'allowModelNetwork', 'apiKeyFile'].includes(k))
      || (injected !== undefined && typeof injected?.post !== 'function')) throw new Error('synthetic-invalid-arguments');
    const transport = injected ?? new FetchTransport({ allowModelNetwork: true, maxResponseBytes: MAX_RESPONSE_BYTES });
    const { model, baseUrl } = READONLY_PROVIDER;
    const deadline = performance.now() + 60_000;
    let previous: ToolCall | undefined;
    let receivedAt = 0;
    const bounded: HttpTransport = {
      async post(url, body, _headers, signal) {
        try {
          const started = performance.now();
          const serialized = JSON.stringify({ ...body as object, max_tokens: MAX_OUTPUT_TOKENS });
          if (requests >= 3 || Buffer.byteLength(serialized) > 32768) throw new Error('readonly-request-budget');
          const wire = JSON.parse(serialized);
          if (url !== `${baseUrl}/chat/completions` || wire.model !== model) throw new Error('model-provider-mismatch');
          if (requests) {
            if (!previous) throw new Error('synthetic-invalid-pair');
            assertSyntheticWirePair(scenario, wire, previous);
          }
          const { key } = checkedConfig(config, true);
          if (!injected) assertSecureNetwork();
          if (signal?.aborted || performance.now() >= deadline || performance.now() - started >= MAX_TIMEOUT_MS) {
            throw new Error('provider-request-deadline');
          }
          // Sampling follows the previous response, so its receipt time is a conservative
          // lower bound. Recheck here because credential validation can block synchronously.
          if (requests && performance.now() - receivedAt > OBSERVATION_MAX_AGE_MS) throw new Error('synthetic-invalid-pair');
          // The session can win the abort race even when post never settles.
          signal?.addEventListener('abort', () => { failure ??= 'provider-request-aborted'; }, { once: true });
          requests++;
          const raw = await transport.post(url, wire, injected ? {} : { authorization: `Bearer ${key}` }, signal);
          receivedAt = performance.now();
          if (injected && Buffer.byteLength(JSON.stringify(raw) ?? '') > MAX_RESPONSE_BYTES) throw new Error('provider-response-limit');
          const { data, original } = decodeReadonlyEnvelope(raw);
          previous = original;
          return data;
        } catch (error) {
          failure ??= syntheticFailure(error);
          throw new Error(failure);
        }
      },
    };
    const provider = new OpenAIProvider(bounded, baseUrl, model, undefined, { maxRetriesPerRequest: 0, timeoutMs: MAX_TIMEOUT_MS });
    const result = await runSyntheticSession(provider, scenario);
    return { ...result, requests, evidenceKind: injected ? 'done-offline' : 'unverified-transport' };
  } catch (error) {
    throw Object.assign(new Error(failure ?? syntheticFailure(error)), { requests });
  }
}

function playerCredential(config: ReadonlyModelOptions) {
  if (!config || Object.keys(config).some(key => !['provider', 'model', 'baseUrl', 'allowModelNetwork', 'apiKeyFile'].includes(key))) {
    throw new Error('model-provider-mismatch');
  }
  const { key } = checkedConfig(config, true);
  assertSecureNetwork();
  return key;
}

/** Operator readiness check; never constructs an HTTP client or retains the secret. */
export function validatePlayerReadonly(config: ReadonlyModelOptions): void {
  try { playerCredential(config); }
  catch (error) { throw new Error(redactReadonlyFailure(error)); }
}

type CommissionFailure = 'preflight' | 'transport-unconfirmed' | 'response-invalid' | 'revoked';
const commissionFailures = new WeakMap<object, CommissionFailure>();
type ResponseBoundary = 'empty' | 'utf8' | 'json' | 'envelope' | 'choice' | 'semantic';
const responseBoundaries = new WeakMap<object, ResponseBoundary>();

/** @internal Offline assertions only. Never forward to status, logs, or receipts. */
export function commissionStageForTest(error: unknown): ResponseBoundary | undefined {
  return typeof error === 'object' && error !== null ? responseBoundaries.get(error) : undefined;
}

/** Only local wrapper identity carries a checkpoint. Never inspect a thrown value. */
export function commissionFailure(error: unknown): CommissionFailure | undefined {
  return typeof error === 'object' && error !== null ? commissionFailures.get(error) : undefined;
}

/** The caller must durably spend the commission before entry. No tool execution or follow-up. */
export async function proposeDirtGain(config: ReadonlyModelOptions, question: string, authorized: () => boolean,
  signal: AbortSignal): Promise<'proposed' | 'declined'> {
  let stage: CommissionFailure | undefined = 'preflight';
  let boundary: ResponseBoundary | undefined;
  let decoding: FetchTransport | undefined;
  const checkpoint = (): CommissionFailure | undefined => {
    if (stage === 'transport-unconfirmed' || stage === 'response-invalid') {
      try { if (signal.aborted) return 'revoked'; } catch { return undefined; }
    }
    return stage;
  };
  try {
    if (arguments.length !== 4 || !(signal instanceof AbortSignal)) throw new Error('invalid-request');
    if (signal.aborted) { stage = 'revoked'; throw new Error('invalid-request'); }
    const deadline = performance.now() + MAX_TIMEOUT_MS;
    const { baseUrl, model } = READONLY_PROVIDER;
    const body = commissionBody(question, model, MAX_OUTPUT_TOKENS);
    if (Buffer.byteLength(JSON.stringify(body)) > 32768) throw new Error('invalid-request');
    // Only a complete bounded body reaches this callback (before UTF-8/JSON decoding).
    const transport = new FetchTransport({ allowModelNetwork: true, maxResponseBytes: MAX_RESPONSE_BYTES,
      singleUseBody: true, onResponseBytes: () => { stage = 'response-invalid'; } });
    const runner = new ProviderRequestRunner({ timeoutMs: MAX_TIMEOUT_MS, maxRetriesPerRequest: 0 });
    const check = () => {
      stage = undefined; // A throwing guard is not proof of either revocation or bad model output.
      if (signal.aborted || authorized() !== true || signal.aborted || performance.now() >= deadline) {
        stage = 'revoked';
        throw new Error('revoked');
      }
    };
    decoding = transport;
    const raw = await runner.run(async active => {
      const key = playerCredential(config);
      check(); // credential and TLS validation may have consumed the remaining authorization
      stage = 'transport-unconfirmed';
      return transport.post(`${baseUrl}/chat/completions`, body, { authorization: `Bearer ${key}` }, active);
    }, signal);
    decoding = undefined;
    const envelope = syntheticEnvelope.safeParse(raw);
    if (!envelope.success) { boundary = 'envelope'; throw envelope.error; }
    // Validate the original, not Zod's stripped envelope.
    let result: 'proposed' | 'declined';
    try { result = commissionDecision(raw); }
    catch (error) { boundary = decisionBoundary(error); throw error; }
    check();
    return result;
  } catch (cause) {
    const error = new Error('commission-provider-failed');
    const reason = checkpoint();
    if (reason) commissionFailures.set(error, reason);
    if (reason === 'response-invalid') {
      const failed = decoding ? decodeBoundary(decoding, cause) : boundary;
      if (failed) responseBoundaries.set(error, failed);
    }
    throw error;
  }
}

/** One non-replayable question. The owner of the live sample must reauthorize every POST. */
export function createPlayerReadonlyProvider(config: ReadonlyModelOptions, guard: () => boolean, signal: AbortSignal): {
  provider: ModelProvider; requests: () => number;
} {
  const { baseUrl, model } = READONLY_PROVIDER;
  // A 421 must not initiate a second connection outside the per-POST grant.
  const fetcher = new FetchTransport({ allowModelNetwork: true, maxResponseBytes: MAX_RESPONSE_BYTES, singleUseBody: true });
  const stop = new AbortController();
  const deadline = performance.now() + 60_000;
  const ids = new Set<string>();
  let previous: ToolCall | undefined;
  let question: string | undefined;
  let requests = 0;
  let running = false;
  let finished = false;
  const provider: ModelProvider = {
    cancel: () => stop.abort(),
    async complete(messages, tools, sessionSignal) {
      if (running || finished || requests >= 3) throw new Error('provider-request-aborted');
      running = true;
      try {
        const active = AbortSignal.any(sessionSignal ? [signal, sessionSignal, stop.signal] : [signal, stop.signal]);
        const start = performance.now();
        const remaining = Math.min(MAX_TIMEOUT_MS, Math.floor(deadline - start));
        if (active.aborted || remaining <= 0) throw new Error('provider-request-aborted');
        const expected = expectedPlayerWire(messages, tools, previous, question, model, MAX_OUTPUT_TOKENS);
        const bounded: HttpTransport = {
          async post(url, body, _headers, requestSignal) {
            const encoded = JSON.stringify({ ...body as object, max_tokens: MAX_OUTPUT_TOKENS });
            if (Buffer.byteLength(encoded) > 32768) throw new Error('provider-response-limit');
            const wire = JSON.parse(encoded);
            if (url !== `${baseUrl}/chat/completions` || !isDeepStrictEqual(wire, expected.body)) throw new Error('provider-invalid-response');
            const key = playerCredential(config);
            // A file read can block while the grant expires. Check the exact original
            // sample after I/O; no await between this one-shot gate and fetch.
            if (requestSignal?.aborted || active.aborted || guard() !== true || active.aborted || requestSignal?.aborted
              || performance.now() >= start + remaining) throw new Error('provider-request-aborted');
            requests++;
            const raw = await fetcher.post(url, wire, { authorization: `Bearer ${key}` }, requestSignal);
            const { data, original } = decodeReadonlyEnvelope(raw);
            if (!original && !previous) throw new Error('provider-invalid-response');
            if (original) {
              if (requests === 3 || ids.has(original.id) || !validPlayerCall(original)) throw new Error('provider-invalid-response');
              ids.add(original.id);
            }
            previous = original;
            return data;
          },
        };
        const client = new OpenAIProvider(bounded, baseUrl, model, undefined, { maxRetriesPerRequest: 0, timeoutMs: remaining });
        const response = await client.complete(messages, tools, active);
        if (active.aborted || performance.now() >= start + remaining) throw new Error('provider-request-aborted');
        if (Buffer.byteLength(JSON.stringify(response)) > 2048) throw new Error('provider-response-limit');
        question = expected.question;
        finished = !previous;
        return response;
      } catch (error) {
        finished = true;
        throw new Error(redactReadonlyFailure(error));
      } finally { running = false; }
    },
  };
  return { provider, requests: () => requests };
}
