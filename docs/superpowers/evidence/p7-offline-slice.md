# P7 离线启动认证资源垂直切片

状态：done-offline / done-limited；真实下载、真实登录、Windows 客户端均 blocked-external。

## RED/GREEN

- RED：`npx vitest run tests/integration/launcher-resume.test.ts tests/integration/auth-secret-boundary.test.ts tests/integration/body-lifecycle.test.ts --minWorkers=1 --maxWorkers=1`（资源摘要拼接与 secretRef redaction 断言失败）
- GREEN：同命令，Node 22.23.4，2026-12-12 18:12:35 CST，3 files / 4 tests passed；`npm run typecheck` exit 0。

## 行为

- 注入 transport 的 loopback 资源下载使用 Range 起点、ETag、断点记录和 sha256 校验；没有 transport 返回 `blocked-external`。
- `AuthCoordinator` 仅输出 secretRef；redaction 后敏感值不出现在序列化结果；撤销返回 revoked。未执行 Microsoft/offline/AuthMe 真实认证。
- protocol-bot lifecycle 可不依赖 Java 资产进入离线 session ready；client-window 无 verified CUA binding 保持 blocked-external。未启动真实进程、窗口或游戏。
- 未创建第二认证协议、launcher 状态或账本；复用现有 session/redaction/CUA owner。
