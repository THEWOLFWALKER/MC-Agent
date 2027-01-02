import { it, expect } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createRuntime } from '../../src/execution/factory.js';

it('keeps a paused goal paused while showing the actual scheduler target beyond page one', async () => {
  const bridge = new FakeClientBridge(12, {context:{accountId:'fixture'}});
  const r = createRuntime({bridge});
  try {
    const set = (goalId:string, rev:number, status?:string) => r.control.command({
      requestId:`${goalId}-${rev}`,command:'goal.set',expectedRevision:rev,
      payload:{goalId,text:`save ${rev}`,...(status ? {status} : {})},
    });
    expect((await set('a',0,'paused')).state).toBe('terminal');
    expect(r.control.status().goal).toMatchObject({goal_id:'a', status:'paused'});
    expect((await set('z',0)).state).toBe('terminal');
    expect.soft(r.control.status().goal).toMatchObject({goal_id:'z', status:'active'});
    for (let n=0;n<100;n++) r.store.saveGoal({goalId:`m${n}`,revision:1,status:'completed',text:'history',context:bridge.context});
    expect(r.control.goals().some(row=>row.goal_id==='z')).toBe(false);
    expect((await set('a',1)).state).toBe('terminal');
    expect.soft(r.store.getGoal('a')).toMatchObject({revision:2,status:'paused',spec:{text:'save 1'}});
    expect.soft(r.goalManager.activeForScope(bridge.context).map(g=>g.goal_id)).toEqual(['z']);
    expect.soft(r.control.status().goal).toMatchObject({goal_id:'z',status:'active'});
    expect((await set('a',2,'active')).state).toBe('terminal');
    expect(r.control.status().goal).toMatchObject({goal_id:'a',status:'active'});
  } finally { await r.close(); }
});
