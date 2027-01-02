import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { minecraftBinding, minecraftInventory, minecraftReady } from '../adapters/minecraft/candidate.js';
import { quantity } from '../adapters/minecraft/inventory.js';
import { currentBodyObservation, observationSupport } from '../motor/contracts.js';
import { canonicalScopeKey, resolveStableScope } from '../contracts/context.js';
import type { RuntimeAssembly } from '../execution/factory.js';
import { commissionLedger, type CommissionPlan } from '../persistence/player-commission.js';
import { commissionFailure, proposeDirtGain } from '../providers/model-readonly.js';
import { commissionIsolated, consumeFixedPermit, type CommissionOption } from './commission-admission.js';
import { singleDirtRequest } from './commission-intent.js';

const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i).toLowerCase();
const string = z.string().min(1);
const identity = z.object({ serverProfileId: string, accountId: string, worldGenerationId: string,
  dimension: string, connectionEpoch: string, bodyEpoch: string }).strict();
const base = z.object({ requestId: uuid, context: identity }).strict();
const proposal = base.extend({ allowDisclosure: z.literal(true),
  question: string.refine(q => Boolean(q.trim()) && Buffer.byteLength(q) <= 1024) });
const approval = base.extend({ previewId: uuid, allowAction: z.literal(true) });
const fixedBase = base.extend({ fixed: z.literal('dirt-one') });
const fixedProposal = fixedBase.extend({ allowPreview: z.literal(true) });
const fixedApproval = approval.extend({ fixed: z.literal('dirt-one') });
const scopeOf = (context: RuntimeAssembly['bridge']['context']) => {
  const scope = resolveStableScope(context);
  if (scope.status !== 'resolved') throw Error('commission-scope-unavailable');
  return canonicalScopeKey(scope.scope);
};
const effectKey = (scope: string, id: string) =>
  `gather:${createHash('sha256').update(JSON.stringify([scope,id])).digest('hex')}:0`;
const sequence = z.string().regex(/^\d{1,20}$/);
const receipt = z.object({ ok: z.literal(true), name: z.literal('start_skill'), callId: string,
  result: z.object({ executionId: string, status: z.literal('succeeded'), outcome: z.literal('confirmed'),
    positionAtResult: z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite(), revision: sequence }) }) });
const frame = z.object({ context: identity, planar: z.literal(false), bindingGeneration: string,
  revision: sequence, worldRevision: sequence, cellRevision: sequence, observedAt: z.number().finite(),
  inventory: z.number().int().safe().nonnegative(), drop: z.object({ item: z.literal('dirt'), count: z.number().int().safe().nonnegative() }),
  cell: string, block: string, lastCommandId: string.optional() });
const gain = z.object({ observedFree: z.literal(true), inventoryDelta: z.literal(1), collected: z.literal(1),
  outcome: z.literal('confirmed'), commandId: string, baseline: frame, observation: frame });

// A successful receipt is only a locator. Never attribute a matching row from another call,
// nor reconstruct the old result from whatever the player happens to carry after reconnecting.
function observed(runtime: RuntimeAssembly, scope: string, requestId: string, plan: CommissionPlan, response: unknown) {
  const { result, callId } = receipt.parse(response);
  const { store, bridge: { context } } = runtime;
  const position = result.positionAtResult;
  if (callId !== requestId || !same(plan.from, { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) })) return false;
  const execution = store.getExecutionById(result.executionId);
  if (!execution || execution.executionId !== result.executionId || execution.skillId !== 'gather_blocks'
    || execution.status !== 'succeeded' || execution.outcome !== 'confirmed' || execution.scopeKey !== scope
    || execution.contextStatus !== 'resolved' || !same(execution.context, context)) return false;
  const id = effectKey(scope, requestId);
  const rows = store.listEffects(result.executionId);
  const effect = rows[0];
  if (rows.length !== 1 || !effect || effect.effectId !== id || effect.executionId !== result.executionId
    || effect.scopeKey !== scope || effect.contextStatus !== 'resolved' || !same(effect.context, context)
    || effect.status !== 'confirmed' || effect.actionOrdinal !== 0 || effect.revision !== 2
    || !same(effect.intent, { kind: 'dig', block: plan.block, ...plan.target, ordinal: 0 })) return false;
  const { commandId, baseline: a, observation: b } = gain.parse(effect.evidence);
  const body = runtime.bodyAdapter;
  const latest = body?.peek?.();
  if (!latest || !body || !currentBodyObservation(latest, body, context, false)
    || !minecraftBinding(latest, body, context) || latest.bindingGeneration !== b.bindingGeneration
    || observationSupport(latest) !== 'supported' || BigInt(latest.revision) < BigInt(position.revision)
    || BigInt(position.revision) < BigInt(b.revision)
    || (!same(plan.from, plan.stand) && BigInt(position.revision) === BigInt(b.revision))) return false;
  const { x, y, z } = latest.pose;
  const slots = minecraftInventory(latest);
  if (!same(plan.from, { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) }) || !slots
    || quantity(slots, 'dirt') !== b.drop.count || quantity(slots) !== b.inventory) return false;
  return same(a.context, context) && same(b.context, context) && a.bindingGeneration === b.bindingGeneration
    && a.cell === 'blocked' && a.block === plan.block && b.cell === 'free' && b.block === 'air'
    && a.lastCommandId !== commandId && b.lastCommandId === commandId && b.observedAt > a.observedAt
    && BigInt(b.revision) > BigInt(a.revision) && BigInt(b.worldRevision) > BigInt(a.worldRevision)
    && BigInt(b.cellRevision) > BigInt(a.cellRevision) && a.drop.count === plan.dirtBefore
    && a.inventory >= a.drop.count && b.inventory === a.inventory + 1 && b.drop.count === a.drop.count + 1;
}

