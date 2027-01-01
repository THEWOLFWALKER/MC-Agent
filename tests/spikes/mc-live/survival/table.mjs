import {requireThat as check} from './wood.mjs';

// The only material input comes from the original menu's complete server
// image. No pickup, follow-up inventory snapshot or continuation is valid.
export function heldWindow(log){
  let state=-1,failed=false;
  const empty=i=>i?.itemCount===0&&i.itemId==null;
  return {
    get state(){return state;},
    receive(name,p){
      check(!failed,'window-revoked');failed=true;
      if(name==='window_items'){
        check(state<0&&p.windowId===0&&Number.isSafeInteger(p.stateId)&&p.stateId>=0&&empty(p.carriedItem)
          &&Array.isArray(p.items)&&p.items.length===46&&p.items.every((s,k)=>k===36?
            s.itemId===36&&s.itemCount===4&&s.components?.length===0&&s.removeComponents?.length===0:empty(s)),'held-baseline');
        state=p.stateId;log({stage:'initial-window',state,slots:p.items.map(i=>i.itemCount?[i.itemId,i.itemCount]:null),cursor:null});
      }
      check(!['collect','set_slot','set_cursor_item','set_player_inventory','open_window','close_window','respawn','transfer','start_configuration'].includes(name),'unexpected-menu');
      failed=false;
    },
    complete:()=>!failed&&state>=0
  };
}
