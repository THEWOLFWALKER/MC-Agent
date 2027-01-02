import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const env = { PATH: process.env.PATH };

it('rejects detour outside ordinary paired, in-memory loopback before loading files', async () => {
  const { stdout } = await run(process.execPath, ['--input-type=module', '--eval', `
    import { runServe } from './dist/cli/main.js';
    const options = { fixtureDetour:true, loopbackPlayer:true, port:'0' };
    for (const invalid of [{loopbackPlayer:false}, {db:'file'}, {pairing:false}, {host:'localhost'},
      {profile:'client-offline'}, {allowedOrigin:''}, {tokenFile:'absent'}, {cliBearer:'dummy'},
      {fixtureDisconnectOnWalk:'3'}, {fixtureAutoReconnect:true}, {workspaceNoteStdin:true},
      {provider:'offline'}, {config:'absent'}, {playerReadonly:true}, {playerCommission:true}]) {
      try { await runServe({...options,...invalid}); throw Error('unexpected-start'); }
      catch (error) { if (error.message !== 'invalid-fixture-detour') throw error; }
    }
    console.log('rejected');
  `], { env, timeout: 4000 });
  expect(stdout.trim()).toBe('rejected');
});

it('observes a two-block obstruction after leaving spawn, routes around it, and stops on pause', async () => {
  const { stdout } = await run(process.execPath, ['--eval', `
    (async () => {
      const { createLoopbackPlayer } = await import('./dist/fixtures/loopback-player.js');
      const { FakeHelperTransport } = await import('./dist/bridge/windows/driver.js');
      const send = FakeHelperTransport.prototype.send;
      const rows = [];
      for (const mode of ['straight','detour','pause','blocked']) {
        const {runtime:r} = createLoopbackPlayer(':memory:', {pairedReturn:true,detour:mode!=='straight'});
        const keys = [];
        FakeHelperTransport.prototype.send = function(req) {
          if(req.command==='setHeldInputs') keys.push(Object.values(req.inputs).some(Boolean));
          if(req.command==='releaseOwnedInputs') keys.push(false);
          return send.call(this,req);
        };
        let timer, pause, stopIndex;
        const path = [];
        const sample = () => {
          const {pose:{x,z},cells} = r.bodyAdapter.peek();
          const wall = [64,65].every(y => cells.get('0,'+y+',2')?.cell==='blocked');
          path.push({x,z,wall});
          if(mode==='pause' && wall && !pause) {
            stopIndex = keys.length;
            pause = r.control.command({command:'pause',requestId:'pause',payload:{}});
          }
        };
        try {
          await r.start(); sample(); timer=setInterval(sample,4);
          await r.control.command({command:'message',requestId:'walk',payload:{text:mode==='blocked'?'walk 0 2':'walk 0 4'}});
          if(pause) { await pause; await new Promise(done=>setTimeout(done,150)); }
          clearInterval(timer); sample();
          const first = path.find(p=>p.wall);
          rows.push({start:path[0].wall,appeared:first?.z,end:path.at(-1),
            overlap:path.some(p=>p.wall && p.x<1.3 && p.z>1.7 && p.z<3.3),
            around:path.some(p=>p.wall && p.x>=1.3 && p.z>2 && p.z<3),
            released:keys.includes(true) && keys.at(-1)===false,
            paused:r.scheduler.pausedValue,late:pause && keys.slice(stopIndex).includes(true),
            status:r.control.executions()[0]?.status});
        } finally { clearInterval(timer); await r.close(); FakeHelperTransport.prototype.send=send; }
      }
      console.log(JSON.stringify(rows));
    })().catch(()=>{process.exitCode=1});
  `], { env, timeout: 9000 });
  const [straight, detour, paused, blocked] = JSON.parse(stdout);
  expect(straight).toMatchObject({ start:false, end:{ wall:false }, status:'succeeded' });
  expect(detour).toMatchObject({ start:false, around:true, overlap:false, released:true, end:{wall:true}, status:'succeeded' });
  expect(detour.appeared).toBeGreaterThanOrEqual(1);
  expect(Math.hypot(detour.end.x - .5, detour.end.z - 4.5)).toBeLessThanOrEqual(.25);
  expect(paused).toMatchObject({ paused:true, late:false, released:true, overlap:false });
  expect(blocked).toMatchObject({ status:'failed', end:{wall:true}, released:true, overlap:false });
  expect(blocked.end.z).toBeLessThanOrEqual(1.7);
});
