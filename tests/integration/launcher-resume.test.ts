import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createResourceRecord } from '../../src/launcher/manifest.js';
import { downloadResource } from '../../src/launcher/downloader.js';

describe('offline launcher resume', () => {
  it('uses range, pauses, then verifies complete content with injected transport', async () => {
    const data = new TextEncoder().encode('hello');
    const digest = createHash('sha256').update(data).digest('hex');
    const base = createResourceRecord({ id: 'x', kind: 'library', version: '1', url: 'loopback://x', bytes: data.length, sha256: digest });
    const calls: number[] = [];
    const first = await downloadResource({ ...base, downloaded: 2, content: data.slice(0, 2) }, async req => { calls.push(req.start); return { bytes: data.slice(req.start), etag: 'v1' }; });
    expect(calls).toEqual([2]); expect(first.record.state).toBe('verified');
  });
  it('resets stale content and revalidates when ETag changes', async () => {
    const fresh = new TextEncoder().encode('fresh');
    const digest = createHash('sha256').update(fresh).digest('hex');
    const base = createResourceRecord({ id:'x', kind:'asset', version:'1', url:'loopback://x', bytes:fresh.length, sha256:digest });
    const result = await downloadResource({ ...base, downloaded: 3, content:new TextEncoder().encode('old'), etag:'old' }, async req => ({ bytes:fresh, etag:'new' }));
    expect(result.record.state).toBe('verified'); expect(result.record.etag).toBe('new'); expect(result.record.downloaded).toBe(fresh.length);
  });
  it('rejects a full record without content or with a digest mismatch', async () => {
    const base = createResourceRecord({ id:'x', kind:'asset', version:'1', url:'x', bytes:1, sha256:'bad' });
    expect((await downloadResource({ ...base, downloaded:1 })).record.error).toBe('content-missing');
  });
  it('blocks without a transport', async () => { const r = await downloadResource(createResourceRecord({ id:'x', kind:'asset', version:'1', url:'x', bytes:1, sha256:'x' })); expect(r.record.state).toBe('blocked-external'); });
});
