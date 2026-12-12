import { createHash } from 'node:crypto';
import type { ResourceRecord } from './manifest.js';
import { nextRange } from './manifest.js';

export type DownloadChunk = { bytes: Uint8Array; etag?: string };
export type DownloadTransport = (request: { url: string; start: number; end: number; etag?: string; signal: AbortSignal }) => Promise<DownloadChunk>;
export type DownloadResult = { record: ResourceRecord; bytes?: Uint8Array };

export async function downloadFromSources(record: ResourceRecord, sources: readonly DownloadTransport[], signal = new AbortController().signal): Promise<DownloadResult & { source: number }> {
  for (let source = 0; source < sources.length; source += 1) {
    const result = await downloadResource(record, sources[source], signal);
    if (result.record.state === 'verified' || result.record.state === 'paused') return { ...result, source };
  }
  return { record: { ...record, state: 'failed', error: 'all-sources-failed', updatedAt: Date.now() }, source: Math.max(0, sources.length - 1) };
}

export async function downloadResource(record: ResourceRecord, transport?: DownloadTransport, signal = new AbortController().signal): Promise<DownloadResult> {
  const now = Date.now();
  const range = nextRange(record);
  if (!range && !record.content) return { record: { ...record, state: 'failed', error: 'content-missing', updatedAt: now } };
  if (!transport) return { record: { ...record, state: 'blocked-external', error: 'transport-unavailable', updatedAt: now } };
  if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: now } };
  if (!range) {
    if (!record.content) return { record: { ...record, state: 'failed', error: 'content-missing', updatedAt: now } };
    const digest = createHash('sha256').update(record.content).digest('hex');
    return { record: { ...record, state: digest === record.sha256 ? 'verified' : 'failed', error: digest === record.sha256 ? undefined : 'checksum-mismatch', updatedAt: now } };
  }
  try {
    const chunk = await transport({ url: record.url, ...range, etag: record.etag, signal });
    if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: Date.now() } };
    const etagChanged = !!record.etag && !!chunk.etag && record.etag !== chunk.etag;
    const downloaded = etagChanged ? chunk.bytes.byteLength : record.downloaded + chunk.bytes.byteLength;
    const content = etagChanged ? chunk.bytes : (record.content ? new Uint8Array([...record.content, ...chunk.bytes]) : chunk.bytes);
    const next = { ...record, content, etag: chunk.etag ?? record.etag, downloaded: Math.min(record.bytes, downloaded), updatedAt: Date.now() };
    if (next.downloaded < record.bytes) return { record: { ...next, state: 'paused' }, bytes: chunk.bytes };
    const digest = createHash('sha256').update(next.content ?? chunk.bytes).digest('hex');
    if (digest !== record.sha256 && !etagChanged) return { record: { ...next, state: 'failed', error: 'checksum-mismatch' } };
    return { record: { ...next, state: 'verified' }, bytes: chunk.bytes };
  } catch (error) {
    return { record: { ...record, state: 'failed', error: 'download-failed', updatedAt: Date.now() } };
  }
}
