// No launcher, model configuration, candidate loader or background server.
// All failures have the same public result, including a missing application build.
const allowed = new Set(['unclaimed','unknown','observed','declined','no-target']);
let state = 'unavailable';
try {
  const args = process.argv.slice(2);
  const [install,root,storage,dir,target,port] = args;
  if (process.platform === 'linux' && process.versions.node.startsWith('22.') && process.getuid() !== 0
    && process.getuid() === process.geteuid() && !process.execArgv.length && !process.env.NODE_OPTIONS
    && args.length === 6 && install === '--root' && storage === '--state' && target === '--target-port'
    && /^[1-9][0-9]{3,4}$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535) {
    const { stoppedPlayerCommission } = await import('./dist/launcher/player-files.js');
    const category = stoppedPlayerCommission(root,dir,Number(port));
    if (allowed.has(category)) state = category;
  }
} catch { /* Never expose arguments, database details or exception text. */ }
process.stdout.write(JSON.stringify({ scope:'local-record-only', launchAuthorized:false, gameResult:'unverified', state })+'\n');
if (state === 'unavailable') process.exitCode = 1;
