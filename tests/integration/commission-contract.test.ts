import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { open } from './helpers/candidate-inventory.js';
import { SQLiteStore } from '../../src/persistence/store.js';
import { commissionLedger, type CommissionPlan } from '../../src/persistence/player-commission.js';
import { registerPlayerCommission } from '../../src/server/player-commission.js';
import * as admission from '../../src/server/commission-admission.js';
import * as provider from '../../src/providers/model-readonly.js';
import type { DirtOncePort } from '../../src/adapters/minecraft/candidate.js';

// Offline business contract, NOT field evidence. Real Fastify handlers, candidate runtime and
// SQLite owner/ledger. Substitute pairing and port admission here, not in the production API.
const path = '/api/v1/player-commission';
const plan: CommissionPlan = Object.freeze({ block: 'grass_block', target: Object.freeze({ x: 1, y: 5, z: 0 }),
  from: Object.freeze({ x: 0, y: 5, z: 0 }), stand: Object.freeze({ x: 0, y: 5, z: 0 }), dirtBefore: 0 });
const servers: FastifyInstance[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

// Preserve a recognizable privacy marker without appending a second intent.
const singleRequest = '  pLeAsE GaThEr OnE MoRe DiRt BlOcK.  ';
const privateQuestion = '  commission-private-question  ';
async function fixture(question = singleRequest) {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('network-forbidden')));
  const { runtime, write } = await open();
  const context = { ...runtime.bridge.context };
  const ledger = commissionLedger(runtime.store, runtime.ownership!, context);
  ledger.initialize();
  const requestId = randomUUID();
  const proposal = { requestId, context, question, allowDisclosure: true };
  let now = Date.now();
  const session = { expiresAt: now + 180_000 };
  const other = { ...session };
  const model = vi.spyOn(provider, 'proposeDirtGain').mockResolvedValue('proposed');
  vi.spyOn(admission, 'commissionIsolated').mockReturnValue(true);
  const invoke = vi.spyOn(runtime.router, 'invoke').mockImplementation(async call => ({
    callId: call.id, name: call.name, ok: true, result: { status: 'succeeded', outcome: 'confirmed' },
  }));
  const entered = vi.fn();
  const port: DirtOncePort = {
    matches: () => true, preview: () => plan, revoke: vi.fn(),
    async run(value, id, signal, current, dispatch) {
      entered(value, id, signal.aborted, current(), current);
      return dispatch(value.block);
    },
  };
  const mount = () => {
    const app = Fastify(); servers.push(app);
    registerPlayerCommission(app, runtime, { config: { ...provider.READONLY_PROVIDER,
      apiKeyFile: '/not-a-credential', allowModelNetwork: true }, port }, (req, write) => {
      if (write && req.headers['x-write'] !== 'yes') return undefined;
      return req.headers.cookie === 'first' ? session : req.headers.cookie === 'second' ? other : undefined;
    }, () => now);
    const post = (op: string, payload: object, cookie = 'first', permit = 'yes') => app.inject({
      method: 'POST', url: `${path}/${op}`, headers: { cookie, 'x-write': permit }, payload,
    });
    const get = (cookie = 'first') => app.inject({ method: 'GET', url: path, headers: { cookie } });
    const preview = async () => {
      const response = await post('propose', proposal);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ state: 'preview', requestId, plan, previewId: expect.any(String) });
      expect(response.body).not.toMatch(/please gather one more dirt block/i);
      return { context, requestId, previewId: response.json().previewId as string, allowAction: true };
    };
    return { get, post, preview };
  };
  return { ...mount(), mount, entered, write, invoke, model, runtime, ledger, context, requestId, session,
    proposal, advance: (ms: number) => { now += ms; } };
}

