import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
// Register the synthetic package boundary before importing candidate consumers.
import { open } from './helpers/candidate-inventory.js';
import type { DirtOncePort } from '../../src/adapters/minecraft/candidate.js';
import { commissionLedger, type CommissionPlan } from '../../src/persistence/player-commission.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';
import * as admission from '../../src/server/commission-admission.js';
import { singleDirtRequest } from '../../src/server/commission-intent.js';
import { registerPlayerCommission } from '../../src/server/player-commission.js';

const accepted = [
  '再收一块泥土。', '请再收一块泥土', '  请帮我再挖一块泥土。  ', '  再采集一块泥土。\n',
  'pLeAsE GaThEr OnE MoRe DiRt BlOcK.', 'Please collect one more dirt block.', 'Gather one additional dirt item.',
];
const rejected = [
  // Negation, indirect speech, conditions and quantities other than one.
  '别只挖一块泥土', '不是不想再收一块泥土', '请再收一块泥土吗', '请再收一块泥土？', '只问：再收一块泥土',
  '如有需要请帮我再收集一块泥土', '请再收一块泥土。\n不用了', '请再收两块泥土', '请再收11块泥土',
  '把现有泥土替换成一块泥土', '只要有一块泥土', '“请再收一块泥土”', '泥土', 'one more',
  'Not just collect one more dirt block.', 'Collect one more dirt block unless I already have one',
  'Please collect one more dirt block instead.', 'Please collect one more dirt block.\nDo not do it.',
  'Please collect one more dirt block?', 'Please collect one more dirt block. PRIVATE_REQUEST_15d4',
  'Get one dirt block and return it', 'collect 1.0 dirt', 'Collect 1 more dirt for me and stop',
  'Collect 1 more dirt for me?', 'Collect 1 more dirt for them',
  // Hidden characters, lookalikes and whitespace outside the grammar.
  '请再收\u200b一块泥土', 'Collect one more dirt block.\u202e', 'collect one more dіrt', 'collect one more dirt\u0000',
  '帮我再采集\t1 块泥土', '帮我再采集 1\n块泥土', '帮我再采集\u00a01 块泥土', '帮我再 采集 1 块泥土', '帮我再采集 1 块 泥土',
];

it.each(accepted)('recognizes one complete request: %s', text => expect(singleDirtRequest(text)).toBe(true));
it.each(rejected)('cannot affirm this whole request: %s', text => expect(singleDirtRequest(text)).toBe(false));

const positive = '请帮我再收集一块泥土。';
const cases = [
  ['positive', positive],
  ['positive', '  再收一块泥土  '],
  ['positive', 'Please collect one more dirt block.'],
  ['positive', '帮我再采集 1 块泥土'],
  ['positive', 'Collect 1 more dirt for me'],
  ['negative', '不要收集泥土。'],
  ['negative', '请不要再挖一块泥土。'],
  ['unrelated', '现在是几点？'],
  ['multiple', '请再收集一块泥土，然后再砍一棵树。'],
  ['ambiguous', '泥土？'],
  ['refusal', positive],
  ['expired', positive],
  ['expired', '不要泥土'],
] as const;

const endpoint = '/api/v1/player-commission';
const tool = {
  finish_reason: 'tool_calls',
  message: {
    role: 'assistant', content: null,
    tool_calls: [{ id: 'fake-id', type: 'function', function: { name: 'propose_dirt_gain', arguments: '{}' } }],
  },
};
const refusal = { finish_reason: 'stop', message: { role: 'assistant', content: 'Declined.' } };

