import { expect, it } from 'vitest';
import { createModelContextProvider } from '../../src/agent/model-context.js';
import { createRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { makeFixture, mcContext } from '../fixtures/mc-feedback-fixture.js';
import { ProviderSession } from '../../src/providers/session.js';

it('stops presenting a producer-current pose after its actual age exceeds 500 ms', async () => {
  const context = { ...mcContext, accountId: 'fixture-account' };
  const { adapter, clock } = makeFixture({ context });
  const bridge = new FakeClientBridge(16, {context});
  const r = createRuntime({ profile:'simulated', bridge, clock, bodyAdapter:adapter });
  try {
    const source = createModelContextProvider(bridge, r.store, r.memory, () => r.memoryScope, r.router);
    const sent: Record<string, unknown>[] = [];
    const summaries: Record<string, unknown>[] = [];
    const session = new ProviderSession({context:source, providers:{ local:{cancel(){}, async complete(messages){
      const line=messages.find(m=>m.role==='system' && typeof m.content==='string' && m.content.startsWith('Runtime state follows'))?.content;
      if(typeof line !== 'string') throw Error('fixture-state-missing');
      const state=JSON.parse(line.slice(line.indexOf('\n')+1));
      sent.push(state.observation);
      summaries.push(state.changeSummary);
      return {stopReason:'stop',text:'ok'};
    }}}, execute:async()=>({})});
    const original = adapter.peek();
    clock.advance(500);
    await session.run('boundary',{});
    expect(sent[0]).toMatchObject({freshness:'current',position:{x:.5,z:.5}});
    clock.advance(1);
    expect(adapter.peek()).toMatchObject({revision:original.revision,observedAt:original.observedAt,freshness:'current'});
    await session.run('expired',{});
    expect(sent[1]).not.toHaveProperty('position');
    expect(sent[1]).toMatchObject({freshness:'stale',gap:false});
    expect(summaries[1]).toMatchObject({freshness:'stale',observationState:'unknown',items:[{kind:'observation-stale'}]});
    expect(source.read()).toMatchObject({observation:sent[1]});
    adapter.advance(1);
    await session.run('new frame',{});
    expect(sent[2]).toMatchObject({freshness:'current',position:{x:.5,z:.5}});
  } finally { await r.close(); }
});

it('defers an undelivered change while stale and sends it once after a real new frame', async () => {
  const context = { ...mcContext, accountId: 'fixture-account' };
  const { adapter, clock, world } = makeFixture({ context });
  const bridge = new FakeClientBridge(16, {context});
  const r = createRuntime({profile:'simulated', bridge, clock, bodyAdapter:adapter});
  try {
    const source = createModelContextProvider(bridge, r.store, r.memory, () => r.memoryScope, r.router);
    const preview = () => source.prepare(undefined,'held');
    preview().confirmDelivery?.();
    world.setBlock({x:1,y:0,z:0},'full_cube','stone');
    const change = {changeSummary:{items:expect.arrayContaining([expect.objectContaining({kind:'obstacle-inserted'})])}};
    expect(preview().data).toMatchObject(change);
    clock.advance(501);
    const stale = preview();
    expect(stale.data).toMatchObject({changeSummary:{observationState:'unknown',items:[{kind:'observation-stale'}]}});
    stale.confirmDelivery?.();
    adapter.advance(1);
    const renewed = preview();
    expect(renewed.data).toMatchObject(change);
    renewed.confirmDelivery?.();
    expect(preview().data).not.toMatchObject(change);
  } finally { await r.close(); }
});
