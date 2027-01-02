import { Readable, Writable } from 'node:stream';
import { expect, it } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { createControlServer } from '../../src/server/index.js';
import { runAttach } from '../../src/cli/main.js';

it('create sends one insert-only request, even for revision zero and concurrent terminals', async () => {
  const runtime = createRuntime({bridge:new FakeClientBridge(12,{context:{accountId:'fixture'}})});
  const server = createControlServer(runtime,{pairing:true, cliBearer:'fixture-token'});
  const requests:string[]=[];
  server.addHook('onRequest',async req=>{ requests.push(req.method+' '+req.url); });
  try {
    const url = await server.listen({host:'127.0.0.1',port:0});
    async function attach(line:string) {
      let out='';
      await runAttach(url,{input:Readable.from([line+'\nquit\n']),output:new Writable({write(b,_e,done){out+=b;done();}})},
        {subscribe:false,token:'fixture-token'});
      expect(out).not.toContain('fixture-token');
      return out.trim().split('\n').map(s=>JSON.parse(s)).find(row=>row.command==='goal.set');
    }
    runtime.store.saveGoal({goalId:'old',revision:0,status:'paused',text:'do not replace',context:runtime.memoryScope});
    expect(await attach('goal create old wrong')).toMatchObject({state:'conflict'});
    expect(runtime.store.getGoal('old')).toMatchObject({revision:0,spec:{text:'do not replace'}});
    const rows=await Promise.all([attach('goal create new "first draft"'),attach('goal create new 另一个草稿')]);
    expect(rows.map(row=>row.state).sort()).toEqual(['conflict','terminal']);
    const winner=rows.find(row=>row.state==='terminal').result.spec.text;
    expect(['first draft','另一个草稿']).toContain(winner);
    expect(await attach('goal create new never')).toMatchObject({state:'conflict'});
    expect(runtime.store.getGoal('new')).toMatchObject({revision:1,spec:{text:winner}});
    expect(await attach('goal create new')).toBeUndefined();
    expect(requests).toEqual(Array(4).fill('POST /api/v1/commands'));
  } finally { await server.close(); await runtime.close(); }
});