// Share the contract suite's synthetic candidate, real temporary SQLite ledger
// and cleanup. Never replace the provider, decision parser or spend transitions.
async function fixture(app: FastifyInstance, intent: typeof cases[number][0]) {
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NODE_USE_ENV_PROXY']) {
    vi.stubEnv(key, undefined);
  }
  const send = vi.fn<typeof fetch>().mockRejectedValue(Error('unexpected request'));
  vi.stubGlobal('fetch', send);
  const { runtime, root, write } = await open();
  const context = runtime.bridge.context;
  const ledger = commissionLedger(runtime.store, runtime.ownership!, context);
  ledger.initialize();
  let now = Date.now();
  const session = { expiresAt: now + 120_000 };
  const apiKeyFile = join(root, 'fixture');
  writeFileSync(apiKeyFile, 'fixture-only', { mode: 0o600, flag: 'wx' });
  const config = { ...READONLY_PROVIDER, allowModelNetwork: true as const, apiKeyFile };

  // Observe the spend before the reply, even when the session expires in flight.
  const observed = vi.fn();
  send.mockImplementationOnce(async (_url, init) => {
    const body = await new Response(init?.body).json();
    observed(ledger.read(), body.messages.at(-1).content);
    if (intent === 'expired') now = session.expiresAt;
    return Response.json({ model: config.model, choices: [intent === 'refusal' ? refusal : tool] });
  });

  // The inventory fixture has no action port. Allow only an inert preview.
  vi.spyOn(admission, 'commissionIsolated').mockReturnValue(true);
  const invoke = vi.spyOn(runtime.router, 'invoke').mockRejectedValue(Error('unexpected invoke'));
  const origin = { x: 0, y: 5, z: 0 };
  const plan: CommissionPlan = {
    block: 'grass_block', from: origin, stand: origin, target: { ...origin, x: 1 }, dirtBefore: 0,
  };
  const port = {
    matches: () => true,
    preview: vi.fn(() => plan),
    revoke: vi.fn(),
    run: vi.fn(async () => { throw Error('unexpected run'); }),
  } satisfies DirtOncePort;
  registerPlayerCommission(app, runtime, { port, config }, () => session, () => now);
  const propose = (requestId: string, question: string) => app.inject({
    method: 'POST', url: `${endpoint}/propose`,
    headers: { host: '127.0.0.1:41500', origin: 'http://127.0.0.1:41500' },
    payload: { requestId, context, question, allowDisclosure: true },
  });
  return { propose, ledger, plan, port, observed, send, write, invoke };
}

describe.skipIf(process.platform !== 'linux')('single-ticket intent check', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(cases)('checks a %s request after one model reply: %s', async (intent, question) => {
    const requestId = randomUUID();
    const app = Fastify();
    let setup: Awaited<ReturnType<typeof fixture>>;
    try {
      setup = await fixture(app, intent);
      const { propose, ledger, plan, observed } = setup;
      const response = await propose(requestId, question);
      expect(observed).toHaveBeenCalledExactlyOnceWith({ state: 'model', requestId }, question);
      const reply = response.json();
      expect(response.statusCode).toBe(intent === 'expired' ? 503 : 200);
      if (intent === 'positive') {
        expect(reply).toMatchObject({ state: 'preview', requestId, plan, previewId: expect.stringMatching(/.+/) });
        expect(ledger.read()).toStrictEqual({ state: 'prepared', requestId, plan });
      } else if (intent === 'expired') {
        expect(reply.state).toBe('unknown');
        expect(reply).not.toHaveProperty('previewId');
        expect(ledger.read()).toStrictEqual({ state: 'unknown', requestId });
      } else {
        const declined = { state: 'declined', requestId };
        expect(reply).toStrictEqual(declined);
        expect((await app.inject({ method: 'GET', url: endpoint })).json()).toStrictEqual(declined);
        expect((await propose(randomUUID(), positive)).statusCode).toBe(409);
        expect(ledger.read()).toStrictEqual(declined);
      }
    } finally {
      await app.close();
    }
    const { send, port, invoke, write } = setup;
    expect(send).toHaveBeenCalledOnce();
    expect(port.preview).toHaveBeenCalledTimes(intent === 'positive' ? 1 : 0);
    expect(port.revoke).toHaveBeenCalledOnce();
    expect(port.run).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
