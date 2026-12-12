import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createResourceRecord } from '../../src/launcher/manifest.js';
import { downloadResource, downloadFromSources } from '../../src/launcher/downloader.js';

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
    const result = await downloadResource({ ...base, downloaded: 3, content:new TextEncoder().encode('old'), etag:'old' }, async () => ({ bytes:fresh, etag:'new' }));
    expect(result.record.state).toBe('verified'); expect(result.record.etag).toBe('new'); expect(result.record.downloaded).toBe(fresh.length); expect(result.record.content).toEqual(fresh);
  });
  it('switches to the next source after a 404 or slower source', async () => {
    const data = new TextEncoder().encode('hello');
    const rec = createResourceRecord({ id:'x', kind:'asset', version:'1', url:'a', bytes:data.length, sha256:createHash('sha256').update(data).digest('hex') });
    const result = await downloadFromSources(rec, [
      async () => { throw Object.assign(new Error('not found'), { code: 'HTTP_404' }); },
      async () => ({ bytes:data, etag:'fast' }),
    ]);
    expect(result.record.state).toBe('verified'); expect(result.source).toBe(1);
  });
  it('rejects a full record without content and blocks without transport', async () => {
    const base = createResourceRecord({ id:'x', kind:'asset', version:'1', url:'x', bytes:1, sha256:'bad' });
    expect((await downloadResource({ ...base, downloaded:1 })).record.error).toBe('content-missing');
    expect((await downloadResource(base)).record.state).toBe('blocked-external');
  });
});
