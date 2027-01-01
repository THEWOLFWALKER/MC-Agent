import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { open } from './commission-port-fixture.js';
import { createControlServer } from '../../src/server/index.js';
import { commissionIsolated } from '../../src/server/commission-admission.js';
import { READONLY_PROVIDER } from '../../src/providers/model-readonly.js';

// External packages, inbound packets and game physics are fixtures. No model or Minecraft connections.
async function setup() {
  const { runtime, port, root, wire } = await open({ factory: true });
  const webRoot = join(root, 'public'), apiKeyFile = join(root, 'sample');
  mkdirSync(webRoot); writeFileSync(join(webRoot, 'index.html'), 'offline');
  writeFileSync(apiKeyFile, 'fixture-not-a-secret', {mode: 0o600});
  const config = { ...READONLY_PROVIDER, allowModelNetwork: true as const, apiKeyFile };
  const options = { webRoot, pairing: true, pairingCode: 'local', playerCommission: { config, port } };
  return { runtime: runtime!, port, wire, config, options };
}

it('rejects a copy of the bound port or runtime, unsafe service options, and fallback through the control object', async () => {
  const { runtime, port, options, config } = await setup();
  expect(runtime.inputsEnabled).toBe(false);
  expect(commissionIsolated(runtime, port)).toBe(true);
  expect(commissionIsolated({...runtime}, port)).toBe(false);
  expect(() => createControlServer(runtime)).toThrow();
  expect(() => createControlServer(runtime.control)).toThrow();
  for (const override of [{playerCommission: {config,port:{...port}}}, {pairing:false}, {cliBearer:'forbidden'},
    {allowedHosts:[]}, {allowedOrigin:'http://localhost'}, {playerReadonly:config}, {sessionTtlMs:0}]) {
    expect(() => createControlServer(runtime, {...options, ...override})).toThrow();
  }
  const owner = runtime.ownership!;
  writeFileSync(owner.lockPath, '{}');
  try { expect(commissionIsolated(runtime, port)).toBe(false); }
  finally { writeFileSync(owner.lockPath, JSON.stringify(owner.owner)); }
});

it('grants paired status but blocks bearer, cross-origin, missing CSRF, operator and generic mutations', async () => {
  const { runtime, wire, options } = await setup();
  const server = createControlServer(runtime, options);
  const url = '/api/v1/player-commission';
  const authority = {host:'127.0.0.1:3010', origin:'http://127.0.0.1:3010'};
  try {
    await runtime.start();
    const pair = await server.inject({ method:'POST', url:'/api/v1/pair', headers:authority, payload:{code:'local'} });
    expect(pair.statusCode).toBe(200);
    const {name,value} = pair.cookies[0]!;
    const cookie = `${name}=${value}`;
    const headers = {...authority,cookie,'x-csrf-token':pair.json().csrfToken};
    const get = (h: Record<string,string>) => server.inject({ method:'GET', url, headers:h });
    for (const h of [{...authority},{...headers,host:'127.0.0.1:0'},{...headers,authorization:'Bearer fake'},{...headers,origin:'http://elsewhere'}]) {
      expect((await get(h)).statusCode).toBe(403);
    }
    const state = await get({cookie, host: authority.host});
    expect(state.json()).toEqual({state:'ready'}); expect(state.headers['cache-control']).toBe('no-store');
    const config = await server.inject({method:'GET',url:'/api/v1/config',headers});
    expect(config.json()).toMatchObject({ playerCommission:{model:READONLY_PROVIDER.model}, provider:{configured:false,networkEnabled:false} });
    expect(config.body).not.toContain(options.playerCommission.config.apiKeyFile);
    const payload = {requestId:randomUUID(),context:runtime.bridge.context};
    for (const h of [{...authority,cookie}, {...headers,'x-csrf-token':'bad'}, {cookie,host:authority.host}]) {
      const denied = await server.inject({ method:'POST',url:`${url}/cancel`,headers:h,payload });
      expect(denied.statusCode).toBe(403);
    }
    expect((await server.inject({method:'POST',url:`${url}/cancel`,headers,payload})).statusCode).toBe(200);
    const command = vi.spyOn(runtime.control,'command');
    for (const op of ['message','goal.set','operator.gather','operator.observe','arm']) {
      const denied = await server.inject({ method:'POST',url:'/api/v1/commands',headers,payload:{requestId:randomUUID(),command:op,payload:{}} });
      expect(denied.statusCode).toBe(403);
    }
    expect(command).not.toHaveBeenCalled(); expect(wire).not.toHaveBeenCalled();
  } finally { await server.close(); }
});

it('never attaches a dedicated candidate connection to the ordinary factory', async () => {
  const { body, a, root } = await open();
  const { createMinecraftRuntime } = await import('../../src/execution/factory.js');
  const db = join(root, 'not-dedicated.sqlite');
  const attempt = createMinecraftRuntime({db}, async () => ({body,bodyAdapter:a,clock:a.clock,inputsEnabled:true} as never));
  const refusal = await attempt.then(async result => { await result.close(); return 'accepted'; }, (e: Error) => e.message);
  expect(refusal).toBe('candidate-commission-required');
});

it('blocks direct operator and goal submission even with a trusted workspace callback', async () => {
  const {runtime} = await setup();
  await runtime.start();
  const { connectionEpoch, bodyEpoch } = runtime.bridge.context;
  for (const command of ['operator.observe','operator.gather','goal.set','message','workspace.consult','arm']) {
    const result = await runtime.control.command({requestId:randomUUID(),command,payload:{connectionEpoch,bodyEpoch,view:'inventory'}}, () => true);
    expect(result).toMatchObject({state:'rejected',code:'player-commission-command-disabled'});
  }
  const { ControlService } = await import('../../src/control/service.js');
  expect(() => new ControlService(runtime)).toThrow('player-commission-control-required');
  expect(() => new ControlService().attach(runtime)).toThrow('player-commission-control-required');
  expect(() => runtime.control.attach({...runtime})).toThrow('player-commission-control-required');
  const response = await runtime.control.command({ requestId:randomUUID(),command:'pause',payload:{} });
  expect(response.state).toBe('terminal');
});
