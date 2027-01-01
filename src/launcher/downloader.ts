import { createHash } from 'node:crypto';
import type { ResourceRecord } from './manifest.js';
import { nextRange } from './manifest.js';

export type DownloadChunk = { bytes: Uint8Array; etag?: string };
export type DownloadRequest = { url: string; start: number; end: number; etag?: string; signal: AbortSignal };
export type DownloadTransport = (request: DownloadRequest) => Promise<DownloadChunk>;
export type DownloadResult = { record: ResourceRecord; bytes?: Uint8Array };

export type ProbeRequest = { url: string; start: number; end: number; signal: AbortSignal };
export type ProbeResult = { bytes: number; elapsedMs: number };

/**
 * One authorized source. `probe` measures the first bounded window of the same `url` that
 * `download` will fetch from — there is no separate pool, so a probe and its download can
 * never be mismatched by label/index.
 */
export type SourceTransport = {
  url: string;
  official?: boolean;
  probe?: (request: ProbeRequest) => Promise<ProbeResult>;
  download: DownloadTransport;
};

export type Clock = { now: () => number; timeoutMs?: number; timeout?: (ms: number) => Promise<void> };
export type SourceSelectionOptions = { signal?: AbortSignal; clock?: Clock; probeBytes?: number };
export type ProbedSource = { url: string; official: boolean; ok: boolean; rate: number; bytes: number; elapsedMs: number; error?: string };
export type SourceSelectionResult = DownloadResult & { source: number; single: boolean; probed: ProbedSource[] };

const DEFAULT_PROBE_BYTES = 64 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 3000;
const TIMEOUT = Symbol('timeout');
const ABORTED = Symbol('aborted');

function isAbortSignal(value: unknown): value is AbortSignal {
  return !!value && typeof value === 'object' && typeof (value as AbortSignal).aborted === 'boolean' && typeof (value as AbortSignal).addEventListener === 'function';
}

function makeTimer(clock: Clock | undefined, ms: number): { wait: Promise<void>; clear: () => void } {
  if (clock?.timeout) return { wait: clock.timeout(ms), clear: () => {} };
  let handle: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<void>(resolve => { handle = setTimeout(resolve, ms); });
  return { wait, clear: () => { if (handle !== undefined) clearTimeout(handle); } };
}

/** Resolve as ABORTED the instant the signal fires; callers may drop a transport that ignores it. */
async function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  if (signal.aborted) return ABORTED;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<typeof ABORTED>(resolve => { onAbort = () => resolve(ABORTED); signal.addEventListener('abort', onAbort, { once: true }); });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function runProbe(source: SourceTransport, record: ResourceRecord, probeBytes: number, clock: Clock | undefined, timeoutMs: number, parent: AbortSignal): Promise<ProbedSource> {
  const base = { url: source.url, official: !!source.official };
  const started = clock?.now() ?? Date.now();
  const elapsed = () => (clock?.now() ?? Date.now()) - started;
  if (!source.probe) return { ...base, ok: true, rate: 0, bytes: 0, elapsedMs: 0 };
  if (parent.aborted) return { ...base, ok: false, rate: 0, bytes: 0, elapsedMs: 0, error: 'aborted' };
  // The probe owns a child controller so a timeout aborts just this sub-request and its timer is cleared.
  const child = new AbortController();
  const onParentAbort = () => child.abort();
  parent.addEventListener('abort', onParentAbort, { once: true });
  const window = Math.max(1, Math.min(probeBytes, record.bytes > 0 ? record.bytes : probeBytes));
  const timer = makeTimer(clock, timeoutMs);
  try {
    const probePromise = Promise.resolve().then(() => {
      child.signal.throwIfAborted();
      return source.probe!({ url: source.url, start: 0, end: window - 1, signal: child.signal });
    });
    const raced = await Promise.race([
      probePromise.then(value => ({ kind: 'ok' as const, value }), () => ({ kind: 'err' as const })),
      timer.wait.then(() => ({ kind: 'timeout' as const })),
      new Promise<{ kind: 'aborted' }>(resolve => child.signal.addEventListener('abort', () => resolve({ kind: 'aborted' }), { once: true })),
    ]);
    if (raced.kind === 'aborted') return { ...base, ok: false, rate: 0, bytes: 0, elapsedMs: elapsed(), error: 'aborted' };
    if (raced.kind === 'timeout') { child.abort(); return { ...base, ok: false, rate: 0, bytes: 0, elapsedMs: timeoutMs, error: 'probe-timeout' }; }
    if (raced.kind === 'err') return { ...base, ok: false, rate: 0, bytes: 0, elapsedMs: elapsed(), error: 'probe-failed' };
    const value = raced.value;
    const bytes = Math.max(0, Number(value.bytes) || 0);
    const elapsedMs = value.elapsedMs ?? elapsed();
    return { ...base, ok: bytes > 0, rate: bytes > 0 ? bytes / Math.max(elapsedMs, 1e-6) : 0, bytes, elapsedMs };
  } catch {
    return { ...base, ok: false, rate: 0, bytes: 0, elapsedMs: elapsed(), error: 'probe-failed' };
  } finally {
    timer.clear();
    parent.removeEventListener('abort', onParentAbort);
  }
}

