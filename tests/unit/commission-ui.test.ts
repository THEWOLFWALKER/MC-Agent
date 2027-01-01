import { afterEach, expect, test, vi } from 'vitest';
import * as client from '../../web/src/api.js';

const requestId = '0a6945ab-caad-4293-b8c9-57416a11864a';
const plan = { from: { x: 0, y: 1, z: 2 }, stand: { x: 1, y: 1, z: 2 }, target: { x: 2, y: 1, z: 2 }, block: 'grass_block', dirtBefore: 8 };
const preview = { state: 'preview', plan, requestId, previewId: '801f865c-a614-4ec3-954f-e7de5108e496', expiresAt: 160000 };

const proposalChecks = ['preflight', 'transport-unconfirmed', 'response-invalid', 'inspection'];
const unknown = { state: 'unknown', requestId };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test.each(['wall','mono','rollback','getter-timeout','getter-pair'])('discard stale proposal diagnostic: %s', async scenario => {
  const storage = new Map();
  vi.stubGlobal('sessionStorage', {getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48)}));
  await client.pair('fixture');
  let wall = 100000, mono = 100;
  vi.spyOn(Date,'now').mockImplementation(() => wall);
  vi.spyOn(performance,'now').mockImplementation(() => mono);
  const source = {serverProfileId:client.inventoryProfile,accountId:'test',worldGenerationId:'local',dimension:'overworld',connectionEpoch:'one',bodyEpoch:'one'};
  const controller = new AbortController();
  const get = vi.fn(() => {
    if (scenario === 'getter-timeout') mono += 32000;
    if (scenario === 'getter-pair') void client.pair('next').catch(() => {});
    return 'inspection';
  });
  fetch.mockResolvedValueOnce({ status:503, headers:{get} } as unknown as Response);
  const pending = client.api.commission(controller.signal,{path:'propose',requestId,source,question:'test'}).catch(e => e);
  if (scenario === 'wall') wall += 32000;
  if (scenario === 'mono') mono += 32000;
  if (scenario === 'rollback') wall--;
  const error = await pending;
  controller.abort();
  expect(client.proposalCheckpoint(error, requestId)).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(scenario.startsWith('getter') ? 1 : 0);
});

test('only the original failed proposal can yield one bounded header hint after abort, without consuming the body', async () => {
  const storage = new Map();
  vi.stubGlobal('sessionStorage', {getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  const pair = async () => {
    fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48)}));
    await client.pair('fixture');
  };
  await pair();
  const source = {serverProfileId:client.inventoryProfile,accountId:'test',worldGenerationId:'local',dimension:'overworld',connectionEpoch:'one',bodyEpoch:'one'};
  const propose = {path:'propose',requestId,source,question:'test'} as const;
  async function probe(value: string | null, post: Parameters<typeof client.api.commission>[1], status=503, replace=false) {
    const headers = new Headers();
    if (value !== null) headers.set('X-Commission-Checkpoint', value);
    const get = vi.spyOn(headers,'get');
    const read = vi.fn();
    fetch.mockResolvedValueOnce({status, headers, json:read, text:read} as unknown as Response);
    const controller = new AbortController();
    const error = await client.api.commission(controller.signal, post).catch(e => e);
    expect(error).toBeInstanceOf(client.ApiError);
    expect(read).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled();
    controller.abort();
    if (replace) await pair();
    const result = client.proposalCheckpoint(error, requestId);
    expect(client.proposalCheckpoint(error, requestId)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    return result;
  }
  for (const value of [...proposalChecks,'revoked']) expect(await probe(value,propose)).toBe(value);
  for (const value of [null,'','action-unconfirmed','inspection, revoked','revoked, revoked','PRIVATE','Preflight']) expect(await probe(value,propose)).toBeUndefined();
  expect(await probe('inspection',undefined)).toBeUndefined();
  expect(await probe('inspection',{path:'approve',requestId,source,previewId:preview.previewId})).toBeUndefined();
  expect(await probe('inspection',{path:'cancel',requestId,source})).toBeUndefined();
  expect(await probe('inspection',{...propose,requestId:preview.previewId})).toBeUndefined();
  expect(await probe('inspection',propose,500)).toBeUndefined();
  expect(await probe('inspection',propose,503,true)).toBeUndefined();
});
test('bound GET diagnostics must match the phase actually submitted by this tab', () => {
  for (const checkpoint of [...proposalChecks, 'revoked']) {
    const record = { ...unknown, checkpoint };
    expect(client.commissionRecord(record, requestId, 'proposal')).toEqual(record);
    expect(client.commissionRecord(record, requestId, 'approval')).toBeUndefined();
  }
  const action = { ...unknown, checkpoint: 'action-unconfirmed', plan };
  expect(client.commissionRecord(action, requestId, 'proposal')).toBeUndefined();
  expect(client.commissionRecord(action, requestId, 'approval')).toEqual(action);
  const revoked = { ...unknown, checkpoint: 'revoked', plan };
  expect(client.commissionRecord(revoked, requestId, 'proposal')).toEqual(revoked);
  expect(client.commissionRecord(unknown, requestId, 'approval')).toEqual(unknown);
});
test('only GET unknown accepts a bounded checkpoint and the right plan shape', () => {
  for (const checkpoint of [...proposalChecks, 'revoked', 'action-unconfirmed']) {
    for (const withPlan of [false, true]) {
      const raw = { ...unknown, checkpoint, ...(withPlan && { plan }) };
      const allowed = checkpoint === 'revoked' || withPlan === (checkpoint === 'action-unconfirmed');
      expect(client.commissionRecord(raw, requestId)).toEqual(allowed ? raw : undefined);
      expect(client.commissionRecord(raw, preview.previewId)).toBeUndefined();
      expect(client.commissionReceipt(raw, requestId)).toBeUndefined();
      expect(client.commissionPreview({ ...preview, checkpoint }, requestId, 100000)).toBeUndefined();
    }
  }
  for (const old of [unknown, { ...unknown, plan }]) {
    expect(client.commissionRecord(old)).toEqual(old);
    expect(client.commissionReceipt(old, requestId)).toEqual(old);
  }
});

