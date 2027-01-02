// Deliberately depends only on Node until the prebuilt application is loaded.
// Do not print argv, installation paths, internal exceptions or environment values.
const instructions = {
  arguments: '仅自检 / Check only: node first-bag.mjs --check-build\n用法 / Usage: node first-bag.mjs --root /trusted/install --state /private/bag --target-port PORT [--init-state]',
  platform: '请用普通用户在 Linux 交互终端运行 Node 22，勿注入启动选项。 / Use Linux, Node 22, a non-root terminal and no extra Node options.',
  build: '请管理员检查程序依赖、SQLite 和两端构建。 / Ask the installer to check dependencies, SQLite, npm run build and npm run test:web.',
  directory: '未确认新目录。仅首次创建使用 --init-state，不覆盖已有目录。 / Cannot confirm creation. Never overwrite an existing profile.',
  'install-unverified': '请核对管理员提供的独立 26.1 安装，勿用仓库根目录。 / Check the trusted 26.1 installation, not the source tree.',
  'private-state-required': '需仓库外本人专用的 0700 目录。仅全新档可加 --init-state。 / Use your own private directory outside Git. Initialize new profiles only.',
  'stop-unconfirmed': '上次停止未确认。请保留现场，请管理员核查，勿清锁或换库。 / Stop unconfirmed. Preserve state and ask for help. Do not remove locks or switch stores.',
  'state-rejected': '请核对原安装、目录、端口和背包模式。保留原档，勿强制重开。 / Check the original installation, state, port and mode. Preserve state.',
  'model-reference-required': '此档需模型，不适用。请保留原档。 / Not an inventory profile. Do not change its settings.',
  unconfirmed: '启动或停止未确认。请保留现场并核查进程，不要重复登录。 / Startup or shutdown unconfirmed. Preserve state and check the process before doing anything else.',
};
let result = 'platform';
if (process.platform === 'linux' && process.versions.node.startsWith('22.') && process.getuid() !== 0
  && process.getuid() === process.geteuid() && process.stdin.isTTY && process.stdout.isTTY
  && !process.execArgv.length && !process.env.NODE_OPTIONS) {
  result = 'build';
  try {
    const { firstBag } = await import('./dist/launcher/first-bag.js');
    result = 'unconfirmed';
    result = await firstBag(process.argv.slice(2));
  } catch { /* Only fixed public diagnostics below. */ }
}
if (result === 'build-checked') {
  process.stdout.write('程序自检通过：已检查网页入口资源、工作程序文件和内存 SQLite。未验证游戏安装或存档，未启动服务。 / Build check passed. Game installation and state not checked. No service started.\n');
} else if (result !== 'stopped') {
  process.stderr.write(`${instructions[result] ?? instructions.unconfirmed}\n`);
  process.exitCode = 1;
}
