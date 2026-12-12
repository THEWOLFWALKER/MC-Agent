# P5 知识与联想收口验收 · task-37

结论：`done-limited`。本波次修正 canonical context UTF-8 分隔符预算、RecallCoordinator 授权复检与取消/失败后可重试去重；runtime.ts 用户 WIP 未改。

- 代码路径：现有 `KnowledgeSource` 授权 partition + `assembleKnowledgeContext`；不新增 index、embedding 或正文目的地。
- Recall：reason/query/budget 记录，跨 reason 同 query 去重；预取消/授权撤销跳过；等待后授权撤销不组装上下文；失败会清理 key 允许重试。
- 测试：P5 定向 2 文件 3/3，Node22 `npm run typecheck` exit 0。
- 限制：没有 SQLite FTS5 importer、真实 Wiki、embedding/network，且 recall 尚未由 runtime 主循环实例化；这些保持 `not-done` / `blocked-external`，不能作为 product-ready 证据。
