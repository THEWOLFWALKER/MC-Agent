import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createMinecraftRuntime } from '../../src/execution/factory.js';
import { AgentLoop } from '../../src/agent/router.js';
import { OpenAIProvider } from '../../src/providers/openai/index.js';
import * as candidate from '../../src/adapters/minecraft/candidate.js';

// Replace the external package boundary only. No network, bot plugins, credentials,
// or production bypass. The real connectMinecraft listener and operator route run.
const fixture = vi.hoisted(() => ({ root: '', create: () => new Object() }));
vi.mock('node:module', async original => {
  const mod = await original<typeof import('node:module')>();
  return { ...mod, createRequire: (path: string) => {
    if (!fixture.root || path !== `${fixture.root}/node_modules/mineflayer/package.json`) return mod.createRequire(path);
    return Object.assign((name: string) => {
      if (name === 'mineflayer') return { createBot: fixture.create };
      if (name !== 'minecraft-data') throw Error('unexpected-package');
      return () => ({ version:{ version:775, dataVersion:4786 }, entitiesByName:{ item:{ id:71, metadataKeys:{ 8:'item' } } },
        blocksByName:{ air:{ defaultState:0 } }, items:{ 5:{ name:'oak_planks' }, 8:{ name:'stick' }, 9:{ name:'crafting_table' },
          17:{ name:'stone_pickaxe' }, 18:{ name:'wooden_pickaxe' }, 19:{ name:'dirt' },
          20:{ name:'leaf_litter' }, 21:{ name:'cobblestone' }, 22:{ name:'torch' } } });
    }, { resolve: (name: string) => `${fixture.root}/node_modules/${name}/index.js` });
  } };
});
vi.mock('node:crypto', async original => {
  const mod = await original<typeof import('node:crypto')>();
  return { ...mod, createHash: (algo: string) => {
    const hash = mod.createHash(algo);
    const update = hash.update.bind(hash);
    return Object.assign(hash, { update: (data: string | Buffer) => {
      if (Buffer.isBuffer(data) && data.toString() === '{"packages":{},"offlineFixture":true}')
        return { digest: () => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' };
      return update(data);
    } });
  } };
});
const tags = { tags:[{ tagType:'minecraft:item', tags:[{ tagName:'minecraft:planks', entries:[5] }] }] };
const stack = (itemId = 5) => ({ itemId, itemCount:4, addedComponentCount:0, removedComponentCount:0, components:[], removeComponents:[] });
const recipe = { recipe:{ displayId:7, display:{ type:'crafting_shaped', data:{ width:1, height:2,
  ingredients:Array(2).fill({ type:'tag', data:'minecraft:planks' }), craftingStation:{ type:'item', data:9 },
  result:{ type:'item_stack', data:stack(8) } } }, craftingRequirements:Array(2).fill({ name:'minecraft:planks' }) } };
const book = { replace:true, entries:[recipe] };
const baseline = { windowId:0, stateId:1, items:Array.from({ length:46 }, (_,i) => i === 9 ? stack() : { itemCount:0 }), carriedItem:{ itemCount:0 } };
function point(x:number, y:number, z:number) {
  return { x,y,z, floored:() => point(x,y,z), offset:(a:number,b:number,c:number) => point(x+a,y+b,z+c),
    minus:() => ({ norm:() => 1, unit:() => ({ norm:() => 1 }) }) };
}
let runtime: Awaited<ReturnType<typeof createMinecraftRuntime>> | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; fixture.root = ''; });
async function open(configTags = true, preLogin = false) {
  const root = fixture.root = mkdtempSync(join(tmpdir(), 'candidate-craft-'));
  writeFileSync(join(root, 'package-lock.json'), '{"packages":{},"offlineFixture":true}');
  const write = vi.fn();
  const client = Object.assign(new EventEmitter(), { write });
  const packet = (name:string, data:unknown, state = 'play') => client.emit('packet', data, { name, state });
  const bot = Object.assign(new EventEmitter(), { _client:client, version:'26.1', protocolVersion:775, food:20, health:20,
    game:{ gameMode:'survival', dimension:'overworld' }, entity:{ id:7, position:point(0,5,0), velocity:point(0,0,0), yaw:0, pitch:0, eyeHeight:1.62, onGround:true },
    blockAt:({x,y,z}: ReturnType<typeof point>) => x === 0 && y === 4 && z === 0 ? { name:'stone', boundingBox:'block', shapes:[[0,0,0,1,1,1]] } : null,
    world:{ raycast:() => ({ position:point(0,4,0) }) }, quit:() => { bot.emit('end'); },
  });
  Object.defineProperty(bot, 'inventory', { get() { throw Error('predicted-inventory-read'); } });
  fixture.create = () => {
    queueMicrotask(() => {
      packet('success',{ username:'Observer' },'login');
      if (configTags) packet('tags',tags,'configuration');
      if (preLogin) packet('recipe_book_add',book);
      packet('login',{ entityId:7, worldState:{ name:'minecraft:overworld', gamemode:'survival' } });
      packet('map_chunk',{}); packet('window_items',baseline); bot.emit('forcedMove'); bot.emit('spawn');
    });
    return bot;
  };
  let session!: Awaited<ReturnType<typeof candidate.connectMinecraft>>;
  const instance = runtime = await createMinecraftRuntime({ db:join(root,'test.sqlite') }, async () => session = await candidate.connectMinecraft({
    root, username:'Observer', world:'offline', port:12345, maxDigs:0, materials:[] }));
  await instance.start();
  let id = 0;
  const { connectionEpoch, bodyEpoch } = instance.bridge.context;
  const observe = () => instance.control.command({ requestId:`inv-${++id}`, command:'operator.observe',
    payload:{ view:'inventory', connectionEpoch, bodyEpoch } }, () => true);
  return { packet, write, observe, bot, session, router: instance.router };
}
const inventory = (crafting:unknown) => ({ state:'terminal', result:{ ok:true, result:{ count:4, slots:[{ slot:9, item:'oak_planks', count:4 }], crafting } } });
it('reports one-batch gaps only from the same witnessed book and player window, without writes', async () => {
  const { packet, write, observe, router } = await open();
  packet('recipe_book_add',book);
  packet('set_slot',{ windowId:0,stateId:2,slot:9,item:{ ...stack(), itemCount:1 } });
  const receipt = await observe();
  expect(receipt).toMatchObject({ state:'terminal',result:{ ok:true,result:{ count:1,
    slots:[{slot:9,item:'oak_planks',count:1}],crafting:{stateId:2,status:'unknown',sameMaterialGaps:{
      scope:'one-batch-per-alternative',minimumKnown:false,executionVerified:false,
      alternatives:[{ target:'stick',output:4,ingredient:'oak_planks',have:1,required:2,missing:1 }],
    }} } } });
  const requests: { messages: { role: string; content: string }[] }[] = [];
  const provider = new OpenAIProvider({ async post(_url, body) {
    requests.push(body as typeof requests[number]);
    return { choices: [requests.length === 1 ? { message: { tool_calls: [
      { id:'read',type:'function',function:{ name:'get_inventory',arguments:'{}' } },
    ] }, finish_reason:'tool_calls' } : { message:{ content:'ok' }, finish_reason:'stop' }] };
  } },'https://offline.invalid','offline');
  const loop = new AgentLoop(provider,router,2,{ canonical:true });
  try { await loop.run([{ role:'user', content:'How many more oak planks for sticks?' }]); }
  finally { loop.stop(); }
  const reply = requests[1]!.messages.find(m => m.role === 'tool')!;
  expect(JSON.parse(reply.content)).toMatchObject({ ok:true,result:{ crafting:{ sameMaterialGaps:{
    alternatives:[{ ingredient:'oak_planks',target:'stick',missing:1 }], executionVerified:false, minimumKnown:false,
  } } } });
  packet('recipe_book_remove',{ recipeIds:[7] });
  const removed = await observe();
  expect(removed).toMatchObject({ result:{ ok:true, result:{ crafting:{ recipes:[] } } } });
  expect(removed).not.toHaveProperty('result.result.crafting.sameMaterialGaps');
  expect(write).not.toHaveBeenCalled();
});
it('keeps ordinary inventory complete when no book arrives, ignores guessed recipes and partial additions', async () => {
  const { packet, write, observe } = await open();
  const unknown = inventory({ status:'unknown', reason:'recipe-book-unknown', cursor:null, result:null, grid:[null,null,null,null] });
  expect(await observe()).toMatchObject(unknown);
  packet('recipe_book_add',book,'configuration');
  expect(await observe()).toMatchObject(unknown);
  packet('recipe_book_add',{ ...book, replace:false });
  expect(await observe()).toMatchObject(inventory({ status:'unknown', reason:'recipe-book-partial' }));
  expect(write).not.toHaveBeenCalled();
});
it('binds configuration item tags to the first play login and exposes a cropped read, never a write port', async () => {
  const { packet, write, observe, session } = await open();
  packet('recipe_book_add',book);
  const response = await observe();
  expect(response).toMatchObject(inventory({ status:'observed', recipes:['stick'], stateId:1, cursor:null, grid:[null,null,null,null] }));
  expect(JSON.stringify(response)).not.toMatch(/slotCount|components|craftingRequirements|displayId|windowGeneration/);
  expect(session.bodyAdapter).not.toHaveProperty('craftInventory');
  const frame = await session.bodyAdapter.observe();
  expect(frame).not.toHaveProperty('craftInventory');
  expect(candidate.minecraftCrafting({ ...frame })).toBeUndefined();
  expect(candidate.minecraftCrafting(frame)?.status).toBe('observed');
  packet('recipe_book_remove',{ recipeIds:[7] });
  expect(candidate.minecraftCrafting(frame)).toBeUndefined();
  expect(await observe()).toMatchObject(inventory({ status:'observed', recipes:[] }));
  expect(write).not.toHaveBeenCalled();
});
it('late item tags require a fresh full book, not reinterpretation of stale display ids', async () => {
  const { packet, observe } = await open(false);
  packet('recipe_book_add',book); expect(await observe()).toMatchObject(inventory({ status:'unknown' }));
  packet('tags',tags); expect(await observe()).toMatchObject(inventory({ status:'unknown' }));
  packet('recipe_book_add',book); expect(await observe()).toMatchObject(inventory({ status:'observed', recipes:['stick'] }));
  packet('set_slot',{ windowId:0, stateId:3, slot:9, item:stack() });
  expect(await observe()).toMatchObject(inventory({ status:'unknown', reason:'missing-window-delta' }));
});
it.each(['end','error','respawn','start_configuration','set_cursor_item','open_window','open_horse_window','close_window'])('never reuses samples after %s', async name => {
  const { bot, packet, session, observe } = await open();
  packet('recipe_book_add',book);
  const frame = await session.bodyAdapter.observe();
  expect(await observe()).toMatchObject(inventory({ status:'observed', recipes:['stick'] }));
  if (name === 'end' || name === 'error') bot.emit(name); else packet(name,{ windowId:4 });
  expect(candidate.minecraftCrafting(frame)).toBeUndefined();
  expect(await observe()).toMatchObject({ state:'rejected' });
});

