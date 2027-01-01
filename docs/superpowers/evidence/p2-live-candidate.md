# P2.2 Java 26.1 协议玩家 · 单次候选入口（2027-01-01）

**本入口未进服。** 开发时仅获准独立取包和离线检查；随后项目获准使用专属原版 26.1，主控另用独立探针验证入服、上一步台阶、停稳与离开，并非本入口运行。完整链路 vanilla、插件服仍各 0/2；本入口原版 `not-run / blocked-external / target-missing`（等待限域隧道和匹配地形的目标），插件服 `not-run / blocked-external / not-authorized`，游戏退出码 N/A。未注册生产 adapter，未修改默认依赖。

### 现场事实及下一次实测范围

主控提供的脱敏服端记录 `server-observations.log` 第 22–28 行：10:31:51 实体 264 进入，10:31:52 约 (-8.7,85,-4.5)，10:31:53 和 10:31:54 均约 (-9.7,86,-4.5)，10:31:55 离开。前一连接（实体 75）只有约 0.2 格水平变化，不能算同一条连续路径。日志无采掘或背包证明；陶瓦地形由主控另报，不由位置反推。

下一轮仅使用主控提供的限域入口。先只读观察当次实际出生点、装备、背包、周边已加载地形与可视目标，不重用旧坐标。锁内 26.1 数据显示陶瓦、橙色陶瓦需合适工具，空手破坏不能预期拾取；优先找天然暴露、无上覆落沙、无需工具的单个红沙或泥土。若无目标，记录缺件并停止，不改世界造测试场。按实际方位验证支撑、头顶净空和落脚区，只在安全一格高差处跳跃；避开悬崖、液体、目标脚下和不可见格。锁定授权坐标后还须重查视线和物品映射，用目标对应的状态和掉落 ID 替代目前写死的泥土规则。独立服务端分时核对位移、停稳、方块前后和库存净增；每轮只挖一次，不补发。本段为待做方案，**下述现有走廊模式不可直接用于陶瓦高地**。

## 已核实的依赖和失败记录

- Node v22.23.4；原工程没有 Mineflayer，使用的是 minecraft-protocol 1.57.0 与 minecraft-data 3.87.0。主锁 SHA-256 `ec4640792286860a88d82639d542c45eb9a03bb89e15be5ebeeab7f3f22b1b6d`。不从主工程回退解析。
- 私有空缓存 `npm --offline` 先报 `ENOTCACHED`。经许可仅从公开 npm registry 在专用临时目录获取开源依赖，清空环境、禁脚本/审计/fund，不读用户 npmrc。当前浮动依赖取到 minecraft-data 3.120.0，锁 `ba9da841db2a879e3d429bf6a15355f0853766dd881d2cb0122738495b95b85b`，入口按 `candidate-lock` 拒绝。历史日期解析后锁与旧证据逐字节摘要相同：`48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164`。解析 Mineflayer 4.39.0 MIT、minecraft-protocol 1.68.0 BSD-3-Clause、minecraft-data 3.119.0 MIT。上游 uuid 8/10 有弃用警告。锁和安装版本检查不能代替可信目录及 npm 完整性验证。
- `inspect` 使用真实 Mineflayer `createBot({client})`，显式传入无 socket 的事件端点。首次完整插件注入因缺 `registerChannel` 失败，改为装入同锁真实 protocol pluginChannels 后才核实 26.1 / 775 / 4786、46 槽布局、禁用资源包插件、方法可用、清控制及 quit→end。临时拦截 Node connect / DNS / fetch 的检查次数为 0。未合成出生、物品或移动来冒充玩家。
- 现工作树定向验证：`FEC_P22_MODE=package FEC_P22_TREE=<历史候选绝对目录> npm run test:offline -- --dir "$PWD/tests" --maxWorkers=1 --minWorkers=1 mc-live real-adapter-contract raw-relay.test.ts relay-child.test.ts`：4 文件 28 通过（6 项新增离线门禁与手写包反例、3 项原有未跟踪 spike、19 项原转发回归），`npm run typecheck` 与 4 份 MJS `node --check` 通过。未限制 `--dir` 时还会扫到 3 个旧工作副本，额外的 55 通过与 2 跳过不计入。此前 Node test 和 Vitest 混用导致 Vitest 找不到测试，已统一 Vitest。原有未跟踪 spike 未纳入此次提交，独立检出后只以实际发现的用例为准。

- 独立复验：只复制历史候选的 package.json、package-lock.json 到全新目录，指定专用缓存 `npm ci --offline --ignore-scripts --no-audit --no-fund` 复装 91 包，再次 `inspect` 为 `api-only / connected:false`。

