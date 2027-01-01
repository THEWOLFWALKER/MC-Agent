import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open } from './helpers/candidate-inventory.js';
import { main, runServe } from '../../src/cli/main.js';
import * as factory from '../../src/execution/factory.js';
import * as servers from '../../src/server/index.js';
import { createControlServer, type ControlServerOptions } from '../../src/server/index.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';

const ask = vi.hoisted(() => vi.fn<typeof import('../../src/agent/player-readonly.js').askPlayerReadonly>());
vi.mock('../../src/agent/player-readonly.js', () => ({ askPlayerReadonly: ask }));
const url = '/api/v1/player-readonly';
const response = { state: 'answered' as const, text: 'fixture-answer', reads: ['inventory' as const], requests: 2 };
const profile = 'minecraft-26.1-candidate';
let root: string, webRoot: string, apiKeyFile: string, config: string, db: string;
const options = (): ControlServerOptions => ({ playerReadonly: { ...READONLY_PROVIDER, allowModelNetwork: true, apiKeyFile },
  pairing: true, pairingCode: 'local-pair', cliBearer: 'local-token', webRoot });
function profileFile(candidate = {}, overrides = {}) {
  writeFileSync(config, JSON.stringify({ profile, allowMinecraftUpstream: true, allowModelNetwork: true,
    targetHost: '127.0.0.1', targetPort: 25565, candidate: { root, username: 'Observer', world: 'offline', maxDigs: 0, ...candidate }, ...overrides }));
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'player-readonly-'));
  webRoot = join(root, 'web'); mkdirSync(webRoot); writeFileSync(join(webRoot, 'index.html'), 'fixture');
  apiKeyFile = join(root, 'key'); writeFileSync(apiKeyFile, 'fixture-external-only', { mode: 0o600 });
  config = join(root, 'config.json'); db = join(root, 'test.sqlite'); profileFile();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected network')));
  for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','NODE_USE_ENV_PROXY','MINECRAFT_AGENT_CLI_TOKEN']) vi.stubEnv(name, undefined);
  vi.stubEnv('MINECRAFT_AGENT_PAIRING_CODE', 'local-pair'); vi.stubEnv('MINECRAFT_AGENT_MODEL_API_KEY', 'never-inherit');
  ask.mockReset().mockResolvedValue(response);
});
afterEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

async function paired(extra: ControlServerOptions = {}, beforePair?: (server: ReturnType<typeof createControlServer>) => void) {
  const fixture = await open(5, { ...options(), ...extra });
  const { server, runtime } = fixture;
  beforePair?.(server);
  const pair = await server.inject({ method: 'POST', url: '/api/v1/pair', payload: { code: 'local-pair' } });
  const cookie = pair.cookies[0]!;
  const headers = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: `${cookie.name}=${cookie.value}`, 'x-csrf-token': pair.json().csrfToken };
  const payload = { requestId: randomUUID(), question: '  private-question  ', allowDisclosure: true, context: { ...runtime.bridge.context } };
  const send = (body: object = payload) => server.inject({ method: 'POST', url, headers, payload: body });
  return { ...fixture, headers, payload, send };
}