it('distinguishes pre-login packets, no book, an incremental-only join, and a late item tag replacement', async () => {
  const { packet, observe } = await open(true, true);
  expect(await observe()).toMatchObject(inventory({ status:'unknown', reason:'recipe-book-unknown' }));
  packet('recipe_book_add',{ ...book, replace:false });
  expect(await observe()).toMatchObject(inventory({ status:'unknown', reason:'recipe-book-partial' }));
  packet('recipe_book_add',book); packet('tags',tags);
  expect(await observe()).toMatchObject(inventory({ status:'unknown', reason:'recipe-book-needs-refresh' }));
});
it('does not disclose raw stack metadata or authorize a skill when components are unverified', async () => {
  const { packet, observe, write } = await open();
  packet('recipe_book_add',book);
  packet('set_slot',{ windowId:0, stateId:2, slot:9, item:{ ...stack(), addedComponentCount:1, components:[{ label:'private-label' }] } });
  const response = await observe();
  expect(response).toMatchObject(inventory({ status:'unknown', reason:'invalid-packet' }));
  expect(JSON.stringify(response)).not.toContain('private-label');
  const discovery = await runtime!.router.invoke({ id:'skills', name:'find_skills', arguments:'{}' });
  expect(discovery.ok).toBe(true); expect(JSON.stringify(discovery)).not.toContain('craft_inventory');
  expect(write).not.toHaveBeenCalled();
});

