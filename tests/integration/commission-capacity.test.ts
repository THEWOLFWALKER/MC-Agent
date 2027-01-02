import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { open, stack } from './commission-port-fixture.js';
import { createControlServer } from '../../src/server/index.js';

it('does not offer a preview that will be spent and refused for capacity with 35 ordinary stacks and a full offhand', async () => {
  const f = await open({factory:true, fixed:true});
  const runtime = f.runtime!;
  const items = Array.from({length:46}, (_, slot) => slot < 10 ? {itemCount:0} : slot === 39 ? stack(924,1,79) : stack(28,64));
  f.packet('window_items',{windowId:0,stateId:2,items,carriedItem:{itemCount:0}});
  const webRoot = join(f.root,'offline');
  mkdirSync(webRoot); writeFileSync(join(webRoot,'index.html'),'offline');
  const code = 'a'.repeat(40);
  const app = createControlServer(runtime,{webRoot,pairing:true,pairingCode:code,setupManaged:true,playerCommission:{port:f.port,config:{fixed:true}}});
  try {
    if (runtime.session.state !== 'running') await runtime.start();
    const host='127.0.0.1:3000', origin=`http://${host}`;
    const pair = await app.inject({method:'POST',url:'/api/v1/pair',headers:{host,origin},payload:{code}});
    expect(pair.statusCode).toBe(200);
    const headers = {host,origin,cookie:pair.headers['set-cookie']!.toString().split(';')[0]!, 'x-csrf-token':pair.json().csrfToken as string,'x-fixed-token':pair.json().fixedToken as string};
    const base = {context:runtime.bridge.context,requestId:randomUUID(),fixed:'dirt-one'};
    const send = (op:string,args:object) => app.inject({method:'POST',url:`/api/v1/player-commission/${op}`,headers,payload:{...base,...args}});
    const proposal = await send('propose',{allowPreview:true});
    expect(proposal.statusCode).toBe(200);
    const preview = proposal.json();
    expect(preview.state).toBe('no-target');
    expect(preview.previewId).toBeUndefined();
    expect((await send('approve',{allowAction:true,previewId:randomUUID()})).statusCode).toBeGreaterThanOrEqual(400);
    expect(f.wire).not.toHaveBeenCalled();
    expect(runtime.control.executions()).toHaveLength(0);
    expect(runtime.store.listEffects()).toHaveLength(0);
  } finally { await app.close(); }
});

it.each([
  {slot9:0,offhand:0,allowed:true},
  {slot9:63,offhand:64,allowed:true},
  {slot9:64,offhand:1,allowed:false},
  {slot9:64,offhand:0,allowed:false},
])('checks ordinary slots against the complete window: %o', async ({slot9,offhand,allowed}) => {
  const f = await open();
  const items = Array.from({length:46}, (_, slot) => {
    if (slot===39) return stack(924,1,79);
    const count = slot<9 ? 0 : slot===9 ? slot9 : slot===45 ? offhand : 64;
    return count ? stack(28,count) : {itemCount:0};
  });
  f.packet('window_items',{windowId:0,stateId:2,items,carriedItem:{itemCount:0}});
  expect(Boolean(f.port.preview())).toBe(allowed);
  expect(f.wire).not.toHaveBeenCalled();
});
