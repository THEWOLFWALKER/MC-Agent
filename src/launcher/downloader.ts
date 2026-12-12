import { createHash } from 'node:crypto';
import type { ResourceRecord } from './manifest.js';
import { nextRange } from './manifest.js';

export type DownloadChunk = { bytes: Uint8Array; etag?: string };
export type DownloadTransport = (request: { url: string; start: number; end: number; etag?: string; signal: AbortSignal }) => Promise<DownloadChunk>;
export type DownloadResult = { record: ResourceRecord; bytes?: Uint8Array };

export async function downloadResource(record: ResourceRecord, transport?: DownloadTransport, signal = new AbortController().signal): Promise<DownloadResult> {
  const now = Date.now();
  if (!transport) return { record: { ...record, state: 'blocked-external', error: 'transport-unavailable', updatedAt: now } };
  if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: now } };
  const range = nextRange(record);
  if (!range) return { record: { ...record, state: 'verified', updatedAt: now } };
  try {
    const chunk = await transport({ url: record.url, ...range, etag: record.etag, signal });
    if (signal.aborted) return { record: { ...record, state: 'paused', error: 'aborted', updatedAt: Date.now() } };
    const etagChanged = !!record.etag && !!chunk.etag && record.etag !== chunk.etag;
    const downloaded = etagChanged ? chunk.bytes.byteLength : record.downloaded + chunk.bytes.byteLength;
    const content = record.content ? new Uint8Array([...record.content, ...chunk.bytes]) : chunk.bytes;
    const next = { ...record, content, etag: chunk.etag ?? record.etag, downloaded: Math.min(record.bytes, downloaded), updatedAt: Date.now() };
    if (next.downloaded < record.bytes) return { record: { ...next, state: 'paused' }, bytes: chunk.bytes };
    const digest = createHash('sha256').update(next.content ?? chunk.bytes).digest('hex');
    if (digest !== record.sha256 && !etagChanged) return { record: { ...next, state: 'failed', error: 'checksum-mismatch' } };
    return { record: { ...next, state: 'verified' }, bytes: chunk.bytes };
  } catch (error) {
    return { record: { ...record, state: 'failed', error: error instanceof Error ? error.message : 'download-failed', updatedAt: Date.now() } };
  }
}
