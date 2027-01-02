import { expect, it, vi } from 'vitest';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { Selection, SetupHost } from '../../src/launcher/player-contract.js';
import { createSetupController } from '../../src/launcher/player-controller.js';

const base: Selection = { version:'26.1', auth:'offline', username:'Offline', world:'fixture', mode:'inventory', port:35578, approach:false };
const enabled = { ...base, landmark:true as const };
function setup(saved?: Selection) {
  const host: SetupHost = { port:base.port, modelAvailable:true, saved, prepare:vi.fn(()=>'same'),
    start:vi.fn(async()=>({ url:'http://127.0.0.1:41111',code:'a'.repeat(40),exited:new Promise<void>(()=>{}),stop:async()=>{} })) };
  return {host,c:createSetupController(host)};
}

it('binds the opt-in to one immutable preview, not the saved profile or the following launch',async()=>{
  const {host,c}=setup(base);
  const request={...enabled}, preview=c.preview(request).preview!;
  expect(preview.selection).toEqual(enabled);
  Reflect.deleteProperty(request,'landmark'); Reflect.deleteProperty(preview.selection,'landmark');
  const running=await c.start(preview.ticket);
  expect(host.start).toHaveBeenCalledWith(enabled,expect.any(AbortSignal));
  expect(running.saved).toStrictEqual(base);
  expect((await c.stop()).saved).toStrictEqual(base);
  const off=c.preview(base).preview!;
  await c.start(off.ticket); expect(host.start).toHaveBeenLastCalledWith(base,expect.any(AbortSignal));
  await c.stop();expect(()=>c.preview({...enabled,world:'different'})).toThrow('selection-locked');
});

it('invalidates replaced, cancelled and rejected previews without a launch',async()=>{
  const {host,c}=setup();
  const first=c.preview(enabled).preview!, second=c.preview(base).preview!;
  await expect(c.start(first.ticket)).rejects.toThrow(); c.cancel(second.ticket);
  await expect(c.start(second.ticket)).rejects.toThrow();
  const next=c.preview(enabled).preview!;
  expect(()=>c.preview({...enabled,mode:'commission'})).toThrow();
  await expect(c.start(next.ticket)).rejects.toThrow(); expect(host.start).not.toHaveBeenCalled();
});

it('refuses saved opt-ins, ambiguous values and either model mode before preflight',()=>{
  expect(setup(enabled).c.status().phase).toBe('blocked');
  const {host,c}=setup();
  for(const landmark of [false,0,1,'true',null,undefined,{}]) expect(()=>c.preview({...base,landmark})).toThrow();
  for(const mode of ['questions','commission']) expect(()=>c.preview({...enabled,mode})).toThrow();
  expect(host.prepare).not.toHaveBeenCalled();
});

// Only the two launcher modules are compiled. A strict file double rejects any
// transient field, and the fake CLI records just the second argument, never a key.
async function fixture(run:(dir:string,host:SetupHost)=>Promise<void>) {
  const dir=mkdtempSync(join(tmpdir(),'landmark-launcher-'));
  let host:ReturnType<typeof import('../../src/launcher/player-child.js').openSetupHost>|undefined;
  try {
    for(const part of ['launcher','cli','server','web','state'])mkdirSync(join(dir,part));
    writeFileSync(join(dir,'package.json'),'{"type":"module"}');
    writeFileSync(join(dir,'web/index.html'),'fixture');
    for(const name of ['player-child','player-worker']) {
      const src=readFileSync(new URL(`../../src/launcher/${name}.ts`,import.meta.url),'utf8');
      writeFileSync(join(dir,`launcher/${name}.js`),ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
    }
    writeFileSync(join(dir,'server/player-readonly.js'),'export const playerWebRoot=root=>root;');
    writeFileSync(join(dir,'launcher/player-files.js'),`
      import {writeFileSync} from 'node:fs';
      export function openPlayerFiles({state}) {
        function verify(s){ if ('landmark' in s) throw Error(); return JSON.stringify(s) }
        return {verify,begin(s){ const pair=state+'/pair.code',config=state+'/profile.json',code='a'.repeat(40);
          const binding={profile:verify(s),run:'b'.repeat(32),code};
          for(const [path,bytes] of [[pair,code],[config,binding.profile],[state+'/active',binding.run]])writeFileSync(path,bytes,{mode:0o600});
          return {pair,code,db:state+'/player.sqlite',config,init:false,binding}; },end(){},close(){}};
      }`);
    writeFileSync(join(dir,'cli/main.js'),`
      import {writeFileSync} from 'node:fs';
      export const buildServeStartupDocument=f=>JSON.stringify({listening:f.url,playerInventory:f.playerInventory});
      export async function runServe(o,h){
        const {binding,...hooks}=h;
        if(!binding || 'landmark' in JSON.parse(binding.profile))throw Error();
        writeFileSync(o.webRoot+'/called',JSON.stringify({hooks,option:'landmark' in o}));
        await new Promise(resolve=>{ process.once('SIGTERM',resolve);
          h.ready(buildServeStartupDocument({url:'http://127.0.0.1:41111',playerInventory:h.inventory})); });
      }`);
    const path=pathToFileURL(join(dir,'launcher/player-child.js')).href;
    const mod:typeof import('../../src/launcher/player-child.js')=await import(/* @vite-ignore */path);
    host=mod.openSetupHost({state:join(dir,'state'),root:join(dir,'fixture'),port:base.port,webRoot:join(dir,'web')});
    await run(dir,host);
  } finally {host?.close();rmSync(dir,{recursive:true,force:true});}
}

it('checks the flag against the host fingerprint before begin and delivers it only through IPC',()=>fixture(async(dir,host)=>{
  const signal=new AbortController().signal;
  expect(host.prepare(enabled)).not.toEqual(host.prepare(base));
  await expect(host.start(enabled,signal)).rejects.toThrow();
  expect(existsSync(join(dir,'state/pair.code'))).toBe(false);
  for(const selection of [enabled,base]) {
    host.prepare(selection);const child=await host.start(selection,signal);
    await child.stop();
    expect(JSON.parse(readFileSync(join(dir,'web/called'),'utf8'))).toStrictEqual({hooks:{inventory:true,...('landmark' in selection && {landmark:true})},option:false});
  }
}));

it('fails closed on malformed or cross-mode IPC before runServe',()=>fixture(async(dir)=>{
  const pair=join(dir,'state/pair.code'),config=join(dir,'state/profile.json'),db=join(dir,'state/player.sqlite');
  const binding={profile:'{}',run:'b'.repeat(32),code:'a'.repeat(40)};
  writeFileSync(pair,binding.code,{mode:0o600});writeFileSync(config,binding.profile,{mode:0o600});
  writeFileSync(join(dir,'state/active'),binding.run,{mode:0o600});
  for(const [mode,landmark] of [['inventory',false],['inventory',1],['questions',true],['commission',true]]) {
    const p=fork(join(dir,'launcher/player-worker.js'),[],{execArgv:[],env:{},stdio:['ignore','ignore','ignore','ipc']});
    try {
      const exit=once(p,'exit');p.once('message',()=>p.disconnect());
      p.send({mode,landmark,db,config,binding,webRoot:join(dir,'web'),pair,init:false,...(mode!=='inventory'&&{apiKeyFile:'fake'})});
      expect(await exit).toEqual([2,null]); expect(existsSync(join(dir,'web/called'))).toBe(false);
    } finally { if(p.exitCode===null && p.signalCode===null)p.kill('SIGKILL'); }
  }
}));