it('requires separate read, text and action grants; no partial context or client target can spend either stage', async () => {
  const f = await fixture();
  expect((await f.get('none')).statusCode).toBeGreaterThanOrEqual(400);
  expect((await f.post('propose', f.proposal, 'first', 'no')).statusCode).toBeGreaterThanOrEqual(400);
  for (const change of [{ allowDisclosure: false }, { context: { ...f.context, bodyEpoch: 'old' } }, { target: plan.target }]) {
    expect((await f.post('propose', { ...f.proposal, ...change })).statusCode).toBeGreaterThanOrEqual(400);
  }
  expect(f.model).not.toHaveBeenCalled(); expect(f.ledger.read().state).toBe('ready');
  const approval = await f.preview();
  expect((await f.get()).body).not.toContain(approval.previewId);
  for (const [cookie, permit, change] of [['first', 'no', {}], ['second', 'yes', {}], ['first', 'yes', { allowAction: false }],
    ['first', 'yes', { context: { ...f.context, connectionEpoch: 'old' } }], ['first', 'yes', { target: plan.target }],
    ['first', 'yes', { previewId: randomUUID() }], ['first', 'yes', { requestId: randomUUID() }]] as const) {
    const denied = await f.post('approve', { ...approval, ...change }, cookie, permit);
    expect(denied.statusCode).toBeGreaterThanOrEqual(400);
    expect(denied.json().state).toBe('unknown');
  }
  expect(f.model).toHaveBeenCalledOnce(); expect(f.entered).not.toHaveBeenCalled(); expect(f.invoke).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
// A different connection cannot see the writer's uncommitted row. Do not use ledger.read()
// inside the model/router boundary: a nested transaction could then masquerade as durable.
function committed(f: Fixture) {
  const reader = new SQLiteStore(f.runtime.ownership!.databasePath, { readonly: true });
  try {
    const row = reader.db.prepare("SELECT value FROM memory_scope WHERE key='player-commission:v1'").get() as { value: string };
    return JSON.parse(row.value) as { state: string; requestId?: string };
  } finally { reader.close(); }
}
function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
async function replay(f: Fixture, approval: object) {
  for (const requestId of [f.requestId, randomUUID()]) {
    await f.post('propose', { ...f.proposal, requestId });
    await f.post('approve', { ...approval, requestId });
  }
}

it('commits each debit before the external boundary, races both POSTs and rejects a bare positive receipt', async () => {
  const f = await fixture();
  const seen: unknown[] = [];
  const pending = gate();
  f.model.mockImplementationOnce(async (_, question, allowed, signal) => {
    seen.push([committed(f), question, allowed(), signal.aborted]);
    await pending.wait;
    return 'proposed';
  });
  const first = f.post('propose', f.proposal).then(r => r.json());
  try {
    await vi.waitFor(() => expect(f.model).toHaveBeenCalledOnce());
    expect((await f.get()).json().state).toBe('pending');
    expect(f.entered).not.toHaveBeenCalled();
    await f.post('propose', { ...f.proposal, requestId: randomUUID() });
  } finally { pending.release(); }
  const preview = await first;
  expect(preview).toMatchObject({ state: 'preview', previewId: expect.any(String), requestId: f.requestId, plan });
  const approval = { previewId: preview.previewId, requestId: f.requestId, context: f.context, allowAction: true };
  expect(seen).toEqual([[expect.objectContaining({ state: 'model', requestId: f.requestId }), f.proposal.question, true, false]]);
  expect(committed(f).state).toBe('prepared');
  expect(f.invoke).not.toHaveBeenCalled();
  const dispatched = gate();
  f.invoke.mockImplementationOnce(async call => {
    seen.push(committed(f));
    await dispatched.wait;
    return { callId: call.id, name: call.name, ok: true, result: { status: 'succeeded', outcome: 'confirmed', dirt: 1 } };
  });
  const attempt = f.post('approve', approval).then(r => r.json());
  try {
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
    expect(seen[1]).toMatchObject({ state: 'spent', requestId: f.requestId });
    await f.post('approve', approval);
  } finally { dispatched.release(); }
  expect((await attempt).state).toBe('unknown');
  await replay(f, approval);
  expect(f.entered).toHaveBeenCalledOnce(); expect(f.entered.mock.calls[0][0]).toBe(plan);
  expect(f.entered.mock.calls[0].slice(1, 4)).toEqual([f.requestId, false, true]);
  expect(f.invoke).toHaveBeenCalledOnce(); expect(f.model).toHaveBeenCalledOnce();
  const [call, options] = f.invoke.mock.calls[0];
  expect(call).toEqual({ id: f.requestId, name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'grass_block', count: 1 }) });
  expect(options).toMatchObject({ owner: f.runtime.ownerId, signal: expect.any(AbortSignal) });
  expect((await f.get('second')).json().state).toBe('unknown');
  expect(JSON.stringify(committed(f))).not.toContain(f.proposal.question.trim());
  expect(f.write).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
});

it.each(['model', 'action'])('does not cross the %s boundary if the SQLite schema no longer permits debit', async stage => {
  const f = await fixture();
  const approval = stage === 'action' ? await f.preview() : undefined;
  f.runtime.store.db.exec(`CREATE TRIGGER deny_spend BEFORE UPDATE ON memory_scope
    WHEN OLD.key='player-commission:v1' BEGIN SELECT RAISE(ABORT, 'private-sql-failure'); END`);
  const r = approval ? await f.post('approve', approval) : await f.post('propose', f.proposal);
  expect(r.body).not.toContain('private-sql-failure');
  expect(r.statusCode).toBeGreaterThanOrEqual(400);
  expect(r.json().state).toBe('unknown');
  expect(f.model).toHaveBeenCalledTimes(approval ? 1 : 0);
  expect(f.entered).not.toHaveBeenCalled(); expect(f.invoke).not.toHaveBeenCalled();
  expect(committed(f).state).toBe(approval ? 'prepared' : 'ready');
});

