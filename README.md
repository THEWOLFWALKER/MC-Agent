# MC-Agent

给 AI 一个目标，让它在 Minecraft 里像普通玩家一样自己玩下去。

我们想让模型能自己看清周围和背包、判断往哪走、调用本地技能移动和采集，在断线或换目标后接着做，也把去过的地方记下来。这个目标还没走完——真实客户端上的模型自主采集与断线重连目前是设想中的能力，不是在跑的功能。

现在能体验的有两样：一是完全离线的本机演示，不需要 Minecraft、账号或模型密钥；二是以普通离线玩家身份接入一台授权的原版 26.1 服务器，默认只读；一次受控实测里，操作者经配对命令请求采集一块草方块，独立服侧与停服存档确认土 8→9。

*早期设计文档里用的名字是 FurEverCraft，和 MC-Agent 是同一个项目。*

## 快速上手

需要 Node.js 22。

```bash
npm ci
npm run demo:offline
```

它会在本机跑一段确定性的三维演示，把控制链、账本和恢复逻辑走一遍，最后打印六段场景的结果。这是本机模拟出来的世界，不是真实游戏，用来演示链路，不代表它会在真实存档里自己玩。想从控制台亲手操作，按[离线用户测试手册](docs/user-testing/offline.md)走。

## 已有 26.1 测试环境？先看一眼背包

**限 Linux、普通用户、Node 22 和本机交互终端。** 请先让管理员提供已构建的 MC-Agent、受信任的独立 26.1 安装目录、已授权的普通离线测试身份与指定回环端口。上面的 `npm ci` 只装本项目依赖，**不能**代替独立候选安装。没有这些条件请先用离线演示，不要猜端口或下载陌生安装包。

从程序根目录运行。把示例安装路径和端口换成已核对的值，状态目录要在仓库外、位于本人专用的现有目录下：

```bash
node first-bag.mjs --root /absolute/trusted-261 --state "$HOME/mc-agent-bag" --target-port 35565 --init-state
```

1. 仅首次使用 `--init-state` 新建私有目录；一旦提示已创建，之后都去掉它。入口只查背包，不要提供模型密钥。本机检查不登录。
2. 打开终端给出的本机网址，输入一次性配对码。填角色名和存档标签，核对预览后再确认连接。登录会让角色进入真实世界，**只读不代表游戏会暂停**。
3. 在设置页先点「显示配对码」，再点「打开玩家页面」。手动输入刚显示的玩家码（不是终端里的设置码），点「查看背包」。核对物品名和数量；四个护甲槽和副手槽的物品已计入清单，不要重复相加。“运行中”不是结果。结束请回设置页停止，再在原终端按 Ctrl+C，看到 `Stopped` 才可按原参数重开。

丢失设置页也用原终端 Ctrl+C。停止不明、端口不符或档案异常时，**不要重发、清锁或换库**。详见[首查与恢复](docs/superpowers/evidence/first-bag.md)。如需记点、问答或经另批的单次委托，请另读[多模式向导与权限边界](docs/superpowers/evidence/player-setup.md)。

**只想查已经停止的委托？** 无须重新登录。本人可[离线核对托管委托记录](docs/superpowers/evidence/stopped-commission.md)，不恢复操作权限。使用固定目标时请保留首次配对的玩家页：要更新状态，请点页内按钮，别整页刷新。即使还没用，关页或整页刷新也会失去权限，且关页不会停止玩家。

## 开发者受控接入记录（非首查命令）

连真实游戏时，它目前是一个 26.1 协议玩家候选：以普通离线玩家身份连到一台授权的原版 26.1 服务器，本机受控转发、强制配对，默认只读——不给挖掘预算时只观察、不写入。给一次预算后，操作者经配对命令请求采集一块草方块（不带目标坐标）；受控实测中，独立服侧前后与停服存档确认土 8→9，石镐损耗 +1，工作台与炉子保留。它需要一份私有配置和受信的依赖安装，步骤与限制见 [26.1 受控候选](docs/superpowers/evidence/product-candidate.md)。

这次实测只证明一次受控请求的采集结果，不等于中途移动轨迹已被独立验证，也不是模型自主完成；模型自主采集仍属设想。真机上的走近、采集另有独立实验单独验证，没有接模型规划，也没有注册成生产可用的能力。

## 它怎么算「做到了」

游戏里最容易自欺的地方，是把「发出了」当成「做成了」。

- 观察过期、有缺口或情况不明时保持未知，不当成「空的」或「成功」。
- 每个动作都留账本，只有新鲜观测、有效回执、效果核对都对上才算完成；未知、歧义、部分完成照原样保留，不靠重发去「确认」。比如采集石头，要看圆石是否真的进了背包，而不是只看挖的动作回了回执。
- 地点、目标、执行存进 SQLite，按账号 / 世界 / 维度隔离，重开先对账再继续。

## 文档

- 产品目标与边界：[顶层设计（v0.2）](docs/design/minecraft-agent-top-level-design-v0.2.md)
- 设计演进：[v0.3 顶层设计](docs/design/minecraft-agent-top-level-design-v0.3.md) · [实现交接](docs/design/v0.3-implementation-handoff.md)
- 离线验收：[离线用户测试手册](docs/user-testing/offline.md) · [交付说明（4249c1e 快照）](docs/user-testing/current-delivery-4249c1e.md)
- 真实游戏证据：[26.1 受控候选](docs/superpowers/evidence/product-candidate.md) · [原地采集](docs/superpowers/evidence/p2-agent-gather.md) · [走近并采集](docs/superpowers/evidence/p2-agent-approach.md)
- 独立 Agent Harness：[入口说明](docs/harness/independent-agent-handoff.md) · [知识检索](docs/harness/r1-r2-knowledge-retrieval.md)
- 进度与验证：[PROGRESS.md](PROGRESS.md) · [接口核验记录](docs/research/agent-runtime-context-compat-2026-11-22.md)

## 开发

```bash
npm run typecheck
npm run build
npm run test:offline
```

本地 Node 22 离线全绿不等于线上或真实游戏兼容；测试数量不代表完成度。

## 边界与许可

- **仅就离线演示而言**，它只在本机模拟环境里运行：不连任何真实 Minecraft 服务器、不启动游戏服、不下载游戏资源、不运行系统输入或桌面截图、不调用线上付费模型。连真实服务器的是另一条独立的候选路径，默认只读、默认不写入，规则见上面的说明。
- 密码、API Key、配对码、bearer、CSRF、session cookie 等秘密，在日志、异常、trace 与诊断中会做脱敏处理。
- 本仓库当前未附许可证文件；在作者补上明确许可证前，请勿转授权或公开再分发代码。
