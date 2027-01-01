// Injected 26.1 input packets test serialization, not game effects.
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import {inspect} from '../candidate.mjs';
import {planMenu,transact} from './tool-menu.mjs';
const root=process.argv[2];await inspect(root);const req=createRequire(root+'/package.json');
const registry=req('prismarine-registry')('26.1'),Item=req('prismarine-item')(registry),windows=req('prismarine-windows')(registry);
const serializer=req('minecraft-protocol').createSerializer({state:'play',isServer:false,version:'26.1'});
import {load} from './kiln.mjs';
for(const [id,k,n,rows] of [[36,1,1,[[10,36,3]]],[134,0,1,[[31,134,1]]],[904,0,3,[[30,904,6]]],[898,2,1,[[2,898,1]]],[905,2,3,[[2,905,3]]]]){
  const client=new EventEmitter();const bot=Object.assign(new EventEmitter(),{registry,supportFeature:registry.supportFeature,version:'26.1',_client:client,QUICK_BAR_START:36});
  req('mineflayer/lib/plugins/inventory')(bot,{});
  bot.currentWindow=windows.createWindow(1,'minecraft:furnace','craft');
  const w=bot.currentWindow??bot.inventory;let stateId=1;
  function rx(name,p){client.emit('packet',p,{name});client.emit(name,p);}
  const items=w.slots.map(()=>Item.toNotch(null));for(const [k,id,n] of rows)items[k]=Item.toNotch(new Item(id,n));
  rx('window_items',{windowId:w.id,stateId,items,carriedItem:Item.toNotch(null)});
  client.write=(name,params)=>{
    assert.equal(name,'window_click');assert.equal(params.stateId,stateId);
    assert(serializer.createPacketBuffer({name,params}).length);
  };
  await load({bot,id,k,n,safe(){},log(){}});assert.equal(w.selectedItem,null);
  if(k===2)assert.equal(w.slots[3]?.count,n);else assert.equal(w.slots[k]?.count,n);
  console.log('injected kiln',id,k,n);
}
