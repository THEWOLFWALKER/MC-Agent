import { afterEach, expect, test, vi } from 'vitest';
import { api, forgetLandmark, hasLandmarkGrant, inventoryProfile, landmarkLease, landmarkResult, pair } from '../../web/src/api.js';
import { parseView, valid, previewLease, type Selection, type SetupView } from '../../web/src/setup/protocol.js';

const context = { serverProfileId: inventoryProfile, accountId: 'Player', worldGenerationId: 'demo',
  dimension: 'minecraft:overworld', connectionEpoch: 'a', bodyEpoch: 'b' };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test.each(['forget','replace'])('late successful pairing cannot revive the old landmark grant after %s', async event => {
  const storage = new Map();
  vi.stubGlobal('sessionStorage',{getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  let resolve!: (res: Response) => void;
  const late = new Promise<Response>(done => { resolve = done; });
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(late);
  vi.stubGlobal('fetch', fetch);
  const pending = pair('old');
  if (event === 'forget') forgetLandmark();
  else {
    fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'d'.repeat(48),landmarkToken:'b'.repeat(48)}));
    await pair('new');
  }
  resolve(Response.json({paired:true,expiresInMs:60000,csrfToken:'e'.repeat(48),landmarkToken:'a'.repeat(48)}));
  await expect(pending).rejects.toThrow('pair-superseded');
  expect(hasLandmarkGrant()).toBe(event === 'replace');
  expect(storage.get('furevercraft.csrf')).toBe(event === 'replace' ? 'd'.repeat(48) : undefined);
});

test('timeout during response parsing invalidates the late result even if the page is still open', async () => {
  const storage = new Map();
  vi.stubGlobal('sessionStorage',{getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'d'.repeat(48),landmarkToken:'b'.repeat(48)}));
  vi.stubGlobal('fetch', fetch);
  await pair('fixture');
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
  const reply = Response.json({});
  vi.spyOn(reply,'json').mockImplementation(async () => { timeout.abort(); return {state:'saved'}; });
  fetch.mockResolvedValueOnce(reply);
  await expect(api.landmark('save', context, new AbortController().signal)).rejects.toThrow();
});

test.each([true,false])('hidden opt-in preview cancels once, including a late ticket (late: %s)', late => {
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch',fetch);
  const ticket='1'.repeat(48), session='2'.repeat(48);
  const lease=previewLease(session);
  if (late) lease.hide();
  expect(lease.receive(ticket)).toBe(!late);
  lease.hide(); lease.hide();
  expect(lease.consume(ticket)).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/setup/v1/cancel',expect.objectContaining({method:'POST', keepalive:true,
    headers:expect.objectContaining({'x-setup-session':session}),body:JSON.stringify({ticket})}));
  const started=previewLease(session);
  started.receive(ticket);expect(started.consume(ticket)).toBe(true);
  started.hide();expect(fetch).toHaveBeenCalledTimes(1);
});

test('inventory opt-in is exact, preview-bound and never present in saved settings', () => {
  const saved: Selection = { version:'26.1', auth:'offline', port:25565, username:'Local', world:'world', mode:'inventory', approach:false };
  const enabled = { ...saved, landmark:true } as const;
  const idle: SetupView = { phase:'idle', port:25565, modelAvailable:true, saved };
  const preview: SetupView = { ...idle, phase:'preview', preview:{selection:enabled, ticket:'1'.repeat(48), expiresAt:1000} };
  expect(valid(enabled,idle)).toBe(true);
  expect(parseView(preview,idle,enabled)).toBe(preview);
  expect(() => parseView(preview,idle,saved)).toThrow();
  expect(() => parseView({...preview,preview:{...preview.preview!,selection:saved}},idle,enabled)).toThrow();
  expect(() => parseView({...idle,saved:enabled})).toThrow();
  for (const changes of [{landmark:false}, {landmark:undefined}, {mode:'commission'}, {mode:'questions'}, {extra:true}]) {
    expect(valid({...enabled,...changes} as Selection,idle)).toBe(false);
  }
  vi.stubGlobal('location',{ origin:'http://127.0.0.1:1222' });
  const running: SetupView = { ...idle, phase:'running', child:{code:'1'.repeat(40),url:'http://127.0.0.1:4567'} };
  expect(parseView(running,preview)).toBe(running);
});

