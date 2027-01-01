# P4.1 四路效果账本 — 2027-01-01，task-45

基线 `ae3ce90`，原工作树 `work/v03-takeover`，仅本切片。不是 P2.4 实服验收。

## 调用与信任边界

- `start_skill` → ToolRouter（严格参数、能力筛选、准入、lease）→ Executor / SkillLifecycle → `gather_blocks` 或 `place_block` / `interact` / `attack` → BodyWritePort。可选三项 Promise<void> 的 resolve 不表示成功；输入前必须执行 `beforeDispatch`。缺方法不展示、不派发。未增加 observed-server producer 或真实 adapter。
- ActionGateway 在输入前以已有 producer 授权、当前绑定和同步 peek 重核目标投影，持久化 commandId 和 baseline。结算以同一在途 gateway、账本 revision CAS、live execution、当前上下文与同绑定严格后继为准；压缩投影仅用于审计，不把 JSON 当成观测授权。采集要求目标清空、有效回执、库存增长；放置要求指定块；交互要求从关闭到对应位置窗口打开；攻击要求同一实体的受击计数增长。面向窗口/实体的字段有独立 revision，不以地形变化替代。
- 错误的确认请求返回 invalid 或 conflict，不代表账本已写 ambiguous。实际 router 清理未完成屏障时使用原 revision，失联时不再读取 bridge，不覆盖恢复结果。已有采集的部分证据仍可为 partial，不能继续组合或宣称成功。聊天按匹配交付证据确认，不以无关世界观察否决。
- legacy 只在明确的 FakeClientBridge 上取独立二维快照；place_one 固定放 stone，dig_one 只确认移除、不主张拾取。现有生产确认唯一 `coordinator.settle` 调用在 gateway；session 恢复只写 ambiguous，CLI demo 直接种入 may-have-dispatched。coordinator 和 SQLiteStore 仍是低层状态机/CAS，不是独立授权入口。

## 验证

- RED：5 个 accepted-only 直接反例均得到 applied，四路端到端正例均未通过。补测另发现失联清理遗留 may-have-dispatched、新 gateway 可沿用在途基线；均先复现后修复。关联回归首次 213/215，适配原 11 项 manifest 数和库存夹具的硬编码错误命令；保留库存 partial 原断言及独立错误命令反例。
- Node 22.23.4，`node_modules/.bin/tsc --noEmit --pretty false`、范围内 `git diff --check` 通过。`node_modules/.bin/vitest run --dir tests --maxWorkers=1 --minWorkers=1 s04 action-ledger-four-paths contracts-existing-seam skills admission mc-observation-evidence mc-snapshot-navigation-feedback integration-wiring fixture-body persistence.test.ts --reporter=dot`：12 文件 249/249（含四路 74、网关 24）。不是全仓结果。
- 集成测试使用显式注册的进程内模拟生产者和真实 router、lifecycle、SQLite；覆盖无戳副本、旧 scope/epoch、绑定撤销、gap、unknown/stale、时间与帧/字段不前进、错误命令或目标、缺能力/跳过屏障、派发后取消/超时与迟到、恢复 CAS。新三路正例只证明注入合约可用，不代表默认模拟体具备此能力或真实服务器可写。
