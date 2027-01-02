import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { Selection } from '../../src/launcher/player-contract.js';

// Compile only this boundary into a disposable installation. No CLI, game adapter or
// provider code is loaded. The worker is a real fork with a real IPC lifeline.
let dir: string;
const choice: Selection = { version:'26.1', auth:'offline', world:'fixture', username:'Offline', mode:'inventory', port:35578, approach:false };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'setup-worker-'));
  for (const part of ['launcher','cli','server','web','state']) mkdirSync(join(dir,part));
  writeFileSync(join(dir,'package.json'), '{"type":"module"}');
  writeFileSync(join(dir,'web/index.html'), 'fixture');
  for (const name of ['player-child','player-worker']) {
    const source = readFileSync(new URL(`../../src/launcher/${name}.ts`, import.meta.url),'utf8');
    writeFileSync(join(dir,`launcher/${name}.js`), ts.transpileModule(source,{ compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext} }).outputText);
  }
  writeFileSync(join(dir,'server/player-readonly.js'), 'export const playerWebRoot = root => root;');
  writeFileSync(join(dir,'launcher/player-files.js'), `
    import { writeFileSync } from 'node:fs';
    export function openPlayerFiles({state}) {
      return {verify:()=> 'source', begin(s) {
        const pair=state+'/pair.code', code='a'.repeat(40), config=state+'/profile.json';
        const binding={profile:JSON.stringify(s),run:'b'.repeat(32),code};
        for(const [path,bytes] of [[pair,code],[config,binding.profile],[state+'/active',binding.run]])writeFileSync(path,bytes,{mode:0o600});
        return {pair,code,db:state+'/player.sqlite',config,init:s.mode==='commission',binding};
      },end(clean){writeFileSync(state+'/end',String(clean),{flag:'wx'});},close(){}};
    }`);
  writeFileSync(join(dir,'cli/main.js'), `
    import {writeFileSync,readFileSync} from 'node:fs';
    export const buildServeStartupDocument = f => JSON.stringify({...f,listening:f.url,url:undefined});
    export async function runServe(o,hooks) {
      const root=o.webRoot+'/../', scenario=readFileSync(root+'scenario','utf8');
      const approved=hooks.binding?.profile===readFileSync(o.config,'utf8') && Object.isFrozen(hooks.binding);
      writeFileSync(root+'ran',JSON.stringify({o,approved,pid:process.pid,leak:process.env.SETUP_TEST_DUMMY,argv:process.argv.slice(2)}));
      if(scenario==='changed')writeFileSync(o.config,'{}');
      if(scenario==='pending')return new Promise(()=>{});
      if(scenario==='early')process.exit(0);
      const doc=buildServeStartupDocument({url:'http://127.0.0.1:41111',profile:'minecraft-26.1-candidate',db:o.db,pairing:true,webRoot:o.webRoot,
        config:{path:o.config,profile:'minecraft-26.1-candidate',allowModelNetwork:!hooks.inventory},
        playerInventory:hooks.inventory,playerReadonly:!!o.playerReadonly,playerCommission:!!o.playerCommission});
      await new Promise(resolve=>{
        process.once('SIGTERM',()=>{if(scenario==='no-ack')process.exit(0);resolve();});
        hooks.ready(scenario==='bad'?doc.replace('127.0.0.1','0.0.0.0'):doc);
        if(scenario==='die')setTimeout(()=>process.exit(0),100);
      });
    }`);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir,{recursive:true,force:true}); });
async function setup(scenario: string, mode: Selection['mode']='inventory') {
  vi.stubEnv('SETUP_TEST_DUMMY','never-inherit');
  writeFileSync(join(dir,'scenario'),scenario);
  const path = pathToFileURL(join(dir,'launcher/player-child.js')).href;
  const {openSetupHost}: typeof import('../../src/launcher/player-child.js') = await import(/* @vite-ignore */path);
  const host=openSetupHost({root:join(dir,'fixture'),state:join(dir,'state'),port:choice.port,webRoot:join(dir,'web'),apiKeyFile:join(dir,'dummy-key')});
  const selection={...choice, mode};
  host.prepare(selection);
  expect(existsSync(join(dir,'ran'))).toBe(false);
  const abort=new AbortController();
  return {host,abort,work:host.start(selection,abort.signal)};
}
const ended=()=>readFileSync(join(dir,'state/end'),'utf8');
it.each(['inventory','questions','commission'] as const)('forks a confined %s server, returning only manual pairing after readiness', async mode=>{
  const {host,work}=await setup('normal',mode);
  try {
    const child=await work;
    expect(child.url).toBe('http://127.0.0.1:41111'); expect(child.code).toBe('a'.repeat(40));
    const report=JSON.parse(readFileSync(join(dir,'ran'),'utf8'));
    expect(report.leak).toBeUndefined();expect(report.argv).toEqual([]);
    expect(report.approved).toBe(true);
    expect(report.o.port).toBe('0');expect(report.o.host).toBe('127.0.0.1');
    expect(Boolean(report.o.playerReadonly)).toBe(mode==='questions');
    expect(Boolean(report.o.playerCommission)).toBe(mode==='commission');
    expect(Boolean(report.o.initPlayerCommission)).toBe(mode==='commission');
    expect(Boolean(report.o.apiKeyFile)).toBe(mode!=='inventory');
    await Promise.all([child.stop(),child.stop()]);await child.exited;expect(ended()).toBe('true');
  } finally {host.close();}
});
it.each(['early','bad','changed'])('does not trust %s startup',async scenario=>{
  const {host,work}=await setup(scenario);
  try {await expect(work).rejects.toThrow();expect(ended()).toBe('false');} finally {host.close();}
});
it('revokes a worker still connecting',async()=>{
  const {host,work,abort}=await setup('pending');
  try {await vi.waitFor(()=>expect(existsSync(join(dir,'ran'))).toBe(true));abort.abort();await expect(work).rejects.toThrow();expect(ended()).toBe('false');} finally {host.close();}
});
it.each(['die','no-ack'])('will not mark a zero exit clean on %s',async scenario=>{
  const {host,work}=await setup(scenario);
  try {const child=await work;if(scenario==='no-ack')await expect(child.stop()).rejects.toThrow();await child.exited;expect(ended()).toBe('false');} finally {host.close();}
});