it('rejects late delivery after an early cancellation and aborts an in-flight proposal without refund', async () => {
  const f = await fixture();
  const stale = randomUUID();
  const cancel = (requestId: string) => f.post('cancel', { context: f.context, requestId });
  expect((await cancel(stale)).statusCode).toBe(200);
  await f.post('propose', { ...f.proposal, requestId: stale });
  expect(f.model).not.toHaveBeenCalled();
  const pending = gate();
  f.model.mockImplementationOnce(async () => { await pending.wait; return 'proposed'; });
  const attempt = f.post('propose', f.proposal).then(r => r.json());
  try {
    await vi.waitFor(() => expect(f.model).toHaveBeenCalledOnce());
    expect((await cancel(f.requestId)).statusCode).toBe(200);
    expect(f.model.mock.calls[0][3].aborted).toBe(true);
  } finally { pending.release(); }
  expect((await attempt).previewId).toBeUndefined();
  await replay(f, { context: f.context, allowAction: true, previewId: randomUUID() });
  expect(f.model).toHaveBeenCalledOnce(); expect(f.entered).not.toHaveBeenCalled();
  expect((await f.get()).json().state).toBe('unknown');
});

it.each(['cancel', 'preview-timeout', 'session-expiry', 'remount'])('rejects a captured ticket after %s', async reason => {
  const f = await fixture();
  if (reason === 'session-expiry') f.session.expiresAt -= 170_000;
  const approval = await f.preview();
  const requests = reason === 'remount' ? f.mount() : f;
  if (reason === 'cancel') {
    const r = await f.post('cancel', { context: f.context, requestId: f.requestId });
    expect(r.statusCode).toBe(200); expect(r.body).not.toContain(approval.previewId);
  }
  if (reason === 'preview-timeout') f.advance(60_001);
  if (reason === 'session-expiry') f.advance(10_001);
  await requests.post('approve', approval);
  await requests.post('propose', { ...f.proposal, requestId: randomUUID() }, 'second');
  const history = await requests.get('second');
  expect(history.body).not.toContain(approval.previewId);
  expect(history.json().state).toBe('unknown');
  expect(f.model).toHaveBeenCalledOnce(); expect(f.entered).not.toHaveBeenCalled(); expect(f.invoke).not.toHaveBeenCalled();
});

it.each(['model', 'prepared', 'spent'])('makes orphan %s history readable, not a new grant or action', async stage => {
  const f = await fixture();
  f.ledger.claimModel(f.requestId);
  if (stage !== 'model') f.ledger.prepare(f.requestId, plan);
  if (stage === 'spent') f.ledger.claimAction(f.requestId);
  expect(committed(f).state).toBe(stage);
  const next = f.mount();
  expect((await next.get('second')).json().state).toBe('unknown');
  await replay({ ...f, ...next }, { context: f.context, allowAction: true, previewId: randomUUID() });
  expect(f.model).not.toHaveBeenCalled(); expect(f.entered).not.toHaveBeenCalled(); expect(f.invoke).not.toHaveBeenCalled();
});

it.each(['cancel', 'elapsed', 'lost-response'])('keeps a spent action spent on %s during dispatch', async reason => {
  const f = await fixture();
  const approval = await f.preview();
  const pending = gate();
  f.invoke.mockImplementationOnce(async call => {
    await pending.wait;
    if (reason === 'lost-response') throw Error('private-router-error');
    return { callId: call.id, name: call.name, ok: true };
  });
  const attempt = f.post('approve', approval).then(r => r);
  try {
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
    const signal = f.invoke.mock.calls[0][1]!.signal!;
    expect(signal.aborted).toBe(false);
    if (reason === 'cancel') {
      const cancel = { context: f.context, requestId: f.requestId };
      await f.post('cancel', cancel, 'second');
      await f.post('cancel', { ...cancel, requestId: randomUUID() });
      expect(signal.aborted).toBe(false);
      expect((await f.post('cancel', cancel)).statusCode).toBe(200);
      expect(signal.aborted).toBe(true);
    }
    if (reason === 'elapsed') {
      f.advance(20_001);
      expect(f.entered.mock.calls[0][4]()).toBe(false);
    }
  } finally { pending.release(); }
  const reply = await attempt;
  expect(reply.body).not.toContain('private-router-error');
  expect(reply.json().state).toBe('unknown');
  await replay(f, approval);
  expect(f.model).toHaveBeenCalledOnce(); expect(f.entered).toHaveBeenCalledOnce(); expect(f.invoke).toHaveBeenCalledOnce();
  expect((await f.get('second')).json().state).toBe('unknown');
});

