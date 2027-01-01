# P2.2 | Paper + FieldWitness 独立兼容实验

## 固定不同版本，不以协议相同代替实测

2027-01-01（UTC+8），[Paper 官方项目索引](https://fill.papermc.io/v3/projects/paper) 的 `26.1` 是系列名，仅列 `26.1.1`、`26.1.2`。[精确 26.1](https://fill.papermc.io/v3/projects/paper/versions/26.1) 和[精确构建](https://fill.papermc.io/v3/projects/paper/versions/26.1/builds) 均为 404 `version_not_found`，退役 v2 为 410。**精确 Paper 26.1 仍 blocked-external**；以下是另行批准的对照，客户端固定 Java 协议 26.1 / 775 / dataVersion 4786，服务端固定 **26.1.2 / 775 / 4790**，不改握手、不注入跨版本转换、不动态降级。

| 固定输入 | 实测校验 |
|---|---|
| [官方 STABLE #74](https://fill.papermc.io/v3/projects/paper/versions/26.1.2/builds/74) | `paper-26.1.2-74.jar` 52,893,229 字节，SHA-256 `1d70b1dab9cf4a6de615209a536f3a45a2186240253c428213ce2188ab95e5f7`；启动报告 `26.1.2-74-ver/26.1.2@e4e17fc`。 |
| Paperclip 固定源及应用补丁后输出 | 内嵌下载清单指向 [Mojang 26.1.2](https://piston-data.mojang.com/v1/objects/97ccd4c0ed3f81bbb7bfacddd1090b0c56f9bc51/server.jar)；实测 SHA-256 `cd47e7c38328f64768fd17af8fcd8b22496b40b63d4ffee81e71ae059fedcb42`，内包 `version.json` 实证上述服务端版本，Java 25。补丁产物与内置版本清单同为 `bfdb3db598e2d9b066f65e7e1a3be1acc8b11b3fa38360593375e8dd1d060dac`。 |
| 只读插件 [Java 源码](../../../tests/spikes/mc-live/paper/FieldWitness.java) 和 [描述文件](../../../tests/spikes/mc-live/paper/plugin.yml) | SHA-256 分别 `849237e2eccd6bb82d01baae5654b23d7aa92ca66cc2f21df42cfa889a24c962`、`1dcb2c752b376872ac699baecf0c1032d466ad2e25b8875e1137169f45c63d6e`。本次二进制 `d9719ed50c0847267b19bc2810b3c535e7eebe9d8cec82048e15ba805ed52fe3`，只含类和描述文件。 |

插件由独立非 root 账户以 JDK 25.0.5.1 的 `jdk.compiler` 模块 `-proc:none` 编译，classpath 逐项枚举官方 Paper 内嵌 API/库、Mojang 内嵌 Guava 及仅编译时用的 Debian `libjetbrains-annotations-java` 23.0.0-2（本机包索引确认 SHA-256 `626e664cc8218fa5afd19947c379f9a4517cea55a8c07a5d1ae992212762cf5c`，只解压）。早先通配 classpath、缺 NotNull 和 Multimap 的编译均未使用。没有下载第三方插件、全局安装或运行外部构建脚本。`MONITOR` 仅记录指定玩家的进出、换格、挖掘、拾取事件；未定义命令，不修改事件、世界、玩家、物品。事件触发不替代独立服务器采样或客户端后继。

## 隔离及天然站位

独立用户、工作目录、世界、FIFO、只绑定不同 IPv4 回环端口的服务，单独静态服务单元，不自启、不自动重试，Normal、生存，唯一白名单 FecProbe26，仅通过受限回环访问。无远程控制端口；不触碰原服世界或配置。未在裸 Paper 上试跑玩家，以下登录均有 `FieldWitness v1.0.0` 启用。候选仍为隔离 lock 的 Mineflayer 4.39.0，实验插件不是生产客户端插件。

首次自然世界 `lab-paper-2612` 的已存出生点 `[96,65,32]`。只读解码四个区块 `block_states` 中心 ±12 格，625 列最高非空气中雪 601、石头 23、短草 1，零裸红沙/泥土；没有尝试登录或宣称普遍不可达。12:51:21 正常存档停止，保留首世界。仅查询一次原版世界种子，以同种子新建一个独立对照 `lab-paper-2612-control`；无复制存档、反复筛种、预置台、传送或调时。相同种子不等同相同地形或独立随机样本。新世界、插件、白名单均独立复核。

## 首次登录：拒绝无合格相邻站位

提交 `585a6c7d5ecd960c9861a76e8dbe2913e73c7e89`。12:59:56–57，实体 1 入场，插件记录 9174 → 9196，11 个稳定物理 tick；出生 `[4.5,70,-7.5]`。`no-neighbour` 退出 1，未触发动作签名、转向、步行、挖掘或账本，`issued:false, ended:true, aborted:false`。第一场不计成功，不补场。见[客户端原始记录](../../../tests/spikes/mc-live/paper1-agent.ndjson)及[脱敏独立日志](../../../tests/spikes/mc-live/paper1-server.txt)。

后查已存邻域，正东 `[5,70,-8]` 已有 `dead_bush`。锁内 26.1 `minecraft-data` 名称 ID 132、唯一状态 2250、`boundingBox=empty`、碰撞形状 0 即空列表；`prismarine-block` 还原该状态亦为空。仅第二场允许对此**行进反方向、起点外一格同高**的格子复核，不将其当作空气或通路。不放宽脚、头、侧面、支撑、目标邻域或准星；未知状态、形状或其他植被仍拒绝。客户端每次审计重读，独立观察者每批另查该格。生产 pin 仍未设置，实验内存构建仅将 profile 和世界常量换为固定的独立对照值，公钥与原版隔离。

## 第二次登录：真实采集，但未决，严禁重放

提交 `d8f98ccee6f8f09308b4f5f8bff2a6043bb88689`。13:10:47 空服 650s 暂停，13:17:47 / 13:18:13 核实 0 人、同为 22195、无活动游戏连接。同单元正常重启，不改设置或时间，另核已存对照世界、相同插件哈希、版本、白名单和非特权账户。自然日相 141 时预检。客户端构建 SHA-256 `75782e6af5a836965989bf7701298e05ac8b461669d6249e942e848c37d3bf57`，构建记录与动作/包见 [Paper2 采集](../../../tests/spikes/mc-live/paper2-agent.ndjson)；[同场服务端选摘](../../../tests/spikes/mc-live/paper2-server.txt) 保留相关命令响应与事件。

| tick | 独立核验 |
|---|---|
| 24262 | `join` 实体 31，原地 `[4.5,70,-7.5]`，空手空背包；客户端核对后方状态 2250，无碰撞。 |
| 24291、24295、24302 | 转向西、执行 walk，插件记录 cross；3.873093 已入站格 `[3,70,-8]`，**不能**以跨格替代停车。 |
| 24309、24319、24321 | 释放后 stop 见证与执行器最终 stop 见证；站稳至 `[3.42724868…,70,-7.5…]`，目标 `[2,70,-8]` 仍是红沙，落盘 `may-have-dispatched` 后发一次 dig。 |
| 24340、24350 | 插件记录该格 `break RED_SAND` 及 `pickup drop=87 remaining=0`；客户端实体 87 类型 71、物品 62×1、目标状态 0、31 收取 87、槽 36 红沙 0→1。 |
| 24362、24364 | **第 15 批无签名**；附加只读日志显示空气及槽 0 红沙 1，随后退出。 |

独立签名 14/14 有效，公钥索引 5，各 39 行（首尾唯一玩家、23 个时间读数、6 项实体读数与命中条件）；按 `[target, origin, stand, rear]` 有序检查，后方条件仅在对应位置为 `dead_bush` 时命中。第 15 批同 tick 原始库存为 `[{Slot: 0b, id: "minecraft:red_sand", count: 1}]`，与独立读取器的原版固定字段顺序 `count, Slot, id` 不同，读取器报告库存解析拒绝。不能把这份事后对照升级为签名，更没有两次经独立验证的稳定后继。`proposalId=b8d192d5-bd12-470a-8970-2a341b69f039`，`execution_lh6kshqn` 为 `suspended`，`effect_stwpdxrh` 为 `ambiguous`，错误 `dig-dispatch-or-verification-failed`；最后 `issued:true, ended:true, stopped:true, aborted:true`，进程 `uncertain-close` 退出 1。未补签、未重试、未修改账本或透过同义提案绕过去。结束后核对零玩家、无连接，13:21:56 该静态 Paper 单元保存所有维度、停止且不再监听。

持钥方独立报告：首场 `exit 0, done 0`；第二场 `exit 0, done 14`，第 15 问 `ValueError`，诊断阶段 `80 → 70 → 40 → 10`（库存 SNBT 解析），与本地 `unverified`、服务端第 681 行相符。这里的 0 仅指只读观察进程正常清理，不是游戏行为成功；不是断言 Paper 违反 SNBT 规范。

**结论：2 次进服，1 次物理走采有多源佐证，0/2 闭环确认。** 这是带特定被动插件的条件实验，不代表其他插件栈、跨服、Mod 或任意版本可用。独立观测剩余问题是对 SNBT 复合标签顺序的依赖；后续只能先针对真实字段样本做严格、拒绝多余/重复字段的结构解析验证，再经单独授权进行全新任务，不能恢复本次未决效应。离线重核见 [归档测试](../../../tests/spikes/mc-live/windows-archive.test.mjs)，测试仅核查实录，绝非另一次在线成功。
