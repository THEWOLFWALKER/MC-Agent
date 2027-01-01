// The operator imports this in a private launcher, never the production
// factory. This bundles application code in memory only; dependencies stay
// external, in the reviewed checkout. Building does not open a game socket.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const pins=Object.freeze(['MCowBQYDK2VwAyEAr8LyjpWNPbdBtL+Mji/bymgd1ed50iMTk2UfWwhNrUY=',
  'MCowBQYDK2VwAyEAIRWs0KteFei3/pDKNiFStjffzawM/yzELxNAJiDcgE0=',
  'MCowBQYDK2VwAyEAUndI+09t/vGpawnj6ZmptfCN8DpY0OVdOzjJKbrUzR4=',
  'MCowBQYDK2VwAyEAZRhZqMnGF5MpEcZcPwFpl1dtzRxkY6FOq2FhiFnHG70=',
  'MCowBQYDK2VwAyEAFzJvk+L0lPmE6V0eqOvG99LwDTdMtyIe+e9KGUZCVsE=',
  'MCowBQYDK2VwAyEAAFuoIyZVG2jiLpFoc5SkBmwOg36jLiXUj138gJNPbos=']);

// Swap both fixed world literals and the profile as a single lab-only build.
// No alternate world accepted at runtime and no changes to protocol or data.
export function paperScope(text,kind){
  const worlds=kind==='authority'?2:kind==='runtime'?1:0;
  if(!worlds || text.split('lab-vanilla-261').length!==worlds+1 || text.split('vanilla-26.1-lab').length!==2)throw Error('scope-drift');
  return text.replaceAll('lab-vanilla-261','lab-paper-2612-control').replace('vanilla-26.1-lab','paper-26.1.2-74-lab');
}
export async function labBundle(index=0){
  if(!Number.isSafeInteger(index) || index<0 || index>=pins.length)throw Error('lab-round');
  const pin=pins[index];
  if(!/^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/.test(pin))throw Error('lab-closed');
  const file=name=>fileURLToPath(new URL(name,import.meta.url));
  const authority=file('../../../src/motor/experimental-gather.ts');
  const disabled='const experimentalPin: string | undefined = undefined;';
  let injections=0,scoped=0;
  const result=await build({entryPoints:[file('./gather-runtime.ts')],platform:'node',bundle:true,format:'cjs',packages:'external',write:false,
    plugins:[{name:'isolate-observer',setup(b){
    if(index>=4)b.onLoad({filter:/gather-runtime\.ts$/},({path})=>{
      if(path!==file('./gather-runtime.ts') || ++scoped!==1)throw Error('scope-entry');
      return {loader:'ts',contents:paperScope(readFileSync(path,'utf8'),'runtime')};
    });
    b.onLoad({filter:/experimental-gather\.ts$/},({path})=>{
      const raw=readFileSync(path,'utf8');
      const source=index>=4?paperScope(raw,'authority'):raw;
      if(path!==authority || source.split(disabled).length!==2 || ++injections!==1)throw Error('lab-binding');
      return {loader:'ts',contents:source.replace(disabled,`const experimentalPin: string | undefined = '${pin}';`)};
    });}}]});
  if(injections!==1 || scoped!==Number(index>=4) || result.outputFiles.length!==1)throw Error('lab-build');
  const text=result.outputFiles[0].text;
  const targetModule={exports:{}};
  new Function('module','require',text)(targetModule,createRequire(import.meta.url));
  if(typeof targetModule.exports.gather!=='function')throw Error('lab-entry');
  return {gather:targetModule.exports.gather,reopen:targetModule.exports.reopen,sha256:createHash('sha256').update(text).digest('hex')};
}