function launch() {
  const pair=join(dir,'state/pair.code'),config=join(dir,'state/profile.json'),db=join(dir,'state/player.sqlite');
  const binding={profile:'{}',run:'b'.repeat(32),code:'a'.repeat(40)};
  writeFileSync(pair,binding.code,{mode:0o600});writeFileSync(config,binding.profile,{mode:0o600});
  writeFileSync(join(dir,'state/active'),binding.run,{mode:0o600});
  return {mode:'inventory',webRoot:join(dir,'web'),pair,config,db,init:false,binding};
}
it.each(['inventory','questions','commission'])('refuses mismatched %s bindings before calling the CLI',async mode=>{
  writeFileSync(join(dir,'scenario'),'normal');
  const input=launch();
  for(const binding of [undefined,{...input.binding,profile:'{} '},{...input.binding,run:'c'.repeat(32)},{...input.binding,code:'c'.repeat(40)}]) {
    const worker=fork(join(dir,'launcher/player-worker.js'),[],{env:{},execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
    try {
      const exit=once(worker,'exit');worker.once('message',()=>worker.disconnect());
      worker.send({...input,mode,binding,...(mode!=='inventory' && {apiKeyFile:'placeholder'})});
      expect(await exit).toEqual([2,null]);expect(existsSync(join(dir,'ran'))).toBe(false);
    } finally {if(worker.exitCode===null)worker.kill('SIGKILL');}
  }
});
it.each(['pending','running'])('revokes detached worker on parent IPC loss while %s', async scenario => {
  writeFileSync(join(dir,'scenario'),scenario);
  const input=launch();
  const worker=fork(join(dir,'launcher/player-worker.js'),[],{detached:true,env:{},execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
  try {
    const exit=once(worker,'exit');
    const ready=scenario==='running' ? once(worker,'message') : undefined;
    worker.send(input);
    if(ready)await ready;else await vi.waitFor(()=>expect(existsSync(join(dir,'ran'))).toBe(true));
    worker.disconnect();
    await vi.waitFor(()=>expect(worker.exitCode).toBe(2));
    expect(await exit).toEqual([2,null]);
  } finally {if(worker.exitCode===null)worker.kill('SIGKILL');}
});

it('keeps a terminal group interrupt in the launcher and stops its worker through IPC', async () => {
  writeFileSync(join(dir,'scenario'),'normal');
  writeFileSync(join(dir,'terminal.js'), `
    import {openSetupHost} from './launcher/player-child.js';
    const dir=import.meta.dirname, selection=${JSON.stringify(choice)};
    const host=openSetupHost({root:dir+'/fixture',state:dir+'/state',port:selection.port,webRoot:dir+'/web'});
    host.prepare(selection);
    const child=await host.start(selection,new AbortController().signal);
    process.once('SIGINT',async()=>{try{await child.stop();}finally{host.close();process.disconnect();}});
    process.send('ready');`);
  const terminal=fork(join(dir,'terminal.js'),[],{detached:true,env:{},execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
  try {
    const exit=once(terminal,'exit');
    expect(await once(terminal,'message')).toContain('ready');
    // Send only to our disposable session, never the runner's terminal group.
    const pid=terminal.pid!;
    const fields=readFileSync(`/proc/${pid}/stat`,'utf8').split(') ')[1].split(' ');
    expect(fields.slice(1,4)).toEqual([String(process.pid),String(pid),String(pid)]);
    process.kill(-pid,'SIGINT');
    expect(await exit).toEqual([0,null]);
    expect(ended()).toBe('true');
  } finally { if(terminal.exitCode===null && terminal.signalCode===null) terminal.kill('SIGKILL'); }
});
