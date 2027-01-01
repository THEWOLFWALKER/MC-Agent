# task-46 独立集成验收 · 2027-01-01

范围：`ae3ce90..ab417e3`，另含 task-43 的 `store.ts` 与 `memory-scope-restart.test.ts`，以及 stage-owner 现场修订。结论：下列可复现问题在所验工作区已关闭，所测离线边界未见剩余阻断。只写报告，不代替阶段集成回归。

## 复现与复核

- **P4.2 到达误确认。** 在 `navigation-replan` 的终态 stop/release 注入点撤去可选的 `advance`，手动钟停在 360 ms；旧实现仍 confirmed。对照：空函数同为 360 ms 却 ambiguous，正常推进到 380 ms 才 confirmed。原 `controller.ts` 把后继帧要求绑在推进方法的存在性上。独立看到新增 no-advance 测试失败（expected ambiguous, received confirmed）；改为按是否发过输入保留终态基线后，通过缺方法、冻结、漂移、支撑和 epoch 五例及恢复时取消/释放失联两例。
- **P7 换源和取消。** `abc` 的有效裸下载器与抛 404 的镜像对象混排，原 `filter(isSource)` 两种顺序都只调用镜像，均 failed/source 0；调用后同步 abort 原本仍触发一次排队的 probe。另观察到 ETag 变化后 offset 0 仍带旧 validator。复核修订后，裸源沿用资源 URL、返回原始索引，取消后不启动排队探测，全量重取不携旧标签且无标签响应不继承旧值。四条新增用例通过。
- **P4.1 动作。** 追踪 `start_skill → ToolRouter → skill → BodyAdapter.beforeDispatch → ActionGateway` 及 SQLite 结算。四路正例实际调用注入体，核对命令、基线 10、后继 11、生命周期和账本；攻击挂起后取消、超时、恢复 CAS 三例通过。quarry 原夹具硬编码另一命令，修订后复用模拟器派发和 tick，库存增量为零，回执无拾取；单独复核 `collection-not-observed`、partial 及重开仍 partial，未降低断言。
- **P5.1 记忆。** `saveEpisode` 的写行和 `touchScope` 同处 immediate 事务；地点和事件的索引触发器中断、第二连接读取及重开断言通过。另以内存 SQLite 先保存事件，再对 `memory_scope` 的 INSERT 注入 ABORT，更新同事件的引用与摘要；抛错后整行与原行相等，revision 仍为 0。

## 追加复核：P7 资源长度

摘要固定为 `abc` 的 SHA-256，实际内容 3 字节，声明 2 字节。修订前，普通下载、ETag 变化后从零重取、满计数缓存（downloaded=2）均误报 verified。修订后，同样三次调用均返回 failed / size-mismatch；将声明和满计数改为 3 的三组对照均 verified。另单独运行 `node_modules/.bin/vitest run --dir tests/integration launcher-resume.test.ts --minWorkers=1 --maxWorkers=1 -t 'rejects excess bytes'`，新增三例通过、21 跳过，不计入下列原批次。

## 验证记录

Node v22.23.4，Vitest 3.0.8，单 worker。最终定向命令：

```bash
node_modules/.bin/vitest run tests/integration/{memory-scope-restart,action-ledger-four-paths,navigation-replan,launcher-resume}.test.ts --minWorkers=1 --maxWorkers=1 -t 'rolls back|dispatch baseline|late completion|rechecks|never restarts|404|ETag|abort|mixed source|queued probe|stale validator' --reporter=dot
node_modules/.bin/vitest run --dir tests/integration quarry-task.test.ts --minWorkers=1 --maxWorkers=1 -t 'handles no-pickup'
```

第一组 4 文件 26 通过、114 跳过；第二组仅当前工程 1 通过、5 跳过。`git diff --check ae3ce90..ab417e3` 无输出。未重复全仓、构建或类型检查；不证明默认体有全部写能力、实机输入/真实服务端观测、真实地形与网络时序、HTTP 206/条件请求、断点落盘或进程崩溃恢复。SQLite 重开不等于断电试验。
