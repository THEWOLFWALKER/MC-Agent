import {it,expect} from 'vitest';
import {EventEmitter} from 'node:events';
import {craftOnce} from './craft.mjs';
import {heldWindow} from './table.mjs';
import {previewGate} from './recovery.mjs';
const empty={itemCount:0,components:[],removeComponents:[]};
const stack=(itemId,itemCount=1)=>itemCount?{...empty,itemId,itemCount}:empty;
function fixture(){const items=Array(46).fill(empty);items[36]=stack(36,4);return {windowId:0,stateId:1,items,carriedItem:empty};}
it('requires an exact full initial inventory with no item acquisition or hidden grid residue',()=>{
  const good=heldWindow(()=>{});good.receive('window_items',fixture());expect(good.complete()).toBe(true);
  for(const name of ['collect','set_slot','set_player_inventory','set_cursor_item','window_items','open_window']){
    const w=heldWindow(()=>{});w.receive('window_items',fixture());expect(()=>w.receive(name,fixture())).toThrow();expect(w.complete()).toBe(false);
  }
  for(const slot of [0,2,8,9,37,45]){
    const w=heldWindow(()=>{}),f=fixture();f.items[slot]=stack(333);
    expect(()=>w.receive('window_items',f)).toThrow();expect(w.complete()).toBe(false);
  }
  for(const item of [stack(36,3),stack(38,4),{...stack(36,4),components:[{}]}]){
    const w=heldWindow(()=>{}),f=fixture();f.items[36]=item;expect(()=>w.receive('window_items',f)).toThrow();
  }
});
const r={requiresTable:false,result:{id:333,count:1},inShape:[[36,36],[36,36]].map(row=>row.map(id=>({id,count:1}))),delta:[{id:36,count:-4},{id:333,count:1}]};
async function trial(fault){
  const sent=[],events=[],signal=AbortSignal.timeout(2200),inventory={id:0,slots:Array(46).fill(null),selectedItem:null};
  inventory.slots[36]={type:36,count:4};let state=1,tick=100;
  const client=new EventEmitter();
  const bot={_client:client,inventory,registry:{itemsByName:{crafting_table:{id:333}}},recipesFor:()=>[r],
    async clickWindow(slot,mouseButton,mode){
      const amount=slot===36?4:slot===0?1:slot===9?0:4-slot;
      const changed=slot===36||slot===0?empty:slot===9?stack(333):stack(36);
      inventory.slots[slot]=changed.itemCount?{type:changed.itemId,count:changed.itemCount}:null;
      inventory.selectedItem=amount?{type:slot===0?333:36,count:amount}:null;
      client.write('window_click',{windowId:0,mode,mouseButton,slot,stateId:state,changedSlots:[{location:slot,item:changed}],cursorItem:stack(slot===0?333:36,amount)});
    }};
  function receive(slot,item){
    inventory.slots[slot]=item.itemCount?{type:item.itemId,count:item.itemCount}:null;
    client.emit('packet',{windowId:0,stateId:++state,slot,item},{name:'set_slot'});
  }
  client.write=(_,p)=>{
    sent.push(p.slot);
    if(p.slot===0){
      receive(0,empty);for(const k of [1,2,3,4])setTimeout(()=>receive(k,fault==='residue'&&k===4?stack(36):empty),fault==='late'&&k===4?6500:k*12);
    }else if(p.slot<=4){
      const id=[0,752,768,0,333][p.slot];receive(0,fault==='button'&&p.slot===1?stack(333):id?stack(id):empty);
    }else if(p.slot===9)expect(inventory.slots.slice(0,5).every(i=>!i)).toBe(true);
  };
  const action=craftOnce({bot,signal,phase:'postTable',wood:'oak',held:true,baseState:1,reserve:()=>true,observe:async phase=>({inventory:[{}],tick:tick+=5,at:Date.now(),phase}),safe(){},fresh(){},log:r=>events.push(r)});
  if(fault)await expect(action).rejects.toThrow();else await action;
  if(fault==='late')await new Promise(resolve=>setTimeout(resolve,650));
  expect(sent).toEqual(fault==='button'?[36,1]:fault?[36,1,2,3,4,0]:[36,1,2,3,4,0,9]);
  expect(events.at(-1).status).toBe(fault?'ambiguous':'confirmed');
}
it('waits for delayed consumed cells after slot zero rather than storing a prediction',async()=>{
  await trial();await trial('button');await trial('residue');
});
it('never resumes final storage if a required cell arrives after the deadline',async()=>trial('late'),9000);
it('validates a possible reverse preview sequence during consumption, never takes it',()=>{
  const gate=()=>{const g=previewGate('oak');for(const [n,id] of [752,768,0,333].entries())g.receive(n+2,0,id?stack(id):empty);return g;};
  const g=gate();for(const id of [0,768,752,0]){g.receive(6,0,id?stack(id):empty);expect(g.authorized(6)).toBe(false);}
  for(let i=1;i<=4;i++)g.receive(6,i,empty);expect(g.authorized(6)).toBe(true);
  for(const seq of [[0,752],[0,768,333],[0,768,752,768],[0,768,752,0,0]]){
    const b=gate();expect(()=>{for(const id of seq)b.receive(6,0,id?stack(id):empty);}).toThrow();expect(b.authorized(6)).toBe(false);
  }
});