type Session = { expiresAt: number };
type Attempt = {
  id: string; session: Session; generation: AbortSignal; controller: AbortController;
  expires: number; cutoff: number; timer?: NodeJS.Timeout; revoke: () => void;
  phase: 'model' | 'fixed' | 'preview' | 'action'; preview?: { id: string; plan: CommissionPlan };
};
const root = '/api/v1/player-commission';
const unknown = { state: 'unknown' } as const;
const fail = (reply: FastifyReply, status: number) => reply.code(status).send({ ...unknown, code: 'commission-unavailable' });
export function registerPlayerCommission(app: FastifyInstance, runtime: RuntimeAssembly,
  option: CommissionOption, access: (request: FastifyRequest, write: boolean) => Session | undefined,
  now: () => number) {
  const { port, config } = option;
  const fixed = 'fixed' in config;
  if (fixed) consumeFixedPermit(runtime, option);
  else if (!commissionIsolated(runtime, port)) throw Error('player-commission-configuration-invalid');
  const { bridge, store, ownership, control, session: runtimeSession, bodyAdapter } = runtime;
  const context = identity.parse(bridge.context);
  const scope = scopeOf(context);
  if (!ownership) throw Error('commission-ownership-required');
  const ledger = fixed ? commissionLedger(store, ownership, context, 'fixed') : commissionLedger(store, ownership, context);
  let active: Attempt | undefined;
  let closed = false;
  const canceledByPair = new WeakMap<Session, Set<string>>(); // A cancel may overtake a proposal sent by the same tab.
  type Checkpoint = NonNullable<ReturnType<typeof commissionFailure>> | 'inspection' | 'action-unconfirmed';
  // One short-lived hint for the current service only. Never recover authority
  // from it or persist exceptions, model data or credentials in the ledger.
  let hint: { id: string; checkpoint: Checkpoint } | undefined;
  function end(a: Attempt, uncertain: boolean): boolean {
    if (active !== a) return false;
    active = undefined;
    clearTimeout(a.timer);
    a.generation.removeEventListener('abort', a.revoke);
    a.controller.abort();
    let revoked = false, committed = false;
    try { revoked = port.revoke() === undefined; } finally {
      if (uncertain) {
        try {
          committed = ledger.finish(a.id, 'unknown') === undefined;
          if (!fixed) hint = { id: a.id, checkpoint: a.phase === 'action' ? 'action-unconfirmed' : 'revoked' };
        } catch { /* an orphaned spend is permanently non-retryable */ }
      }
    }
    return revoked && committed && a.controller.signal.aborted;
  }
  function limit(a: Attempt, duration: number) {
    clearTimeout(a.timer);
    const remaining = Math.min(duration, a.session.expiresAt - now());
    a.expires = Math.min(now() + remaining, a.session.expiresAt);
    a.cutoff = performance.now() + remaining;
    a.timer = setTimeout(a.revoke, Math.max(0, remaining));
    a.timer.unref();
  }
  const isolated = () => runtime.bridge === bridge && runtime.store === store && runtime.ownership === ownership && ownership.held
    && (!fixed || (runtime.control === control && runtime.session === runtimeSession && runtime.bodyAdapter === bodyAdapter))
    && same(bridge.context, context) && commissionIsolated(runtime, port, fixed);
  const running = () => !closed && isolated() && runtime.session.state === 'running' && runtime.control === control
    && !control.pausedValue && !control.closedValue && !control.stoppingValue;
  const originalAuthority = (a: Attempt) => !a.generation.aborted
    && a.generation === control.abortSignal && running() && ledger.owns()
    && now() < Math.min(a.expires, a.session.expiresAt) && performance.now() < a.cutoff;
  const valid = (a: Attempt) => active === a && !a.controller.signal.aborted && originalAuthority(a);
  const ready = () => runtime.observationAvailable() && minecraftReady(bridge);
  function status(readOnly = false) {
    if (active && !valid(active)) active.revoke();
    const { state, plan, requestId } = ledger.read();
    const transient = state === 'spent' || state === 'prepared' || state === 'model' || state === 'fixed';
    return { state: transient ? (active && active.id === requestId ? 'pending' : 'unknown') : state,
      ...(requestId ? { requestId } : {}), ...(plan ? { plan } : {}),
      ...(readOnly && state === 'unknown' && hint && hint.id === requestId ? { checkpoint: hint.checkpoint } : {}) };
  }
  app.addHook('preClose', async () => { closed = true; active?.revoke(); });
  const common = { bodyLimit: 16 * 1024,
    onRequest: async (_request: FastifyRequest, reply: FastifyReply) => { reply.header('Cache-Control', 'no-store'); },
    errorHandler: (_error: unknown, _request: FastifyRequest, reply: FastifyReply) => fail(reply, 400) };
  app.get(root, common, async (req, reply) => {
    const session = access(req, false);
    if (!session || now() >= session.expiresAt || req.url.includes('?')) return fail(reply, 403);
    if (!isolated()) return fail(reply, 503);
    return status(true);
  });
  if (fixed) {
    // Only the managed fixed client sends these three wire forms. Reject
    // ambiguous duplicate/aliased grants before JSON parsing can collapse them.
    void app.register(async scoped => {
      scoped.removeContentTypeParser('application/json');
      scoped.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: common.bodyLimit }, (_req, raw, done) => {
        try {
          if (!Buffer.isBuffer(raw)) throw Error();
          const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
          const parsed: unknown = JSON.parse(text);
          if (JSON.stringify(parsed) !== text) throw Error();
          done(null, parsed);
        } catch { done(Error('commission-unavailable')); }
      });
      for (const op of ['propose','approve','cancel'] as const) register(scoped, op);
    });
  } else for (const op of ['propose','approve','cancel'] as const) register(app, op);
  function register(server: FastifyInstance, op: 'propose' | 'approve' | 'cancel') {
    server.post(`${root}/${op}`, common, (req, reply) => handle(req, reply, op));
  }
  async function handle(req: FastifyRequest, reply: FastifyReply, op: 'propose' | 'approve' | 'cancel') {
    const session = access(req, true);
    if (!session || now() >= session.expiresAt) return fail(reply, 403);
    if (req.url.includes('?') || req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return fail(reply, 400);
    const schema = fixed ? (op === 'propose' ? fixedProposal : op === 'approve' ? fixedApproval : fixedBase)
      : (op === 'propose' ? proposal : op === 'approve' ? approval : base);
    const input = schema.safeParse(req.body);
    if (!input.success || !same(input.data.context, context)) return fail(reply, 400);
    const id = input.data.requestId;
    const canceled = canceledByPair.get(session) ?? new Set<string>();
    if (op === 'cancel') {
      canceledByPair.set(session, canceled);
      if (active?.session === session && active.id === id) active.revoke();
      if (canceled.size < 128) canceled.add(id);
      return unknown;
    }
    if (active && !valid(active)) active.revoke();
    if (!running() || (!fixed && !ready())) return fail(reply, 503);
    let a: Attempt;
    if (op === 'propose') {
      if (active || canceled.size >= 128 || canceled.has(id) || ledger.read().state !== 'ready') return fail(reply, 409);
      if (fixed) ledger.claimFixed(id); else ledger.claimModel(id);
      a = { id, session, controller: new AbortController(), generation: control.abortSignal, phase: fixed ? 'fixed' : 'model', expires: 0, cutoff: 0,
        revoke: () => end(a, true) };
      active = a;
      a.generation.addEventListener('abort', a.revoke, { once:true });
      limit(a, 32_000);
    } else {
      if (!active || active.session !== session || active.id !== id || active.phase !== 'preview' || !active.preview
        || !('previewId' in input.data) || active.preview.id !== input.data.previewId) return fail(reply, 409);
      a = active;
      if (!valid(a)) { a.revoke(); return fail(reply, 409); }
      a.phase = 'action';
      limit(a, 20_000);
    }
    // The preview outlives this response but never the pairing, lifecycle generation or deadline.
    // Loss of evidence is irreversible for this response only. Do not change
    // the existing grant checks or turn a later successful check into recovery.
    let uninterrupted = true;
    const track = (guard: () => boolean) => {
      let ok = false;
      try { return ok = guard(); } finally { if (!ok) uninterrupted = false; }
    };
    const current = () => track(() => !req.raw.aborted && !reply.raw.destroyed && access(req, true) === session && valid(a));
    req.raw.once('aborted', a.revoke);
    reply.raw.once('close', a.revoke);
    let stage: 'model' | 'inspection' | undefined;
    try {
      if (!current()) throw Error();
      if (op === 'propose') {
        let decision: 'proposed' | 'declined' = 'proposed';
        if (!fixed) {
          if (!('question' in input.data) || typeof input.data.question !== 'string') throw Error();
          stage = 'model';
          decision = await proposeDirtGain(config, input.data.question, current, a.controller.signal);
          stage = undefined;
        }
        if (!current()) throw Error();
        stage = 'inspection';
        if (!track(ready)) throw Error();
        // This can only narrow a proposal. A mismatch spends the same ticket
        // as a model refusal, without inspecting a target or issuing a plan.
        if (!fixed && decision === 'proposed' && !('question' in input.data && typeof input.data.question === 'string'
          && singleDirtRequest(input.data.question))) {
          decision = 'declined';
        }
        const plan = decision === 'proposed' ? port.preview() : undefined;
        stage = undefined;
        if (!current()) throw Error();
        if (!plan) {
          ledger.finish(id, decision === 'declined' ? 'declined' : 'no-target');
          end(a, false);
        } else {
          ledger.prepare(id, plan);
          if (!current()) throw Error();
          a.phase = 'preview';
          a.preview = { plan, id: randomUUID() };
          limit(a, 60_000);
          if (fixed) {
            // The normal request listeners below are removed before serialization.
            // Keep the preview revocable until this response actually finishes.
            const lost = () => a.revoke();
            reply.raw.once('close', lost);
            reply.raw.once('finish', () => reply.raw.off('close', lost));
          }
          return { state: 'preview', requestId: id, previewId: a.preview.id, expiresAt: a.expires, plan };
        }
      } else {
        const plan = a.preview!.plan;
        if (fixed && (!ready() || !current())) throw Error();
        if (store.getEffect(effectKey(scope,id))) throw Error();
        ledger.claimAction(id);
        if (!current()) throw Error();
        const signal = a.controller.signal;
        let invoked = false;
        const result = await port.run(plan, id, signal, current, async block => {
          if (invoked || !current() || block !== plan.block) throw Error();
          invoked = true;
          return runtime.router.invoke({ id, name: 'start_skill', arguments: JSON.stringify({ skill:'gather_blocks', block, count:1 }) },
            { owner: runtime.ownerId, signal });
        });
        if (!invoked || !current() || !ready() || !observed(runtime, scope, id, plan, result) || !current()) throw Error();
        ledger.finish(id, 'observed');
        end(a, false);
      }
      return status();
    } catch (error) {
      const first = active === a;
      const ended = end(a, true); // Never wait for diagnostics before revoking and spending.
      if (!fixed && first && hint?.id === id && stage) {
        hint = undefined;
        let checkpoint: Exclude<Checkpoint, 'action-unconfirmed'> | undefined;
        if (stage === 'inspection') checkpoint = 'inspection';
        else {
          try {
            const reason = commissionFailure(error);
            if (reason === 'preflight' || reason === 'transport-unconfirmed' || reason === 'response-invalid' || reason === 'revoked') {
              checkpoint = reason;
            }
          } catch { /* An unclassified error stays unknown. */ }
        }
        if (checkpoint) {
          hint = { id, checkpoint };
          // A cached GET hint alone is never evidence for the original POST.
          // Revalidate both sides of the synchronous read; no request or retry.
          const eligible = () => uninterrupted && !active && req.headers.origin === `http://${req.headers.host}`
            && access(req, true) === session && ready() && originalAuthority(a) && access(req, true) === session
            // External checks may themselves have invalidated the original snapshot.
            && runtime.session === runtimeSession && runtimeSession.state === 'running' && runtime.bodyAdapter === bodyAdapter
            && runtime.bridge === bridge && same(bridge.context, context) && runtime.store === store
            && runtime.ownership === ownership && ownership?.held === true && runtime.control === control
            && !control.pausedValue && !control.closedValue && !control.stoppingValue
            && a.generation === control.abortSignal && !a.generation.aborted && a.session === session
            && !canceledByPair.get(session)?.has(id) && !req.raw.aborted && !reply.raw.destroyed && !reply.sent
            && !closed && !active && uninterrupted;
          try {
            if (ended && op === 'propose' && a.phase === 'model' && !a.preview && eligible()) {
              const row = ledger.read();
              if (row.requestId === id && row.state === 'unknown' && !('plan' in row) && eligible()) {
                reply.header('X-Commission-Checkpoint', checkpoint);
              }
            }
          } catch { /* Optional metadata cannot change the original failure response. */ }
        }
      }
      return fail(reply, 503);
    } finally {
      req.raw.off('aborted', a.revoke);
      reply.raw.off('close', a.revoke);
    }
  }
}
