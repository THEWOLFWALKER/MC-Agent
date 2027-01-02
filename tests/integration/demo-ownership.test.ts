import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runDemo } from '../../src/cli/main.js';
import { SQLiteStore } from '../../src/persistence/store.js';

it.each([false,true])('keeps all existing prefix databases and orphan sidecars byte-identical (output failure: %s)', async fail => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-owned-test-'));
  const prefix = join(dir, 'sentinel');
  for (const suffix of ['', '.0', '.2', '.3', '.4', '.5']) {
    const store = new SQLiteStore(prefix + suffix);
    try { store.saveGoal({ goalId: 'keep', revision: 1, status: 'paused', text: 'not a demo' }); }
    finally { store.close(); }
  }
  for (const suffix of ['-wal', '-shm', '-journal']) writeFileSync(prefix + '.1' + suffix, 'keep', {flag:'wx'});
  const files = readdirSync(dir).sort();
  const bytes = files.map(file => readFileSync(join(dir, file)));
  const log = vi.spyOn(console,'log').mockImplementation(()=>{ if (fail) throw Error('output-error'); });
  try {
    if (fail) await expect(runDemo(prefix)).rejects.toThrow('output-error');
    else expect((await runDemo(prefix)).summary.count).toBe(6);
  } finally { log.mockRestore(); }
  expect(readdirSync(dir).sort()).toEqual(files);
  expect(files.filter((file,i)=>!readFileSync(join(dir,file)).equals(bytes[i]!))).toEqual([]);
});
