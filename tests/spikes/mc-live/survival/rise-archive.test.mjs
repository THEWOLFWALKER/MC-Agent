import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {createPublicKey,createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {proofs,edgeOf} from './proofs.mjs';
import {planRise} from './step.mjs';
import {joinReadiness} from '../face.mjs';
const load=name=>readFileSync(new URL(name,import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex');
const records=load('rise-agent.ndjson').toString(),journal=load('rise-server.txt').toString();
const rows=records.trim().split('\n').map(JSON.parse),player=JSON.parse(load('rise-player.json'));
const pub='MCowBQYDK2VwAyEAg3Z8SqAZMoQ11BGn7PUjkHjO+fjCYgcrOZKoMKKhVzM=';
const publicKey=createPublicKey({key:Buffer.from(pub,'base64'),format:'der',type:'spki'});
it('binds 136 live cells to a dynamic selection and 5 independent server frames, not a landing',()=>{
  expect(hash(records)).toBe('61d6d3a79af5515e57f11d2ce51527afc5235e4b69e66a0514c32bf04de64f08');
  expect(hash(journal)).toBe('ecf33757376ac207fdf891ac8c35e1bc89592f958d9910162d99bbd10df5a001');
  const {observed,selection}=rows.find(r=>r.stage==='search');
  expect(Object.keys(observed)).toHaveLength(136);
  const terrain=JSON.parse(gunzipSync(load('wood-terrain.json.gz')));
  expect(planRise(terrain.player.Pos,(...xyz)=>observed[xyz])).toEqual(selection);
  for(const [cell,value] of Object.entries(observed)){
    const [x,y,z]=cell.split(',').map(Number);expect(terrain.columns[[x,z]][y-terrain.y0]).toBe(value);
  }
  // Preserve the source exporter's float text (20.0 rather than 20).
  const after=gunzipSync(load('wood-terrain.json.gz')).toString().replace(/"player":\{[^}]+\}/,`"player":${load('rise-player.json').toString().trim()}`);
  expect(hash(after)).toBe('ef903ded18895769465f7d296eb71c668838ccabb5a0a95c809b670fb2f000b3');
  const observedFrames=rows.filter(r=>r.stage==='witness'),lines=journal.trim().split('\n').slice(12,-2);
  const validate=proofs({...selection,entity:14,publicKey});expect(observedFrames.length).toBe(5);
  for(const [i,w] of observedFrames.entries()){
    const edge=Number(i>=3),{nonce}=JSON.parse(w.payload);
    const r=validate({nonce,phase:'walk',...edgeOf(selection.path,edge),target:selection.target,wood:'oak'},w,w.start,w.end);
    const frame=lines.splice(0,edge?57:55);
    expect(frame.filter(l=>l.endsWith(`The game time is ${r.tick} tick(s)`))).toHaveLength(33+edge);
    expect(frame.filter(l=>l.endsWith('1 of a max of 2 players online: FecProbe26'))).toHaveLength(15+edge);
    const data=frame.filter(l=>l.includes('has the following entity data: ')).map(l=>l.split('entity data: ')[1]);
    expect(data.map(t=>JSON.parse(t.replace(/(\d)[bdf]/g,'$1')))).toEqual([r.pos,1,r.rotation,r.motion,[],r.dimension,20]);
  }
  expect(lines).toEqual([]);
  expect(rows.find(r=>r.stage==='released'&&r.rise)).toMatchObject({samples:[],clear:true});
  expect(rows.at(-1)).toMatchObject({issued:false,ended:true,aborted:true});
});
it('reproduces the historical error: a grounded join gate cannot authorize an airborne tick',()=>{
  const ready=joinReadiness(),flags=rows.find(r=>r.stage==='ready');
  ready.receive('play','difficulty',{difficulty:'normal'});
  expect(ready.report(flags,'normal').ready).toBe(true);
  expect(player).toMatchObject({Health:20,Inventory:[],OnGround:0,playerGameType:0});
  expect(player.Pos[1]).toBe(96+Math.fround(.42));
  expect(ready.report({...flags,grounded:!!player.OnGround},'normal').ready).toBe(false);
});
