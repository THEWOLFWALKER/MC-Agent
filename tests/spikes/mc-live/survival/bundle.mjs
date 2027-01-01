// No production registration. Adapt the same tested one-dig barrier, body,
// pickup packet classifier and authority in a single isolated memory build.
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash,createPublicKey} from 'node:crypto';
export const pin='MCowBQYDK2VwAyEAg3Z8SqAZMoQ11BGn7PUjkHjO+fjCYgcrOZKoMKKhVzM=';
export const publicKey=createPublicKey({key:Buffer.from(pin,'base64'),format:'der',type:'spki'});
const path=s=>fileURLToPath(new URL(s,import.meta.url));
function once(text,from,to){
  if(text.split(from).length!==2)throw Error('scope-drift:'+from);
  return text.replace(from,to);
}
function specialize(file,kind){
  let text=readFileSync(file,'utf8');
  if(kind==='wire'){
    text=once(text,"['dirt', 'red_sand']","['oak_log', 'birch_log']");
    text=once(text,"material === 'dirt' ? 28 : 62","material === 'oak_log' ? 134 : 136");
    return once(text,"material === 'dirt' ? 10 : 123","material === 'oak_log' ? 137 : 143");
  }
  if(text.split('lab-vanilla-261').length!==(kind==='authority'?3:2))throw Error('lab-context');
  text=once(text.replaceAll('lab-vanilla-261','lab-survival-261'),'vanilla-26.1-lab','forest-26.1-lab');
  if(kind==='entry'){
    text=once(text,"if(route){\n    check(database && move,'missing-walk-ledger');","if(!route){\n    check(database && !move,'stationary-only');");
    text=once(text,"new SQLiteStore(route ? database! : ':memory:')","new SQLiteStore(database!)");
    text=once(text,"if(route)writeFileSync(database!+'.barrier'","writeFileSync(database!+'.barrier'");
    return once(text,'...(route?{proposalId:randomUUID()}:{})','proposalId:randomUUID()');
  }
  text=once(text,'const experimentalPin: string | undefined = undefined;',`const experimentalPin: string | undefined = '${pin}';`);
  if(text.split("'red_sand','dirt'").length!==4)throw Error('material-schema');
  text=text.replaceAll("'red_sand','dirt'","'oak_log','birch_log'");
  text=once(text,'stone|red_sandstone|sandstone|red_sand|dirt|(?:[a-z_]+_)?terracotta','grass_block|dirt|podzol|coarse_dirt|moss_block|stone|sand');
  // The outer validator verifies the same raw signature, phase, ray, edge,
  // nonce and session before passing the intact envelope to the body.
  // Keep zod outside read(), where the third coordinate is also named z.
  text=once(text,'type Request =',`const woodFrame = walking.extend({edge:z.number().int().min(0).max(15),wood:z.enum(['oak','birch']),
      phase:z.enum(['preMine','postMine']),above:z.enum(['oak_log','birch_log']),above2:z.enum(['oak_log','birch_log']),
      health:z.literal(20),targetSupport:column.shape.support,corridor:z.object({
        origin:column.extend({overhead:z.literal('air'),fourth:z.literal('air').optional()}),
        stand:column.extend({overhead:z.literal('air')})}).strict()}).strict();
    type Request =`);
  return once(text,'const r = (route ? walking : signed).parse(JSON.parse(payload));',`const r = woodFrame.parse(JSON.parse(payload));
    check(!route && r.phase===(command?'postMine':'preMine') && r.above===block && r.above2===block && r.wood+'_log'===block);`);
}
export async function bundle(){
  const entry=path('../gather-runtime.ts'),wire=path('../wire.mjs'),authority=path('../../../../src/motor/experimental-gather.ts');
  const picked=new Map([[entry,'entry'],[wire,'wire'],[authority,'authority']]);
  const {outputFiles:[output]}=await build({stdin:{contents:"export {gather} from '../gather-runtime.ts'; export {capture} from '../wire.mjs';",resolveDir:path('.')},
    format:'cjs',platform:'node',write:false,bundle:true,packages:'external',plugins:[{name:'lab-only',setup(b){
      b.onLoad({filter:/(gather-runtime\.ts|experimental-gather\.ts|wire\.mjs)$/},({path:file})=>{
        const kind=picked.get(file);if(!kind)throw Error('scope-mismatch');picked.delete(file);
        return {loader:'ts',contents:specialize(file,kind)};
      });
    }}]});
  if(picked.size)throw Error('missing-scope');
  const mod={exports:{}};new Function('module','require',output.text)(mod,createRequire(import.meta.url));
  return {...mod.exports,sha256:createHash('sha256').update(output.text).digest('hex')};
}
