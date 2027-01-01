import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { approvedMinecraft, minecraftProfile, minecraftReady } from '../adapters/minecraft/candidate.js';
import { askPlayerReadonly } from '../agent/player-readonly.js';
import type { RuntimeAssembly } from '../execution/factory.js';
import { validatePlayerReadonly, type ReadonlyModelOptions } from '../providers/model-readonly.js';
import type { ControlServerOptions } from './index.js';

const unsafe = () => new Error('player-readonly-configuration-invalid');

/** Resolve before login, then again at server construction. The operator supplies a trusted build,
 * never a user-writable upload directory or a tree containing the credential/database. */
export function playerWebRoot(webRoot: string | undefined, privateFiles: string[]): string {
  try {
    const root = resolve(webRoot ?? './dist/web');
    if (webRoot !== undefined && (!webRoot.trim() || webRoot.split(sep).includes('..'))
      || root === dirname(root) || realpathSync.native(root) !== root) throw unsafe();
    const index = join(root, 'index.html');
    for (let path = index; ; path = dirname(path)) {
      const stat = lstatSync(path);
      if (path === index ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) throw unsafe();
      const stickyParent = path !== index && path !== root && stat.uid === 0 && (stat.mode & 0o1000) !== 0;
      if (stat.uid !== 0 && stat.uid !== process.getuid?.() || (stat.mode & 0o022) && !stickyParent) throw unsafe();
      if (dirname(path) === path) break;
    }
    for (const file of privateFiles) {
      const canonical = realpathSync.native(file);
      const stat = lstatSync(canonical);
      if (file.split(sep).includes('..') || canonical !== resolve(file) || !stat.isFile() || stat.nlink !== 1) throw unsafe();
      const rel = relative(root, canonical);
      if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) throw unsafe();
    }
    return root;
  } catch { throw unsafe(); }
}

function isolated(runtime: RuntimeAssembly) {
  const { bridge, bodyAdapter, providerMetadata, dependencies } = runtime;
  return runtime.runtimeProfile === minecraftProfile && runtime.ownership?.held === true
    && bridge.context.serverProfileId === minecraftProfile && bodyAdapter?.source === 'observed-server'
    && approvedMinecraft(bridge, bodyAdapter) && dependencies.body === bridge && dependencies.bodyAdapter === bodyAdapter
    && dependencies.store === runtime.store && runtime.inputsEnabled === false && !bodyAdapter.digBlock
    && !runtime.providerSession && runtime.canonicalProviderPath === false && providerMetadata.configured === false
    && providerMetadata.networkEnabled === false && providerMetadata.transport === 'unavailable';
}

export function admitPlayerReadonly(runtime: RuntimeAssembly | undefined, options: ControlServerOptions) {
  if (!runtime || !isolated(runtime) || options.pairing !== true || (options.host ?? '127.0.0.1') !== '127.0.0.1'
    || options.allowedOrigin !== undefined || options.allowedHosts !== undefined || !options.playerReadonly
    || !Number.isSafeInteger(options.sessionTtlMs ?? 1) || (options.sessionTtlMs ?? 1) < 1
    || !options.pairingCode?.trim()) throw unsafe();
  const config = Object.freeze({ ...options.playerReadonly });
  const root = playerWebRoot(options.webRoot, [config.apiKeyFile, runtime.ownership!.databasePath]);
  validatePlayerReadonly(config);
  return { runtime, config, root };
}

const field = z.string().min(1);
const questionSchema = z.object({
  requestId: z.string().uuid().toLowerCase(), allowDisclosure: z.literal(true),
  question: z.string().refine(value => Boolean(value.trim()) && Buffer.byteLength(value) <= 1024),
  context: z.object({ serverProfileId: field, accountId: field, worldGenerationId: field, dimension: field,
    connectionEpoch: field, bodyEpoch: field }).strict(),
}).strict();

type Access = { expiresAt: number };
export function registerPlayerReadonly(app: FastifyInstance, runtime: RuntimeAssembly, config: ReadonlyModelOptions,
  access: (request: FastifyRequest) => Access | undefined, now: () => number) {
  const used = new Set<string>(); // One pairing per service; never evict and reopen a prior decision.
  let closing = false;
  let active: AbortController | undefined;
  app.addHook('preClose', async () => { closing = true; active?.abort(); });
  app.post('/api/v1/player-readonly', {
    bodyLimit: 16 * 1024,
    onRequest: async (_request, reply) => { reply.header('Cache-Control', 'no-store'); },
    errorHandler: (_error, _request, reply) => reply.code(400).send({ state: 'unknown', code: 'invalid-request' }),
  }, async (request, reply) => {
    const fail = (status: number, code: string) => reply.code(status).send({ state: 'unknown', code });
    const session = access(request);
    if (!session) return fail(403, 'player-authorization-required');
    if (request.url.includes('?') || request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return fail(400, 'invalid-request');
    }
    const parsed = questionSchema.safeParse(request.body);
    if (!parsed.success) return fail(400, 'invalid-request');
    const { requestId, question, context } = parsed.data;
    const control = runtime.control;
    const generation = control.abortSignal;
    const controller = new AbortController();
    const signal = AbortSignal.any([generation, controller.signal]);
    const authorized = () => !closing && !signal.aborted && !request.raw.aborted && !reply.raw.destroyed
      && now() < session.expiresAt && access(request) === session && generation === control.abortSignal
      && !control.pausedValue && !control.stoppingValue && !control.closedValue && runtime.session.state === 'running'
      && isolated(runtime) && runtime.observationAvailable() && minecraftReady(runtime.bridge)
      && (Object.keys(context) as (keyof typeof context)[]).every(key => context[key] === runtime.bridge.context[key]);
    if (!authorized()) return fail(503, 'player-unavailable');
    if (active || used.has(requestId) || used.size >= 4096) return fail(409, 'player-request-conflict');
    used.add(requestId);
    active = controller;
    const abort = () => controller.abort();
    request.raw.once('aborted', abort);
    reply.raw.once('close', abort);
    const expiry = setTimeout(abort, Math.min(60_000, session.expiresAt - now()));
    try {
      const answer = await askPlayerReadonly(runtime, config, question.trim(), context, authorized, signal);
      if (!authorized()) return fail(503, 'player-unavailable');
      return { state: answer.state, text: answer.text, reads: answer.reads, requests: answer.requests };
    } catch {
      return authorized() ? fail(502, 'player-question-failed') : fail(503, 'player-unavailable');
    } finally {
      clearTimeout(expiry);
      request.raw.off('aborted', abort);
      reply.raw.off('close', abort);
      active = undefined;
    }
  });
}
