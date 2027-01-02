import { z } from 'zod';
import { requireFact as check } from './inventory.js';

// Decoded Java 26.1 PLAY packets. Do not use Mineflayer's selected hotbar,
// heldItem, digTime helper or predicted inventory for commission authority.
const id = z.number().int().min(0).max(0x7fffffff);
const stack = z.union([z.object({itemCount:z.literal(0)}).strict(), z.object({
  itemId:id, itemCount:z.number().int().min(1).max(64),
  addedComponentCount:z.union([z.literal(0),z.literal(1)]), removedComponentCount:z.literal(0),
  components:z.array(z.object({type:z.literal('damage'),data:id}).strict()).max(1), removeComponents:z.tuple([]),
}).strict()]);
const selected = z.object({slot:z.number().int().min(0).max(8)}).strict();
const life = new Map([['wooden_pickaxe',59],['stone_pickaxe',131]]);
type Entry = Readonly<{id:number; item:string; count:number; damage:number}> | null;
type Baseline = {slots:readonly Entry[]; hand:number; revision:number};

export class CommissionInventory {
  private slots?: Entry[];
  private hand?: number;
  private revision=0;
  private failed=false;
  private baseline?: Baseline;
  private finishing=false;
  private gain=false;
  private wear=false;
  constructor(private readonly name:(id:number)=>string|undefined) {}
  private parse(raw:unknown,index:number): Entry {
    const value=stack.parse(raw);
    if (!('itemId' in value)) return null;
    const item=this.name(value.itemId);
    check(item && item!=='air' && index>=5 && value.addedComponentCount===value.components.length,'commission-item');
    const damage=value.components[0]?.data ?? 0;
    const limit=life.get(item);
    if (limit) check(index>=9 && index<=44 && value.itemCount===1 && damage<limit,'commission-tool');
    else check(!value.components.length,'commission-components');
    return Object.freeze({id:value.itemId,item,count:value.itemCount,damage});
  }
  // PlayerInventory independently verifies window, cursor, slot and state ordering.
  accept(name:string,p:any) {
    if (this.failed) return;
    try {
      if (name==='held_item_slot') {
        const next=36+selected.parse(p).slot;
        if (this.hand!==next) { this.revision++; this.hand=next; check(!this.baseline,'commission-selection'); }
      } else if (name==='window_items') {
        check(!this.baseline && p.items.length===46,'commission-rebase');
        this.slots=Array.from(p.items,(raw,index)=>this.parse(raw,index)); this.revision++;
      } else if (name==='set_slot') {
        check(this.slots && Number.isInteger(p.slot) && p.slot>=0 && p.slot<46,'commission-delta');
        const before=this.slots[p.slot], after=this.parse(p.item,p.slot);
        if (JSON.stringify(before)===JSON.stringify(after)) return;
        if (this.baseline) {
          check(this.finishing && after,'commission-drift');
          if (p.slot===this.hand && before && life.has(before.item) && !this.wear && after.id===before.id && after.damage===before.damage+1) this.wear=true;
          else {
            check(!this.gain && p.slot>=9 && p.slot<=44 && after.item==='dirt' && (!before || before.id===after.id)
              && after.count===(before?.count??0)+1,'commission-gain');
            this.gain=true;
          }
        }
        this.slots[p.slot]=after;this.revision++;
      }
    } catch { this.failed=true; }
  }
  get valid(){return !this.failed}
  get handIndex(){return this.hand===undefined ? undefined : this.hand-36}
  get toolId(){return this.baseline?.slots[this.baseline.hand]?.id ?? null}
  freeze(): boolean {
    if (!this.valid || !this.slots || this.hand===undefined || this.baseline) return false;
    const held=this.slots[this.hand];
    if (held && held.item!=='dirt' && (life.get(held.item)??0)<=held.damage+1) return false;
    if (!this.slots.slice(9,45).some(s=>!s || s.item==='dirt' && s.count<64)) return false;
    // The executor also caps occupied stacks across the whole window. Apply
    // that veto before offering a one-shot preview, never instead of 9–44.
    if (this.slots.filter(Boolean).length >= 36 && !this.slots.some(s=>s?.item==='dirt' && s.count<64)) return false;
    this.baseline={slots:this.slots.slice(),hand:this.hand,revision:this.revision};return true;
  }
  finish(){check(this.valid && this.baseline && this.revision===this.baseline.revision,'commission-tool-drift');this.finishing=true}
  get collected(){
    if (!this.valid || !this.gain || !this.baseline) return false;
    const held=this.baseline.slots[this.baseline.hand];
    return this.wear===Boolean(held && life.has(held.item));
  }
}