it('projects a reconstructed 89-item mix without trusting tool components as ingredients', async () => {
  // Synthetic 775 shape from a redacted server-side inventory, NOT a captured inbound packet.
  const { packet, observe, write } = await open();
  const items: unknown[] = Array.from({ length:46 }, () => ({ itemCount:0 }));
  for (const [slot,id,count,damage] of [[36,18,1,3],[39,17,1,79],[40,17,1,0],[9,19,9],[10,20,1],
    [11,21,64],[12,21,3],[13,22,2],[14,5,2],[15,8,5]]) {
    const components = damage ? [{ type:'damage', data:damage }] : [];
    items[slot] = { ...stack(id), itemCount:count, addedComponentCount:components.length, components };
  }
  packet('window_items',{ ...baseline, stateId:2, items });
  expect(await observe()).toMatchObject({ result:{ result:{ count:89, crafting:{ status:'unknown', reason:'recipe-book-unknown', bookStatus:'not-received' } } } });
  packet('recipe_book_add',book);
  const answer = await observe();
  expect(answer).toMatchObject({ result:{ result:{ count:89, crafting:{ status:'observed', bookStatus:'accepted', recipes:['stick'] } } } });
  expect(JSON.stringify(answer)).not.toMatch(/damage|component|data":79/);
  expect(write).not.toHaveBeenCalled();
});
