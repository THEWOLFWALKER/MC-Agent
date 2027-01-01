export function redSand(s) {
  if (s === '[]') return 0;
  const parts = s.match(/^\[\{([^{}]+)\}\]$/)?.[1].split(', ');
  if (parts?.length !== 3 || !parts.includes('Slot: 0b') || !parts.includes('id: "minecraft:red_sand"')) throw new Error('server-inventory');
  if (parts.includes('count: 1')) return 1;
  if (parts.includes('count: 2')) return 2;
  throw new Error('server-count');
}

// Parse only the dedicated observer's exact command/result pairs. No result
// (including a command echo with 'air' in it) is never proof of an air block.
export function readServer(text, target) {
  const commands = ['Pos', 'Inventory', 'OnGround'].map(k => `data get entity FecProbe26 ${k}`);
  const blocks = ['red_sand', 'sand', 'dirt', 'air', 'coarse_dirt', 'grass_block'];
  commands.push(...blocks.map(b => `execute if block ${target.join(' ')} minecraft:${b} run time query gametime`));
  const rows = text.trim().split(/\r?\n/);
  const take = pattern => {
    const m = rows[0]?.match(pattern);
    if (m) rows.shift();
    return m;
  };
  const data = [];
  const matches = [];
  for (const [i, cmd] of commands.entries()) {
    if (rows.shift() !== cmd) throw new Error('observer-command');
    if (i < 3) {
      const m = take(/^\[(\d\d:\d\d:\d\d)\] \[Server thread\/INFO\]: FecProbe26 has the following entity data: (.*)$/);
      if (!m) throw new Error('observer-player');
      data.push(m);
    } else {
      const m = take(/^\[(\d\d:\d\d:\d\d)\] \[Server thread\/INFO\]: The game time is (\d+) tick\(s\)$/);
      if (m) matches.push({ block: blocks[i-3], tick: Number(m[2]), time: m[1] });
    }
  }
  if (rows.length || matches.length !== 1 || data[2][2] !== '1b') throw new Error('observer-incomplete');
  const pos = data[0][2].match(/^\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]$/)?.slice(1).map(Number);
  const inventory = data[1][2];
  if (!pos?.every(Number.isFinite) || !/^\[.*\]$/.test(inventory)) throw new Error('observer-format');
  return { ...matches[0], pos, inventory, grounded: true, positionTime: data[0][1] };
}
