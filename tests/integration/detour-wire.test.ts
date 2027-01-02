import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

// A fresh child isolates the two read-only taps. Only the synthetic observer's
// decoded motion, two wall cells and acknowledged key transitions are retained.
type Sample = { x: number; y: number; z: number };
for (let trial = 0; trial <= 5; trial++) it(`fixture wire ${trial || 'straight control'}`, async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['--eval', `
    (async () => {
      const { createLoopbackPlayer } = await import('./dist/fixtures/loopback-player.js');
      const { ProtocolBodyProjection } = await import('./dist/bridge/protocol/body-projection.js');
      const { FakeHelperTransport } = await import('./dist/bridge/windows/driver.js');
      const positions = [], wall = [], keys = [];
      const accept = ProtocolBodyProjection.prototype.acceptCandidate;
      ProtocolBodyProjection.prototype.acceptCandidate = function(event) {
        const result = accept.call(this, event);
        if (event.source === 'synthetic' && result.status === 'decoded') for (const update of result.events) {
          if (event.direction === 'client-to-server' && update.kind === 'position.client-motion' && update.payload.position) {
            const { x, y, z } = update.payload.position;
            positions.push({ x, y, z });
          }
          if (event.direction === 'server-to-client' && update.kind === 'blocks.delta') {
            for (const { x, y, z, stateId } of update.payload.cells) if (x === 0 && z === 2 && (y === 64 || y === 65)) {
              wall.push({ y, stateId, frame: event.frameSequence, at: positions.length });
            }
          }
        }
        return result;
      };
      const send = FakeHelperTransport.prototype.send;
      FakeHelperTransport.prototype.send = async function(req) {
        const reply = await send.call(this, req);
        if (reply.ok && req.command === 'setHeldInputs') keys.push(Object.values(req.inputs).some(Boolean));
        if (reply.ok && req.command === 'releaseOwnedInputs' && reply.result.released) keys.push(false);
        return reply;
      };
      const { runtime } = createLoopbackPlayer(':memory:', { pairedReturn: true, detour: ${trial !== 0} });
      try {
        await runtime.start();
        const receipt = await runtime.control.command({ requestId: 'walk', command: 'message', payload: { text: 'walk 0 4' } });
        const runs = runtime.control.executions().map(({skillId,status}) => ({skillId,status}));
        // Capture release before teardown: shutdown itself must not satisfy the test.
        process.stdout.write(JSON.stringify({ positions, wall, keys, runs, state: receipt.state }));
      } finally { await runtime.close(); }
    })().catch(() => { process.exitCode = 1; });
  `], { env: { PATH: process.env.PATH }, timeout: 15000 });
  const { positions, wall, keys, runs, state } = JSON.parse(stdout) as {
    positions: Sample[]; wall: { y: number; stateId: number; frame: string; at: number }[];
    keys: boolean[]; runs: unknown[]; state: string;
  };
  expect(state).toBe('terminal');
  expect(runs).toEqual([{ skillId: 'navigate_to', status: 'succeeded' }]);
  expect(keys).toContain(true);
  expect(keys.at(-1)).toBe(false);
  let prev = { x: 0.5, y: 64, z: 0.5 };
  for (const p of positions) {
    expect(p.y).toBe(64);
    expect(Math.hypot(p.x-prev.x, p.z-prev.z)).toBeLessThanOrEqual(0.260001);
    // The swept 0.6-wide footprint must miss the entire unit wall, including corners.
    if (trial && Math.max(prev.z,p.z) > 1.7 && Math.min(prev.z,p.z) < 3.3) {
      expect(Math.min(prev.x,p.x)).toBeGreaterThanOrEqual(1.3);
    }
    prev = p;
  }
  const distance = Math.hypot(prev.x-0.5, prev.z-4.5);
  expect(distance).toBeLessThanOrEqual(0.25);
  if (!trial) {
    expect(wall).toEqual([]);
    expect(positions.every(p => Math.abs(p.x-0.5) < 0.01)).toBe(true);
  } else {
    expect(wall).toMatchObject([{y:64,stateId:1}, {y:65,stateId:1}]);
    expect(BigInt(wall[1]!.frame)).toBe(BigInt(wall[0]!.frame) + 1n);
    for (const row of wall) {
      expect(row.at).toBeGreaterThan(0);
      expect(row.at).toBeLessThan(positions.length);
      expect(positions[row.at-1]!.z).toBeLessThan(1.7);
      expect(positions.slice(row.at).some(p => p.z >= 2 && p.z < 3 && p.x >= 1.3)).toBe(true);
    }
  }
  console.log({trial, samples:positions.length, wall, maxX:Math.max(...positions.map(p=>p.x)), distance, released:!keys.at(-1)});
}, 20000);
