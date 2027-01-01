import {it,expect} from 'vitest';
import {createPublicKey,createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {proofs,edgeOf} from './proofs.mjs';
import {planRise,progress} from './step.mjs';
import {passive} from './landing.mjs';
const load=name=>readFileSync(new URL(name,import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex');
const records=load('settle-agent.ndjson').toString(),journal=load('settle-server.txt').toString();
const rows=records.trim().split('\n').map(JSON.parse),all=s=>rows.filter(r=>r.stage===s),one=s=>all(s)[0];
const {selection,observed,position}=one('search');
const pub='MCowBQYDK2VwAyEAPdLjZegF6spYub8wnFbAFR3Zn6sWLvXmX9D5vOTcWjA=';
const publicKey=createPublicKey({key:Buffer.from(pub,'base64'),format:'der',type:'spki'});
it('accounts for the saved ascent, clean passive baseline and single log delta',()=>{
  const prior=gunzipSync(load('wood-terrain.json.gz')).toString(),terrain=JSON.parse(prior);
  expect(one('unaided').descent.every(s=>s.clear)).toBe(true);
  expect(passive(one('passive').samples,1200)).toBe(true);
  expect(Object.keys(observed)).toHaveLength(121);
  expect(planRise(Object.values(position),(...xyz)=>observed[xyz])).toEqual(selection);
  for(const [cell,value] of Object.entries(observed)){
    const [x,y,z]=cell.split(',').map(Number);expect(terrain.columns[[x,z]][y-terrain.y0]).toBe(value);
  }
  const [x,y,z]=selection.target,old=JSON.stringify(terrain.columns[[x,z]]);
  expect(terrain.columns[[x,z]][y-terrain.y0]).toBe('oak_log');terrain.columns[[x,z]][y-terrain.y0]='air';
  const after=prior.replace(/"player":\{[^}]+\}/,`"player":${load('settle-player.json').toString().trim()}`)
    .replace(`"${x},${z}":${old}`,`"${x},${z}":${JSON.stringify(terrain.columns[[x,z]])}`);
  expect(hash(after)).toBe('826e5e3b54b3cdfd5f836a0da3c163cea37f196f419c5bc3c26bece6f3c90236');
  expect(all('released').map(r=>r.rise)).toEqual([true,false,false,false,false]);
  for(const {edge,samples} of all('released')){
    for(let n=1;n<=samples.length;n++)expect(progress(edgeOf(selection.path,edge),samples.slice(0,n))==='landed').toBe(n===samples.length);
  }
});
it('verifies 26 signed frames and raw journal including all six affirmative inventory readings',()=>{
  expect(hash(records)).toBe('2d0e171fc300024abcc31defb76d701337a1b9c6f6c8dd48bbf35f2123dc47de');
  expect(hash(journal)).toBe('a51b671a5d33cefadad72122c0fd3da029b36d2439107ce3894c67b14ce9b3f4');
  const validate=proofs({...selection,entity:45,publicKey,passiveStart:true}),lines=journal.trim().split('\n').slice(12,-2);
  expect(all('witness')).toHaveLength(26);
  for(const [i,w] of all('witness').entries()){
    const {nonce}=JSON.parse(w.payload),edge=Math.max(0,Math.min(4,Math.floor((i-1)/3)));
    const phase=i<16?'walk':i===16?'aim':i<20?'preMine':i<23?'postMine':'postPlanks';
    const r=validate({nonce,phase,...edgeOf(selection.path,edge),target:selection.target,wood:'oak'},w,w.start,w.end);
    const frame=lines.splice(0,edge?55:57);
    expect(frame.filter(l=>l.endsWith(`The game time is ${r.tick} tick(s)`))).toHaveLength(edge?33:34);
    expect(frame.filter(l=>l.endsWith('1 of a max of 2 players online: FecProbe26'))).toHaveLength(edge?15:16);
    const data=frame.filter(l=>l.includes('has the following entity data: ')).map(l=>l.split('entity data: ')[1]);
    const [s]=r.inventory;
    expect(data.splice(4,1)[0]).toBe(s?`[{count: ${s.count}, Slot: ${s.slot}b, id: "minecraft:${s.item}"}]`:'[]');
    expect(data.map(t=>JSON.parse(t.replace(/(\d)[bdf]/g,'$1')))).toEqual([r.pos,1,r.rotation,r.motion,r.dimension,20]);
  }
  expect(lines).toEqual([]);
});
it('distinguishes confirmed gather, transient planks and ambiguous table attempt with saved drops',()=>{
  const row=one('barrier').row;
  expect(row.status).toBe('may-have-dispatched');
  expect(one('settlement').effects).toMatchObject([{status:'confirmed',effect_id:row.effect_id,evidenceLevel:'synthetic-contract'}]);
  expect(all('dig-packet').map(r=>r.status)).toEqual([0,2]);
  expect(rows).toContainEqual({packet:'collect',collector:45,drop:143,picked:1});
  expect(rows).toContainEqual({packet:'set_slot',slot:36,item:134,count:1});
  expect(all('craft-settled')).toMatchObject([{phase:'postPlanks',status:'confirmed'}]);
  expect(all('craft-click').map(r=>r.packet.slot)).toEqual([36,4,0,9,9,1]);
  expect(all('craft-packet').at(-1).packet).toMatchObject({stateId:6,slot:0,item:{itemId:752,itemCount:1}});
  expect(one('craft-unresolved')).toMatchObject({clicks:2,phase:'postTable',status:'ambiguous'});
  expect(JSON.parse(load('settle-player.json'))).toMatchObject({OnGround:1,Health:20,Inventory:[]});
  expect(JSON.parse(load('settle-drops.json'))).toEqual([3,1].map(count=>({item:'minecraft:oak_planks',count})));
});