function rankAscendingLeft(probed: readonly ProbedSource[]): ProbedSource[] {
  return probed.slice().sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    if (a.ok && b.ok) {
      if (b.rate !== a.rate) return b.rate - a.rate;
      if (a.official !== b.official) return a.official ? -1 : 1;
    }
    return 0;
  });
}

export async function downloadFromSources(
  record: ResourceRecord,
  sources: readonly (DownloadTransport | SourceTransport)[],
  options: SourceSelectionOptions | AbortSignal = {},
): Promise<SourceSelectionResult> {
  const opts: SourceSelectionOptions = isAbortSignal(options) ? { signal: options } : options;
  const signal = opts.signal ?? new AbortController().signal;
  const stamp = () => opts.clock?.now() ?? Date.now();
  const single = sources.length === 1;

  if (sources.length === 0) return { record: { ...record, state: 'failed', error: 'all-sources-failed', updatedAt: stamp() }, source: 0, single, probed: [] };

  // Legacy form: a bare array of transports without metadata keeps the original sequential fallback.
  if (sources.every(source => typeof source === 'function')) {
    const transports = sources as readonly DownloadTransport[];
    let last: SourceSelectionResult | undefined;
    for (let index = 0; index < transports.length; index += 1) {
      if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: stamp() }, source: index, single, probed: [] };
      const outcome = await raceSignal(downloadResource(record, transports[index], signal), signal);
      if (outcome === ABORTED) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: stamp() }, source: index, single, probed: [] };
      if (outcome.record.state === 'verified' || outcome.record.state === 'paused') return { ...outcome, source: index, single, probed: [] };
      last = { ...outcome, source: index, single, probed: [] };
    }
    return last ?? { record: { ...record, state: 'failed', error: 'all-sources-failed', updatedAt: stamp() }, source: transports.length - 1, single, probed: [] };
  }

  const candidates = sources.map((source, index) => ({
    index, source: typeof source === 'function' ? { url: record.url, download: source } : source,
  }));
  const probeBytes = opts.probeBytes ?? DEFAULT_PROBE_BYTES;
  const timeoutMs = opts.clock?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  let ordered = candidates;
  const probed: ProbedSource[] = [];
  if (!single) {
    // Probe every candidate serially — never concurrently — before downloading anything.
    for (const { source: candidate, index } of candidates) {
      probed.push(await runProbe(candidate, record, probeBytes, opts.clock, timeoutMs, signal));
      if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: stamp() }, source: index, single, probed };
    }
    // Keep ranked order; a candidate without metadata probe stays after ranked ones in stable order.
    const ranked = rankAscendingLeft(probed);
    ordered = ranked.map(outcome => candidates[probed.indexOf(outcome)]).filter(Boolean);
    if (ordered.length !== candidates.length) ordered = candidates; // safety: never lose a source
  }

  let last: SourceSelectionResult | undefined;
  for (const { source: candidate, index } of ordered) {
    if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: stamp() }, source: index, single, probed };
    // The download is NOT capped by the probe timeout; only the parent signal may interrupt it,
    // and it must exit at once even if the transport never honours the signal.
    const outcome = await raceSignal(downloadResource({ ...record, url: candidate.url }, candidate.download, signal), signal);
    if (outcome === ABORTED) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: stamp() }, source: index, single, probed };
    if (outcome.record.state === 'verified' || outcome.record.state === 'paused') return { ...outcome, source: index, single, probed };
    last = { ...outcome, source: index, single, probed };
  }
  return last ?? { record: { ...record, state: 'failed', error: 'all-sources-failed', updatedAt: stamp() }, source: Math.max(0, candidates.length - 1), single, probed };
}

