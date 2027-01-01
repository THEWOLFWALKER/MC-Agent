# Agent 采集实验：受签名约束的相邻目标，Java 26.1

## 结论：一次真实原地采集，前两次未派发

2027-01-01 11:49:37–11:49:40，`edacdc98e422eaf9ca24a5f3f73b29668d04c25a`，原版生存、Normal、自然白天、实体 194。实验接入自行从当前站位选择同高相邻的红沙 `[3,71,-4]`。`start_skill` 请求只有 `gather_blocks, red_sand, count=1`，**不传坐标**。目标坐标在此是结果，不是启动参数。三个构建各自独立保留加入预约，只有本次进入动作预约，未重放任何已派发动作。

| 证据 | 核验结果 |
| --- | --- |
| [客户端、签名、账本原始记录](../../../tests/spikes/mc-live/agent-20270101.ndjson) | SHA-256 `f3fecb732827908705beb1254d9044b916db328cc1bb7d56f04a98bd7cd73c46`。入场各门为真，难度包字段为 `string:normal`；动作前后各 11、10 个稳定物理 tick。 |
| [独立服务端日志，脱敏节选](../../../tests/spikes/mc-live/agent-20270101.server.txt) | SHA-256 `47b6b47ce773968ff46a1cc49327723ecd24e75cdd53b880d8a96120839aa202`。5 组签名各与服务器位置、落地、朝向、运动、背包、维度及 tick 对齐。51457、51459、51460 均为背包首格红沙 ×2；51499、51505 均为 ×3，原地不变。方块名取自独立观察器签名，非仅从服务器日志中的时间行推导。 |
| 入站协议 | 新实体 210 落点位于目标格、物品 62 ×1、目标状态 0、实体 194 拾取 210 ×1、槽 36 的物品 62 变为 3。历史 `wire.summary().dirt` 键在这里指匹配材料的掉落实体，不是声称掉落泥土。 |
| 调用、结算与关停 | `execution_sbz8wrzv`、`effect_djac0l68`、`dig_mu24ncae`。先有同目标 `may-have-dispatched`，再有瞄准和唯一挖掘意图，后继确认后工具 ok、生命周期 succeeded、执行 succeeded/confirmed、效果 confirmed。无撤权或断连，正常退出，专用转发关闭。 |

