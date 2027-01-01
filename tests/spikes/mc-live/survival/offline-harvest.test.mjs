import {it,expect} from 'vitest';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
// No external connections, real credential or reusable runtime. Only the
// in-memory test copy has an ephemeral test pin. The SQLite files are private.
it('synthetic v2 payload reaches the real router and ledger; no game effects asserted',async({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'forest-test-'));
  onTestFinished(()=>{if(dirname(dir)===tmpdir()&&/^forest-test-[A-Za-z0-9]{6}$/.test(basename(dir)))rmSync(dir,{recursive:true});});
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const url=new URL('./bundle.mjs',import.meta.url);
  const source=readFileSync(url,'utf8').replace(/export const pin='[^']+';/,`export const pin='${publicKey.export({format:'der',type:'spki'}).toString('base64')}';`)
    .replaceAll('import.meta.url',JSON.stringify(url.href));
  const {outputFiles:[output]}=await build({stdin:{contents:source,resolveDir:fileURLToPath(new URL('.',url))},format:'cjs',platform:'node',write:false});
  const mod={exports:{}};new Function('module','require',output.text)(mod,createRequire(url));
  const {gather}=await mod.exports.bundle();
  const col={feet:'air',head:'air',support:'grass_block'},tall={...col,overhead:'air'};
  let issued=false,tick=0;const logs=[];
  await gather({target:[1,72,0],block:'oak_log',entity:10,before:0,signal:AbortSignal.timeout(10000),wireComplete:()=>issued,
    execute:async(_,recheck)=>{recheck();issued=true;},audit(){},release(){},log:r=>logs.push(r),database:join(dir,'ledger.db'),query:async req=>{
      const payload=JSON.stringify({...req,...col,health:20,targetSupport:'dirt',above2:'oak_log',above:'oak_log',block:issued?'air':'oak_log',
        origin:[-1,72,0],stand:[0,72,0],wood:'oak',phase:issued?'postMine':'preMine',edge:0,corridor:{origin:tall,stand:tall},at:Date.now(),
        tick:tick+=5,entity:10,player:'FecProbe26',world:'lab-survival-261',dimension:'minecraft:overworld',
        inventory:issued?[{slot:0,item:'oak_log',count:1}]:[],rotation:[-90,65],ground:true,pos:[.5,72,.5],motion:[0,0,0]});
      return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
    }});
  expect(logs.map(l=>l.stage)).toEqual(['request','barrier','settlement']);
  expect(logs.at(-1).effects[0].status).toBe('confirmed');
});
