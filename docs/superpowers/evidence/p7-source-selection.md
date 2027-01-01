# P7.1 / P3.3 逐资源测速选源与换源链路（离线）

状态：done-offline；真实源站、真实 206/Content-Range 与持久化断点仍 blocked-external。
任务：task-41。写域：`src/launcher/downloader.ts`、`tests/integration/launcher-resume.test.ts`、本证据文件。

## 结论边界

- 本轮只把“同资源多授权源：串行测速 → 速率降序 → 平局官方优先 → 下载 → 404 换源”这条链
  落到可离线注入的 `downloadFromSources`，不真实联网。
- 可测全部通过断言：测速窗口、串行次序、排序、平局、404 换源、3s 测速上限、父取消立即退出、
  ETag 变化从 0 重取、断点偏移、老接口兼容。

## RED / GREEN（Node v22.23.4）

- RED：先写测试后实现，`downloadFromSources` 未提供 `SourceTransport` 形态时 15+ 用例失败。
- GREEN：
  - `npx --no-install vitest run tests/integration/launcher-resume.test.ts --minWorkers=1 --maxWorkers=1`
    → 1 file / 17 tests passed。
  - `npm run typecheck` → exit 0。
  - `npx --no-install vitest run --dir tests/integration --minWorkers=1 --maxWorkers=1`
    → `tests/integration/launcher-resume.test.ts` 全通过（17/17）。全量套件中
    `tests/integration/action-ledger-four-paths.test.ts`（P4.1 另一 lane 的未提交新文件）及
    修改中的 `src/execution/*`、`src/motor/*` 出现失败，与本域无关；`navigation-replan.test.ts`
    偶发顺序相关失败，单跑通过，同样属 P4.2 非本域。

## 设计（回应复核意见）

1. **probe 与 download 同源绑定**：`SourceTransport = { url, official?, probe?, download }`，
   probe 与 download 共用同一 `url`，不再存在按 label/index 猜配的两套池子。测速请求
   `{ url: source.url, start: 0, end: min(64KiB, bytes) - 1 }`，下载直接从同一 `source.download`
   取，测试断言 URL 与起止偏移。
2. **3s 只测速、不限大文件**：`timeoutMs` 仅用于每次 probe；下载不经该计时器，只有父 `AbortSignal`
   可中断。测试用 `clock.advance(10_000)` 的下载证明 >3s 仍校验成功。
3. **超时 abort 子请求并清理 timer**：每次 probe 建子 `AbortController`，超时即 `child.abort()`，
   并 `clearTimeout`/移除父监听；测试断言超时后子请求收到 abort。
4. **父取消立即退出**：`raceSignal` 让下载 Promise 与 abort 事件竞速，即使 transport 不响应，
   父取消也立刻返回 `paused`，不会挂住事件循环。
5. **ETag 变化从 0 重取**：探测到 `record.etag !== chunk.etag` 时丢弃旧前缀，重新
   `start: 0, end: bytes - 1` 全量拉取，只有完整新内容匹配 sha256 才 verified；错误摘要返回
   `checksum-mismatch`。测试断言调用序列 `[3, 0]`（先断点后全量）。
6. **断点/摘要/ETag 不绕过**：`downloadResource` 的 Range 起点、拼接、满计数复算、ETag 重置路径
   均保留，越界不 verified。
7. **保留老接口**：`downloadFromSources(record, DownloadTransport[], signal?)` 仍支持裸 transport
   数组的顺序 fallback 与位置化 `AbortSignal`；新增 `SourceTransport[]` 与 options 形态。
8. **无冗余类型**：`Clock`/`SourceSelectionOptions`/`ProbedSource`/`SourceSelectionResult` 均被
   实现与测试实际使用；未保留两套并行候选类型。

## 集成复核

混合裸下载器与对象源时保留原索引及裸下载器的资源 URL；同步取消后不再启动微任务中的探测；ETag 改变后重取不携旧标签，未标记的新响应也不继承旧标签。另复现摘要匹配、长度超限却被接受的问题：普通响应、ETag 重取、满计数缓存三条路径均已拒绝。以上七条补测先失败，修正后 `launcher-resume` 24/24 通过。

## 未覆盖（blocked-external）

- 真实多源 HTTP、真实 206/Content-Range 头、ETag 服务端行为、断点持久化落盘与重开。
- 真实 Windows/Java 资源版本清单与逐类（runtime/library/asset）源站 404 行为。
  离线仅以注入 transport 与可控时钟验证调用次序、超时与取消语义，不宣称 product-ready。
