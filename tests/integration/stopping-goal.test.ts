import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { SQLiteStore } from '../../src/persistence/store.js';

it.each(['stop', 'quit'])('preserves receipts but refuses new goal writes while %s waits on release', async command => {
  const root = mkdtempSync(join(tmpdir(), 'stopping-goal-'));
  const db = join(root, 'private.sqlite');
  const bridge = new FakeClientBridge(12, { context: { serverProfileId: 'fixture', accountId: 'fixture' } });
  let unblock!: () => void;
  const held = new Promise<void>(resolve => { unblock = resolve; });
  let releasing = false;
  Object.assign(bridge, { releaseOwnedInputs: async () => { releasing = true; await held; return {released:true}; } });
  try {
    const runtime = createRuntime({ db, bridge, profile:'simulated' });
    const send = (input: unknown) => runtime.control.command(input);
    let stopping: ReturnType<typeof send> | undefined;
    const old = { requestId:'before', command:'goal.set', expectedRevision:0,
      payload:{ goalId:'saved', text:'original', status:'paused', createOnly:true } };
    try {
      await runtime.start();
      const receipt = await send(old);
      expect(receipt.state).toBe('terminal');
      stopping = send({requestId:'shutdown', command, payload:{}});
      expect(releasing).toBe(true);
      expect(runtime.control.stoppingValue).toBe(true);
      expect(await send(old)).toEqual(receipt);
      expect(await send({...old, payload:{...old.payload,text:'different'}})).toMatchObject({state:'conflict'});
      const count = runtime.store.listActionReceipts().length;
      for (const request of [
        {...old, requestId:'new', payload:{...old.payload,goalId:'extra'}},
        {requestId:'replace', command:'goal.set', expectedRevision:1, payload:{goalId:'saved',text:'replace'}},
        {requestId:'revise', command:'goal.revise', expectedRevision:1, payload:{goalId:'saved',change:'change'}},
      ]) {
        for (let i=0;i<2;i++) expect.soft(await send(request)).toMatchObject({state:'rejected', code:'stopping'});
      }
      expect.soft(runtime.store.listActionReceipts()).toHaveLength(count);
    } finally {
      unblock();
      try { await stopping; } finally { await runtime.close(); }
    }
    const reopened = new SQLiteStore(db);
    try {
      expect(reopened.getGoal('extra')).toBeUndefined();
      expect(reopened.getGoal('saved')).toMatchObject({revision:1, spec:{text:'original'}});
    } finally { reopened.close(); }
  } finally { rmSync(root, {recursive:true,force:true}); }
});
