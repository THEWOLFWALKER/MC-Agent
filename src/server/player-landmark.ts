import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { approvedMinecraft, matchesMinecraftPort, minecraftBinding, minecraftMoving, minecraftProfile, minecraftReady } from '../adapters/minecraft/candidate.js';
import { canonicalJson, canonicalScopeKey, resolveStableScope } from '../contracts/context.js';
import type { RuntimeAssembly } from '../execution/factory.js';
import { RuntimeOwnershipLock } from '../execution/ownership.js';
import { currentBodyObservation, observationSupport } from '../motor/contracts.js';
import { hasCommissionMarker } from '../persistence/player-commission.js';

const field = z.string().min(1);
const identity = z.object({ serverProfileId: z.literal(minecraftProfile), accountId: field, worldGenerationId: field,
  dimension: z.literal('minecraft:overworld'), connectionEpoch: field, bodyEpoch: field }).strict();
const request = z.object({ context: identity, confirmSameSave: z.literal(true) }).strict();
const key = 'player-landmark:v1';
const horizontal = z.number().int().min(-30000000).lt(30000000);
const point = z.object({ version: z.literal(1), scopeKey: z.string().regex(/^[a-f0-9]{64}$/),
  x: horizontal, y: z.number().int().min(-64).max(320), z: horizontal }).strict();
function check(ok: unknown): asserts ok { if (!ok) throw Error('landmark-unavailable'); }
const fail = (reply: FastifyReply, code = 503) => reply.code(code).send({ state: 'unavailable' });

// This is a private slot, not a place, memory retrieval result or input target.
// Validate existing v9 storage without opening another connection or migrating.
function readPoint(store: RuntimeAssembly['store'], scopeKey: string) {
  const { db } = store;
  check(db.prepare("SELECT sql FROM main.sqlite_schema WHERE type='table' AND name='memory_scope'").pluck().get()
    === 'CREATE TABLE memory_scope(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  check(!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE tbl_name='memory_scope' AND type='trigger' COLLATE NOCASE").get()
    && !db.prepare('SELECT 1 FROM temp.sqlite_schema LIMIT 1').get()
    && db.prepare('SELECT version FROM main.schema_migrations ORDER BY version').pluck().all().join(',') === '1,2,3,4,5,6,7,8,9'
    && !hasCommissionMarker(store));
  const rows = db.prepare(`SELECT key,value FROM main.memory_scope WHERE CAST(key AS TEXT) GLOB 'player-landmark:*' LIMIT 2`).all() as { key: unknown; value: unknown }[];
  if (!rows.length) return;
  const [row] = rows;
  check(rows.length === 1 && row.key === key && typeof row.value === 'string' && row.value.length <= 256);
  const parsed = point.parse(JSON.parse(row.value));
  check(parsed.scopeKey === scopeKey && canonicalJson(parsed) === row.value);
  return parsed;
}

