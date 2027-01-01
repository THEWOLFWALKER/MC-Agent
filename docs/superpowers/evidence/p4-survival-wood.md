# P4 之前的受限实验：原版服务端 + 自定义森林世界预设

`P4.3-forest-1`，2027-01-01（UTC+8），不补登、不拼接历史场次。不是 P2.4 适配器验收，不覆盖 [Paper 对照](p2-plugin-live.md) 与 [资源结论](p2-resource.md)，不计作 GUI 或大模型自主决策。实际派发由审查过的固定有限状态机承担；仅采集调用现有 `gather_blocks` 技能，仓库未提供 `craft` 技能。此前各场保留原结论。

## 为什么需要特殊预设

专服官方 26.1（协议 775，世界数据 4786），发行 JAR SHA-256 `98ab064389a8b34d48ac3d4c5ed858dd9433d0dfd1a12e1cbbda916448d92994`，内层 `a7fed6f7d88379349e35ae0c6e9881d4484605132f6f620376a3868eea6cce52`。实查 `DedicatedServerProperties$WorldDimensionData`：原生 `single_biome_surface` 固定 plains，专服只在 FLAT 分支解析 `generator-settings`。因此使用[仅声明的生成器](../../../tests/spikes/mc-live/survival/forest.py)，不覆盖原版命名空间。预设 `fec:forest`，数据包仅两文件，未加入函数、物品、配方、实体、结构或其他游戏逻辑。

| 对象 | SHA-256 |
|---|---|
| 官方预设规范化 JSON（排序紧凑格式，末尾 LF） | `89c662de24f074178baf684e0a643ac948b0082a8c5eb8532a17b38397a6736c` |
| pack.mcmeta（101.1） | `c7b5d4492a620560bc4d0f92ed145aaefcd41e3c608651161a43ab5f031767fc` |
| data/fec/worldgen/world_preset/forest.json | `166bc5dbd6d62157e8abda2a7d8d4ff3c1fc44dea7a2d71f67d9dadf8dc384c0` |

递归结构差分仅 `/dimensions/minecraft:overworld/generator/biome_source/biome`：`minecraft:plains` → `minecraft:forest`。保留官方噪声、地形、下界与末地。唯一新建 `lab-survival-261`，`level-seed=` 留空，生存、普通难度，无 OP、空服白名单单角色 `FecProbe26`，仅回环监听、单独系统身份、独立运行目录，无 RCON。没有筛种、改时、移动出生、给物品、传送、增删方块或复用旧服存档。13:52:35 首次成功加载；13:52:54 `datapack list enabled` 仅 `vanilla` 与 `file/fec-forest`。名义出生 `[0,105,0]`，只读解压区块 `(-1,-1),(-1,0),(0,-1),(0,0)` 各 section 的 biome palette 并集全为 `minecraft:forest`，涉及橡木与白桦。空服 `execute if biome 0 105 0 minecraft:forest` 返回未加载，**不算服侧阳性**，不强加载；正式观察每批须用玩家所在加载区的直接 biome 条件。抽查区域不作为路线、实际玩家出生或可达性证据。

14:03:25 无人 650s 自动暂停；14:03:36 复核 0 在线、日相 12999。仅该新服原配置原世界重启自然过夜；`systemctl stop` 实际 143，未取得正常退出日志，不把它写成正常停止。世界目录 inode 不变，14:04:00 重载及三维保存完成；14:04:02 同世界日相和游戏时间均 13035，仍仅上述两包，未重新生成或重置。

## 预先约束与反例

在隔离候选树使用原锁及 Node 22.23.4，无根依赖或生产默认适配器改变。`1f133f044d312d5e877591cbaa1bf346d9913a91` 归档离线合同 13/13；连同旧实录及资源合同共 111/111。以下只验兼容性和拒绝路径，无服务端效果：

```sh
npm run test:offline -- --dir "$PWD/tests" --maxWorkers=1 --minWorkers=1 mc-live soak/adapter-resource-budget.test.ts
node tests/spikes/mc-live/survival/offline-plugin.mjs "$ISOLATED_LOCK_ROOT"
python3 tests/spikes/mc-live/survival/forest.py "$OFFICIAL_26_1_JAR"
```

