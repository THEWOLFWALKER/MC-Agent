// Inbound play packets only, never bot.blockAt(), diggingCompleted or a local inventory.
// Only the empty inventory or a single known stack is eligible. An update
// to a different slot cannot stand in for a one-item increment.
export function capture(target, { block: material = 'dirt', before = 0 } = {}) {
  if (!['dirt', 'red_sand'].includes(material) || !Number.isInteger(before) || before < 0 || before > 63) throw new Error('bad-material');
  const itemId = material === 'dirt' ? 28 : 62;
  const stateId = material === 'dirt' ? 10 : 123;
  let original;
  let baseline = false, player, actor, invalid = false, air = false, drop, dirt = false, collected = false, slot;
  const same = p => p.x === target.x && p.y === target.y && p.z === target.z;
  function update(index, item) {
    if (actor === undefined) {
      if (before > 0 && index >= 9 && index <= 44 && item?.itemCount === before && item.itemId === itemId && (original === undefined || index === original)) original = index;
      else if (item?.itemCount !== 0 || index === original) baseline = false;
      return;
    }
    if (item?.itemCount === 0 && index !== slot && index !== original) return;
    if (index < 9 || index > 44 || !Number.isInteger(index) || !dirt || item?.itemId !== itemId || item.itemCount !== before + 1
      || (slot !== undefined && slot !== index) || (before > 0 && index !== original)) invalid = true;
    else slot = index;
  }
  function block(location, state) {
    if (!same(location)) return;
    if (state === 0) air = true;
    else if (air || state !== stateId) invalid = true;
  }
  function receive(name, p) {
    if (name === 'login') {
      if (player !== undefined || p.isHardcore !== false || !Number.isInteger(p.entityId)
        || p.worldState?.name !== 'minecraft:overworld' || p.worldState.gamemode !== 'survival') invalid = true;
      else player = p.entityId;
    }
    if (['window_items', 'set_slot'].includes(name) && p.windowId !== 0) invalid = true;
    if (name === 'set_cursor_item' && p.contents?.itemCount !== 0) invalid = true;
    if (name === 'window_items' && p.windowId === 0) {
      if (p.items.length !== 46 || p.carriedItem?.itemCount !== 0) { invalid = true; return; }
      if (actor === undefined) { baseline = true; original = undefined; }
      p.items.forEach((item, index) => update(index, item));
      if (actor === undefined && before > 0 && original === undefined) baseline = false;
    } else if (name === 'set_slot' && p.windowId === 0) update(p.slot, p.item);
    else if (name === 'set_player_inventory') {
      if (!Number.isInteger(p.slotId) || p.slotId < 0 || p.slotId > 40) invalid = true;
      else update(p.slotId <= 8 ? p.slotId + 36 : p.slotId <= 35 ? p.slotId : -1, p.contents);
    }
    if (['open_window', 'respawn', 'transfer', 'start_configuration'].includes(name)) invalid = true;
    if (actor === undefined) return;
    if ((name === 'unload_chunk' && p.chunkX === Math.floor(target.x / 16) && p.chunkZ === Math.floor(target.z / 16))
      || (name === 'map_chunk' && p.x === Math.floor(target.x / 16) && p.z === Math.floor(target.z / 16))) invalid = true;
    if (name === 'block_change') block(p.location, p.type);
    if (name === 'multi_block_change') {
      const { x, y, z } = p.chunkCoordinates;
      for (const r of p.records) block({ x: x * 16 + ((r >> 8) & 15), y: y * 16 + (r & 15), z: z * 16 + ((r >> 4) & 15) }, r >> 12);
    }
    if (name === 'spawn_entity' && (p.entityId === actor || p.entityId === drop)) invalid = true;
    if (name === 'spawn_entity' && p.type === 71 && Math.floor(p.x) === target.x && Math.floor(p.y) === target.y && Math.floor(p.z) === target.z) {
      if (drop !== undefined || !Number.isInteger(p.entityId)) invalid = true;
      drop = p.entityId;
    }
    if (name === 'entity_metadata' && drop !== undefined && p.entityId === drop) {
      for (const m of p.metadata) if (m.key === 8) {
        if (m.type !== 'item_stack' || m.value?.itemId !== itemId || m.value?.itemCount !== 1) invalid = true;
        else dirt = true;
      }
    }
    if (name === 'entity_destroy' && !collected && p.entityIds.includes(drop)) invalid = true;
    if (name === 'collect' && (p.collectorEntityId === actor || p.collectedEntityId === drop)) {
      if (!dirt || collected || p.collectorEntityId !== actor || p.collectedEntityId !== drop || p.pickupItemCount !== 1) invalid = true;
      else collected = true;
    }
  }
  return {
    receive,
    get ready() { return player !== undefined && baseline && !invalid; },
    get player() { return player; },
    begin(id) {
      if (!baseline || invalid || actor !== undefined || !Number.isInteger(id) || id !== player) throw new Error('inventory-baseline');
      actor = id;
    },
    summary() {
      const increased = slot !== undefined;
      return { baseline, air, dirt, collected, increased, invalid, complete: baseline && air && dirt && collected && increased && !invalid };
    },
  };
}

// Client prediction only. Never promote wall time or a frozen pose to a fresh tick.
export function settled(samples, elapsed) {
  return samples.length >= 8 && samples.at(-1).ms >= 400 && elapsed >= samples.at(-1).ms && elapsed - samples.at(-1).ms <= 125
    && samples.every(({ grounded, clear, speed, distance, ms }, i) => {
      const gap = ms - (samples[i - 1]?.ms ?? 0);
      return gap > 0 && gap <= 125 && grounded && clear && speed < 0.02 && distance < 0.1;
    });
}
