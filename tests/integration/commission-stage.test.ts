import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as provider from '../../src/providers/model-readonly.js';

// Original 23 outcomes measured before instrumentation; indexed controls specify current strict boundaries. No real transport.
const model = 'deepseek-v4.1-flash-1214';
const call = { id: 'id', type: 'function', function: { name: 'propose_dirt_gain', arguments: '{}' } };
const message = { role: 'assistant', content: null, tool_calls: [call] };
const choice = { finish_reason: 'tool_calls', message };
const wire = (msg: object = {}, changes: object = {}, extra: object = {}) => JSON.stringify({
  model, choices: [{ ...choice, ...changes, message: { ...message, ...msg } }], ...extra,
});
// Synthetic raw responses, not SDK-normalized objects or evidence about a gateway.
// Keep the outer choice index at zero except in the explicit control.
const indexed = (tool: object, reasoning: null | string, outer = 0, override: object = {}) =>
  wire({ content: '', reasoning_content: reasoning, tool_calls: [{ ...call, ...tool }], ...override }, { index: outer });
const cases = [
  ['tool index absent / reasoning null', indexed({}, null), 'proposed'],
  ['tool index absent / reasoning empty', indexed({}, ''), 'choice'],
  ['tool index zero / reasoning null', indexed({ index: 0 }, null), 'envelope'],
  ['tool index zero / reasoning empty', indexed({ index: 0 }, ''), 'envelope'],
  ['tool index one', indexed({ index: 1 }, null), 'envelope'],
  ['tool index null', indexed({ index: null }, null), 'envelope'],
  ['other tool metadata', indexed({ unknown: 0 }, null), 'envelope'],
  ['additional tool', indexed({}, null, 0, { tool_calls: [call, { ...call, id: 'second' }] }), 'envelope'],
  ['choice index one only', indexed({}, null, 1), 'choice'],
  ['text next to a valid tool', indexed({}, null, 0, { content: 'PRIVATE' }), 'semantic'],
  ['valid', wire(), 'proposed'],
  ['null reasoning', wire({ reasoning_content: null, content: '' }), 'proposed'],
  ['text only', wire({ content: 'DECLINE', tool_calls: [] }, { finish_reason: 'stop' }), 'declined'],
  ['zero bytes', '', 'empty'],
  ['malformed bytes', new Uint8Array([0x7b, 0xc0, 0x80]), 'utf8'],
  ['whitespace', '  ', 'json'],
  ['BOM only', new Uint8Array([239,187,191]), 'json'],
  ['syntax', '{PRIVATE', 'json'],
  ['wrong model before reasoning', wire({reasoning_content:'PRIVATE'}, {}, { model: 'other' }), 'envelope'],
  ['missing choice', '{}', 'envelope'],
  ['two choices', wire({}, {}, {choices:[choice,choice]}), 'envelope'],
  ['bad usage', wire({}, {}, {usage:{completion_tokens:2049}}), 'envelope'],
  ['missing role', wire({role:undefined}), 'envelope'],
  ['nonempty reasoning', wire({reasoning_content:'PRIVATE'}), 'choice'],
  ['empty reasoning', wire({reasoning_content:''}), 'choice'],
  ['unknown field', wire({secret:'PRIVATE'}), 'choice'],
  ['wrong index', wire({}, {index:1}), 'choice'],
  ['wrong argument', wire({tool_calls:[{...call,function:{...call.function,arguments:'{"x":1}'}}]}), 'choice'],
  ['oversize before semantics', wire({content:'汉'.repeat(690)}), 'choice'],
  ['stop with tool', wire({}, {finish_reason:'stop'}), 'semantic'],
  ['mixed text', wire({content:'PRIVATE'}), 'semantic'],
  ['missing tool', wire({tool_calls:[]}), 'semantic'],
  ['blank decline', wire({content:' ', tool_calls:null},{finish_reason:'stop'}), 'semantic'],
] as const;

const send = vi.fn<typeof fetch>();
let dir: string;
let controller: AbortController;
const run = (guard = () => true) => provider.proposeDirtGain({ ...provider.READONLY_PROVIDER, allowModelNetwork:true,
  apiKeyFile:join(dir,'fixture') }, '再采集一块泥土', guard, controller.signal);
const detail = (error: unknown) => 'commissionStageForTest' in provider ? provider.commissionStageForTest(error) : undefined;

describe.skipIf(process.platform !== 'linux')('local commission response boundaries', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch',send.mockReset().mockRejectedValue(new Error('unexpected request')));
    for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','NODE_USE_ENV_PROXY']) vi.stubEnv(name, undefined);
    dir = mkdtempSync(join(tmpdir(),'commission-stage-'));
    writeFileSync(join(dir,'fixture'),'fixture-only',{mode:0o600});
    controller = new AbortController();
  });
  afterEach(() => {
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    rmSync(dir,{recursive:true,force:true});
  });
  it.each(cases)('unchanged outcome and no retry: %s', async (_, bytes, target) => {
    send.mockResolvedValueOnce(new Response(bytes));
    const result = await run().catch((error:unknown) => error);
    expect(send).toHaveBeenCalledTimes(1);
    if (target === 'proposed' || target === 'declined') return expect(result).toBe(target);
    expect(provider.commissionFailure(result)).toBe('response-invalid');
    expect(result).toEqual(Error('commission-provider-failed'));
    expect(Reflect.ownKeys(result as object).sort()).toEqual(['message','stack']);
    expect(JSON.stringify(result)).toBe('{}');
  });
  it.each(cases)('first failed boundary only: %s', async (_, bytes, target) => {
    send.mockResolvedValueOnce(new Response(bytes));
    const result = await run().catch((error:unknown) => error);
    expect(detail(result)).toBe(target === 'proposed' || target === 'declined' ? undefined : target);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('never infers a stage from abort, missing body stream, overrun, HTTP or a broken stream',async()=>{
    for (const response of [new Response(null),new Response('x'.repeat(65537)),new Response('PRIVATE',{status:503}),
      new Response(new ReadableStream({ start(c) { c.error(Error('json')); } }))]) {
      send.mockResolvedValueOnce(response);
      const error = await run().catch(e=>e);
      expect(provider.commissionFailure(error)).toBe('transport-unconfirmed');
      expect(detail(error)).toBeUndefined();
    }
    send.mockImplementationOnce(async()=>{controller.abort();return new Response('PRIVATE');});
    const error = await run().catch(e=>e);
    expect(provider.commissionFailure(error)).toBe('revoked');
    expect(detail(error)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(5);
  });
  it('only looks up the exact local error; no replay or stale labels',async()=>{
    send.mockResolvedValueOnce(new Response('PRIVATE')).mockResolvedValueOnce(new Response(wire()));
    const first = await run().catch(e=>e);
    const second = await run(()=>{if(send.mock.calls.length===2)throw first;return true;}).catch(e=>e);
    const trap = vi.fn(()=>{throw Error('PRIVATE');});
    for(const bad of [second, Object.create(first),new Error('commission-provider-failed'),new Proxy({}, {get:trap,getPrototypeOf:trap})]) {
      expect(detail(bad)).toBeUndefined();
    }
    expect(trap).not.toHaveBeenCalled();
    expect(provider.commissionFailure(second)).toBeUndefined();
    expect(detail(first)).toBe('json');
    expect(send).toHaveBeenCalledTimes(2);
  });
});
