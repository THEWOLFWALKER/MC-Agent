import { expect, it } from 'vitest';
import { createStepFixture } from '../../src/fixtures/loopback-player.js';
import { main } from '../../src/cli/main.js';

it.each([false,true])('uses one observed voxel arc only with headroom (obstructed=%s)', async obstructed => {
  const {runtime,adapter} = createStepFixture();
  const path:number[]=[];
  const tick = adapter.body.tick.bind(adapter.body);
  adapter.body.tick = () => {
    const observation = tick();
    path.push(observation.pose.y);
    return observation;
  };
  if (obstructed) adapter.world.setBlock({x:1,y:2,z:0}, 'full_cube', 'stone');
  try {
    await runtime.start();
    const send = (text:string) => runtime.control.command({command:'message',requestId:crypto.randomUUID(),payload:{text}});
    await send('step up 2');
    expect(runtime.control.executions()).toHaveLength(0);
    expect(adapter.peek().pose).toMatchObject({x:.5,y:0,z:.5});
    await send('step up');
    const execution=runtime.control.executions()[0];
    expect(execution?.skillId).toBe('navigate_to');
    expect(adapter.peek().support).toBe('supported');
    if (obstructed) {
      expect(['failed','suspended']).toContain(execution?.status);
      expect(adapter.body.jumpStats.accepted).toBe(0);
      expect(adapter.peek().pose).toMatchObject({x:.5,y:0,z:.5});
    } else {
      expect(execution?.status).toBe('succeeded');
      expect(adapter.body.jumpStats.accepted).toBe(1);
      expect(path.some(y=>y>0 && y<1)).toBe(true);
      expect(Math.max(...path)).toBeGreaterThan(1);
      expect(Math.max(...path)).toBeLessThan(2);
      expect(adapter.peek().pose.y).toBe(1);
      expect(Math.abs(adapter.peek().pose.x-1.5)).toBeLessThan(.25);
    }
    await send('step up');
    expect(runtime.control.executions()).toHaveLength(1);
  } finally { await runtime.close(); }
});

it('does not route alternate step configurations through general serve', async () => {
  const args=['node','cli','serve','--fixture-step','--profile','simulated-3d','--db',':memory:','--port','0'];
  for(const other of ['--config','--no-pairing','--loopback-player','--provider','--token-file','--fixture-gap','--fixture-step']) {
    await expect(main([...args,other])).rejects.toThrow('invalid-fixture-step');
  }
});
