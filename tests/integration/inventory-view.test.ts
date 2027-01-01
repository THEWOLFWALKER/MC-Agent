import { open, status, view, headers, windowItems } from './helpers/candidate-inventory.js';
import { expect, it, vi } from 'vitest';
import * as candidate from '../../src/adapters/minecraft/candidate.js';
import type { WorldObservation } from '../../src/motor/contracts.js';
import { createControlServer } from '../../src/server/index.js';
import { inventoryItems, inventoryKey } from '../../web/src/api.js';

it('aggregates a single inbound frame including offhand; no extra observation, input or persistence', async () => {
  const { runtime, get, peek, observe, snapshot, getter, predicted, write, packet } = await open();
  const head = runtime.control.eventsHead();
  const response = await get();
  const body = response.json();
  expect(response.statusCode).toBe(200);
  expect(body.inventory).toBe(7);
  expect(body.inventoryView).toEqual({ state: 'complete', revision: body.observation.revision, scope: 'player-5-45', items: [{ item: 'oak_planks', count: 7 }] });
  expect(response.headers['cache-control']).toContain('no-store');
  expect(peek).toHaveBeenCalledTimes(1);
  expect(peek.mock.results[0]!.value.revision).toBe(body.inventoryView.revision);
  for (const spy of [observe, snapshot, getter, predicted, write]) expect(spy).not.toHaveBeenCalled();
  expect(runtime.control.eventsHead()).toBe(head);
  expect(runtime.store.getLatestCheckpoint('runtime')).toBeUndefined();
  packet('window_items', windowItems(8, 2));
  const next = (await get()).json();
  expect(next.inventoryView.items).toEqual([{ item: 'stick', count: 7 }]);
  expect(next.inventoryView.revision).not.toBe(body.inventoryView.revision);
  packet('window_items', windowItems(0, 3));
  expect((await get()).json()).toMatchObject({ inventory: 0, inventoryView: { state: 'complete', items: [] } });
  packet('respawn', {});
  expect((await get()).json().inventoryView).toEqual({ state: 'unknown' });
});

it('accepts the redacted candidate HTTP payloads directly in the web inventory validators', async () => {
  const { get, packet } = await open();
  const plain = (await get(status)).json();
  const key = inventoryKey(plain);
  expect(key).toBeTruthy();
  expect(inventoryItems(plain, key)).toBeUndefined();
  const detailed = (await get()).json();
  for (const response of [plain, detailed]) {
    expect(response.body.context).toEqual(response.context);
    expect([undefined, 'ready']).toContain(response.session.clientState);
  }
  expect(inventoryItems(detailed, key)).toEqual([{ item: 'oak_planks', count: 7 }]);
  packet('window_items', windowItems(0, 2));
  const empty = (await get()).json();
  expect(inventoryItems(empty, key)).toBeUndefined();
  expect(inventoryItems(empty, inventoryKey((await get(status)).json()))).toEqual([]);
});

it('rejects an authentic frame from another connection even at equal revision, actor, world and total', async () => {
  const first = await open();
  const second = await open(8);
  const old = (await first.get()).json();
  const current = (await second.get()).json();
  expect(old.context.connectionEpoch).not.toBe(current.context.connectionEpoch);
  expect(current.inventory).toBe(7);
  expect(old.inventory).toBe(current.inventory);
  expect(old.observation.revision).toBe(current.observation.revision);
  expect(current.inventoryView.items).toEqual([{ item: 'stick', count: 7 }]);
  expect(inventoryItems(old, inventoryKey(current))).toBeUndefined();
  second.peek.mockReturnValueOnce(first.peek.mock.results[0]!.value);
  const rejected = await second.get();
  expect(rejected.json().inventoryView).toEqual({ state: 'unknown' });
  expect(rejected.body).not.toMatch(/oak_planks|stick/);
  expect(second.peek).toHaveBeenCalledTimes(2);
});

it('withholds a valid sample when the bridge and adapter are no longer approved as a pair', async () => {
  const { get, runtime } = await open();
  expect((await get()).json().inventoryView.state).toBe('complete');
  const approved = candidate.approvedMinecraft;
  vi.spyOn(candidate, 'approvedMinecraft').mockImplementation((bridge, adapter) =>
    bridge === runtime.bridge && adapter === runtime.bodyAdapter ? false : approved(bridge, adapter));
  const response = await get();
  expect(response.json().inventoryView).toEqual({ state: 'unknown' });
  expect(response.body).not.toContain('oak_planks');
});

