import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, existsSync, lstatSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { runServe } from '../../src/cli/main.js';

it('does not accept the dedicated inventory authority on an ordinary serve call',async()=>{
  const fake={inventoryOnly:true as const};
  await expect(runServe({...fake,profile:'invalid',host:'invalid',provider:'invalid',db:':memory:',pairing:false})).rejects.toThrow('player-commission-configuration-invalid');
  await expect(runServe({profile:'invalid',db:':memory:'},{...fake,inventory:true,ready(){throw Error();}})).rejects.toThrow('player-commission-configuration-invalid');
});
it('refuses unexpected, reordered, credential and duplicated arguments',async()=>{
  const {parseBag}=await import('../../src/launcher/first-bag.js');
  const args=['--root','/usr/local/trusted','--state','/tmp/offline','--target-port','35565'];
  for(const input of [[...args,'--api-key-file','NOT-PRINTED'],[...args,'--target-port','1234'],['--init-state',...args],args.slice(2),[...args.slice(0,5),'65536'],[...args.slice(0,5),'01234'],[...args,'--init-state','false'],[...args,'--landmark']])expect(()=>parseBag(input)).toThrow();
  expect(parseBag(args)).toEqual({root:args[1],state:args[3],port:35565,init:false});
});
it('creates only the requested leaf, never follows links, writes into the repository or takes over an existing state',async()=>{
  const {createPrivateBag}=await import('../../src/launcher/first-bag.js');
  const parent=mkdtempSync('/tmp/first-bag-test-'), state=join(parent,'state'), root=join(parent,'root');
  mkdirSync(root);symlinkSync(root,join(parent,'link'));
  for(const path of [join(parent,'link','state'),join(root,'state'),join(parent,'missing','state'),join(parent,'.git')]){
    expect(()=>createPrivateBag(root,path)).toThrow();expect(existsSync(path)).toBe(false);
  }
  createPrivateBag(root,state); expect(lstatSync(state).mode&0o7777).toBe(0o700);
  expect(()=>createPrivateBag(root,state)).toThrow();expect(readdirSync(state)).toEqual([]);
  mkdirSync(join(parent,'.git')); expect(()=>createPrivateBag(root,join(parent,'another'))).toThrow();
});
