import {it,expect} from 'vitest';
import {EventEmitter} from 'node:events';
import {craftOnce} from './craft.mjs';
import {bundle} from './bundle.mjs';
const oak={result:{id:36,count:4},ingredients:[{id:134,count:-1}],delta:[{id:134,count:-1},{id:36,count:4}],requiresTable:false};
const empty={itemCount:0,components:[],removeComponents:[]};
const first={windowId:0,stateId:1,slot:36,mode:0,mouseButton:0,changedSlots:[{location:36,item:empty}],cursorItem:{...empty,itemCount:1,itemId:134}};
for(const kind of ['prediction','cancel','wear','duplicate','revoked'])it(`never settles a ${kind} craft or allows a subsequent click`,async()=>{
  const ctl=new AbortController(),logs=[],writes=[],reserved=new Set();
  const client=Object.assign(new EventEmitter(),{write:(...args)=>writes.push(args)});
  const bot={_client:client,registry:{itemsByName:{oak_planks:{id:36}}},recipesFor:()=>[oak],inventory:{id:0,slots:Array(46).fill(null)},async craft(){
    if(kind==='prediction')return;
    client.write('window_click',kind==='wear'?{...first,cursorItem:{...first.cursorItem,components:[{}]}}:first);
    if(kind==='duplicate')client.write('window_click',first);
  }};
  const request=()=>craftOnce({bot,signal:ctl.signal,phase:'postPlanks',wood:'oak',safe(){},fresh(){if(kind==='revoked')throw Error('old');},
    observe:async()=>({at:Date.now(),tick:5,inventory:[{}]}),reserve:k=>!reserved.has(k)&&!!reserved.add(k),
    log:r=>{logs.push(r);if(r.stage==='craft-click'&&kind==='cancel')ctl.abort();}});
  await expect(request()).rejects.toThrow();expect(logs.at(-1).status).toBe('ambiguous');
  expect(()=>client.write('window_click',first)).toThrow();await expect(request()).rejects.toThrow();
  expect(writes.length).toBe(kind==='duplicate'?1:0);
});
it('binds the in-memory capture to actual oak and birch protocol IDs only',async()=>{
  const {capture,gather}=await bundle();expect(typeof gather).toBe('function');
  const target={x:1,y:64,z:0};expect(()=>capture(target,{block:'dirt'})).toThrow();
  const w=capture(target,{block:'birch_log'});
  w.receive('login',{entityId:50,isHardcore:false,worldState:{name:'minecraft:overworld',gamemode:'survival'}});
  w.receive('window_items',{windowId:0,items:Array(46).fill(empty),carriedItem:empty});w.begin(50);
  w.receive('block_change',{location:target,type:0});w.receive('spawn_entity',{...target,type:71,entityId:53});
  w.receive('entity_metadata',{entityId:53,metadata:[{key:8,type:'item_stack',value:{itemId:134,itemCount:1}}]});
  expect(w.summary()).toMatchObject({invalid:true,complete:false});
});
