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

## 接真实服务器（默认只读）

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
