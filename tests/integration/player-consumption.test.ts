import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { runServe } from '../../src/cli/main.js';
import * as factory from '../../src/execution/factory.js';
import * as candidate from '../../src/adapters/minecraft/candidate.js';

const swap = vi.hoisted(() => ({ onRead: undefined as undefined | ((file: unknown) => void) }));
vi.mock('node:fs', async load => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
    const bytes = fs.readFileSync(...args);
    swap.onRead?.(args[0]);
    return bytes;
  } };
});
afterEach(() => { swap.onRead = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['inventory','questions','commission'] as const)('does not consume an unapproved %s target after selection', async mode => {
  const root = mkdtempSync(join(tmpdir(),'consumption-'));
  const db = join(root,'player.sqlite'), config = join(root,'profile.json'), webRoot = join(root,'static');
  const apiKeyFile = join(root,'placeholder'), pairCodeFile = join(root,'pair.code'), code = 'a'.repeat(40);
  const inventory = mode === 'inventory', commission = mode === 'commission';
  const profile = 'minecraft-26.1-candidate';
  mkdirSync(webRoot); writeFileSync(join(webRoot,'index.html'),'offline');
  const write = (path:string, text:string) => writeFileSync(path,text,{mode:0o600});
  write(apiKeyFile,'offline-fixture'); write(pairCodeFile,code); write(join(root,'active'),'b'.repeat(32));
  if (!commission) write(db,'');
  const approved = { profile, targetHost:'127.0.0.1', targetPort:25565, allowMinecraftUpstream:true, allowModelNetwork:!inventory,
    candidate:{root:join(root,'unused'), username:'Observer', world:'offline', maxDigs:commission?1:0,
      ...(commission && {materials:['dirt','grass_block'],allowApproach:false})} };
  write(config, JSON.stringify(approved));
  const binding = Object.freeze({ profile: readFileSync(config,'utf8'), run:'b'.repeat(32), code });
  const replacement = JSON.stringify({...approved,targetPort:25566});
  write(config, replacement);
  const targets:number[]=[];
  const stop = (port:number):never => { targets.push(port); throw Error('synthetic-stop'); };
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('offline')));
  vi.spyOn(candidate,'connectMinecraft').mockImplementation(async settings => stop(settings.port));
  vi.spyOn(factory,'createMinecraftRuntime').mockImplementation(async (_options, connect) => { await connect(); throw Error('unexpected'); });
  vi.spyOn(factory,'createCommissionRuntime').mockImplementation(async (_db, settings) => stop(settings.port));
  const options = {db,config,webRoot,port:'0',host:'127.0.0.1',profile,pairing:true,
    ...(commission ? {playerCommission:true,initPlayerCommission:true,pairCodeFile,apiKeyFile}
      : {pairingCode:code,...(!inventory && {playerReadonly:true,apiKeyFile})})};
  await expect(runServe(options,{inventory,ready(){ throw Error('unexpected'); }})).rejects.toThrow();
  expect(targets).toEqual([]);

  // Emulate only the trusted worker process shape, never a real connection.
  const worker = fileURLToPath(new URL('../../src/launcher/player-worker.js', import.meta.url));
  vi.stubGlobal('process', Object.create(process, {
    connected:{value:true}, send:{value:vi.fn()}, execArgv:{value:[]}, argv:{value:[process.execPath,worker]}, cwd:{value:()=>'/'}
  }));
  const consume = () => runServe(options,{inventory,binding,ready(){ throw Error('unexpected'); }});
  await expect(consume()).rejects.toThrow('player-commission-configuration-invalid');
  expect(targets).toEqual([]);
  write(config,binding.profile);
  await expect(consume()).rejects.toThrow('synthetic-stop');
  expect(targets.splice(0)).toEqual([25565]);
  let changed = false;
  swap.onRead = path => {
    if (path === config && !changed) { changed = true; write(config,replacement); }
  };
  await expect(consume()).rejects.toThrow(commission ? 'player-commission-configuration-invalid' : 'synthetic-stop');
  expect(changed).toBe(true);
  expect(targets).toEqual(commission ? [] : [25565]);
  expect(fetch).not.toHaveBeenCalled();
});