export async function downloadResource(record: ResourceRecord, transport?: DownloadTransport, signal = new AbortController().signal): Promise<DownloadResult> {
  const now = Date.now();
  const range = nextRange(record);
  if (!range && !record.content) return { record: { ...record, state: 'failed', error: 'content-missing', updatedAt: now } };
  if (!transport) return { record: { ...record, state: 'blocked-external', error: 'transport-unavailable', updatedAt: now } };
  if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: now } };
  const sizeMismatch = (): DownloadResult => ({ record: { ...record, state: 'failed', error: 'size-mismatch', updatedAt: Date.now() } });
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 0 || record.downloaded > record.bytes
    || (record.content?.byteLength ?? 0) !== record.downloaded) return sizeMismatch();
  if (!range) {
    if (!record.content) return { record: { ...record, state: 'failed', error: 'content-missing', updatedAt: now } };
    const digest = createHash('sha256').update(record.content).digest('hex');
    return { record: { ...record, state: digest === record.sha256 ? 'verified' : 'failed', error: digest === record.sha256 ? undefined : 'checksum-mismatch', updatedAt: now } };
  }
  try {
    let chunk = await transport({ url: record.url, ...range, etag: record.etag, signal });
    if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: Date.now() } };
    if (record.etag && chunk.etag && record.etag !== chunk.etag) {
      // ETag changed: discard the stale prefix and re-fetch the whole resource from offset 0.
      chunk = await transport({ url: record.url, start: 0, end: record.bytes - 1, signal });
      if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: Date.now() } };
      const content = chunk.bytes;
      if (content.byteLength > record.bytes) return sizeMismatch();
      const next = { ...record, content, etag: chunk.etag, downloaded: content.byteLength, updatedAt: Date.now() };
      if (next.downloaded < record.bytes) return { record: { ...next, state: 'paused' }, bytes: chunk.bytes };
      const digest = createHash('sha256').update(content).digest('hex');
      if (digest !== record.sha256) return { record: { ...next, state: 'failed', error: 'checksum-mismatch' } };
      return { record: { ...next, state: 'verified' }, bytes: chunk.bytes };
    }
    if (chunk.bytes.byteLength > record.bytes - record.downloaded) return sizeMismatch();
    const content = record.content ? new Uint8Array([...record.content, ...chunk.bytes]) : chunk.bytes;
    const next = { ...record, content, etag: chunk.etag ?? record.etag, downloaded: content.byteLength, updatedAt: Date.now() };
    if (next.downloaded < record.bytes) return { record: { ...next, state: 'paused' }, bytes: chunk.bytes };
    const digest = createHash('sha256').update(next.content ?? chunk.bytes).digest('hex');
    if (digest !== record.sha256) return { record: { ...next, state: 'failed', error: 'checksum-mismatch' } };
    return { record: { ...next, state: 'verified' }, bytes: chunk.bytes };
  } catch {
    return { record: { ...record, state: 'failed', error: 'download-failed', updatedAt: Date.now() } };
  }
}
