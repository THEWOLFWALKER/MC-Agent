import { expect, it } from 'vitest';
import { createModelContextProvider } from '../../src/agent/model-context.js';
import { createRuntime } from '../../src/execution/factory.js';
import { Executor } from '../../src/execution/runtime.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { makeFixture, mcContext } from '../fixtures/mc-feedback-fixture.js';
import type { McChangeSummary } from '../../src/agent/mc-change-summary.js';

it('does not turn the first execution or effect page into a claim about the current goal revision', async () => {
  const context = {...mcContext, accountId:'fixture'};
  const { adapter, clock } = makeFixture({context});
  const bridge = new FakeClientBridge(16,{context});
  const r = createRuntime({profile:'simulated',bridge,clock,bodyAdapter:adapter});
  const source = createModelContextProvider(bridge,r.store,r.memory,()=>r.memoryScope,r.router);
  const read = () => (source.read('goal') as {changeSummary:McChangeSummary}).changeSummary;
  try {
    r.store.saveGoal({goalId:'goal',revision:0,text:'first',context,status:'active'});
    const add = (id:string,status:string) => r.store.saveExecution({executionId:id,proposalId:id,proposalHash:id,goalId:'goal',skillId:'craft_inventory',skillVersion:'1',status,context});
    add('a','suspended');
    expect.soft(read().items).toContainEqual(expect.objectContaining({kind:'execution-feedback',skillId:'craft_inventory',status:'suspended'}));
    add('a','failed');
    expect.soft(read().items.filter(item=>item.kind==='execution-feedback').map(item=>item.status)).toEqual(['failed']);
    for (let i=0;i<5;i++) r.store.addEffect({effectId:`e${i}`,executionId:'a',context,status:i===4?'ambiguous':'confirmed',intent:{kind:'test'}});
    expect.soft(read()).toMatchObject({truncated:true,actionHistory:'incomplete'});
    r.store.saveGoal({goalId:'goal',revision:1,text:'other',context,status:'active'});
    expect(read()).toMatchObject({actionHistory:'revision-unknown'});
    await new Executor(bridge,r.store).start('goal','wait_for_condition',{proposalId:'fresh'},async()=>({outcome:'failed',reason:'fixture-failure'}),1);
    expect.soft(read().items.filter(item=>item.kind==='execution-feedback')).toEqual([
      expect.objectContaining({skillId:'wait_for_condition',status:'failed'}),
    ]);
    for (let i=0;i<100;i++) add(`b${i}`,'succeeded');
    add('z','failed');
    const summary=read();
    expect.soft(summary).toMatchObject({truncated:true,actionHistory:'incomplete'});
    expect.soft(summary.items.some(item=>item.kind==='execution-feedback')).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(2048);
  } finally { await r.close(); }
});
