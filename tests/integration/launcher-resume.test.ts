import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createResourceRecord, type ResourceSpec } from '../../src/launcher/manifest.js';
import { downloadResource, downloadFromSources, type DownloadChunk, type DownloadRequest, type DownloadTransport, type SourceTransport } from '../../src/launcher/downloader.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const spec = (over: Partial<ResourceSpec> = {}): ResourceSpec => ({ id: 'x', kind: 'library', version: '1', url: 'loopback://x', bytes: 5, sha256: sha(new TextEncoder().encode('hello')), ...over });

/** Deterministic manual clock: time only moves when the test says so; timeout fires on the next macrotask. */
class ManualClock {
  private t = 1000;
  now = () => this.t;
  advance = (ms: number) => { this.t += ms; };
  timeout = () => new Promise<void>(resolve => setTimeout(resolve, 0));
}

const PROBE_BYTES = 64 * 1024;

/** Build a source whose probe reports `bytes` after `elapsedMs`, and whose download returns `payload`. */
function source(label: string, payload: Uint8Array, opts: { url?: string; official?: boolean; probeBytes?: number; probeMs?: number; notFound?: boolean; probe?: SourceTransport['probe'] } = {}): SourceTransport {
  const url = opts.url ?? label;
  return {
    url,
    official: opts.official,
    probe: opts.probe ?? (async () => { if (opts.notFound) throw Object.assign(new Error('404'), { code: 'HTTP_404' }); return { bytes: opts.probeBytes ?? 1024, elapsedMs: opts.probeMs ?? 100 }; }),
    download: async (req: DownloadRequest): Promise<DownloadChunk> => {
      if (opts.notFound) throw Object.assign(new Error('not found'), { code: 'HTTP_404' });
      return { bytes: payload.slice(req.start), etag: label };
    },
  };
}

describe('offline launcher resume (single transport)', () => {
  it('uses range, pauses, then verifies complete content', async () => {
    const data = new TextEncoder().encode('hello');
    const base = createResourceRecord(spec({ bytes: data.length, sha256: sha(data) }));
    const calls: number[] = [];
    const first = await downloadResource({ ...base, downloaded: 2, content: data.slice(0, 2) }, async req => { calls.push(req.start); return { bytes: data.slice(req.start), etag: 'v1' }; });
    expect(calls).toEqual([2]); expect(first.record.state).toBe('verified');
  });

  it('refetches from offset 0 on ETag change and revalidates', async () => {
    const fresh = new TextEncoder().encode('fresh');
    const base = createResourceRecord(spec({ kind: 'asset', bytes: fresh.length, sha256: sha(fresh) }));
    const calls: number[] = [];
    const result = await downloadResource({ ...base, downloaded: 3, content: new TextEncoder().encode('old'), etag: 'old' }, async req => { calls.push(req.start); return { bytes: req.start === 0 ? fresh : req.start === 3 ? new TextEncoder().encode('SH') : new TextEncoder().encode('x'), etag: 'new' }; });
    expect(result.record.state).toBe('verified');
    expect(result.record.etag).toBe('new');
    expect(result.record.downloaded).toBe(fresh.length);
    expect(result.record.content).toEqual(fresh);
    // first request at the resume offset, then a full refetch from 0 after the ETag changed.
    expect(calls).toEqual([3, 0]);
  });

  it('never claims verification when an ETag-changed refetch has the wrong digest', async () => {
    const good = new TextEncoder().encode('good');
    const base = createResourceRecord(spec({ bytes: good.length, sha256: sha(good), etag: 'old' }));
    let call = 0;
    const result = await downloadResource({ ...base, downloaded: 2, content: new TextEncoder().encode('ol'), etag: 'old' }, async () => {
      call += 1;
      if (call === 1) return { bytes: new TextEncoder().encode('SH'), etag: 'new' };
      return { bytes: new TextEncoder().encode('nope'), etag: 'new' };
    });
    expect(result.record.state).toBe('failed');
    expect(result.record.error).toBe('checksum-mismatch');
  });

  it.each(['download', 'etag-reset', 'cached'] as const)('rejects excess bytes even with a matching digest: %s', async mode => {
    const bytes = new TextEncoder().encode('hello');
    const base = createResourceRecord(spec({ bytes: 4 }));
    const record = mode === 'cached' ? { ...base, downloaded: 4, content: bytes }
      : mode === 'etag-reset' ? { ...base, downloaded: 1, content: bytes.slice(0, 1), etag: 'old' } : base;
    const result = await downloadResource(record, async req => ({ bytes: req.start ? bytes.slice(1, 4) : bytes, etag: 'new' }));
    expect(result.record).toMatchObject({ state: 'failed', error: 'size-mismatch' });
  });

  it('rejects a full record without content and blocks without transport', async () => {
    const base = createResourceRecord(spec({ kind: 'asset', bytes: 1, sha256: 'bad' }));
    expect((await downloadResource({ ...base, downloaded: 1 })).record.error).toBe('content-missing');
    expect((await downloadResource(base)).record.state).toBe('blocked-external');
  });
});

