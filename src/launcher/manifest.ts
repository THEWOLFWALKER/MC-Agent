export type ResourceKind = 'runtime' | 'library' | 'asset' | 'protocol';
export type ResourceSpec = { id: string; kind: ResourceKind; version: string; url: string; bytes: number; sha256: string; etag?: string };
export type ResourceState = 'pending' | 'downloading' | 'paused' | 'verified' | 'blocked-external' | 'failed';
export type ResourceRecord = ResourceSpec & { state: ResourceState; downloaded: number; updatedAt: number; error?: string; content?: Uint8Array };

export function createResourceRecord(spec: ResourceSpec, now = Date.now()): ResourceRecord {
  return { ...spec, state: 'pending', downloaded: 0, updatedAt: now };
}
export function resumeOffset(record: ResourceRecord): number {
  return Math.max(0, Math.min(record.bytes, Math.trunc(record.downloaded)));
}
export function nextRange(record: ResourceRecord): { start: number; end: number } | undefined {
  const start = resumeOffset(record);
  return start >= record.bytes ? undefined : { start, end: record.bytes - 1 };
}
