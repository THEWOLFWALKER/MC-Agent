import { afterEach, expect, it, vi } from 'vitest';
import { main } from '../../src/cli/main.js';
import * as readiness from '../../src/launcher/player-readiness.js';

const before = process.exitCode;
afterEach(() => { process.exitCode = before; vi.restoreAllMocks(); });
const base = ['--root','/opt/pinned','--state','/private/DO-NOT-PRINT','--target-port','25565'];
const fixed = { scope: 'offline-only', launchAuthorized: false } as const;
async function run(args: string[], reason: string) {
  process.exitCode = 0;
  const out = vi.spyOn(console,'log').mockImplementation(() => {});
  const err = vi.spyOn(console,'error').mockImplementation(() => {});
  await main(['node','minecraft-agent','player-check',...args]);
  expect(err).not.toHaveBeenCalled();
  expect(out.mock.calls).toEqual([[JSON.stringify({ ...fixed, reason })]]);
  expect(process.exitCode).toBe(reason === 'local-checks-passed' ? 0 : 2);
}
it('passes only the explicit local fields and does not issue an authorization', async () => {
  const check = vi.spyOn(readiness,'playerReadiness').mockReturnValue({ ...fixed, reason:'local-checks-passed' });
  await run(base, 'local-checks-passed');
  expect(check.mock.calls).toEqual([[{ root:base[1], state:base[3], port:25565 }]]);
});
it('reports a dirty prior stop without reflecting the key path', async () => {
  const check = vi.spyOn(readiness,'playerReadiness').mockReturnValue({ ...fixed, reason:'stop-unconfirmed' });
  await run([...base,'--api-key-file','/private/secret-reference'], 'stop-unconfirmed');
  expect(check.mock.calls).toEqual([[{ root:base[1], state:base[3], port:25565, apiKeyFile:'/private/secret-reference' }]]);
});
it.each([[], [...base,'--root','/extra'], [...base,'--api-key','sensitive'], [...base,'--db','/tmp/file'],
  [...base,'--api-key-file'], [...base,'model-readonly','synthetic'], [...base,'--help'], [...base,'--api-key-file','--profile'],
  ...['','0','09999','1e4','+9000','12345 ','0xdead','1023','65536'].map(port=>[...base.slice(0,-1),port])].map(args=>({args})))('rejects malformed check $# without invoking readiness',async ({args})=>{
  const check = vi.spyOn(readiness,'playerReadiness');
  await run(args,'invalid-options');
  expect(check).not.toHaveBeenCalled();
});
it.each([['--profile'], ['--db'], ['--'], ['--unknown=secret'], ['--profile', 'simulated'], ['--db=/tmp/example'],
  ['--profile=simulated', '--db', 'a']].map(prefix => ({ prefix })))('will not fall through to a demo for misplaced check $#', async ({ prefix }) => {
  const out = vi.spyOn(console, 'log').mockImplementation(() => {});
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  await main(['node','minecraft-agent', ...prefix, 'player-check','--unexpected=sensitive']);
  expect(out.mock.calls).toEqual([[JSON.stringify({ ...fixed, reason:'invalid-options' })]]);
  expect(process.exitCode).toBe(2);
  expect(err).not.toHaveBeenCalled();
});
