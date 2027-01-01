// Offline compatibility check ONLY. No game socket; injected result events
// exercise the locked plugin and packet serializer, not world success.
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {strict as assert} from 'node:assert';
import {inspect} from '../candidate.mjs';
import {order} from './wood.mjs';
import {craftOnce} from './craft.mjs';
const root=process.argv[2];
await inspect(root);
const req=createRequire(root+'/package.json');
const registry=req('prismarine-registry')('26.1');
const Item=req('prismarine-item')(registry);
const protocol=req('minecraft-protocol');
const serializer=protocol.createSerializer({state:'play',isServer:false,version:'26.1'});
for(const [wood,log,planks,recovered,held=false] of [['oak',134,36,false],['birch',136,38,false],['oak',134,36,true],['oak',134,36,false,true]]){
  const client=new EventEmitter();
  const bot=Object.assign(new EventEmitter(),{registry,supportFeature:registry.supportFeature,version:'26.1',_client:client,QUICK_BAR_START:36});
  req('mineflayer/lib/plugins/inventory')(bot,{});req('mineflayer/lib/plugins/craft')(bot);
  if(held)client.emit('window_items',{windowId:0,stateId:3,items:Array.from({length:46},(_,i)=>Item.toNotch(i===36?new Item(planks,4):null)),carriedItem:Item.toNotch(null)});
  else client.emit('set_slot',{windowId:0,stateId:3,slot:36,item:Item.toNotch(recovered?new Item(planks,4):new Item(log,1))});
  for(const [phase,out,n] of [['postPlanks',planks,4],['postTable',333,1]]){
    if((recovered||held)&&phase==='postPlanks')continue;
    const steps=[];let tick=0;
    client.write=(name,packet)=>{
      assert.equal(name,'window_click');const p=packet;
      const data=serializer.createPacketBuffer({name,params:p});
      assert(data.length>0);steps.push([p.slot,p.mouseButton]);
      if(p.slot<=4)setImmediate(()=>{
        const preview=[0,wood==='oak'?752:754,wood==='oak'?768:770,0,out][p.slot];
        for(const slot of p.slot?[0]:phase==='postPlanks'?[0,4]:[0,1,2,3,4]){
          const frame={windowId:0,slot,stateId:p.stateId+1+slot,item:Item.toNotch(preview?new Item(preview,n):null)};
          const deliver=()=>{client.emit('packet',frame,{name:'set_slot'});client.emit('set_slot',frame);};
          if(held&&slot)setTimeout(deliver,slot*20);else deliver();
        }
      });
    };
    const logs=[];
    await craftOnce({bot,signal:AbortSignal.timeout(4000),phase,wood,recovered,held,baseState:3,reserve:()=>true,
      observe:async()=>({inventory:[{}],tick:tick+=5,at:Date.now()}),log:e=>logs.push(e),safe(){},fresh(){}});
    assert.deepEqual(steps,order(phase,recovered||held));assert.equal(logs.at(-1).stage,'craft-settled');
    assert.equal(bot.inventory.selectedItem,null);assert.equal(bot.inventory.items().length,1);
    assert.equal(bot.inventory.slots[9].type,out);assert.equal(bot.inventory.slots[9].count,n);
    console.log('offline-only',wood,phase,steps);
  }
}
