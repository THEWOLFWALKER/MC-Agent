import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';
import * as candidate from '../../src/adapters/minecraft/candidate.js';
import type { BlockPos } from '../../src/motor/types.js';
import { createCommissionRuntime } from '../../src/execution/factory.js';

// Substitute only the isolated loader, lock, inbound stream and physics. No real game or network.
const fixture = vi.hoisted(() => ({ root:'', create:()=>new Object(), lock:'{"packages":{},"commissionFixture":true}' }));
vi.mock('node:module', async load => {
  const mod = await load<typeof import('node:module')>();
  return { ...mod, createRequire(path: string) {
    if (!fixture.root || path !== join(fixture.root, 'node_modules/mineflayer/package.json')) return mod.createRequire(path);
    return Object.assign((name: string) => {
      if (name === 'mineflayer') return { createBot: fixture.create };
      if (name !== 'minecraft-data') throw Error('unexpected package');
      return () => ({ version:{ version:775,dataVersion:4786 }, entitiesByName:{ item:{ id:71,metadataKeys:{8:'item'} } },
        blocksByName:{air:{defaultState:0},grass_block:{},dirt:{}}, itemsByName:{dirt:{id:28}},
        items:{28:{name:'dirt'},914:{name:'wooden_pickaxe'},924:{name:'stone_pickaxe'}} });
    }, { resolve: (name: string) => join(fixture.root,'node_modules',name,'index.js') });
  } };
});
vi.mock('node:crypto', async load => {
  const mod = await load<typeof import('node:crypto')>();
  return { ...mod, createHash(algo: string) {
    const hash = mod.createHash(algo), update = hash.update.bind(hash);
    return Object.assign(hash, { update: (data: string | Buffer) => Buffer.isBuffer(data) && data.toString() === fixture.lock
      ? { digest: () => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' } : update(data) });
  } };
});
const clean: (()=>Promise<void>)[]=[];
afterEach(async()=>{while(clean.length) await clean.pop()!();fixture.root='';vi.restoreAllMocks()});
export class V {
  constructor(public x:number,public y:number,public z:number){}
  clone(){return new V(this.x,this.y,this.z)}
  floored(){return new V(Math.floor(this.x),Math.floor(this.y),Math.floor(this.z))}
  offset(x:number,y:number,z:number){return new V(this.x+x,this.y+y,this.z+z)}
  minus(p:V){return this.offset(-p.x,-p.y,-p.z)}
  norm(){return Math.hypot(this.x,this.y,this.z)}
  unit(){return this}
}
export const stack=(itemId:number,itemCount=1,damage=0)=>({itemId,itemCount,addedComponentCount:damage?1:0,removedComponentCount:0,
  components:damage?[{type:'damage',data:damage}]:[],removeComponents:[]});
const key=({x,y,z}:BlockPos)=>`${x},${y},${z}`;
export async function open({step=false,selected=3,damage=79,approach=step,wear=1,mode=true,factory=false,heldDirt=false,digMs=1,fixed=false}:{
  fixed?:boolean;
  step?:boolean;selected?:number;damage?:number;approach?:boolean;wear?:number|null;mode?:boolean;factory?:boolean;heldDirt?:boolean;digMs?:number;
}={}){
  const root=fixture.root=mkdtempSync(join(tmpdir(),'commission-port-'));
  clean.push(async()=>{rmSync(root,{recursive:true,force:true})});
  writeFileSync(join(root,'package-lock.json'),fixture.lock);
  const target=new V(step?2:1,5,0), blocks=new Map([[key(target),'grass_block'],['0,4,0','dirt']]);
  const blockAt=(position:V)=>{const name=blocks.get(key(position))??(position.y===4?'stone':'air');
    return {position,name,diggable:name!=='air',digTime:()=>digMs,face:1,boundingBox:name==='air'?'empty':'block',shapes:name==='air'?[]:[[0,0,0,1,1,1]]}};
  const wire=vi.fn((name:string,p:{status:number})=>{
    if(name!=='block_dig'||p.status!==2)return;
    blocks.set(key(target),'air');
    packet('block_change',{location:target,type:0});
    packet('spawn_entity',{entityId:9,type:71,x:target.x+.5,y:5.5,z:.5});
    packet('entity_metadata',{entityId:9,metadata:[{key:8,type:'item_stack',value:{itemId:28,itemCount:1}}]});
    if(wear!==null)packet('set_slot',{windowId:0,stateId:2,slot:39,item:stack(924,1,damage+wear)});
    packet('collect',{collectorEntityId:7,collectedEntityId:9,pickupItemCount:1});
    packet('set_slot',{windowId:0,stateId:3,slot:9,item:stack(28,10)});
  });
  const client=Object.assign(new EventEmitter(),{write:wire});
  const packet=(name:string,p:unknown,state='play')=>client.emit('packet',p,{name,state});
  const bot=Object.assign(new EventEmitter(),{_client:client,version:'26.1',protocolVersion:775,food:20,health:20,entities:{},
    time:{doDaylightCycle:true,clocks:{overworld:{rate:1,totalTicks:2000}}},game:{gameMode:'survival',dimension:'overworld'},
    entity:{id:7,position:new V(.5,5,.5),velocity:new V(0,0,0),yaw:0,pitch:0,eyeHeight:1.62,onGround:true,effects:{}},
    blockAt,world:{raycast:(eye:V,delta:V)=>{const hit=blockAt(eye.offset(delta.x,delta.y,delta.z).floored());return hit.name==='air'?null:hit}},
    canDigBlock:()=>true,digTime:()=>{throw Error('predicted dig time')},lookAt:vi.fn(async()=>{}),clearControlStates:vi.fn(),setControlState:vi.fn(),quit:()=>bot.emit('end')});
  Object.defineProperty(bot,'heldItem',{get(){throw Error('prediction')}});
  const items:unknown[]=Array.from({length:46},()=>({itemCount:0}));
  items[9]=stack(28,9);items[36]=stack(914,1,3);items[39]=stack(924,1,damage);
  if(heldDirt)items[39]=stack(28,2);
  fixture.create=()=>{queueMicrotask(()=>{
    packet('success',{username:'Observer'},'login');packet('login',{entityId:7,worldState:{name:'minecraft:overworld',gamemode:'survival'}});
    if(selected!==-1)packet('held_item_slot',{slot:selected});
    packet('map_chunk',{});packet('window_items',{windowId:0,stateId:1,items,carriedItem:{itemCount:0}});bot.emit('forcedMove');bot.emit('spawn');
  });return bot};
  let port!:candidate.DirtOncePort;
  const settings={root,username:'Observer',world:'offline',port:12345,maxDigs:1,materials:['dirt','grass_block'],allowApproach:approach};
  const assembly=factory ? await createCommissionRuntime(join(root,'test.sqlite'),settings,true,fixed?'fixed':undefined) : undefined;
  const runtime=assembly?.runtime;
  const direct=assembly ? undefined : await candidate.connectMinecraft(settings,mode?{kind:'commission',bind:p=>{port=p}}:undefined);
  if(assembly) {port=assembly.port;clean.push(async()=>{port.revoke();await assembly.runtime.close()})}
  if(direct) clean.push(()=>direct.body.shutdown());
  const body=direct?.body??runtime!.bridge,a=direct?.bodyAdapter??runtime!.bodyAdapter!;
  if(mode)expect(port).toBeDefined();
  const controller=new AbortController();
  const dig=(spot:BlockPos=target,beforeFinish=()=>{})=>a.digBlock!(spot,'grass_block',{beforeDispatch:()=>{},beforeFinish,commandId:'dig1'});
  const move=async(x:number,ownerToken='owner')=>{
    const f=await a.observe(),now=Date.now();
    return a.submit({commandId:`walk${x}`,ownerToken,leaseId:'lease',issuedAt:now,deadline:now+3000,maxAge:3000,context:a.context,
      observationRef:f.revision,worldRevision:f.worldRevision,intent:{kind:'walk',toward:{x,y:5,z:0},direction:{x:x===1?1:-1,y:0,z:0}}},()=>{});
  };
  const run=(fn:()=>Promise<unknown>,plan=port.preview()!)=>port.run(plan,randomUUID(),controller.signal,()=>true,()=>fn());
  return {runtime,root,settings,bot,body,a,port,blocks,target,wire,packet,controller,dig,move,run};
}
