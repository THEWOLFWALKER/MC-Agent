import {it, expect} from 'vitest';
import {mkdtempSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SQLiteStore} from '../../../src/persistence/store.ts';
import {reopen} from './gather-runtime.ts';

const context={serverProfileId:'vanilla-26.1-lab',accountId:'FecProbe26',worldGenerationId:'lab-vanilla-261',dimension:'minecraft:overworld',connectionEpoch:'old',bodyEpoch:'old'};
const request={block:'red_sand',count:1,proposalId:'approach',skill:'gather_blocks'};
const file=()=>join(mkdtempSync(join(tmpdir(),'lane-reopen-')),'ledger.db');
// Actual SQLite files, but offline rows for refusal tests; never gameplay evidence.
it('refuses a missing ledger without creating a new one',async()=>{
  const path=file();
  await expect(reopen(path,context,request)).rejects.toThrow();expect(existsSync(path)).toBe(false);
});
it.each(['may-have-dispatched','confirmed'])('does not redispatch %s on physical reopen',async status=>{
  const path=file();const store=new SQLiteStore(path);
  const done=status==='confirmed';
  store.saveExecution({executionId:'execution',proposalId:request.proposalId,proposalHash:JSON.stringify({args:request,skillId:request.skill}),goalId:'agent',skillId:request.skill,skillVersion:'1.0.0',context,status:done?'succeeded':'running',outcome:done?'confirmed':undefined});
  store.addEffect({effectId:'effect',executionId:'execution',intent:{kind:'dig',block:'red_sand',x:1,y:2,z:3},status,context});
  store.close();
  await expect(reopen(path,{...context,accountId:'unrelated'},request)).rejects.toThrow();
  await expect(reopen(path,context,{...request,proposalId:'different'})).rejects.toThrow();
  const result=await reopen(path,context,request);
  expect(result).toMatchObject({executionId:'execution',effectId:'effect',status:done?'succeeded':'suspended',outcome:done?'confirmed':'ambiguous',effectStatus:done?'confirmed':'ambiguous',dispatches:0,scopeConflict:true,contentConflict:true});
});
