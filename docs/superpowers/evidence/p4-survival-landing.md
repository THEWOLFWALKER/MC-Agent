# 森林第三场：落地授权与真实守卫联测

`P4.3-forest-3`。保留[首次无平路](p4-survival-wood.md)与[上阶未决](p4-survival-step.md)，不追认上一场。冻结版本 `f76365da8db3fc8cdd5aa2f8fe03794b4d5f570e`，同一官方 Java 26.1、原包、原配置、原存档、原保存角色，新独立观察密钥及一次性授权。无外部写游戏状态操作。

* [共用守卫](../../../tests/spikes/mc-live/survival/landing.mjs)：初始必须 grounded，先连续静止≥20物理 tick 和两次同朝向独立服侧见证，间隔≥4游戏 tick；上阶预约后仅同一条边 650 ms 内可离地，保留身份、健康、运动轨迹、支撑与净空约束，着地或中断即关窗。其余动作仍要求站立。
* [离线链](../../../tests/spikes/mc-live/survival/offline-landing.mjs)：Node 22.23.4 对原锁 `prismarine-physics` 重放真实脱敏局部地形与上次保存位置，考虑初速度归零及真实停服 `Motion=[0,0.41999998688697815,0]`。实际顺序安装会话 watch 后运行 drive；缺飞行授权、血量降低、身份失效均撤销。其余两种预测各达 5 边。时钟/连接/背包仍是模拟，不用来证明服务端动作。子集 123/123，干净归档生存测试 25/25。

## 未进游戏的独立预检中断

`P4.3-forest-3-preflight | sourceType=repo-measured | status=not-run | exit=1`。2027-01-01 UTC+8，14:44:37 原服启动，14:45:03 与 14:46:38 两次 0/2 空服预检。第一次观察进程解封后消失，启动器的唯一客户端在 `ready` 前退出 `observer-offline`，原因未证实。未调用游戏入口；无 `join` 预约、无客户端事件、无动作文件；核对整个运行窗口 journal 无登录、无独立观察器预检三连、无签名请求或签名；14:47:28 三维正常保存关闭，转发和观察进程均消失。该接口已消费，公钥永久作废。[空服日志](../../../tests/spikes/mc-live/survival/passive-preflight.txt) SHA-256 `f7f671b0b811246d5d6b615ce34005cce0e6851a9c0029be7eda9c4a5fb81e33`。仅在确认游戏登录和动作均未发生后，才允许另换独立实例、另钉新公钥；不计为游戏场次，也不能掩盖该次预检失败。

## 唯一新游戏会话：上阶、采木、入包、木板均已实测，工作台未决

`P4.3-forest-3 | sourceType=repo-measured | status=partial | exit=1`。14:51:51 空服日相 8313，Normal，独立复核预检未消费后只换公钥，实际归档 `bc535eda3323cc535703e6130a297f4efd503c2d`，重复离线守卫与生存测试 25/25；内存构建 SHA-256 `da48704c0e175ceea248e1c1113b8d100a872c4f2795d93822609650b65a26ff`。实体 45，登录至断线约 17 秒。监证方与客户端分离，26/26 签名验真、最大 RTT 110 ms，服务端 1,438 行读数逐项一致。独立复核 836 个条件分支，342 真 / 494 假，121 个客户端样本全同存档。原始片段及 SHA-256 由[离线复核](../../../tests/spikes/mc-live/survival/settle-archive.test.mjs)钉定：[客户端](../../../tests/spikes/mc-live/survival/settle-agent.ndjson)、[脱敏服务端](../../../tests/spikes/mc-live/survival/settle-server.txt)。

| 阶段 | 证据 |
|---|---|
| 回落、上阶 | 控制采样和位置轨迹与自然落地吻合；未独立截获所有出站输入位。24 静止 tick；首两签 33130/33145 同位同向落地。新规划 5 边，第一边单跳，峰 97.2522（客户端），33184 服侧 y=97 已在地，接着平移四边，33312 到达。全程签名 HP20。 |
| 真实采木 | 33316 瞄准，33318/320/322 原木原位，`gather_blocks` 经真实路由与 SQLite，`effect_ls5ts0n8` 先写 `may-have-dispatched`，后发起并完成一次 dig，掉落 143 被 45 收取，slot 36 物品 134×1；33406/414/416 原格空气、服侧快捷栏 slot 0 橡木×1，账本 `confirmed`。实验记录的 `evidenceLevel` 仍为 `synthetic-contract`；外侧独立证据才是实测依据。 |
| 木板 | 单次 2×2 操作，槽序 36/4/0/9，三次服侧 33428/434/436 唯一库存 slot 9 四块橡木板。合成不是正式技能。 |
| 工作台 | 新 barrier 后仅点击 9、1，第一片放入格 1 后入站 `stateId=6,slot=0,id=752,count=1`。锁内 26.1 对应 `oak_button` 合法临时预览，未取走。旧规则只接受空或最终产物，拒绝下一点击，抛 `craft-revoked`，两点击后 `ambiguous`。无 `postTable`，不得重放或认成功。 |

14:53:03 确认零玩家，14:53:04 已正常保存与关闭，签名端与转发均停止。[玩家](../../../tests/spikes/mc-live/survival/settle-player.json) HP20 在地、空包；原区域唯一格差异 `[-3,97,12] oak_log→air`。停服读实体区块 (-1,0)，以最终玩家近似位置 `[-2.5,97,11.57]` 为心 1.5 格内见[两件地上橡木板](../../../tests/spikes/mc-live/survival/settle-drops.json) 3+1，与游标与格子预测守恒，不是背包回收，也不单以数量证明归属。**制台链未完成**；不更改前两场、资源预算、默认协议支持或生产技能结论。