* [选树与配方](../../../tests/spikes/mc-live/survival/wood.mjs)：只在实际已知同高两格净空及指定支撑上按四向 BFS 选择最短路径，最多 16 边；仅橡木或白桦、底部连续三节原木。转向后复核，再前进最多 6 个物理 tick，清控静止后独立复测。树侧朝玩家面内缩 0.02 瞄准，按服侧姿态复算侧面交点，眼高 1.62 是站姿条件假定。只挖底部一格，不放置工作台。干扰、未知、过期或撤权即停。
* [采集](../../../tests/spikes/mc-live/survival/bundle.mjs)：仅实验内存构建特化物品 ID、签名 schema、世界及持久账本。保持库存基线、阻断重放、真实入站挖空、掉落实体与拾取、个人库存和签名后验门槛。不以本地挖掘完成、自行更新方块或菜单预测为证据。
* [合成](../../../tests/spikes/mc-live/survival/craft.mjs)：真实锁内 `recipesFor` 精确选变体，原木 134/136 → 4 木板 36/38 → 1 工作台 333；均为玩家 2×2。`bot.craft` 会预测槽 0 和材料格，不能作回执。离线注入结果事件仅用于插件及序列化检查：窗口 0，左取快捷槽 36、右放 4、左取 0、左放 9；再左取 9、右放 1–4 各一块、左取 0、左放 9。仅空组件栈，空 HashedSlot 规范化为 absent。按次独占，拒绝越权、重复、丢弃、提前取出、窗口切换、错料、提交后失败，禁止重派。
* [独立见证](../../../tests/spikes/mc-live/survival/proofs.mjs)：单次登录，首帧锁树种与目标，角色及实体固定；每批新 nonce、500ms 门槛、递增 tick；签名前后不可跳段，入包后两次完整独立库存间隔 ≥4 tick；下一次合成前另取新基线。按完整有序列表判定 `[] → 槽0原木×1 → 槽9同种板×4 → 槽9工作台×1`，拒绝额外栈。签名最多 145 批，观察 120s，客户端 115s，任何失败均不重试。

## 正式结果：未找到同高路径，不是没有树

`P4.3-forest-1 | sourceType=repo-measured | status=not-done | exit=1`。唯一一次玩家进入新世界；执行为私域一次性 `node wood-launch.mjs 35578 FOREST-ONE-CONSENT`，在见证进程 ready 后才可登记加入，已消费，禁止重放。14:14:56 空服日相 1998，游戏 tick 25998。14:15:06 实体 9 自然登录 `(-0.5,96,7.5)`，11 个物理 tick 静止，14:15:07 断开。运行时构建 SHA-256 `1acb6680395c76364635714d7f31e5c2e9a08086b205937499d80817b012a095`。`no-safe-tree` 发生在选树步骤；**0 转向、0 行走、0 挖掘、0 合成、0 观察签名**，未执行在线 biome 谓词，不能报告物品或技能成功。`closed.aborted:false` 不是成功码。观察器独立核对 0 请求、退出 0，单次签发接口销毁。14:16:05 复核无人后仅该服执行 `stop`，14:16:06 三维保存、静态服务 `inactive/Result=success`，没有遗留隧道。

* [真实客户端记录](../../../tests/spikes/mc-live/survival/wood-agent.ndjson) SHA-256 `acbe18aefe6eac570228ed7d9b5644c8b60128629eced83ac7e00a07f35a9784`，另有[脱敏退出摘录](../../../tests/spikes/mc-live/survival/wood-exit.txt)。
* [服务端事件](../../../tests/spikes/mc-live/survival/wood-server.txt) SHA-256 `0b6a7e510818fd2e636f831239ba7870a0c552d9c36b5ea77bd4151693b1d067`，地址替换、非白名单行占位。
* [停服存档裁剪](../../../tests/spikes/mc-live/survival/wood-terrain.json.gz) 解压 SHA-256 `743684e9131cbf9c849094133c60e431ef496119c29d2c234d9c80c24eb76f24`。从唯一保存玩家的压缩 NBT 仅取位置、维度、生命、模式、落地、背包及数据版本；保存后仍在登录点、生存、生命 20、已落地、空包。仅读取主世界四个现存区块，按 section palette 及打包索引还原方块名，列 `x,z ∈ [-16,15]`，数组下标 `y-85`，高度 85–114。无账号标识、种子和可直接加载的世界。四区块所有生物群系 palette 仍仅森林。

[离线复核](../../../tests/spikes/mc-live/survival/terrain.test.mjs) 从停服存档重跑原判定，客户端 78/78 个采样键值完全一致，独立评审亦复核。原模型可达 14 格，最大最短距离 8；封闭边界共 18 格：脚位草方块 7、石 2、土 1，或脚下空气 5、水 3。并非视野没有树，而是限定的同高两格净空连通区没有可选树。

`P4.3-forest-1-static | sourceType=inference | status=done-offline`：[独立静态分析](../../../tests/spikes/mc-live/survival/terrain.mjs) 维持 16 边、四向、同一支撑与目标规则，将净空收紧至 3 格，起跳处还需第 4 格。只允许向下一级仍无解；允许上升一级则最短 6 边到橡木 `[-3,97,12]` 旁：`[-1,96,7] → [-2,96,7] → [-3,97,7] → [-3,97,8] → [-3,97,9] → [-3,97,10] → [-3,97,11]`。这条路径只需上升一次，支撑全为草方块，不必涉水或破坏树冠。允许上下一级的静态图有 80 个站位。**未实走或证明跳跃轨迹、落点与拾取安全**。快照仅供离线复核，不提供给实机规划器，不是预置路线。