describe.skipIf(process.platform !== 'linux')('player read-only offline admission', () => {
  it('routes the explicit CLI mode before generic provider checks without passing the key to the game runtime', async () => {
    const create = vi.spyOn(factory, 'createMinecraftRuntime').mockRejectedValue(new Error('offline-stop'));
    await expect(main(['node', 'fec', 'serve', '--player-readonly', '--config', config, '--db', db,
      '--web-root', webRoot, '--api-key-file', apiKeyFile])).rejects.toThrow('offline-stop');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).toMatchObject({ profile, db, allowModelNetwork: false });
    expect(create.mock.calls[0]![0].apiKey).toBeUndefined();
    expect(create.mock.calls[0]![0].modelProvider).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('blocks unsafe settings and static-root credential exposure before any login', async () => {
    const create = vi.spyOn(factory, 'createMinecraftRuntime').mockRejectedValue(new Error('unexpected login'));
    const args = { playerReadonly: true, config, db, apiKeyFile, webRoot };
    const inside = join(webRoot, 'leak.js'); writeFileSync(inside, 'fixture-key', { mode: 0o600 });
    const linked = join(root, 'linked'); symlinkSync(webRoot, linked);
    const other = join(root, 'other'); mkdirSync(other); symlinkSync(apiKeyFile, join(other, 'index.html'));
    const publicConfig = join(webRoot, 'profile.json');
    const original = config; config = publicConfig; profileFile(); config = original;
    for (const flag of ['--pair-code-file', '--token-file']) {
      await expect(main(['node', 'fec', 'serve', '--player-readonly', '--config', config, '--db', db,
        '--web-root', webRoot, '--api-key-file', apiKeyFile, flag, inside])).rejects.toThrow();
    }
    await expect(runServe({ ...args, config: publicConfig })).rejects.toThrow();
    for (const override of [{ apiKeyFile: undefined }, { apiKeyFile: inside }, { apiKeyFile: `${linked}/../key` },
      { webRoot: linked }, { webRoot: other }, { db: ':memory:' }, { port: '65536' },
      { allowedOrigin: 'http://localhost' }, { pairing: false }, { provider: 'openai' }, { model: 'custom' }, { apiKey: 'inline' },
      { baseUrl: 'https://invalid.invalid' }, { loopbackPlayer: true }, { host: '0.0.0.0' }]) {
      await expect(runServe({ ...args, ...override })).rejects.toThrow();
    }
    for (const settings of [{ maxDigs: 1, materials: ['stone'] }, { allowApproach: true }]) {
      profileFile(settings); await expect(runServe(args)).rejects.toThrow();
    }
    for (const gates of [{ allowMinecraftUpstream: false }, { allowModelNetwork: false }]) {
      profileFile({}, gates); await expect(runServe(args)).rejects.toThrow();
    }
    profileFile(); vi.stubEnv('HTTPS_PROXY', 'http://offline.invalid');
    await expect(runServe(args)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });

  it('constructs the protected server before starting the candidate and only then reaches listen', async () => {
    const { runtime } = await open(5, {}, false);
    vi.spyOn(factory, 'createMinecraftRuntime').mockResolvedValueOnce(runtime);
    const start = vi.spyOn(runtime, 'start');
    const create = servers.createControlServer;
    const listen = vi.fn().mockResolvedValue('http://127.0.0.1:3000');
    const log = vi.spyOn(console, 'log').mockImplementation(() => { throw new Error('offline-after-startup-document'); });
    vi.spyOn(servers, 'createControlServer').mockImplementationOnce((assembly, opts) => {
      expect(start).not.toHaveBeenCalled();
      expect(opts?.playerReadonly?.apiKeyFile).toBe(apiKeyFile);
      const server = create(assembly, opts);
      vi.spyOn(server, 'listen').mockImplementation(listen);
      vi.spyOn(server.server, 'address').mockReturnValue({ address: '127.0.0.1', port: 3000, family: 'IPv4' });
      return server;
    });
    await expect(runServe({ playerReadonly: true, config, db, apiKeyFile, webRoot })).rejects.toThrow('offline-after-startup-document');
    expect(start).toHaveBeenCalledTimes(1);
    expect(listen).toHaveBeenCalledTimes(1);
    const printed = String(log.mock.calls[0]![0]);
    expect(JSON.parse(printed)).toMatchObject({
      config: { allowModelNetwork: true }, provider: { configured: false, networkEnabled: false, transport: 'unavailable' },
      playerReadonly: { provider: 'openai', model: 'deepseek-v4.1-flash-1214', endpointHost: 'laneai.dev', disclosure: 'per-question' },
    });
    for (const secret of [apiKeyFile, 'fixture-external-only', 'never-inherit', 'local-pair']) expect(printed).not.toContain(secret);
  });

  it('requires the real zero-input assembly and isolated server settings, not a control facade', async () => {
    const { runtime, server } = await open();
    const opts = options();
    expect(() => createControlServer(runtime.control, opts)).toThrow();
    for (const change of [{ pairing: false }, { allowedHosts: ['elsewhere'] }, { allowedOrigin: 'http://localhost' }, { host: '0.0.0.0' }]) {
      expect(() => createControlServer(runtime, { ...opts, ...change })).toThrow();
    }
    for (const change of [{ inputsEnabled: true }, { bodyAdapter: undefined }, { providerMetadata: { ...runtime.providerMetadata, configured: true } }]) {
      expect(() => createControlServer({ ...runtime, ...change }, opts)).toThrow();
    }
    expect((await server.inject({ method: 'POST', url, payload: {} })).statusCode).not.toBe(200);
    expect(ask).not.toHaveBeenCalled();
  });

  it('advertises no credentials; asks once without forwarding to ordinary command, event or receipt paths', async () => {
    const { runtime, server, headers, send, write } = await paired();
    const advertised = await server.inject({ url: '/api/v1/config', headers });
    expect(advertised.json().playerReadonly).toEqual({ provider: 'openai', model: 'deepseek-v4.1-flash-1214', endpointHost: 'laneai.dev' });
    expect(advertised.body).not.toContain(root);
    const command = vi.spyOn(runtime.control, 'command');
    await runtime.scheduler.flush(); // Drain runtime-started before measuring the ask's event delta.
    const head = runtime.control.eventsHead();
    const result = await send();
    expect(result.statusCode).toBe(200); expect(result.json()).toEqual(response);
    expect(result.headers['cache-control']).toContain('no-store');
    expect(ask.mock.calls[0]![2]).toBe('private-question');
    expect((await send()).statusCode).toBe(409);
    expect(ask).toHaveBeenCalledTimes(1);
    for (const name of ['message', 'goal.set', 'goal.revise', 'operator.observe', 'operator.gather', 'workspace.consult', 'chat', 'arm', 'save']) {
      const blocked = await server.inject({ method: 'POST', url: '/api/v1/commands', headers,
        payload: { requestId: randomUUID(), command: name, payload: { text: 'private-question' } } });
      expect(blocked.statusCode).toBe(403);
    }
    expect(command).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
    expect(runtime.control.eventsHead()).toBe(head);
  });

  it('requires exact origin, cookie, CSRF, opt-in, six-part identity and bounded JSON; rejects bearer even with cookie', async () => {
    const { server, headers, payload, send } = await paired();
    for (const change of [{ origin: 'http://localhost' }, { cookie: '' }, { 'x-csrf-token': '' }, { authorization: 'Bearer local-token' },
      { host: 'localhost:1234@outside.invalid', origin: 'http://localhost:1234@outside.invalid' }]) {
      const result = await server.inject({ method: 'POST', url, payload, headers: { ...headers, ...change } });
      expect([401, 403]).toContain(result.statusCode);
      expect(result.headers['cache-control']).toContain('no-store');
    }
    expect((await server.inject({ method: 'POST', url: `${url}?extra`, headers, payload })).statusCode).toBe(400);
    for (const change of [{ allowDisclosure: false }, { extra: true }, { question: ' ' }, { question: '题'.repeat(342) },
      { requestId: 'not-uuid' }, { context: { ...payload.context, extra: true } },
      ...Object.keys(payload.context).map(field => ({ context: { ...payload.context, [field]: 'other' } }))]) {
      const result = await send({ ...payload, ...change });
      expect(result.statusCode).toBeGreaterThanOrEqual(400);
      expect(result.json().state).toBe('unknown'); expect(result.body).not.toContain('private-question');
    }
    expect(ask).not.toHaveBeenCalled();
  });

  it('returns no parser details or model errors and consumes the failed decision', async () => {
    const { server, headers, send } = await paired();
    const invalid = await server.inject({ method: 'POST', url, headers: { ...headers, 'content-type': 'application/json' }, payload: '{private-invalid' });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.headers['cache-control']).toContain('no-store');
    expect(invalid.body).not.toContain('private-invalid');
    ask.mockRejectedValueOnce(new Error('private-question fixture-external-only'));
    const failed = await send();
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ state: 'unknown', code: 'player-question-failed' });
    expect((await send()).statusCode).toBe(409);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it.each(['pause', 'close', 'expiry', 'disconnect', 'reply-close'])('aborts on %s and never returns a late answer', async reason => {
    let disconnect: (() => void) | undefined;
    const { server, headers, payload, send } = await paired(reason === 'expiry' ? { sessionTtlMs: 200 } : {}, app => {
      app.addHook('onRequest', async (request, reply) => {
        if (request.url === url) disconnect ??= () => { if (reason === 'disconnect') request.raw.emit('aborted'); else reply.raw.emit('close'); };
      });
    });
    let started!: (signal: AbortSignal) => void;
    const ready = new Promise<AbortSignal>(resolve => { started = resolve; });
    ask.mockImplementationOnce(async (_runtime, _config, _question, _context, _authorized, signal) => {
      started(signal);
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      return response;
    });
    const pending = send().then(r => r);
    const signal = await ready;
    expect((await send({ ...payload, requestId: randomUUID() })).statusCode).toBe(409);
    if (reason === 'pause') {
      for (const command of ['pause', 'resume']) await server.inject({ method: 'POST', url: '/api/v1/commands', headers,
        payload: { command, requestId: randomUUID(), payload: {} } });
    } else if (reason === 'close') await server.close();
    else if (reason !== 'expiry') disconnect!();
    if (reason === 'reply-close') {
      await expect(pending).rejects.toThrow('response destroyed before completion');
      expect(signal.aborted).toBe(true);
      return;
    }
    const result = await pending;
    expect(signal.aborted).toBe(true); expect(result.statusCode).toBeGreaterThanOrEqual(400);
    expect(result.body).not.toContain('fixture-answer');
  });
});
