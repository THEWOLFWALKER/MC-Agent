import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {paperScope,pins,labBundle} from './lab-bundle.mjs';

it('binds only two Paper pins to a separate profile and world, never production or vanilla pins',async()=>{
  const source=readFileSync(new URL('../../../src/motor/experimental-gather.ts',import.meta.url),'utf8');
  expect(source).toContain('const experimentalPin: string | undefined = undefined;');
  expect(pins.length).toBe(6);expect(new Set(pins).size).toBe(6);
  expect(paperScope(source,'authority')).not.toContain('lab-vanilla-261');
  expect(paperScope(source,'authority')).toContain("world: z.literal('lab-paper-2612-control')");
  expect(paperScope(source,'authority')).toContain("context.serverProfileId !== 'paper-26.1.2-74-lab'");
  expect(()=>paperScope(source,'runtime')).toThrow();
  expect(()=>paperScope(source+'lab-vanilla-261','authority')).toThrow();
  for(const round of [-1,6,{},'4'])await expect(labBundle(round)).rejects.toThrow();
  const bundles=await Promise.all([0,4,5].map(labBundle));
  expect(new Set(bundles.map(b=>b.sha256)).size).toBe(3);
});