export function registerPlayerLandmark(app: FastifyInstance, runtime: RuntimeAssembly, port: number,
  authorize: (req: FastifyRequest) => object | undefined, isolated: () => boolean) {
  const { bridge, bodyAdapter: body, control, session, store, ownership } = runtime;
  const context = identity.parse(bridge.context), scope = resolveStableScope(context);
  check(scope.status === 'resolved' && Number.isInteger(port) && port >= 1024 && port <= 65535 && matchesMinecraftPort(bridge, port));
  // A configured profile and port are NOT proof of a remote save's identity.
  // The caller must explicitly confirm continuity on every operation.
  const scopeKey = createHash('sha256').update(JSON.stringify(['127.0.0.1', port, canonicalScopeKey(scope.scope)])).digest('hex');
  const lock = ownership?.owner, db = store.db;
  check(body && lock && ownership instanceof RuntimeOwnershipLock);
  const original = lstatSync(ownership.databasePath, { bigint: true });
  let busy = false, closed = false;
  app.addHook('preClose', async () => { closed = true; });
  // Only these two endpoints use the exact UTF-8 JSON.stringify wire form.
  // A decoded object alone cannot distinguish a repeated confirmation or alias.
  app.register(async scoped => {
    scoped.removeContentTypeParser('application/json');
    scoped.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 2048 }, (_req, raw, done) => {
      try {
        check(Buffer.isBuffer(raw) && raw.length <= 2048);
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
        const parsed: unknown = JSON.parse(text);
        check(JSON.stringify(parsed) === text);
        done(null, parsed);
      } catch { done(Error('landmark-unavailable')); }
    });
    register(scoped, 'save');
    register(scoped, 'distance');
  });
  const register = (scoped: FastifyInstance, op: 'save' | 'distance') => {
    const url = `/api/v1/player-landmark/${op}`;
    scoped.post(url, {
      bodyLimit: 2048,
      onRequest: async (_req, reply) => { reply.header('Cache-Control', 'no-store'); },
      errorHandler: (_error, _req, reply) => fail(reply, 400),
    }, async (req, reply) => {
      if (busy || closed) return fail(reply);
      busy = true;
      try {
        const pair = authorize(req);
        if (!pair || typeof pair !== 'object') return fail(reply, 403);
        const input = request.safeParse(req.body);
        if (req.url !== url || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')
          || !input.success || !isDeepStrictEqual(input.data.context, context)) return fail(reply, 400);
        const generation = control.abortSignal;
        const guard = () => {
          check(!closed && !req.raw.aborted && !reply.raw.destroyed && !reply.sent && authorize(req) === pair && isolated());
          check(runtime.bridge === bridge && runtime.bodyAdapter === body && runtime.store === store && store.db === db
            && runtime.session === session && session.state === 'running' && runtime.control === control && !generation.aborted
            && generation === control.abortSignal && !control.pausedValue && !control.closedValue && !control.stoppingValue
            && !runtime.inputsEnabled && !body.digBlock && isDeepStrictEqual(bridge.context, context) && runtime.observationAvailable()
            && approvedMinecraft(bridge, body) && matchesMinecraftPort(bridge, port) && minecraftReady(bridge) && !minecraftMoving(bridge));
          check(runtime.ownership === ownership && ownership.held && ownership.owner === lock && ownership.epoch === lock.epoch
            && db.open && !db.memory && !db.readonly && db.name === ownership.databasePath
            && readFileSync(ownership.lockPath, 'utf8') === JSON.stringify(lock));
          const file = lstatSync(ownership.databasePath, { bigint: true });
          check(file.isFile() && file.nlink === 1n && file.dev === original.dev && file.ino === original.ino);
        };
        guard();
        const start = performance.now();
        const frame = await body.observe({ signal: generation });
        const current = () => {
          guard();
          check(frame.observedAt >= start && frame.source === 'observed-server' && frame.poseEvidence === 'client-feedback'
            && observationSupport(frame) === 'supported' && currentBodyObservation(frame, body, context)
            && minecraftBinding(frame, body, context) && body.peek?.() === frame);
        };
        current();
        const { pose, velocity } = frame;
        // Grounded Mineflayer frames can retain a small downward gravity term.
        check(velocity && velocity.x === 0 && velocity.z === 0
          && (velocity.y === 0 || Math.abs(velocity.y + 0.08 * 0.98) < 1e-7));
        const feet = point.parse({ version: 1, scopeKey, x: Math.floor(pose.x), y: Math.floor(pose.y), z: Math.floor(pose.z) });
        check(!db.inTransaction && db.pragma('journal_mode', { simple: true }) === 'wal');
        const transact = db.transaction(() => {
          const saved = readPoint(store, scopeKey);
          if (op === 'save') {
            check(!saved && db.prepare('INSERT INTO main.memory_scope(key,value) VALUES (?,?)').run(key, canonicalJson(feet)).changes === 1);
            current(); // Last fence inside the transaction: any failure rolls back the INSERT.
            return { state: 'saved' };
          }
          current();
          return saved ? { state: 'distance', blocks: Math.hypot(feet.x - saved.x, feet.y - saved.y, feet.z - saved.z) } : { state: 'empty' };
        });
        if (op === 'distance') return transact.deferred();
        db.pragma('synchronous = FULL');
        return transact.immediate();
      } catch { return fail(reply); }
      finally { busy = false; }
    });
  };
}
