# 原版 26.1：自动走近一格、采集与账本重开

**done-limited**。2027-01-01 12:19:44–12:19:49（UTC+8），提交 `5a1eb45527e715552fcd14cf474d4b8096d4cee7` 在专属原版 Java 26.1 生存服完成一次独立实测：一次登录、一次向东走近、一次挖掘，红沙 3 → 4。不是模型选路、生产接入或通用导航。上一轮[原地实测](p2-agent-gather.md)的原始记录和校验值未改动；对应接线以该轮提交为准。

## 从哪里走到哪里

[选材与几何门](../../../tests/spikes/mc-live/face.mjs)只读本次出生后的实际地形与热栏，不从启动器接收坐标。候选须同高，两个落脚格的脚、头均为空气且有支撑；目标与起点水平曼哈顿距离 2，与终点距离 1。相邻未知、危险、悬空、遮挡、已有堆栈不匹配均拒绝。仅允许红沙或泥土；本次已有红沙限制了材料选择，**没有证明能在多种材料之间自由规划**。

- 请求参数仅 `gather_blocks`、`red_sand`、数量 1 与本次唯一 proposalId。[隔离组合](../../../tests/spikes/mc-live/gather-runtime.ts)进入 ToolRouter、ExecutionAdmission、Executor、InputArbiter、SkillLifecycle、gatherBody，使用现有 ActionPlanner、MotionController 和 Motor3D。未注册生产适配器，未添加项目依赖。普通构建无公钥，只有本次内存构建使用新观察器的公开验签钥；旧密钥未复用。
- 出生脚格 `[3,71,-5]`，支撑橙色陶瓦；朝东步行到 `[4,71,-5]`，支撑红沙；在该格转向侧面目标 `[4,71,-4]`。**一格是跨越一条格边**；服务器 X 从 3.615702 到 4.472872，实际位移约 0.857，终点离中心约 0.027。没有对角移动、跳跃或挖脚下。
- [真实输入](../../../tests/spikes/mc-live/agent-field.mjs)只允许对齐这条边，控制器签名观察与撤权复查通过后按前进。4 个本地物理 tick 后松键，服务端 tick 72624 在起点，72632、72634 证实滑行减速后已换格，72636 至 72644 位置稳定。控制器最后一次 stop 后取独立样本 72642；72644 是挖前新基线。签名只证采样时点，不是逐键记录；本地输入轨迹不单独证明位移。
- ActionGateway 已持久化唯一 `may-have-dispatched` 记录才允许挖掘瞄准。入站掉落实体 111，物品 62 ×1，目标变空气，本人实体 100 拾取，槽 36 变 4。释放控制后再以 11 个物理 tick 查稳定；72684、72690 两次独立观察均为空气、背包首槽红沙 4。命令 `dig_qeiojlar` 为本地绑定，不是服务器返回的命令号。技能完成、退出、转发关闭；未重连或补发。

## 可独立复查的材料

| 原始材料 | SHA-256 |
|---|---|
| [客户端事件、签名和结算](../../../tests/spikes/mc-live/approach-20270101.ndjson) | `38679d4a48045a1a5560dbea26b9d0988aa01c9add96f145e58ec15731213985` |
| [原版服日志脱敏选段](../../../tests/spikes/mc-live/approach-20270101.server.txt) | `952153291a463625b97a7da4bbabaf26185be570e7e73237b0e170dd5232c799` |
| [两份 SQLite 原始业务表查询](../../../tests/spikes/mc-live/approach-20270101.ledger.ndjson) | `f0bcc27cfa8112875fd896681ac0b525305ece7cb93067b60d3dc6fd237640b3` |
| [独立进程重开结果](../../../tests/spikes/mc-live/approach-20270101.reopen.ndjson) | `515fe957f402f8c26035ae15c1a16095b93c065a1f5e60b0029d86cfb77734fe` |

只读观察器独立运行，单连接、一次性内存持钥，结束后退出。16 个独立 nonce、16 份 Ed25519 签名。日志 32–1103 行：每批从单人 `list`、`gametime` 起，依次位置、落地、旋转、运动、库存、维度；再逐项 `execute if block … run list`，每项后无条件查 `gametime`，最后另一次 `list`。每批 51 项：目标红沙/泥土/空气，两处分别 22 种支撑、脚和头为空气。命中会多出一行 `list`。前 14 批命中序号 1、11、26、27、29、50、51，后两批首项变 3。合计 144 条单人、832 条时间、96 条实体数据。初版筛选误删单人行，已按同一历史时间窗重新导出，去掉这 144 行与初版逐字节一致，未重跑游戏。观察器评审方以原解码规则复核 16/16；[仓内独立复算](../../../tests/spikes/mc-live/approach-archive.test.mjs)校验各批签名、标记、对应实体、路径、掉落、库存、账本及重开结果。日志本身不回显每条查询坐标，坐标和条件顺序依赖受限观察器的绑定，nonce 和签名时间不是游戏字段。

空服 650 秒在夜间暂停，12:10:05、12:12:47 两次均为游戏 tick 64505、日照 16505、零玩家；核实无连接后仅重启原单元。**旧进程状态 143，systemd 标记 exit-code**；全维度存档日志属新进程启动后，不作旧进程成功退出证明。相同世界的时间继续至 64923 → 72291，自然白天 291，原角色位置和前次库存延续。无调时、传送、改配置或远端部署。加入时正常难度、自然时钟推进。

## 断点副本和终态副本

进程结束后，另一 Node 进程不加载游戏客户端，分别复制并校验两个 SQLite 文件，重开副本。第一份为真实派发屏障已提交、瞄准前的 `db.serialize()` 截面；第二份为正常退出并关闭后的数据库。仓内仅保存各自哈希及 `executions`、`effects`、`effect_transitions` 原行；不含数据库二进制。两份均为 `execution_5ca030m4`、`effect_98m03hu7`、同一 proposal；初始记录均含 `prepared → may-have-dispatched`，仅终态另有 `confirmed`。

`SessionRuntime.start()` 用新连接和身体 epoch 处理原稳定作用域，不提供可用的重观察或真实输入。屏障副本变 `suspended / ambiguous`，终态副本仍 `succeeded / confirmed`。两次 `Executor.start()` 都对原 proposal 返回原执行号，改内容和换域分别报内容冲突、作用域冲突；各保留一执行、一效果、零派发。**这是落盘数据重开和去重，不是实机断电、崩溃重连或故障后继续采集。** 没有重放未决挖掘。数据库 `synthetic-contract` 默认标签、控制器 `simulated-control-loop` 旧标签未提升；实机事实依据独立签名、原版日志与入站包，不依据标签。

## 验证范围

Node 22.23.4，隔离 Mineflayer 4.39.0、协议 775、dataVersion 4786；候选锁 `48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164`。内存核心（非外部依赖与现场接线）SHA-256 `070ae082b694eab5a56372557af5ab04f2e4481975ce1afba44e04d265f5bb6b`，工作树与干净归档一致。该提交 `git archive` 隔离副本执行 typecheck、build、`npm run test:offline -- --maxWorkers=2 --minWorkers=1`：161 文件，1543 通过、14 跳过。之后仅增加现场归档与核验，`npm run test:offline -- --dir "$PWD/tests" --maxWorkers=1 --minWorkers=1 mc-live`：8 文件 88 通过。缺条件标记、篡改签名、未松键、错拾取者或背包、重复效果、缺转移、未决升格、重派均被拒。离线反例不算实机成功。长路径、障碍重规划、模型决策、生产默认接入、实机故障恢复仍未验证。
