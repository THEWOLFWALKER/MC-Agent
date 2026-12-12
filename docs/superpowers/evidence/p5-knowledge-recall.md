# P5 离线知识检索与自动联想证据

- 状态：`done-limited`（仅 canonical KnowledgeSource/context 适配与离线 recall 协调器；P5.2 importer/FTS5 与生产自动触发仍 `not-done`）
- 运行环境：Node 22.23.4 / ABI 127；仅本地 synthetic/loopback 数据，无 Wiki、embedding 网络或真实 Minecraft。
- 新增 `KnowledgeDocumentIndex`：许可 allowlist、owner/license/sourceVersion/SHA 元数据、词法 search/read/quote、分页 cursor 与字节预算、引用证据等级；未知/未授权来源 fail-closed。
- 新增 `RecallCoordinator`：观察/目标/技能 reason，query/budget 透传；跨 reason 同 query 去重；AbortSignal 取消安全；默认 lexical，不发送正文到 embedding。
- 定向测试：`tests/integration/knowledge-provenance.test.ts` 2/2；`tests/integration/knowledge-auto-recall.test.ts` 1/1。
- 回归：知识 harness 相关 16 files / 272 tests passed；`npm run typecheck` exit 0。
- 限制：新 index 是离线内存 lexical seam，尚未接入 SQLite FTS5 或生产自动注入主循环；现有 harness `KnowledgeSource`/`assembleKnowledgeContext` 已提供生产边界和授权/预算，未修改 runtime.ts；真实 Wiki、embedding、网络均 `blocked-external`。