it('declines the private placeholder even when the model proposes, without leaking it or refunding the ticket', async () => {
  const f = await fixture(privateQuestion);
  const response = await f.post('propose', f.proposal);
  expect(response.json()).toEqual({ state: 'declined', requestId: f.requestId });
  await replay({ ...f, proposal: { ...f.proposal, question: singleRequest } },
    { context: f.context, allowAction: true, previewId: randomUUID() });
  const history = await f.get('second');
  expect(history.json().state).toBe('declined');
  expect(committed(f).state).toBe('declined');
  expect(response.body + history.body + JSON.stringify(committed(f))).not.toContain(privateQuestion.trim());
  expect(f.model).toHaveBeenCalledOnce(); expect(f.model.mock.calls[0][1]).toBe(privateQuestion);
  expect(f.entered).not.toHaveBeenCalled(); expect(f.invoke).not.toHaveBeenCalled(); expect(f.write).not.toHaveBeenCalled();
});

it('never reopens a lost model window and never discloses the error or question through history', async () => {
  const f = await fixture(privateQuestion);
  f.model.mockRejectedValueOnce(Error(`private-model-error:${f.proposal.question}`));
  const response = await f.post('propose', f.proposal);
  expect(response.json().state).toBe('unknown');
  await replay(f, { context: f.context, allowAction: true, previewId: randomUUID() });
  const history = await f.get('second');
  expect(history.json().state).toBe('unknown');
  expect(response.body + history.body + JSON.stringify(committed(f))).not.toMatch(/private-model-error|commission-private-question/);
  expect(f.model).toHaveBeenCalledOnce(); expect(f.invoke).not.toHaveBeenCalled();
});

it('does not let a different pairing cancel a future proposal or inherit its review ticket', async () => {
  const f = await fixture();
  await f.post('cancel', { context: f.context, requestId: f.requestId }, 'second');
  const approval = await f.preview();
  await f.post('approve', approval, 'second');
  expect(f.entered).not.toHaveBeenCalled();
  expect((await f.get()).json().state).toBe('pending');
});

it('cannot revive the oldest early cancellation by filling its bounded set', async () => {
  const f = await fixture();
  for (let n = 0; n < 130; n++) {
    const r = await f.post('cancel', { context: f.context, requestId: n ? randomUUID() : f.requestId });
    if (n < 128) expect(r.statusCode).toBe(200);
  }
  await f.post('propose', f.proposal);
  await f.post('propose', { ...f.proposal, requestId: randomUUID() });
  expect(f.model).not.toHaveBeenCalled(); expect(committed(f).state).toBe('ready');
});

it('cannot revive a reviewed plan across real ControlService pause and resume', async () => {
  const f = await fixture();
  const approval = await f.preview();
  const { control } = f.runtime;
  const old = control.abortSignal;
  for (const command of ['pause', 'resume']) {
    const receipt = await control.command({ command, requestId: randomUUID(), payload: {} });
    expect(receipt.state).toBe('terminal');
  }
  expect(old.aborted).toBe(true); expect(control.abortSignal).not.toBe(old);
  expect(control.pausedValue).toBe(false);
  await replay(f, approval);
  expect(f.entered).not.toHaveBeenCalled(); expect(f.invoke).not.toHaveBeenCalled();
  expect(f.model).toHaveBeenCalledOnce(); expect((await f.get()).json().state).toBe('unknown');
});

it('cannot invoke from an ambient uncommitted SQLite transaction even with a correct approval', async () => {
  const f = await fixture();
  const approval = await f.preview();
  const db = f.runtime.store.db;
  db.exec('BEGIN');
  try {
    const response = await f.post('approve', approval);
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.json().state).toBe('unknown');
    expect(committed(f).state).toBe('prepared');
  } finally { if (db.inTransaction) db.exec('ROLLBACK'); }
  await replay(f, approval);
  expect(f.invoke).not.toHaveBeenCalled(); expect(f.entered).not.toHaveBeenCalled();
  expect(f.model).toHaveBeenCalledOnce(); expect((await f.get()).json().state).toBe('unknown');
});
