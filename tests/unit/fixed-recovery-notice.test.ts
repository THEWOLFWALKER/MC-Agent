import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
const playerPath = '../../web/src/PlayerCommission.tsx';
const { FixedRecoveryNotice, PlayerCommission } = await import(playerPath);
vi.mock('react-dom/client',()=>({createRoot:()=>({render:()=>{}})}));
afterEach(()=>vi.unstubAllGlobals());

test('persistent fixed-mode notice distinguishes in-page update from loss on browser reload',()=>{
  const render = (zh:boolean) => renderToStaticMarkup(createElement(FixedRecoveryNotice,{zh}));
  expect(render(true)).toContain('更新状态（不重载）');
  expect(render(true)).toMatch(/关闭.*整页刷新.*即使未使用/);
  expect(render(false)).toContain('Update status (no reload)');
  expect(render(false)).toMatch(/closing.*reload.*even if unused/i);
});
test('an empty read-only record is not evidence that nothing was sent',()=>{
  const entry={scope:'fixture',view:{state:'ready'},fixed:true,historyOnly:true,question:''};
  const render=(zh:boolean)=>renderToStaticMarkup(createElement(PlayerCommission,{zh,entry}));
  expect(render(true)).toMatch(/不代表.*未发送.*请勿补发/);
  expect(render(false)).toMatch(/does not mean.*not sent.*do not resend/i);
  expect(render(false)).not.toContain('Preview fixed goal');
});
test('only dedicated inventory places instructions and hidden-code control before the player link', async()=>{
  vi.stubGlobal('document',{documentElement:{},getElementById:()=>({})});
  vi.stubGlobal('navigator',{language:'en'});
  const path='../../web/src/setup/main.tsx';
  const { RunningPlayer }=await import(path);
  const child={url:'http://127.0.0.1:25431',code:'hidden-fixture'};
  const render=(mode:string,inventoryOnly:boolean)=>renderToStaticMarkup(createElement(RunningPlayer,{mode,inventoryOnly,child,show:false,setShow:()=>{}}));
  const bag=render('inventory',true);
  expect(bag).toMatch(/View inventory.*<button.*Show pairing code.*Open player page/);
  expect(bag).not.toContain(child.code);
  expect(render('inventory',false)).toMatch(/Open player page.*Show pairing code/);
  expect(render('fixed',false)).toMatch(/even if unused.*do not resend.*Stop/i);
});