describe('multi-source speed probing (P3.3 / P7.1)', () => {
  const bytes = new TextEncoder().encode('x'.repeat(64));
  const record = () => createResourceRecord(spec({ kind: 'library', url: 'official', bytes: bytes.length, sha256: sha(bytes) }));

  it.each([0, 1])('preserves the bare fallback at index %i in a mixed source list', async index => {
    const urls: string[] = [];
    const bare: DownloadTransport = async req => { urls.push(req.url); return { bytes }; };
    const mirror = { ...source('mirror', bytes), download: async () => { throw new Error('404'); } };
    const result = await downloadFromSources(record(), index === 0 ? [bare, mirror] : [mirror, bare]);
    expect(result).toMatchObject({ source: index, record: { state: 'verified' } });
    expect(urls).toEqual(['official']);
  });

  it('does not start a queued probe after immediate cancellation', async () => {
    const controller = new AbortController();
    let calls = 0;
    const first = source('mirror', bytes, { probe: async () => { calls++; return { bytes: 1, elapsedMs: 1 }; } });
    const result = downloadFromSources(record(), [first, source('other', bytes)], controller.signal);
    controller.abort();
    expect((await result).record.state).toBe('paused');
    expect(calls).toBe(0);
  });

  it('drops the stale validator from both the full retry and its untagged response', async () => {
    const validators: Array<string | undefined> = [];
    const result = await downloadResource({ ...record(), downloaded: 1, content: bytes.slice(0, 1), etag: 'old' }, async req => {
      validators.push(req.etag);
      return req.start ? { bytes: bytes.slice(1), etag: 'new' } : { bytes };
    });
    expect(result.record.state).toBe('verified');
    expect(validators).toEqual(['old', undefined]);
    expect(result.record.etag).toBeUndefined();
  });

  it('probes every candidate serially, using the first 64 KiB window, before any download', async () => {
    const clock = new ManualClock();
    const big = new Uint8Array(PROBE_BYTES * 3).fill(7);
    const bigRecord = () => createResourceRecord(spec({ kind: 'library', url: 'official', bytes: big.length, sha256: sha(big) }));
    const order: string[] = [];
    const windows: Array<{ url: string; start: number; end: number }> = [];
    const mk = (label: string, probeMs: number) => source(label, big, { url: `https://${label}`, probeMs, probe: async req => { order.push(label); windows.push({ url: req.url, start: req.start, end: req.end }); return { bytes: 4096, elapsedMs: probeMs }; } });
    const result = await downloadFromSources(bigRecord(), [mk('a', 200), mk('b', 100)], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
    expect(order).toEqual(['a', 'b']);
    expect(windows).toEqual([
      { url: 'https://a', start: 0, end: PROBE_BYTES - 1 },
      { url: 'https://b', start: 0, end: PROBE_BYTES - 1 },
    ]);
    expect(result.record.state).toBe('verified');
  });

  it('orders sources by descending measured rate and downloads from the same candidate URL', async () => {
    const clock = new ManualClock();
    const used: Array<{ label: string; url: string; start: number }> = [];
    const mk = (label: string, probeMs: number) => source(label, bytes, { url: `https://${label}`, probeMs });
    const slow = mk('slow', 400); const fast = mk('fast', 50);
    // wrap downloads to observe the exact bound URL and range.
    const wrap = (s: SourceTransport, label: string): SourceTransport => ({ ...s, download: async req => { used.push({ label, url: req.url, start: req.start }); return s.download(req); } });
    const result = await downloadFromSources(record(), [wrap(slow, 'slow'), wrap(fast, 'fast')], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
    expect(result.source).toBe(1);
    expect(used[0]).toEqual({ label: 'fast', url: 'https://fast', start: 0 });
    expect(result.record.state).toBe('verified');
  });

  it('breaks rate ties toward the official source', async () => {
    const clock = new ManualClock();
    const used: string[] = [];
    const mk = (label: string, official: boolean) => { const s = source(label, bytes, { url: `https://${label}`, official, probeMs: 100 }); return { ...s, download: async (req: DownloadRequest) => { used.push(label); return s.download(req); } }; };
    const result = await downloadFromSources(record(), [mk('mirror', false), mk('official', true)], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
    expect(used[0]).toBe('official');
  });

  it('switches to the next ranked source after a 404, then verifies', async () => {
    const clock = new ManualClock();
    const attempts: string[] = [];
    const mk = (label: string, downloadNotFound: boolean) => {
      const s = source(label, bytes, { url: `https://${label}`, probeMs: 80 });
      return { ...s, download: async (req: DownloadRequest): Promise<DownloadChunk> => { attempts.push(label); if (downloadNotFound) throw Object.assign(new Error('not found'), { code: 'HTTP_404' }); return s.download(req); } };
    };
    const result = await downloadFromSources(record(), [mk('a', true), mk('b', false)], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
    expect(result.record.state).toBe('verified');
    expect(result.source).toBe(1);
    expect(attempts).toEqual(['a', 'b']);
  });

  it('bounds a probe that never resolves with the 3s cap, aborts the child request, then advances', async () => {
    const clock = new ManualClock();
    let hangAborted = false;
    const hang: SourceTransport = { url: 'https://hang', official: true, probe: req => new Promise(() => { req.signal.addEventListener('abort', () => { hangAborted = true; }, { once: true }); }), download: async () => ({ bytes, etag: 'hang' }) };
    const good = source('mirror', bytes, { url: 'https://mirror', probeMs: 100 });
    const result = await downloadFromSources(record(), [hang, good], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
    expect(hangAborted).toBe(true);
    expect(result.record.state).toBe('verified');
    expect(result.source).toBe(1);
  });

  it('does not cap a large download with the 3s probe timeout', async () => {
    const clock = new ManualClock();
    const download = async (req: DownloadRequest): Promise<DownloadChunk> => { clock.advance(10_000); return { bytes: bytes.slice(req.start), etag: 'slow' }; };
    const s: SourceTransport = { url: 'https://slow', probe: async () => ({ bytes: 1024, elapsedMs: 100 }), download };
    const result = await downloadFromSources(record(), [s, source('other', bytes, { url: 'https://other', probeMs: 200 })], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
    // slow finished after >3s of clock time but must not be treated as a timeout.
    expect(result.record.state).toBe('verified');
    expect(result.source).toBe(0);
  });

  it('exits at once on parent cancel even when the download transport never responds', async () => {
    const clock = new ManualClock();
    const controller = new AbortController();
    const hang: SourceTransport = { url: 'https://hang', probe: async () => ({ bytes: 1024, elapsedMs: 50 }), download: () => new Promise<DownloadChunk>(() => {}) };
    const pending = downloadFromSources(record(), [hang], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout }, signal: controller.signal });
    controller.abort();
    const result = await pending;
    expect(result.record.state).toBe('paused');
  });

  it('cancels before probing when the signal is already aborted', async () => {
    const clock = new ManualClock();
    const controller = new AbortController();
    controller.abort();
    const probed: string[] = [];
    const a: SourceTransport = { url: 'https://a', official: true, probe: req => { probed.push('a'); return Promise.resolve({ bytes: 1, elapsedMs: 5 }); }, download: async () => ({ bytes, etag: 'a' }) };
    const result = await downloadFromSources(record(), [a], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout }, signal: controller.signal });
    expect(probed).toEqual([]);
    expect(result.record.state).toBe('paused');
  });

  it('stops before downloading when aborted mid-probe', async () => {
    const clock = new ManualClock();
    const controller = new AbortController();
    const a: SourceTransport = { url: 'https://a', official: true, probe: async () => { controller.abort(); return { bytes: 1, elapsedMs: 5 }; }, download: async () => ({ bytes, etag: 'a' }) };
    const used: string[] = [];
    const b: SourceTransport = { url: 'https://b', probe: async () => ({ bytes: 1, elapsedMs: 5 }), download: async () => { used.push('b'); return { bytes, etag: 'b' }; } };
    const result = await downloadFromSources(record(), [a, b], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout }, signal: controller.signal });
    expect(used).toEqual([]);
    expect(result.record.state).toBe('paused');
  });

  it('marks a single source as single, skips probing, and still verifies', async () => {
    const clock = new ManualClock();
    const only = source('only', bytes, { url: 'https://only', probeMs: 500 });
    const result = await downloadFromSources(record(), [only], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
    expect(result.single).toBe(true);
    expect(result.probed).toEqual([]);
    expect(result.record.state).toBe('verified');
  });

  it('selects a source per resource kind (runtime / library / asset) independently', async () => {
    const clock = new ManualClock();
    const kinds = ['runtime', 'library', 'asset'] as const;
    const selected: Array<{ kind: string; source: number }> = [];
    for (const kind of kinds) {
      const payload = new TextEncoder().encode(kind);
      const rec = createResourceRecord(spec({ id: kind, kind, url: kind, bytes: payload.length, sha256: sha(payload) }));
      const official = source(`official-${kind}`, payload, { url: `https://official/${kind}`, official: true, probeMs: 300 });
      const mirror = source(`mirror-${kind}`, payload, { url: `https://mirror/${kind}`, probeMs: 50 });
      const r = await downloadFromSources(rec, [official, mirror], { clock: { now: clock.now, timeoutMs: 3000, timeout: clock.timeout } });
      expect(r.record.state).toBe('verified');
      selected.push({ kind, source: r.source });
    }
    expect(selected).toEqual([{ kind: 'runtime', source: 1 }, { kind: 'library', source: 1 }, { kind: 'asset', source: 1 }]);
  });
});

describe('legacy transport-array compatibility', () => {
  it('keeps the original sequential bare-transport fallback', async () => {
    const data = new TextEncoder().encode('hello');
    const rec = createResourceRecord(spec({ kind: 'asset', url: 'a', bytes: data.length, sha256: sha(data) }));
    const result = await downloadFromSources(rec, [
      async () => { throw Object.assign(new Error('not found'), { code: 'HTTP_404' }); },
      async () => ({ bytes: data, etag: 'fast' }),
    ]);
    expect(result.record.state).toBe('verified');
    expect(result.source).toBe(1);
  });

  it('accepts an AbortSignal in the legacy positional argument', async () => {
    const data = new TextEncoder().encode('hello');
    const rec = createResourceRecord(spec({ kind: 'asset', url: 'a', bytes: data.length, sha256: sha(data) }));
    const controller = new AbortController();
    controller.abort();
    const result = await downloadFromSources(rec, [async () => ({ bytes: data })], controller.signal);
    expect(result.record.state).toBe('paused');
  });
});