**证据等级边界：** 原样账本仍有 `evidenceLevel: synthetic-contract`（[存储层默认值](../../../src/persistence/store.ts#L505)）；未篡改，也未将它升格为已校准的真实适配器。现场结论依赖签名、协议和独立日志交叉核验，不靠此标签、工具返回值或离线用例。签名是独立实验观察器对服务端只读查询的证明，不是 Minecraft 自身签名；不证明未观察的外部因果关系。模型、远距离导航、持久化恢复、插件服与默认生产注册仍不在范围内。

[离线重核](../../../tests/spikes/mc-live/agent-archive.test.mjs) 使用归档数据及公开验签钥，不连接服务器。`npm run test:offline -- --dir "$PWD/tests" mc-live/agent-archive.test.mjs` 核验五份签名并逐批交叉比对；篡改签名明文、缺后继、错背包日志、替换拾取人均拒绝。

## 2027-01-01 首次实测：已入服，未就绪，未采集

`f66f13904f61d5a4d029df4ffda9823d6e03a998`，Node 22.23.4，单次加入授权。主控仅为自然进入白天延长空服暂停阈值，未用调时命令。独立[服务器日志](../../../tests/spikes/mc-live/agent-20270101-join.server.txt)（SHA-256 `f74aaf3b16a120b1f5a429c745fcfddf523cfd0f366f9662e79b26b49a8da6b6`）显示 11:24:43 日照 427、Normal、advance_time=true、0 玩家；11:25:33 专用身份实体 99 登录，11:25:41 断开并退服。不是连接失败。

[客户端现场输出](../../../tests/spikes/mc-live/agent-20270101-join.ndjson)（SHA-256 `6a4c36fcfd8d7ebba354c1eac98eafa4c190c8a04f9c98d66fb9e84885fe9c68`）两条，首条为实验核心摘要，末条 `issued:false, ended:true, stopped:false, aborted:false`。标准错误为 `Error: join-timeout`，定位到该版本 `agent-field.mjs:75`，退出码 1。进入等待后 8 s 未同时满足全部就绪条件；没有逐项输出，无法凭此场记录确定每一门的实值。只消耗进服预约，无挖掘预约，**未到选面、签名采样、技能、账本或挖掘，实机成功次数为 0**。无重连或补试，主控已关闭隧道并核实端口释放。

事后离线检查发现独立兼容性问题：历史锁内 `minecraft-data` 的 Java 26.1 `packet_difficulty.difficulty` 将数值 2 映射为字符串 `normal`；`mineflayer/lib/plugins/game.js:134–135` 再将此字段用作数组下标，`difficultyNames['normal']` 为 `undefined`。此冲突可使旧版等待条件一直不满足，但未留存此场原始难度包，不能反推现场所有失败项。

## 第二次实测：就绪前遇到无载荷包，未采集

`dda487adbfbe85bcfa8275a8a1eeb6f4f7de79bd` 改为使用实际 `play/difficulty` 枚举，缺失或冲突则拒绝。该提交独立归档、实际复制依赖、Node 22.23.4、类型检查及构建通过，全量离线 158 文件、1519 项通过、14 跳过；未覆盖入站回调读取别的无载荷包。

空服在夜间暂停，核实零玩家、零活动连接后获准重启原单元一次，未调时、传送或改配置。[独立服务日志](../../../tests/spikes/mc-live/agent-20270101-packet.server.txt) 呈现同世界、存档记录及自然日照 14574 → 14844 → 16795 → 290，11:47:13 实体 97 入服并在同秒断开。[客户端现场输出](../../../tests/spikes/mc-live/agent-20270101-packet.ndjson) 只有构建摘要，标准错误 `TypeError: Cannot read properties of undefined (reading 'difficulty')`，该版本 `agent-field.mjs:38:41`；未记录包名，不推断具体包种类。仅有加入预约，无挖掘预约，未进入技能或账本，无 `closed` 行，以服务端退出记录及转发释放核实终止。后续改为先判阶段及包名，再读取可选载荷；若真正难度包为空则永久拒绝。

## 范围

本切片只验证受控 `start_skill(gather_blocks, count=1)`，而不是模型规划。材料和唯一相邻同高目标由 [选面逻辑](../../../tests/spikes/mc-live/face.mjs) 从当前客户端方块、承重、可见邻域和已持有堆栈选择，不接受固定坐标、服务端作弊、预置测试台或传送。限空背包或热栏首格唯一同种堆栈，材料白名单为红沙/泥土；无合格面就退出，不搜索远处、不挖脚下或头顶。**本切片没有行走能力**，不将之前[人工选择路线的两次实测](p2-vanilla-live.md) 计作新调用链结果。

## 明确的实验接线

- [现场边界](../../../tests/spikes/mc-live/agent-field.mjs) 限临时回环、专用离线身份、原版 26.1 生存、正常难度、自然推进的白天、健康、单人视野、稳定落地、净空、无窗口。私有启动器分别用排他文件保留唯一进服与唯一动作，撤权/超时释放并退出，未知不重放。只在账本屏障后允许瞄准，挖前再查签名基线、准星、距离与撤权。
- [实验内存构建](../../../tests/spikes/mc-live/lab-bundle.mjs) 只在独立进程的打包输入中将空 pin 替为本轮独立服务观察器的 Ed25519 SPKI 公钥。生产源码的 pin 为 `undefined`，选项、环境、任意注册均不能开门。未更改生产 factory、默认注册或依赖清单，未在主 dist 注入证书。
- [信任域](../../../src/motor/experimental-gather.ts) 只由服务端签名明文派生脚下、脚、头、目标四格及同一批次的姿态/速度/背包。请求使用一次性随机挑战，签名须绑定固定实验世界、身份、实体、坐标和递增 tick。异步域、body 引用、连接和 body 代次、观察器、原地支撑与位置均受约束，旧帧、复制帧、过期或撤销帧不可用。首问即有 500 ms 硬限；样本时间从挑战**发出前**记，另验观察端最早时间，不以后收到签名刷新。
- [单动作组合](../../../tests/spikes/mc-live/gather-runtime.ts) 使用真正的 ToolRouter、ExecutionAdmission、Executor、InputArbiter、SkillLifecycle、gatherBlocks3D、gatherBody、ActionGateway 与 SQLiteStore。仅在当前实验签名站位有效时可接纳不会走路的采集；导航仍不可用。检查精确 3D intent、上下文、命令与 `may-have-dispatched` 行之后才允许输入。实验完成等待上限 8 s，**不延长**默认路径 1 s、样本 500 ms 或运行中租约。基线数量只在派发时仍可信的边界冻结。
- 不以本地空气、`dig` 返回、背包总数增长或工具 ok 自证。要求完整入站基线、准确目标变空气、该格新掉落实体/类型/数量、本人 collect 同一 ID×1、同一物品净增 1、停控后独立物理 tick，另需两份位置/支撑不变的服务端签名空气与增量，间隔至少 200 ms、4 个游戏 tick。首份后继不可用作确认帧。账本 `lastCommandId` 为单写实验按上述前后证据作的本地归因，不是服务器回显命令 ID。SQLite 为会话内存库，保留脱敏行供审计，不宣称重启恢复。

## 离线反证

`npm run test:offline -- --dir "$PWD/tests" --maxWorkers=1 --minWorkers=1 mc-live`：4 文件 53 项通过。覆盖错误材料/拾取者、缺空气/掉落/对应槽、重复 tick、首问卡死、单份后继、位置漂移、支撑变化、签名篡改、换代、跨体、撤权和预约期间撤销。边界测试临时生成验签密钥，隔离于实际构建。唯一的工具负向整合用例通过真实调用链并故意不给入站证据，要求 `may-have-dispatched → ambiguous`，**不以离线测试宣称实机成功**。模型、生产 profile、插件服、远距离导航、意外重连和预算尚无本切片验证。

隔离复核：初次裸归档未构建 CLI 且 `node_modules` 软链逃逸根目录，不能计作回归通过。改用 `git archive afe552e` 加分域源码快照、实际复制依赖、Node 22.23.4、`npm run typecheck`、`npm run build`、`npm run test:offline -- --maxWorkers=2 --minWorkers=1`：158 文件、1508 项通过、14 跳过。随后只改实验接入与反例（当维时钟与连接前撤权、签名正对照等），另跑上述 53 项。独立复核者按相同 ABI 无缓存复跑新增 43 项。工作树和隔离归档各以其项目根为工作目录编译实验核心，SHA-256 一致：`bafb6a2cae112f68cf2a955a277f3e5c154e8c633ea2bc95028b831e14c2c624`（不含外部依赖和客户端接线）。
