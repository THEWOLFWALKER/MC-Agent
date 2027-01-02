import { expect, it } from 'vitest';
import { createRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';

it.each([1, 501])('cancels %i suspended rows behind 500 terminal rows, without crossing scopes', async count => {
  const bridge = new FakeClientBridge(12, {context:{accountId:'fixture'}});
  const r = createRuntime({bridge});
  const other = {...bridge.context,accountId:'foreign'};
  function seed(executionId:string,status:string,context=bridge.context) {
    r.store.saveExecution({executionId,proposalId:`p-${executionId}`,proposalHash:'h',goalId:'g',skillId:'navigate_to',skillVersion:'1',status,context});
  }
  try {
    for(let i=0;i<500;i++) seed(`a${i}`, 'succeeded');
    for(let i=0;i<count;i++) seed(`z${String(i).padStart(3,'0')}`, 'suspended');
    seed('foreign','running',other);
    seed('mixed','running');
    r.store.addEffect({effectId:'foreign-effect',executionId:'mixed',context:other,status:'may-have-dispatched',intent:{kind:'test'}});
    const stopped = await r.control.command({requestId:'stop-now',command:'stop',payload:{}});
    expect(stopped.state).toBe('accepted');
    expect(r.store.getExecution(`z${String(count-1).padStart(3,'0')}`)).toMatchObject({status:'canceled',reason:'operator-stop'});
    expect(r.store.getExecution('foreign')?.status).toBe('running');
    expect(r.store.getExecution('mixed')?.status).toBe('running');
    expect(r.store.getExecution('a0')?.status).toBe('succeeded');
    expect(stopped.result).toMatchObject({canceled:Array.from({length:Math.min(500,count)},(_,i)=>`z${String(i).padStart(3,'0')}`)});
    if (count>500) expect(stopped.result).toMatchObject({canceledTruncated:true});
  } finally { await r.close(); }
});
