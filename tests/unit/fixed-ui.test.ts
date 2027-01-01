import { afterEach, expect, test, vi } from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as client from '../../web/src/api.js';
import { valid, type Selection, type SetupView } from '../../web/src/setup/protocol.js';
const path = '../../web/src/PlayerCommission.tsx';
const { commissionMode, PlayerCommission, fixedConflict } = await import(path);
const requestId = '00000000-0000-4000-8000-000000000001';
const source = {serverProfileId:client.inventoryProfile,accountId:'test',worldGenerationId:'local',dimension:'overworld',connectionEpoch:'one',bodyEpoch:'one'};
afterEach(() => vi.unstubAllGlobals());

test('fixed setup requires no API file, explicit mode and no mixed fields', () => {
  const s = {auth:'offline',version:'26.1',port:25111,username:'test',world:'fixture',approach:true,mode:'fixed'} as unknown as Selection;
  const v = {port:s.port,modelAvailable:false} as SetupView;
  expect(valid(s,v)).toBe(true);
  expect(valid(s,{...v,modelAvailable:true})).toBe(false);
  expect(valid({...s,landmark:true},v)).toBe(false);
  expect(valid({...s,mode:'commission'},v)).toBe(false);
});
test('only exact managed config can enable fixed; no downgrade', () => {
  const mode = {provider:'openai',endpointHost:'laneai.dev',model:client.playerModel};
  const config = {setupManaged:true,playerCommission:{fixed:true}};
  expect(commissionMode(config)).toBe('fixed');
  expect(commissionMode({playerCommission:mode})).toBe('model');
  for(const bad of [{...config,setupManaged:false},{...config,playerLandmark:true},{...config,playerReadonly:mode},
    {...config,playerInventory:true},{...config,playerCommission:{...mode,fixed:true}},{...config,playerCommission:{fixed:false}}]) {
    expect(commissionMode(bad)).toBeUndefined();
  }
});
test('fixed rejects model-only receipts and intent diagnostics', () => {
  expect(client.commissionReceipt({state:'declined',requestId},requestId,true)).toBeUndefined();
  expect(client.commissionRecord({state:'declined',requestId},undefined,undefined,true)).toBeUndefined();
  for(const checkpoint of ['transport-unconfirmed','response-invalid','preflight']) {
    expect(client.commissionRecord({state:'unknown',requestId,checkpoint},requestId,'proposal',true)).toBeUndefined();
  }
  expect(client.commissionRecord({state:'no-target',requestId},requestId,'proposal',true)?.state).toBe('no-target');
});
test('fixed UI discloses single use and suppresses model fields even for conflicting state', () => {
  const entry = {fixed:true, scope:'fixture',live:true,question:'untrusted text',consent:false};
  const render = (view:unknown, zh=false) => renderToStaticMarkup(createElement(PlayerCommission,{entry:{...entry,view},zh}));
  const ready = render({state:'ready'});
  expect(ready).toContain('Preview fixed goal');
  expect(ready).toContain('only attempt');
  expect(ready).toContain('separate approval');
  expect(render({state:'ready'},true)).toContain('预览固定目标');
  for (const html of [ready,render({state:'declined'}),render({state:'unknown',checkpoint:'response-invalid'})]) {
    expect(html).not.toMatch(/textarea|untrusted text|laneai|intent check|declined|allow sending|disclosure of/i);
  }
});
test('fixed tab rejects inventory and model replacement even when valid in their own modes', () => {
  expect(fixedConflict(true,{setupManaged:true,playerInventory:true})).toBe(true);
  expect(fixedConflict(true,{setupManaged:true,playerCommission:{fixed:true}})).toBe(false);
  expect(fixedConflict(true,{playerCommission:{provider:'openai',endpointHost:'laneai.dev',model:client.playerModel}})).toBe(true);
  expect(fixedConflict(true,undefined)).toBe(true);
});
test('request id is never its own preview ticket', () => {
  const from={x:0,y:1,z:0},plan={block:'dirt',from,stand:from,target:{...from,x:1},dirtBefore:0};
  expect(client.commissionPreview({state:'preview',requestId,previewId:requestId,expiresAt:200,plan},requestId,100)).toBeUndefined();
});
test('fixed requests have exact per-phase permission, never question or disclosure',async () => {
  const storage = new Map();
  vi.stubGlobal('sessionStorage',{getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
  vi.stubGlobal('fetch',fetch);
  const fixedToken='b'.repeat(48);
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48),fixedToken}));
  await client.pair('fixture');
  expect([...storage.values()]).toEqual(['c'.repeat(48)]);
  const samePair = client.commissionPair();
  expect(samePair()).toBe(true);
  const base = {source,requestId,fixed:'dirt-one'} as const;
  const previewId = '00000000-0000-4000-8000-000000000002';
  for(const stage of [{path:'propose'},{path:'approve',previewId},{path:'cancel'}] as const) {
    const post = {...stage,...base};
    await client.api.commission(undefined,post);
    expect(new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).get('X-Fixed-Token')).toBe(fixedToken);
    const permission = stage.path==='propose'?{allowPreview:true}:stage.path==='approve'?{previewId,allowAction:true}:{};
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({requestId,context:source,fixed:'dirt-one',...permission});
    for (const extra of [{question:'mixed'},{allowDisclosure:true},{fixed:false},{allowAction:true}]) {
      await expect(client.api.commission(undefined,{...post,...extra} as never)).rejects.toThrow();
    }
  }
  expect(fetch).toHaveBeenCalledTimes(4);
  await client.api.command('pause',{},undefined,true);
  expect(new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).get('X-Fixed-Token')).toBe(fixedToken);
  await expect(client.api.command('message',{},undefined,true)).rejects.toThrow();
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48)}));
  await client.pair('again');
  expect(samePair()).toBe(false);
  expect(client.hasFixedGrant()).toBe(false);
  await expect(client.api.commission(undefined,{...base,path:'propose'})).rejects.toThrow();
});
test('refresh, opener and mixed grants never restore fixed authority from session storage',async () => {
  const fixedToken='b'.repeat(48);
  const storage = new Map([['furevercraft.csrf','fixture']]);
  vi.stubGlobal('sessionStorage',{getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
  vi.stubGlobal('fetch',fetch);
  vi.resetModules();
  const tab = await import('../../web/src/api.js');
  expect(tab.hasPairToken()).toBe(true);
  const post = {source,requestId,fixed:'dirt-one',path:'propose'} as const;
  await expect(tab.api.commission(undefined,post)).rejects.toThrow();
  await expect(tab.api.command('resume',{},undefined,true)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  for(const malformed of [{fixedToken:'short'},{fixedToken,csrfToken:fixedToken},{fixedToken,landmarkToken:'a'.repeat(48)}]) {
    fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48),...malformed}));
    await tab.pair('fixture');
    expect(tab.hasFixedGrant()).toBe(false);
  }
  vi.stubGlobal('window',{opener:{}});
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48),fixedToken}));
  await tab.pair('fixture');
  expect(tab.hasFixedGrant()).toBe(false);
});
