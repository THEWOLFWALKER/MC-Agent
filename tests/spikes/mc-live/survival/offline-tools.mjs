// Injected 26.1 input packets test serialization, not game effects.
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import {inspect} from '../candidate.mjs';
import {planMenu,transact} from './tool-menu.mjs';
const root=process.argv[2];await inspect(root);const req=createRequire(root+'/package.json');
const registry=req('prismarine-registry')('26.1'),Item=req('prismarine-item')(registry),windows=req('prismarine-windows')(registry);
const serializer=req('minecraft-protocol').createSerializer({state:'play',isServer:false,version:'26.1'});
for(const [kind,rows] of [
  ['charTorch',[[9,898,1],[10,947,4],[36,914,1],[37,28,7],[39,924,1],[40,134,1],[41,35,39]]],
  ['stone',[[10,36,2],[11,947,7],[37,914,1],[40,924,1],[42,35,39],[43,323,4]]],
  ['furnace',[[11,35,12],[37,914,1],[40,924,1]]],['iron',[[11,905,3],[12,947,2]]],['boards',[[9,333,1],[36,134,2]]],['boards',[[9,333,1],[10,36,4],[36,134,1]]],['sticks',[[9,333,1],[10,36,8]]],['equipTable',[[9,333,1],[10,36,6],[11,947,4]]],['wood',[[11,36,6],[12,947,4]]],['stone',[[11,36,3],[12,947,2],[37,914,1],[38,35,3]]]]){
  const client=new EventEmitter();const bot=Object.assign(new EventEmitter(),{registry,supportFeature:registry.supportFeature,version:'26.1',_client:client,QUICK_BAR_START:36});
  req('mineflayer/lib/plugins/inventory')(bot,{});
  if(['furnace','iron','wood','stone'].includes(kind))bot.currentWindow=windows.createWindow(1,'minecraft:crafting','craft');
  const w=bot.currentWindow??bot.inventory;let stateId=1;
  function rx(name,p){client.emit('packet',p,{name});client.emit(name,p);}
  const items=w.slots.map(()=>Item.toNotch(null));for(const [k,id,n] of rows)items[k]=Item.toNotch(new Item(id,n));
  rx('window_items',{windowId:w.id,stateId,items,carriedItem:Item.toNotch(null)});
  const {steps,cells,result}=planMenu(w,kind);let n=0;
  function correction(slot,out){rx('set_slot',{windowId:w.id,slot,stateId:++stateId,item:Item.toNotch(out?new Item(...out):null)});}
  client.write=(name,params)=>{
    assert.equal(name,'window_click');assert.equal(params.stateId,stateId);assert.equal(steps[n++].slot,params.slot);
    assert(serializer.createPacketBuffer({name,params}).length);
    if(params.slot<w.inventoryStart)setImmediate(()=>{
      if(params.slot===0){correction(0,null);cells.forEach((s,i)=>setTimeout(()=>correction(s,null),i*10));}
      else correction(0,params.slot===cells.at(-1)?result:null);
    });
  };
  await transact({bot,kind,signal:AbortSignal.timeout(4000),safe(){},permit(){},log(e){if(e.stage==='menu-end')console.log('injected',kind,e.inventory);}});
  assert.equal(n,steps.length);
}
