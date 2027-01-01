import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../web/src/api.js';

const profile = 'minecraft-26.1-candidate';
const context = { serverProfileId: profile, accountId: 'p', worldGenerationId: 'w', dimension: 'minecraft:overworld', connectionEpoch: 'a', bodyEpoch: 'b' };
const status = { state: 'running', paused: false, stopping: false, session: { state: 'running' }, context,
  observation: { source: 'observed-server', freshness: 'current', gap: false, revision: 'r1', mode: '3d', threeDimensional: true } };
const playerReadonly = { provider: 'openai', model: 'deepseek-v4.1-flash-1214', endpointHost: 'laneai.dev' };
const config = { profile, pairing: true, playerReadonly };
const provider = { configured: false, networkEnabled: false, transport: 'unavailable' };
const caps = { profile, provider, inputsEnabled: false };
const answer = { state: 'answered', text: '![image](https://example.invalid)', reads: ['world'], requests: 2 };

describe('one-question disclosure boundary', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('admits only the fixed paired service without general model or action budget', () => {
    const key = client.questionScope(status, caps, provider, config);
    expect(key).toBeTruthy();
    expect(client.questionScope({ ...status, inventory: 1 }, caps, provider, config)).toBe(key);
    for (const patch of [{ pairing: false }, { playerReadonly: undefined }, ...['model','provider','endpointHost'].map(k => ({ playerReadonly: { ...playerReadonly, [k]: 'other' } }))]) {
      expect(client.questionScope(status, caps, provider, { ...config, ...patch })).toBeUndefined();
    }
    expect(client.questionScope(status, { ...caps, inputsEnabled: true }, provider, config)).toBeUndefined();
    expect(client.questionScope(status, caps, { configured: true }, config)).toBeUndefined();
    expect(client.questionScope(status, caps, { ...provider, transport: 'network' }, config)).toBeUndefined();
    expect(client.questionScope(status, { ...caps, provider: { ...provider, networkEnabled: true } }, provider, config)).toBeUndefined();
    expect(client.questionScope({ ...status, paused: true }, caps, provider, config)).toBeUndefined();
    expect(client.questionScope({ ...status, observation: { ...status.observation, gap: true } }, caps, provider, config)).toBeUndefined();
    for (const field of Object.keys(context)) {
      expect(client.questionScope({ ...status, context: { ...context, [field]: 'new' } }, caps, provider, config)).not.toBe(key);
    }
  });
  it('measures the trimmed question in UTF-8 bytes', () => {
    expect(client.validQuestion('   ')).toBe(false);
    expect(client.validQuestion('木'.repeat(341) + '? ')).toBe(true);
    expect(client.validQuestion('木'.repeat(342))).toBe(false);
  });
  it('rejects guessed, malformed, oversized and unsupported answers', () => {
    expect(client.playerAnswer(answer)).toEqual(answer);
    for (const patch of [{ state: 'unknown' }, { text: ' ' }, { text: '木'.repeat(700) }, { reads: [] }, { reads: ['chat'] }, { requests: 4 }, { requests: 1 }]) {
      expect(client.playerAnswer({ ...answer, ...patch })).toBeUndefined();
    }
  });
  it('sends only six identity fields with one new UUID, no redirect or retry, and requires browser CSRF', async () => {
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json(answer));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    const input = { ...context, cells: { secret: 1 } };
    await expect(client.api.askPlayer(' question ', input, signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    let token: string | null = 'synthetic-token';
    vi.stubGlobal('sessionStorage', { getItem: () => token });
    vi.resetModules();
    const paired = await import('../../web/src/api.js');
    expect(await paired.api.askPlayer(' question ', input, signal)).toEqual(answer);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [path, options] = fetch.mock.calls[0];
    expect(path).toBe('/api/v1/player-readonly');
    expect(options).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal,
      headers: { 'x-csrf-token': 'synthetic-token', 'content-type': 'application/json' } });
    expect(JSON.parse(String(options.body))).toEqual({ question: 'question', context, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), allowDisclosure: true });
    token = null;
    await expect(paired.api.askPlayer('after clearing', input, signal)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