it('clears a previously complete view for an aged frame, then for a paused runtime with fresh packets', async () => {
  const { get, peek, runtime, packet } = await open();
  expect((await get()).json().inventoryView.state).toBe('complete');
  const frame = peek.mock.results[0]!.value as WorldObservation;
  peek.mockReturnValueOnce(frame);
  const now = vi.spyOn(performance, 'now').mockReturnValue(frame.observedAt + 501);
  try { expect((await get()).json().inventoryView).toEqual({ state: 'unknown' }); }
  finally { now.mockRestore(); }
  packet('window_items', windowItems(8, 2));
  expect((await get()).json().inventoryView.state).toBe('complete');
  await runtime.control.command({ requestId: 'pause-before-view', command: 'pause', payload: {} });
  packet('window_items', windowItems(5, 3));
  const paused = await get();
  expect(paused.json()).toMatchObject({ paused: true, inventoryView: { state: 'unknown' } });
  expect(paused.body).not.toMatch(/oak_planks|stick/);
});

it('never samples for legacy open mode, malformed selectors, bad origin, peer, host or bearer', async () => {
  const legacy = await open(5, {});
  const denied = await legacy.server.inject({ url: view });
  expect(denied.statusCode).toBe(401);
  expect(denied.headers['cache-control']).toContain('no-store');
  expect(legacy.peek).not.toHaveBeenCalled();
  const { server, peek, get } = await open();
  for (const [request, expected] of [
    [{}, 401], [{ headers: { authorization: 'local-fixture' } }, 401], [{ headers: { authorization: 'Bearer expired' } }, 401],
    [{ headers: { ...headers, origin: 'https://remote.invalid' } }, 403], [{ headers: { ...headers, host: 'remote.invalid' } }, 403],
    [{ headers, remoteAddress: '192.0.2.1' }, 403],
  ] as const) {
    const response = await server.inject({ url: view, ...request });
    expect(response.statusCode).toBe(expected);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body).not.toMatch(/inventoryView|oak_planks/);
  }
  for (const query of ['view=', 'view=Inventory', 'view=inventory&view=inventory', 'view=inventory&slots=1']) {
    const response = await get(`${status}?${query}`);
    expect(response.statusCode).toBe(400);
    expect(response.headers['cache-control']).toContain('no-store');
  }
  expect(peek).not.toHaveBeenCalled();
});

it('permits a live paired browser but rejects the same cookie at expiry before reading', async () => {
  let now = 10;
  const { server, peek } = await open(5, { pairing: true, pairingCode: 'fixture', sessionTtlMs: 100, now: () => now });
  const paired = await server.inject({ method: 'POST', url: '/api/v1/pair', payload: { code: 'fixture' } });
  expect(paired.statusCode).toBe(200);
  const cookie = paired.cookies[0]!;
  const request = () => server.inject({ url: view, cookies: { [cookie.name]: cookie.value } });
  expect((await request()).json().inventoryView.state).toBe('complete');
  now += 100;
  expect((await request()).statusCode).toBe(401);
  expect(peek).toHaveBeenCalledTimes(1);
});

it('does not propagate an opted-in read to ordinary status, SSE snapshot, saved checkpoint, receipt or events', async () => {
  const { runtime, get } = await open();
  expect((await get()).json().inventoryView.state).toBe('complete');
  const plain = await get(status);
  expect(plain.json().inventory).toBe(7);
  const receipt = await runtime.control.command({ requestId: 'save-after-view', command: 'save', payload: {} });
  expect(receipt.state).toBe('terminal');
  const saved = runtime.store.getLatestCheckpoint('runtime');
  expect(saved?.payload).toMatchObject({ inventory: 7 });
  const events = await get('/api/v1/events');
  expect(events.statusCode).toBe(200);
  const stream = createControlServer(runtime, { cliBearer: 'local-fixture', onSseConnection(state) {
    if (state === 'open') setImmediate(() => { void stream.close(); });
  } });
  const response = await stream.inject({ url: '/api/v1/events/stream', headers });
  const snapshot = response.body.match(/event: snapshot\ndata: (.+)\n\n/);
  expect(JSON.parse(snapshot![1]!)).toMatchObject({ inventory: 7 });
  expect(JSON.stringify([plain.body, receipt, saved, events.body, response.body])).not.toMatch(/inventoryView|oak_planks|player-5-45/);
});
