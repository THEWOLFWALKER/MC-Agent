import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const env = { PATH: process.env.PATH };

it('rejects unpaired, persistent, mixed or non-loopback gap modes before loading config', async () => {
  const { stdout } = await run(process.execPath, ['--input-type=module', '--eval', `
    import {runServe} from './dist/cli/main.js';
    import {createLoopbackPlayer} from './dist/fixtures/loopback-player.js';
    import assert from 'node:assert/strict';
    const options = {loopbackPlayer:true, fixtureGap:true, port:'0'};
    for(const invalid of [{fixtureDetour:true},{db:'not-memory'},{host:'localhost'},{pairing:false},
      {loopbackPlayer:false},{cliBearer:'fake'},{fixtureDisconnectOnWalk:'1'},{fixtureAutoReconnect:true},
      {allowedOrigin:''},{config:'absent'},{provider:'offline'},{playerReadonly:true},{workspaceNoteStdin:true}]) {
      await assert.rejects(runServe({...options,...invalid}), /invalid-fixture-gap/);
    }
    assert.throws(()=>createLoopbackPlayer(':memory:',{pairedReturn:true, gap:true, detour:true}),/invalid-fixture-gap/);
    assert.throws(()=>createLoopbackPlayer(':memory:',{gap:true}),/invalid-fixture-gap/);
    console.log('rejected');
  `], {env, timeout:4000});
  expect(stdout.trim()).toBe('rejected');
});

it('observes two deep holes, walks around with supported feet, and refuses either landing without input', async () => {
  const { stdout } = await run(process.execPath, ['--eval', `
    (async()=>{
      const {createLoopbackPlayer}=await import('./dist/fixtures/loopback-player.js');
      const {FakeHelperTransport}=await import('./dist/bridge/windows/driver.js');
      const send=FakeHelperTransport.prototype.send;
      const rows=[];
      for(const [gap,target] of [[false,5],[true,5],[true,2],[true,3]]) {
        const {runtime:r}=createLoopbackPlayer(':memory:',{pairedReturn:true,gap});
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
          const cells=r.bodyAdapter.peek().cells;
          const columns=[2,3].map(z=>Array.from({length:16},(_,i)=>cells.get('0,'+(63-i)+','+z)?.cell));
          sample(); timer=setInterval(sample,4);
          await r.control.command({requestId:'walk',command:'message',payload:{text:'walk 0 '+target}});
          clearInterval(timer); sample();
          const runs=r.control.executions();
          rows.push({columns, runs:runs.length, status:runs[0]?.status, end:path.at(-1),
            supported:path.every(p=>p.support==='supported' && p.y===64),
            overlap:path.some(p=>p.x<1.3 && p.z>1.7 && p.z<4.3),
            around:path.some(p=>p.x>=1.3 && p.z>2 && p.z<4),
            pressed:keys.includes(true),held:keys.at(-1)===true});
        } finally {clearInterval(timer); await r.close(); FakeHelperTransport.prototype.send=send;}
      }
      console.log(JSON.stringify(rows));
    })().catch(()=>{process.exitCode=1});
  `], {env, timeout:9000});
  const [straight, around, ...denied] = JSON.parse(stdout);
  expect(straight).toMatchObject({status:'succeeded', overlap:true, around:false});
  for (const column of straight.columns) expect(column.slice(0,2)).toEqual(['blocked','blocked']);
  for (const row of [around,...denied]) {
    expect(row.columns).toEqual([Array(16).fill('free'), Array(16).fill('free')]);
    expect(row).toMatchObject({supported:true, overlap:false, held:false, runs:1});
  }
  expect(around).toMatchObject({status:'succeeded', around:true, pressed:true});
  expect(Math.hypot(around.end.x-.5, around.end.z-5.5)).toBeLessThanOrEqual(.25);
  for (const row of denied) {
    expect(['failed','suspended']).toContain(row.status);
    expect(row).toMatchObject({pressed:false, end:{x:.5,y:64,z:.5}});
  }
});
