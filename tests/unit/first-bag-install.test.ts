import { expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Substitute only the absent source-tree build assets. The new profile parent,
// client lookalikes and rejected lock files use the real local filesystem.
const calls = vi.hoisted(() => ({ reads: [] as string[], setup: vi.fn(), ready: vi.fn(() => ({ reason: 'install-unverified' })) }));
vi.mock('../../src/server/player-readonly.js', () => ({ playerWebRoot: (root: string) => root }));
vi.mock('../../src/launcher/player-setup.js', () => ({ runPlayerSetup: calls.setup }));
vi.mock('../../src/launcher/player-readiness.js', () => ({ playerReadiness: calls.ready }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const { fileURLToPath } = await import('node:url');
  const src = fileURLToPath(new URL('../../src/', import.meta.url));
  const asset = (path: string) => path === src + 'launcher/player-worker.js' || path.startsWith(src + 'web/');
  return { ...fs,
    lstatSync: (path: string, options: never) => asset(path) ? { isFile: () => true, mode: 0o600, size: 1 } : fs.lstatSync(path, options),
    realpathSync: Object.assign((path: string) => fs.realpathSync(path), {
      native: (path: string) => asset(path) ? path : fs.realpathSync.native(path),
    }),
    readFileSync(path: string, options: never) {
      if (asset(path)) return '<script src="/assets/test.js"></script>';
      calls.reads.push(path);
      return fs.readFileSync(path, options);
    },
  };
});

const invoke = async (root: string, state: string, init = true) => {
  const { firstBag } = await import('../../src/launcher/first-bag.js');
  calls.reads.length = 0;
  calls.ready.mockClear(); calls.setup.mockClear();
  return firstBag(['--root', root, '--state', state, '--target-port', '35565', ...(init ? ['--init-state'] : [])]);
};

it.each(['client', 'wrong-lock', 'linked-lock', 'writable-root'])('never creates a new profile for %s', async kind => {
  const base = mkdtempSync('/tmp/first-bag-install-'), root = join(base, 'client'), state = join(base, 'bag');
  mkdirSync(root, 0o700);
  const lock = join(root, 'package-lock.json');
  writeFileSync(join(root, 'package.json'), '{"main":"never.js"}');
  if (kind === 'wrong-lock') writeFileSync(lock, '{"packages":{}}', { mode: 0o600 });
  if (kind === 'linked-lock') symlinkSync(join(root, 'package.json'), lock);
  if (kind === 'writable-root') chmodSync(root, 0o777);
  expect(await invoke(root, state)).toBe('install-unverified');
  expect(existsSync(state)).toBe(false);
  expect(calls.reads).toEqual(kind === 'wrong-lock' ? [lock] : []);
  expect(calls.ready).not.toHaveBeenCalled();
  expect(calls.setup).not.toHaveBeenCalled();
});

it('rejects separated-path violations, repository parents and existing state before reading the install', async () => {
  const base = mkdtempSync('/tmp/first-bag-path-'), root = join(base, 'root'), parent = join(base, 'private');
  mkdirSync(root); mkdirSync(parent);
  writeFileSync(join(root, 'package-lock.json'), '{}');
  const state = join(parent, 'new');
  for (const path of [base, root, join(root, 'nested'), parent, join(parent, '.git'), parent + '/../new']) {
    expect(['arguments', 'directory']).toContain(await invoke(root, path));
    expect(calls.reads).toEqual([]);
  }
  mkdirSync(join(parent, '.git'));
  expect(await invoke(root, state)).toBe('directory');
  expect(calls.reads).toEqual([]);
  expect(existsSync(state)).toBe(false);
  expect(calls.ready).not.toHaveBeenCalled();
});

it('keeps reopening on the existing readiness path without an early install read', async () => {
  const base = mkdtempSync('/tmp/first-bag-reopen-'), root = join(base, 'root'), state = join(base, 'bag');
  mkdirSync(root); mkdirSync(state, 0o700);
  writeFileSync(join(root, 'package-lock.json'), '{}');
  expect(await invoke(root, state, false)).toBe('install-unverified');
  expect(calls.reads).toEqual([]);
  expect(calls.ready).toHaveBeenCalledWith({ root, state, port: 35565 });
  expect(calls.setup).not.toHaveBeenCalled();
});

it('rechecks the parent after preflight and still requires readiness after creation', async () => {
  const base = mkdtempSync('/tmp/first-bag-check-'), root = join(base, 'root'), parent = join(base, 'private');
  mkdirSync(root); mkdirSync(parent);
  const state = join(parent, 'bag');
  const files = await import('../../src/launcher/player-files.js');
  const preflight = vi.spyOn(files, 'checkNewBagInstall').mockImplementation(() => {
    expect(existsSync(state)).toBe(false);
  });
  try {
    expect(await invoke(root, state)).toBe('install-unverified');
    expect(preflight).toHaveBeenCalledWith(root);
    expect(existsSync(state)).toBe(true);
    expect(calls.ready).toHaveBeenCalledWith({ root, state, port: 35565 });
    expect(calls.setup).not.toHaveBeenCalled();
    preflight.mockImplementationOnce(() => { mkdirSync(join(parent, '.git')); });
    const next = join(parent, 'next');
    expect(await invoke(root, next)).toBe('directory');
    expect(existsSync(next)).toBe(false);
    expect(calls.ready).not.toHaveBeenCalled();
  } finally { preflight.mockRestore(); }
});
