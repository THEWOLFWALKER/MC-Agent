import { describe, expect, it } from 'vitest';
import { createResourceRecord } from '../../src/launcher/manifest.js';
import { downloadResource } from '../../src/launcher/downloader.js';

describe('offline launcher resume', () => {
  it('uses range, pauses, then verifies a complete resource with injected transport', async () => {
    const data = new TextEncoder().encode('hello');
    const digest = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
    const base = createResourceRecord({ id: 'x', kind: 'library', version: '1', url: 'loopback://x', bytes: data.length, sha256: digest });
    const calls: number[] = [];
    const first = await downloadResource({ ...base, downloaded: 2, content: data.slice(0, 2) }, async req => { calls.push(req.start); return { bytes: data.slice(req.start) }; });
    expect(calls).toEqual([2]); expect(first.record.state).toBe('verified');
  });
  it('blocks without a transport', async () => { const r = await downloadResource(createResourceRecord({ id:'x', kind:'asset', version:'1', url:'x', bytes:1, sha256:'x' })); expect(r.record.state).toBe('blocked-external'); });
});
