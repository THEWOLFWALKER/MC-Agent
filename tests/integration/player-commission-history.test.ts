import { afterEach, expect, test, vi } from 'vitest';
import { api, hasPairToken } from '../../web/src/api.js';

const source = { serverProfileId: 'minecraft-26.1-candidate', accountId: 'Fixture', worldGenerationId: 'local',
  dimension: 'minecraft:overworld', connectionEpoch: 'first', bodyEpoch: 'body' };
const requestId = '90ea5f2d-2573-43ba-9247-46bfba291922';
afterEach(() => vi.unstubAllGlobals());

test('a reopened page can query the same-origin record without acquiring write authority', async () => {
  const record = { state: 'pending', requestId };
  const fetch = vi.fn(async () => Response.json(record));
  vi.stubGlobal('fetch', fetch);
  expect(hasPairToken()).toBe(false);
  await expect(api.commission()).resolves.toEqual(record);
  expect(fetch).toHaveBeenCalledWith('/api/v1/player-commission', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  expect(hasPairToken()).toBe(false);
  for (const post of [{ path: 'propose', question: 'fixture' }, { path: 'approve', previewId: 'f35af88c-5c46-43d4-a308-200de33596fb' }, { path: 'cancel' }] as const) {
    await expect(api.commission(undefined, { ...post, requestId, source })).rejects.toMatchObject({ status: 401 });
  }
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each([401, 403])('rejects the record on HTTP %i without retrying', async status => {
  const fetch = vi.fn(async () => Response.json({state:'pending', requestId}, {status}));
  vi.stubGlobal('fetch', fetch);
  await expect(api.commission()).rejects.toMatchObject({ code: 'commission-refused', status });
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(api.commission(AbortSignal.abort())).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});