## 复现与授权

在工程根调用 `node tests/spikes/mc-live/run.mjs inspect <可信候选绝对目录>`；仅此模式的 `api-only` 表示离线加载可用。候选目录须与项目分离，使用专属锁和缓存。下面记录此次生成步骤，**不是下载或连接许可**；仅在另行获准取开发依赖时运行。先比较锁，若不匹配不要执行候选代码。

```sh
base=$(mktemp -d /home/orca/fec-live.XXXXXXXX)
mkdir "$base/app" "$base/cache"
(
  set -e
  cd "$base/app"
  pubnpm() { env -i HOME="$base" PATH=/home/orca/.local/node-v22.23.4-linux-x64/bin:/usr/bin:/bin npm --userconfig=/dev/null --globalconfig="$base/empty-npmrc" --registry=https://registry.npmjs.org/ --cache "$base/cache" "$@"; }
  pubnpm init --offline -y
  pubnpm install --before=2026-12-12T00:00:00Z --ignore-scripts --no-audit --no-fund --save-exact mineflayer@4.39.0
  sha256sum package-lock.json
)
```

只有操作者已获对应服务、专用身份和可破坏试验区域明确许可时，才可在隔离终端调用：`node tests/spikes/mc-live/run.mjs live <可信候选绝对目录> <vanilla或plugin> <专用端口> <X> <Y> <Z>`。非交互输入、环境开关不能授权；必须在终端逐次核对请求并输入随机挑战。挑战是本机操作确认，不是服务器授权证明。端口 1024–65535，排除 25565，仅 127.0.0.1，专属离线身份 `FecProbe26`，不做正版登录、AuthMe、自动复活、换服、自动重连或写动作重放。禁止在公开服或未经确认的转发端口使用。服务类型由操作者声明，不根据材料推断。

仅适用于封闭且无人干扰的生存主世界试验走廊。出生脚底高 Y，Z+0.5 居中，X 方向在目标以西 2–6 格；全背包空，沿 +X 空气走廊，地面仅石头/泥土，高两格净空，目标是 (X,Y,Z) 单个泥土块，底部完整。预先排除其他掉落、实体、插件发物和其他玩家。入口只前进、瞄准、挖一次并在贴近处等待自动拾取；Ctrl+C、超时、死亡、开窗、断线、再定位、缺证或修正均不得重试。保留每次标准输出的固定字段，不收集授权信息、聊天或踢出正文。

## 什么才算证据

- 登录包须回送同一专用名和实体 ID、非极限生存、`worldState.name=minecraft:overworld`，不能用维度类型代替世界名。位置来自 Mineflayer 本地物理预测，客户端 `forcedMove` 是服务端位置校正，不是逐步到达回执。停止后要求连续新鲜物理 tick、着地、无按键、低水平速度与低漂移。`attempts` 和 `localDigStarts` 分别表示调用和客户端起挖标志，非服务端收到次数。`released` 与 `ended` 是本地清控制和连接结束，不证明服务器侧停稳或下线。
- Mineflayer 4.39.0 `lib/plugins/digging.js` 定时完成时直接调用 `_updateBlockState(pos,0)`；`dig()` resolve、本地空气与 `diggingCompleted` 均不能当服证。仅收同一 client 的入站 play 包：空的全量 0 号背包起点、单次派发后确切位置空气方块更新、该格新物品实体和一块泥土元数据、本人拾取该实体一个、全背包增一且无反转，另用当前客户端模型做矛盾检查。覆盖窄协议子集，顺序不同、服务器不发显式更新等情况可能保守拒绝，不以模型猜测成功。
- CLI `2` 为缺件或无授权（实测未运行）；`1` 为尝试后证据不完整，勿重放；`0/candidate-observed` 仅表示单次候选包链与本地观察一致，**不是** P2.2 验收。外部还需单独核对服务器侧实际位置、一次挖掘、目标变化、背包净增 1、停稳和断线，分别在 vanilla 与插件服重新授权、新进程重连、重置隔离场景后各两次，保留每次失败。若无独立证据，P2.4 仍关闭。
- P2.3 未执行：需实体接入后在 4 vCPU / 8 GiB、无 GPU、游戏服/远程模型分离环境，缓存齐备 3 次冷启动各 ≤90s，每次真实移动采集 10 分钟每秒同窗采样 Agent 整棵进程树；峰值 RSS ≤1 GiB、平均 CPU ≤单核 100%、帧龄 p95 ≤500ms。不能用本入口空跑或模拟器取代。