test('landmark is manual, one confirmation per call and one save even if interrupted', () => {
  const lease = landmarkLease();
  expect(lease.take('save', 'a')).toBeUndefined();
  lease.allow('a');
  expect(lease.take('save', 'b')).toBeUndefined();
  expect(lease.take('save', 'a')).toBeUndefined();
  lease.allow('a');
  const signal = lease.take('save', 'a')!;
  expect(signal.aborted).toBe(false);
  lease.allow('a');
  expect(lease.take('distance', 'a')).toBeUndefined();
  lease.clear();
  expect(signal.aborted).toBe(true);
  expect(lease.finish(signal)).toBe(false);
  lease.allow('a');
  expect(lease.take('save', 'a')).toBeUndefined();
  lease.allow('a');
  const lookup = lease.take('distance', 'a')!;
  expect(lease.finish(signal)).toBe(false);
  expect(lease.finish(lookup)).toBe(true);
  expect(lease.take('distance', 'a')).toBeUndefined();
});

test('only exact responses for the requested operation can display a result', () => {
  for (const blocks of [0, 3, Math.sqrt(2)]) expect(landmarkResult('distance', { state: 'distance', blocks })).toEqual({ state:'distance', blocks });
  expect(landmarkResult('save', { state: 'saved' })).toEqual({ state:'saved' });
  expect(landmarkResult('distance', { state: 'empty' })).toEqual({ state:'empty' });
  for (const raw of [null, {state:'saved'}, {state:'empty', note:'SECRET'}, {state:'distance', blocks:1, x:1},
    ...[-1, Infinity, NaN, '3', null, 1e12].map(blocks => ({state:'distance', blocks}))]) {
    expect(landmarkResult('distance', raw)).toEqual({state:'unavailable'});
  }
  expect(landmarkResult('save', {state:'distance',blocks:3})).toEqual({state:'unavailable'});
});

test('same-origin POST requires live page authority; never sends coordinates, retries or leaks errors', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  await expect(api.landmark('save', context, signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  const storage = new Map();
  vi.stubGlobal('sessionStorage',{getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48)}));
  await pair('fixture');
  await expect(api.landmark('save', context, signal)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
  const landmarkToken = 'f'.repeat(48);
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48),landmarkToken}));
  await pair('fixture');
  expect([...storage.values()]).toEqual(['c'.repeat(48)]);
  vi.resetModules();
  const reopened = await import('../../web/src/api.js');
  expect(reopened.hasPairToken()).toBe(true);
  await expect(reopened.api.landmark('distance', context, signal)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
  fetch.mockClear();
  await expect(api.landmark('save', {...context, bodyEpoch:''}, signal)).rejects.toThrow();
  await expect(api.landmark('save', context, AbortSignal.abort())).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({state:'saved'}));
  await expect(api.landmark('save', {...context, x:11, name:'SECRET'}, signal)).resolves.toEqual({state:'saved'});
  expect(fetch).toHaveBeenCalledWith('/api/v1/player-landmark/save', expect.objectContaining({ method:'POST', credentials:'same-origin',
    redirect:'error', cache:'no-store', headers:expect.objectContaining({'x-csrf-token':'c'.repeat(48),'x-landmark-token':landmarkToken}), body:JSON.stringify({context,confirmSameSave:true}) }));
  await expect(api.landmark('distance', {...context,bodyEpoch:'new'}, signal)).rejects.toThrow();
  await expect(api.landmark('distance', context, signal)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48),landmarkToken}));
  await pair('fixture');
  fetch.mockResolvedValueOnce(Response.json({state:'distance',blocks:3},{status:403}));
  await expect(api.landmark('distance', context, signal)).rejects.toMatchObject({status:403});
  storage.clear();
  await expect(api.landmark('save', context, signal)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});
