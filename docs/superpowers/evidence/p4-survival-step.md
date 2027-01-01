# 森林第二场：第一步已见证，上阶离地后中止

`P4.3-forest-2 | sourceType=repo-measured | status=not-done | exit=1`。保留[首次无平路失败](p4-survival-wood.md)，未经降级或补登。本场唯一实测基于提交 `00f66001003b86dc11013df9428b95996b1faae0`，私域调用 `node rise-launch.mjs 35578 FOREST-ASCENT-CONSENT`，Node 22.23.4，同一锁、同一官方 26.1、同一世界及配置、同一保存玩家，无游戏状态编辑。实验内存构建 SHA-256 `a4085be169297c89fafb1ab2f112de4e7a1ae715e141f23c55a1a68451cb54ec`。不改变生产默认值、Paper 或资源结论。

**14:35:11–15（2027-01-01 UTC+8）**，实体 14。登录后客户端日相 4276，独立服侧确认 Normal、空服、游戏时间 28243，随后仅单一受控角色。客户端从 136 个实时读取点选择 `oak_log [-3,97,12]`，动态求出 6 边，未读取存档作为输入。只完成第一边。第二边预约上跳，首个物理 tick `guard:changed-session`，随后 `released rise:true samples:[] clear:true`，`closed ended:true aborted:true issued:false`，外层 `uncertain-close` 抛错。**服务端已记录起跳，落地和上阶未确认；不按无效果处理，不再派发。** 未到采木、拾取或合成。

| 步 | 独立服侧游戏 tick | 位置与结果 |
|---|---|---|
| 起点、转向后 | 28292、28297 | `[-0.5,96,7.5]`，yaw 0→90 |
| 已稳停 | 28331 | x=-1.5727513186，y=96，z≈7.5，已实际平移 |
| 上阶前、转向后 | 28334、28338 | 仍在该处，pitch 0→-47.1，HP20，空包 |
| 断开后保存 | 无后签 | XZ 未变，y=96.41999998688698，OnGround=0，HP20，空包 |

[客户端与签名](../../../tests/spikes/mc-live/survival/rise-agent.ndjson) SHA-256 `61d6d3a79af5515e57f11d2ce51527afc5235e4b69e66a0514c32bf04de64f08`，[服务端原始事件脱敏](../../../tests/spikes/mc-live/survival/rise-server.txt) `ecf33757376ac207fdf891ac8c35e1bc89592f958d9910162d99bbd10df5a001`。独立持钥进程只读服控制台，不读客户端模型。5 批往返 152/87/103/41/58 ms，验签全真；监督员逐批核 3×55 + 2×57 = 279 行、含森林的 162 个条件（67 真、95 假），无跳后签名。14:35:43 已确认零人并正常保存关闭，服务静态 `inactive/Result=success`，一次接口、转发均已关闭。[停服玩家摘录](../../../tests/spikes/mc-live/survival/rise-player.json) 是与上场同范围导出间唯一差分；30,720 个方块名及四区块 biome 均一致，替换上次导出的玩家对象所得 SHA-256 `ef903ded18895769465f7d296eb71c668838ccabb5a0a95c809b670fb2f000b3`，客户端采样与存档 136/136 匹配。

**可复现缺陷**：该提交 `agent.mjs:28–29,92,109` 无条件用 `joinReadiness.report(...).ready`。这一入场条件包含 grounded。`watch` 先于 `drive` 注册，首跳离地必令 ready 为假并撤权，下一监听尚未记录任何运动样本。保存高度恰为 96 + float32(0.42)，吻合该因果链；聚合错误不能排除其他并发拒绝原因。不是发现树冠阻挡或服务端拒跳。[回归测试](../../../tests/spikes/mc-live/survival/rise-archive.test.mjs) 核对签名与原始服侧字段，且仅改变 grounded 即复现该冲突。

**验证边界**：构建前离线 118/118，干净归档独立子集 20/20；锁内 `offline-step.mjs` 对真实停服地形预测 6 边、单次上升峰高 1.2522，但只注入 `edgeSafe`，并未联测实际会话 `watch`。模拟结果不是实机成功。另在离线模拟的真实 SQLite 采集链发现 `z` 坐标遮蔽 Zod `z`，已在该构建前将 schema 提至模块级；模拟案例仅测技能链与账本，不能替代采集回执。任何新会话均需先证实自然重新落地和无输入静止，明确仅授予一次上阶的有界离地窗口。
