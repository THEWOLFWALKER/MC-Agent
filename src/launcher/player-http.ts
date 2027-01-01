import Fastify from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { SetupController } from './player-contract.js';

function assets(root: string) {
  function read(name: string) {
    const path = join(root, name);
    const stat = lstatSync(path);
    if (realpathSync(path) !== path || !stat.isFile() || stat.nlink !== 1 || stat.size > 4_194_304) throw Error('setup-assets');
    return readFileSync(path);
  }
  const html = read('setup.html');
  const files = new Map([['/', html], ['/setup.html', html]]);
  for (const [, url] of html.toString().matchAll(/(?:src|href)="(\/assets\/[\w-]+\.(?:js|css))"/g)) files.set(url!, read(url!));
  if (![...files.keys()].some(s => /^\/assets\/setup-[\w-]+\.js$/.test(s))) throw Error('setup-assets');
  return files;
}

const match = (raw: unknown, value: string) => typeof raw === 'string' && /^[a-f0-9]+$/.test(raw)
  && raw.length === value.length && timingSafeEqual(Buffer.from(raw), Buffer.from(value));

/** No shared cookie, CLI bearer or game routes. Only a terminal owner can establish this temporary session. */
export async function createSetupHttp({ controller, code, webRoot }: { controller: SetupController; code: string; webRoot: string }) {
  if (!/^[a-f0-9]{40}$/.test(code)) throw Error('setup-code');
  const ui = assets(webRoot);
  const app = Fastify({ bodyLimit: 2048, logger: false, requestTimeout: 10000, forceCloseConnections: true });
  // Keep a one-time start off an already used HTTP/1 connection. Ticket
  // consumption remains mandatory even if a caller sends another request.
  app.server.maxRequestsPerSocket = 1;
  // The only client emits JSON.stringify on a flat ASCII object. Require its exact wire form:
  // never authorize a request after the parser silently collapsed duplicate or aliased keys.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, text, done) => {
    try {
      const body = JSON.parse(String(text));
      if (JSON.stringify(body) !== text || !body || typeof body !== 'object' || Array.isArray(body)
        || Object.values(body).some(v => !['boolean','number','string'].includes(typeof v))) throw Error();
      done(null, body);
    } catch { done(Error('invalid-request')); }
  });
  let token = '', attempts = 0, closing = false;
  const bad = { error: 'invalid-request' }, denied = { error: 'unauthorized' };
  app.setErrorHandler((_e, _req, reply) => reply.code(400).send(bad));
  app.setNotFoundHandler((_req, reply) => reply.code(404).send(bad));
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string' || closing) return reply.code(503).send(denied);
    const host = `127.0.0.1:${addr.port}`, h = req.headers;
    if (req.ip !== '127.0.0.1' || h.host !== host || req.url.includes('?') || req.url.includes('%')
        || (h.origin !== undefined && h.origin !== `http://${host}`)) return reply.code(403).send(denied);
    if (req.method === 'POST' && (!h.origin || h['sec-fetch-site'] !== 'same-origin'
        || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(h['content-type'] ?? ''))) return reply.code(403).send(denied);
  });
  app.get('/*', async (req, reply) => {
    const bytes = ui.get(req.url);
    if (!bytes) return reply.code(404).send(bad);
    return reply.type(req.url.endsWith('.js') ? 'text/javascript' : req.url.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8').send(bytes);
  });
  app.post('/setup/v1/:op', async (req, reply) => {
    const body = req.body as Record<string, unknown>;
    if (closing || !body || typeof body !== 'object' || Array.isArray(body)) return reply.code(400).send(bad);
    const keys = Object.keys(body);
    if (req.url === '/setup/v1/pair') {
      if (++attempts > 8) return reply.code(429).send(denied);
      if (token || keys.length !== 1 || keys[0] !== 'code' || !match(body.code, code)) return reply.code(403).send(denied);
      token = randomBytes(24).toString('hex'); code = '';
      return { session: token };
    }
    if (!token || !match(req.headers['x-setup-session'], token)) return reply.code(403).send(denied);
    try {
      if (req.url === '/setup/v1/preview') return controller.preview(body);
      if (!keys.length && req.url === '/setup/v1/status') return controller.status();
      if (!keys.length && req.url === '/setup/v1/stop') return await controller.stop();
      if (keys.length === 1 && keys[0] === 'ticket' && typeof body.ticket === 'string' && /^[a-f0-9]{48}$/.test(body.ticket)) {
        if (req.url === '/setup/v1/cancel') return controller.cancel(body.ticket);
        if (req.url === '/setup/v1/start') return await controller.start(body.ticket);
      }
      return reply.code(400).send(bad);
    } catch (e) {
      const error = e instanceof Error && /^setup-(?:selection-invalid|model-unavailable|selection-locked|preflight-failed|source-changed|ticket-invalid|unavailable|start-uncertain|stop-uncertain|child-exited|start-cancelled)$/.test(e.message) ? e.message : 'unavailable';
      return reply.code(409).send({ error });
    }
  });
  app.addHook('preClose', async () => {
    closing = true; token = ''; code = '';
    const phase = controller.status().phase;
    if (phase !== 'idle' && phase !== 'blocked') await controller.stop();
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  return app;
}