test('rejects arbitrary diagnostics, extra keys, non-unknown states and malformed plans', () => {
  for (const checkpoint of ['http-nonok', 'SECRET', 'constructor', {}, null, undefined, ['revoked']]) {
    expect(client.commissionRecord({ ...unknown, checkpoint })).toBeUndefined();
  }
  for (const fields of [{ detail: 'SECRET' }, { plan: { ...plan, raw: 'SECRET' } }, { plan: null },
    ...['ready','pending','observed','no-target','declined','unavailable'].map(state => ({ state }))]) {
    expect(client.commissionRecord({ ...unknown, checkpoint:'revoked', ...fields })).toBeUndefined();
  }
});

test('a historical diagnostic is never a review or approval response', () => {
  const raw = { ...unknown, checkpoint: 'action-unconfirmed', plan };
  expect(client.commissionRecord(raw)).toEqual(raw);
  expect(client.commissionPreview(raw, requestId, 100000)).toBeUndefined();
  expect(client.commissionReceipt({ ...raw, state: 'observed' }, requestId)).toBeUndefined();
});

test('only a valid fresh propose response grants a review for its exact request', () => {
  expect(client.commissionPreview).toBeTypeOf('function');
  expect(client.commissionPreview(preview, requestId, 100000)).toEqual(preview);
  const drop = { ...preview, plan: { ...plan, stand: { x: 1, y: 0, z: 2 } } };
  expect(client.commissionPreview(drop, requestId, 100000)).toEqual(drop);
  for (const invalid of [{ requestId: preview.previewId }, { previewId: 'invalid' }, { expiresAt: 100000 }, { expiresAt: 160001 },
    { state: 'pending' }, { extra: 'raw' }, ...[{ stand: { x: 2, y: 1, z: 2 } }, { stand: { x: 0, y: 0, z: 2 } },
      { stand: { x: 1, y: 2, z: 2 } }, { stand: { x: 1, y: -1, z: 2 } }, { target: plan.from }, { target: plan.stand },
      { block: 'stone' }, { dirtBefore: -1 }, { dirtBefore: 1.5 }, { from: { ...plan.from, x: 0.1 } }].map(p => ({ plan: { ...plan, ...p } }))]) {
    expect(client.commissionPreview({ ...preview, ...invalid }, requestId, 100000)).toBeUndefined();
  }
});

test('only adjacent exposure on the intended level is reviewable or readable as observed', () => {
  const direct = { ...plan, stand: plan.from, target: { x: 1, y: 1, z: 3 } };
  for (const allowed of [direct, { ...direct, target: { x: 1, y: 2, z: 2 } }]) {
    expect(client.commissionPreview({ ...preview, plan: allowed }, requestId, 100000)).toBeDefined();
  }
  for (const invalid of [{ ...direct, target: { x: 1, y: 2, z: 3 } }, { ...direct, target: plan.target },
    ...[{ x: 3, y: 1, z: 2 }, { x: 101, y: 1, z: 2 }, { x: 2, y: 1, z: 3 }, { x: 2, y: 0, z: 2 },
      { x: 2, y: 3, z: 2 }].map(target => ({ ...plan, target }))]) {
    expect(client.commissionPreview({ ...preview, plan: invalid }, requestId, 100000)).toBeUndefined();
    expect(client.commissionRecord({ state: 'observed', requestId, plan: invalid })).toBeUndefined();
  }
});

test('a receipt, planless observation, other request or GET preview cannot be a terminal observation', () => {
  expect(client.commissionRecord).toBeTypeOf('function');
  const observed = { state: 'observed', plan, requestId };
  expect(client.commissionRecord(observed)).toEqual(observed);
  expect(client.commissionRecord(observed, preview.previewId)).toBeUndefined();
  for (const invalid of [preview, { state: 'observed', requestId }, { state: 'confirmed', requestId, plan },
    { state: 'declined', requestId, plan }, { state: 'no-target', requestId, plan },
    { ...observed, text: 'success' }, { state: 'ready', requestId }, { state: 'pending', previewId: preview.previewId, requestId }]) {
    expect(client.commissionRecord(invalid)).toBeUndefined();
  }
});
