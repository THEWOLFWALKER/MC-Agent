import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const env = { PATH: process.env.PATH };

it('observes unmapped geometry, avoids it and refuses a direct landing without input', async () => {
  const {stdout} = await run(process.execPath, ['--eval', `
    (async()=>{
      const {createLoopbackPlayer}=await import('./dist/fixtures/loopback-player.js');
      const {FakeHelperTransport}=await import('./dist/bridge/windows/driver.js');
      const send=FakeHelperTransport.prototype.send;
      const rows=[];
      for(const [unknown,target] of [[false,4],[true,4],[true,2]]) {
        const {runtime:r}=createLoopbackPlayer(':memory:',{pairedReturn:true,unknown});
        const keys=[];
        FakeHelperTransport.prototype.send=function(req){
          if(req.command==='setHeldInputs') keys.push(Object.values(req.inputs).some(Boolean));
          if(req.command==='releaseOwnedInputs') keys.push(false);
          return send.call(this,req);
        };
        const path=[];
        function sample(){
          const {pose:{x,y,z},support}=r.bodyAdapter.peek();
          path.push({x,y,z,support});
        }
        let timer;
        try {
          await r.start();
          const cells=()=>[63,64,65].map(y=>r.bodyAdapter.peek().cells.get('0,'+y+',2')?.cell);
          const initial=cells();
          sample(); timer=setInterval(sample,4);
          await r.control.command({requestId:'walk',command:'message',payload:{text:'walk 0 '+target}});
          clearInterval(timer); sample();
          const runs=r.control.executions();
          rows.push({initial, final:cells(), runs:runs.length, status:runs[0]?.status, end:path.at(-1),
            supported:path.every(p=>p.support==='supported' && p.y===64),
            overlap:path.some(p=>p.x<1.3 && p.z>1.7 && p.z<3.3),
            around:path.some(p=>p.x>=1.3 && p.z>2 && p.z<3),
            pressed:keys.includes(true),held:keys.at(-1)===true});
        } finally {clearInterval(timer); await r.close(); FakeHelperTransport.prototype.send=send;}
      }
      console.log(JSON.stringify(rows));
    })().catch(()=>{process.exitCode=1});
  `], {env, timeout:8000});
  const [normal,around,denied] = JSON.parse(stdout);
  expect(normal).toMatchObject({initial:['blocked','free','free'], status:'succeeded', overlap:true});
  for(const row of [around,denied]) {
    expect(row.initial).toEqual(['blocked','unknown','unknown']);
    expect(row.final).toEqual(row.initial);
    expect(row).toMatchObject({runs:1, supported:true, overlap:false, held:false});
  }
  expect(around).toMatchObject({status:'succeeded', around:true, pressed:true});
  expect(Math.hypot(around.end.x-.5,around.end.z-4.5)).toBeLessThanOrEqual(.25);
  expect(denied).toMatchObject({status:'suspended', pressed:false, end:{x:.5,y:64,z:.5}});
});

it('rejects mixed and non-paired unknown modes before any config file or runtime', async () => {
  const {stdout} = await run(process.execPath, ['--input-type=module', '--eval', `
    import {runServe} from './dist/cli/main.js';
    import {createLoopbackPlayer} from './dist/fixtures/loopback-player.js';
    import assert from 'node:assert/strict';
    for(const invalid of [{fixtureGap:true},{fixtureDetour:true},{db:'not-memory'},{host:'localhost'},
      {pairing:false},{loopbackPlayer:false},{tokenFile:'missing'},{allowedOrigin:''},{config:'missing'},
      {fixtureDisconnectOnWalk:'1'},{fixtureAutoReconnect:true},{workspaceNoteStdin:true}]) {
      await assert.rejects(runServe({loopbackPlayer:true, fixtureUnknown:true, port:'0',...invalid}), /invalid-fixture-unknown/);
    }
    for(const extra of [{gap:true},{detour:true},{pairedReturn:false}]) {
      assert.throws(()=>createLoopbackPlayer(':memory:',{pairedReturn:true, unknown:true,...extra}),/invalid-fixture-unknown/);
    }
    console.log('rejected');
  `], {env,timeout:4000});
  expect(stdout.trim()).toBe('rejected');
});
