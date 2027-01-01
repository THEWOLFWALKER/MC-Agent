// The operator imports this in a private launcher, never the production
// factory. This bundles application code in memory only; dependencies stay
// external, in the reviewed checkout. Building does not open a game socket.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const pin='MCowBQYDK2VwAyEAAouAt44P+p8HfqBfVCvBmo4s3dujFcji9u9LGEwD2a0=';
export async function labBundle(){
  const file=name=>fileURLToPath(new URL(name,import.meta.url));
  const authority=file('../../../src/motor/experimental-gather.ts');
  const disabled='const experimentalPin: string | undefined = undefined;';
  let injections=0;
  const result=await build({entryPoints:[file('./gather-runtime.ts')],platform:'node',bundle:true,format:'cjs',packages:'external',write:false,
    plugins:[{name:'isolate-observer',setup(b){b.onLoad({filter:/experimental-gather\.ts$/},({path})=>{
      const source=readFileSync(path,'utf8');
      if(path!==authority || source.split(disabled).length!==2 || ++injections!==1)throw Error('lab-binding');
      return {loader:'ts',contents:source.replace(disabled,`const experimentalPin: string | undefined = '${pin}';`)};
    });}}]});
  if(injections!==1 || result.outputFiles.length!==1)throw Error('lab-build');
  const text=result.outputFiles[0].text;
  const targetModule={exports:{}};
  new Function('module','require',text)(targetModule,createRequire(import.meta.url));
  if(typeof targetModule.exports.gather!=='function')throw Error('lab-entry');
  return {gather:targetModule.exports.gather,sha256:createHash('sha256').update(text).digest('hex')};
}
