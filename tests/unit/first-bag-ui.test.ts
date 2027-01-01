import { expect, test, vi } from 'vitest';
import { parseView, valid, type Selection, type SetupView } from '../../web/src/setup/protocol.js';

const inventory: Selection = { version:'26.1',auth:'offline',port:25401,username:'Fixture',world:'local',mode:'inventory',approach:false };
const ordinary: SetupView = {phase:'idle',port:inventory.port,modelAvailable:false};
const locked = {...ordinary,inventoryOnly:true} as const;
const preview = (selection:Selection) => ({...locked,phase:'preview' as const,preview:{selection,ticket:'a'.repeat(48),expiresAt:123456}});

test('only an unmodified inventory selection may pass the dedicated setup',()=>{
  expect(parseView(locked)).toBe(locked);
  expect(valid(inventory,locked)).toBe(true);
  expect(parseView(preview(inventory),locked,inventory).preview?.selection).toEqual(inventory);
  for(const patch of [{mode:'fixed'},{mode:'questions'},{mode:'commission'},{approach:true},{landmark:true},{landmark:false},{extra:true}]) {
    const selection = {...inventory,...patch} as Selection;
    expect(valid(selection,locked)).toBe(false);
    expect(()=>parseView(preview(selection),locked,selection)).toThrow();
    expect(()=>parseView({...locked,saved:selection},locked)).toThrow();
  }
});
test('the dedicated flag cannot disappear, appear or change shape during a session',()=>{
  for(const phase of ['idle','blocked','starting','stopping'] as const) {
    expect(()=>parseView({...ordinary,phase},locked)).toThrow();
    expect(()=>parseView({...locked,phase},ordinary)).toThrow();
  }
  for(const inventoryOnly of [false,'true',1,null,undefined]) {
    expect(()=>parseView({...ordinary,inventoryOnly} as SetupView)).toThrow();
  }
  expect(()=>parseView({...locked,modelAvailable:true})).toThrow();
  expect(()=>parseView({...preview(inventory),inventoryOnly:undefined} as unknown as SetupView,locked,inventory)).toThrow();
});
test('only a matching saved inventory profile can expose a running player page',()=>{
  vi.stubGlobal('location',{origin:'http://127.0.0.1:25000'});
  try {
    const running = {...locked,phase:'running' as const,saved:inventory,child:{url:'http://127.0.0.1:25123',code:'b'.repeat(40)}};
    expect(parseView(running,preview(inventory))).toBe(running);
    expect(()=>parseView({...running,saved:{...inventory,mode:'fixed'}},locked)).toThrow();
    expect(()=>parseView({...running,saved:{...inventory,world:'different'}},preview(inventory))).toThrow();
  } finally { vi.unstubAllGlobals(); }
});
test('ordinary setup retains its explicit inventory, landmark, fixed and external modes',()=>{
  expect(valid({...inventory,landmark:true},ordinary)).toBe(true);
  expect(valid({...inventory,mode:'fixed',approach:true},ordinary)).toBe(true);
  for(const mode of ['questions','commission'] as const) {
    expect(valid({...inventory,mode},ordinary)).toBe(false);
    expect(valid({...inventory,mode},{...ordinary,modelAvailable:true})).toBe(true);
  }
});
