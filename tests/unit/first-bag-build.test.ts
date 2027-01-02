import { expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({ setup: vi.fn(), readiness: vi.fn(), web: vi.fn(() => { throw Error('fixture'); }) }));
vi.mock('../../src/launcher/player-setup.js', () => ({ runPlayerSetup: spies.setup }));
vi.mock('../../src/launcher/player-readiness.js', () => ({ playerReadiness: spies.readiness }));
vi.mock('../../src/server/player-readonly.js', () => ({ playerWebRoot: spies.web }));

it('runs only a standalone build probe, with no player profile or setup on failure or mixed arguments', async () => {
  const { firstBag } = await import('../../src/launcher/first-bag.js');
  const check = '--check-build';
  const player = ['--root', '/unused', '--state', '/unused-state', '--target-port', '35565'];
  for (const args of [[check, check], [check, '--init-state'], [check, ...player], [...player, check], [check, '--api-key-file', 'fake']]) {
    expect(await firstBag(args)).toBe('arguments');
  }
  expect(spies.web).not.toHaveBeenCalled();
  expect(await firstBag([check])).toBe('build');
  expect(spies.web).toHaveBeenCalledOnce();
  expect(spies.readiness).not.toHaveBeenCalled();
  expect(spies.setup).not.toHaveBeenCalled();
});
