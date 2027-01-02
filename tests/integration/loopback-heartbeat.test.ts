import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

// Start the actual observer worker from the built tree, not a mocked world.
it('checks synthetic helper liveness inside movement without releasing or renewing an old sample', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['--eval', `
    (async () => {
      const { createLoopbackPlayer } = await import('./dist/fixtures/loopback-player.js');
      const { FakeHelperTransport } = await import('./dist/bridge/windows/driver.js');
      const send = FakeHelperTransport.prototype.send;
      const rows = [];
      for (const fault of ['none', 'reject', 'delay', 'pause']) {
        const { runtime } = createLoopbackPlayer(':memory:');
        const seen = [];
        let pause;
        FakeHelperTransport.prototype.send = async function (req) {
          seen.push(req.command);
          if (req.command === 'heartbeat') {
            if (fault === 'reject') return {requestId:req.requestId,ok:false,error:'rejected'};
            if (fault === 'delay') await new Promise(r => setTimeout(r, 600));
            if (fault === 'pause') {
              pause = runtime.control.command({requestId:'pause',command:'pause',payload:{}});
              await new Promise(r => setTimeout(r, 10));
            }
          }
          return send.call(this,req);
        };
        try {
          await runtime.start();
          const request = text => runtime.control.command({requestId:text, command:'message', payload:{text}});
          await request('mark here');
          await request('return here');
          const prior = [runtime.control.places().length, runtime.control.executions().length];
          await request('walk 0 2');
          if (pause) await pause;
          const writes = seen.filter(k => k === 'moveRelative' || k === 'setHeldInputs').length;
          rows.push({prior, writes, checks:seen.filter(k => k === 'heartbeat').length, paused:runtime.control.pausedValue, status:runtime.control.executions()[0]?.status});
        } finally { await runtime.close(); }
      }
      process.stdout.write(JSON.stringify(rows));
    })().catch(() => { process.exitCode=1; });
  `], { env: { PATH: process.env.PATH }, timeout: 15000 });
  const result = JSON.parse(stdout);
  expect(result.map((r: { prior: number[] }) => r.prior)).toEqual(Array(4).fill([0, 0]));
  expect(result[0].status).toBe('succeeded');
  expect(result[0].writes).toBeGreaterThan(0);
  expect(result[0].checks).toBe(result[0].writes);
  for (const r of result.slice(1)) {
    expect(r.checks).toBe(1);
    expect(r.writes).toBe(0);
    expect(r.status).not.toBe('succeeded');
  }
  expect(result[3].paused).toBe(true);
}, 20_000);
