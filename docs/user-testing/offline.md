# 第一次测试：确认 agent 做了什么，而不只看它说了什么

本手册测试本地控制入口，不需要游戏账号、模型密钥或真实输入。它不是 Java 26.3 兼容性测试。**本轮不要开启 Minecraft 上游、模型网络、系统输入或屏幕捕获。**

## 1. 启动一个一次性的回环玩家

在仓库根目录用 Node 22。两个终端要使用同一 Node；如果 SQLite 打不开，先记录版本和 ABI，不要删除库或锁。

```sh
node -p 'process.version + " ABI=" + process.versions.modules'
npm ci
node -e "const db=require('better-sqlite3')(':memory:'); console.log(db.prepare('SELECT 1 AS ok').get()); db.close()"
npm run build
npm run serve -- --loopback-player --no-pairing
```

仅本模式可按本手册免配对。地址为 `127.0.0.1:3000`，默认数据库 `:memory:`，身体是固定地形的 TCP 夹具，输入由假 helper 接收，决策来自脚本模型。另开终端：

```sh
npm run cli -- attach --url http://127.0.0.1:3000
```

以下是 **attach 内部命令**。先输入 `status`，记下位置；再输入 `message walk 0 3`。用 `executions` 查看执行，用 `status` 核对最终位置。消息被接受不等于到达。用 `shutdown` 请求关闭 runtime，`quit` 只退出 attach。退出内存库后记录不保留。

重新启动同一回环命令，在初始地形中单独试一次 `message gather stone`。查看 `executions` 的 `gather_blocks`，再按执行 ID 对照 `effects`。预期是部分结果：模拟观测显示目标格已空，但只有单槽数据，前后 `status` 都没有完整库存。**不能确认拾取，也不等于没有拾取。** `terminal` 只表示本轮消息已处理；不要重发来验证。

## 2. 检查两个应当失败的入口

先关闭前一个服务，一次只开一个。用同一 attach 地址。使用交互终端时，从 serve 的启动 JSON 读取一次性 pairingCode，在 attach 输入 `pair <code>`，确认 `paired:true` 后才判读拒绝（401 不算通过）；非交互运行时，用仅自己可读的本地文件保存配对码，在 serve 和 attach 命令末尾都加 `--pair-code-file <文件路径>`。不要把配对码放进命令行、日志或报告。

|另起服务的命令|在 attach 中尝试|预期与判错条件|
|---|---|---|
|`npm run serve -- --db :memory: --profile simulated --config configs/serve-offline.example.json`|`goal set probe walk 0 3`|匿名身体没有稳定账号作用域，应拒绝 `goal-scope-unresolved`，用 `goal show probe` 检查未创建。|
|`npm run serve -- --db :memory: --profile client-offline --config configs/client-offline.example.json`|`status`、`arm`|只读、要求配对，无经核实身体和输入校准，不能 arm。姿态/库存未知不代表玩家在原点或空背包；诊断入口允许成功启动，不允许控制游戏。|

确认产品缺件与用户环境前，不要用真实账号、打开外部开关或改代码强制 arm。Web 静态构建不是浏览器验证；这里不启动浏览器。

## 3. 回环恢复和候选回放是两种不同的测试

- **恢复一个活动目标**：在新的回环实例给启动命令加 `--fixture-disconnect-on-walk 2`，attach 中输入 `goal set walk-test walk 0 3`。等待 status 确认夹具链路断开，输入 `recover`，对照 `goal show walk-test`、`executions` 和新位置。验证的是同一目标在新夹具连接上重新规划，不是恢复模型的半轮对话。attach 的 `disconnect` / `reconnect` 控制 SSE 订阅，不用于断开游戏链路。
- **免服务的协议回放**：`npm run cli -- bridge --mode play-replay --input configs/java-26.3-play-replay.fixture.json`。检查报告标记 `synthetic`；得到候选锚点不等于真实位置，不会授权输入。固定知识样本另见[知识校验步骤](../knowledge/README.md)，校验无需向运行库发布。

### 也可在浏览器演练一次恢复

先停掉前面的实例。已在 Node 22 构建好后，运行 `npm run test:web` 构建网页，再在交互终端运行 `node dist/cli/main.js serve --loopback-player --fixture-disconnect-on-walk 2 --port 0`。打开这次打印的本地地址，使用本次一次性码配对，不需要 attach。确认是「离线模拟」后进入「控制」，编号填 `walk-test`、内容填 `walk 0 3`，点一次「保存目标」。

1. 看到「离线模拟 · 已断开」后核对**已保存目标**。旧执行取消不代表目标被删除。换填另一编号或在编号后多留空格，此时不能点「修改目标」。不要点「保存目标」另建任务。
2. 想保留原路线，直接点一次「恢复会话」，不要再按「继续」。另一次全新演练若想改终点，先填回完整的 `walk-test`，内容改成 `walk 0 2`，点「修改目标」，看到修订 2 后再选「继续」。后者也会尝试恢复，成功后还会解除暂停。
3. 在任务记录检查旧执行与新执行，然后「停止」并确认。只认合成结果，不能据此判定真实游戏移动、模型理解或自动重连。

2027-01-02 回环验证：修复前输入其他编号仍可把原目标修订为 2，恢复后抵达模拟 z≈2.32。修复后用中文 Chromium、已配对的独立内存服务验证上述两条分支：第 2 次移动时模拟接收端释放输入，旧执行取消；保持原目标只发保存、恢复、停止，新连接新执行落在 z=3.5 的 0.25 格范围内；主动同编号修改则发送保存、修改、继续、停止，落在 z=2.5 的 0.25 格范围内。两次正常退出。位置按新执行成功当下读取，不能用稍后过期的未知位置推断到达。

**只想重连，先不走？** 另开一次演练，仍在断开后点「暂停」，等状态同时显示「已暂停」和「已断开」，再点「恢复会话」。看到「已连接，仍处于暂停状态」后核对保存的目标编号，不要把输入框里的草稿当成将要执行的路线。当前离线范围只有一条记录、且该记录是活动目标并与列表版本相符时，恢复提示才会带出编号；看不到编号不代表没有活动目标，请检查已保存目标，尤其不要把排在前面的暂停目标当作即将执行的路线。此时可以直接停止；想让原目标重新规划，才点「继续」。如果本页提示在途操作停止未确认，先检查任务记录；连上了、显示暂停或旧执行取消都不保证所有输入已经释放。提示仅保留在当前控制页会话，刷新后不能靠提示消失推断安全。

### 从一条消息查看采集记录

停止前面的实例。网页已构建后，另开 `node dist/cli/main.js serve --loopback-player --port 0` 并配对。进入「控制」，在「发送给智能体的消息」填 `gather stone`，点一次「发送消息」，不要存为目标或发到游戏聊天。点这条消息旁的「查看本次采集」，核对选中的执行及其效果。链接只查看，不再采集，也不会直接启用取消。选中记录后可回「控制」停止并确认。

这只是脚本模拟。精确指令和回执匹配、同一连接及身体、可见列表能唯一定位时才提供链接；刷新、断线、记录超出可见范围或未核实时不要靠列表先后猜测。没有链接也不说明动作没发生。

### 不抄坐标，返回刚才的脚格

用全新 `node dist/cli/main.js serve --loopback-player --port 0` 配对。只在默认配对、无额外来源或命令令牌、内存库、无保存目标且未启用自动重连的回环中演练。不要开启游戏、模型或真实输入。

在「控制」的「发送给智能体的消息」逐条输入，点「发送消息」，不是游戏聊天。每次先检查记录再继续：

1. `walk 0 2`，确认任务执行成功并到达非出生脚格。
2. `mark here`，在「世界」核对地点记录。脚格取自模拟身体观测，而不是从消息传入。一次实例只给一次记点机会，不覆盖。
3. `walk 0 4`，确认已离开原格。要回去时才发 `return here`，不必再填起点坐标。核对新 `return_to_place` 执行和落脚位置；目标是同一格，不保证同一小数位置。
4. 停止并确认。消息 `terminal` 不能证明记住或抵达，重复发也不能补证。返程发起即消耗本次机会；断开重连后，即便还看得见旧地点，也不能用它返回。出现中断或未知请检查记录并停止，不要重试。

另起一轮还可试「出门办事再返回」：完成前两步后，改走 `walk 0 0`，核对位置，再发一次 `gather stone`。核对上面的采集记录，只有预期的目标格已空、拾取未证实时才按演练继续 `return here`。分别检查采集和返程两条记录后停机。成功回到原格不会改变采集的部分结果。

### 行进途中封路

新开 `node dist/cli/main.js serve --loopback-player --fixture-detour --port 0`，默认配对，使用内存库。第一条智能体消息发 `walk 0 4`。首次行走从出生列越过 z=1 时，模拟对端才封住 (0,64,2) 及其上方。核对 `navigate_to` 的结果及最后脚格，再停止。页面轮询可能错过转弯，不要把终点当成绕行轨迹证据。

另开一轮，把第一条消息改成 `walk 0 2`，目标本身会被堵住。即使消息显示 `terminal`，执行也应失败且身体在墙前停下。构建后可运行 `npm run test:offline -- detour-wire.test.ts fixture-detour.test.ts --minWorkers=1 --maxWorkers=1` 核对假体逐段位置、两层封路、松键与暂停。这里没有真实客户端或服务器。

### 绕开缺少支撑的路段

新开 `node dist/cli/main.js serve --loopback-player --fixture-gap --port 0`。配对后发 `walk 0 5`，核对行走执行和终点后停止。模拟线路 (0,2) 和 (0,3) 两列从 y=63 到 y=48 都是空气，更下方未知。另起一轮发 `walk 0 2`，应见执行悬置（`unknown-geometry-not-air`），不应走到坑上。两次均为手动命令，不能与封路演练混用；假体禁止跨坑，不模拟真实坠落或伤害。

### 前方几何未知

新开 `node dist/cli/main.js serve --loopback-player --fixture-unknown --port 0`，配对后发 `walk 0 4`。与深坑不同，(0,2) 有地面支撑，脚和头部占用的两格在假体的碰撞表中查不到形状，不能当成空气。核对绕行执行和终点后停止。另开一轮发 `walk 0 2`，应原地悬置，不把消息回执当成到达。三种地形开关每次只选一种。

回环行走也可能在普通直路或已经绕过障碍后因 `observation-stale` 悬置。请查本次执行后停止，不要反复补发。空闲页面缺少位置是当前证据不足，不表示身体回到了原点，不能据此判定一次移动的成败。

### 在独立体素模拟器里上一级台阶

这是另一套身体，不是上面的水平回环，也不是游戏客户端。在无 `MINECRAFT_AGENT_*`、`OPENAI_*`、`ANTHROPIC_*` 环境变量的独立终端，按原样运行 `node dist/cli/main.js serve --fixture-step --profile simulated-3d --db :memory: --port 0`。不要重定向输出或追加参数。配对后在智能体消息中发 `step up`。脚本只发起一次 `navigate_to`，由模拟身体起跳。核对该执行是否成功、脚格是否从 (0,0,0) 到 (1,1,0)，然后停止并等原终端退出。

一次限制只针对这个脚本，不是整个模拟控制台的权限限制。页面可能看不到空中轨迹。`npm run test:offline -- fixture-step.test.ts` 逐刻检查上升、越过台阶高度和落地支撑，并核对目的地头顶被挡时不跳。

### 区分智能体消息和游戏聊天

在全新配对回环的「控制」页，为智能体写一条测试消息但先不发送。打开「游戏聊天」，确认输入框为空。另填一行不含秘密的普通文字，预览后先取消，检查没有 `send_chat`。要演练发送，重新填写、预览、勾选确认后再点「发送到游戏聊天」。编辑会撤销预览。不要把命令、账号信息或密钥放入任何消息。

只在「任务」按执行编号核对模拟效果，不以服务回执证明其他玩家看到。若未确认，本页会停用游戏聊天；不要用刷新或其他入口重发。这个保护只区分控制页的两个手动入口，不限制模型本身获准调用的工具。

### 手动查阅本次便签的类别

只用已构建且可信的本地安装。在项目根目录另起内存回环，给它一行不含秘密的测试便签：

```sh
printf 'activity: explore\n' | node dist/cli/main.js serve --loopback-player --port 0 \
  --workspace-note-stdin --note-server-profile loopback-player --note-account fixture \
  --note-world world-1 --note-dimension overworld
```

配对后点「控制」→「查阅本次便签」。本地脚本只识别整行 `activity: explore`（探索）或 `activity: gather`（采集），两者都在或都没有为未指定。只显示类别，不转发原文、不填入草稿、不执行活动。切页会撤去结果；回到控制页，可再次手动查阅。超时只停止本页等待。关页不会停止服务，请在控制页停止并确认。

## 4. 显式模型续接（受限，非回环演示）

这项能力需要文件数据库、稳定账号/世界范围、活动目标和配置好的 canonical provider。不要为演示开启模型网络；离线验证用注入 transport。正常 `message`、`recover` 和 scheduler wake 不会隐式续接。

1. 在已连接的 attach 客户端使用 `checkpoint-message <goalId> <revision> <text>`。只有原轮完整执行了允许记录的工具、后续 provider 请求失败且返回 `unknown / model-turn-incomplete` 并带 `result.resumeEligible: true`，才保留该回执的 `requestId` 和 `payloadHash`。这不表示旧命令成功。
2. 正常 `shutdown`，等待清理确认。若退出不确定或下次启动必须回收 stale owner lock，不尝试续接。用相同数据库重启、重新 attach，再用 `resume-message <goalId> <revision> <requestId> <payloadHash> <text>`。若允许，它发起新的只读 provider 决策，只返回固定完成状态。旧请求 ID 重放仍然只是原回执；它不会再次执行工具。
3. 恢复只允许一次且不授权写入；目前仅记录确定的 `place_one` 与新鲜 `get_inventory` 配对，恢复轮仅允许 `get_inventory`。半对、未知结果、取消、非正常关闭、目标修订或 scope 改变不可续接。要放弃保留的旧修订，可用 `goal revise` 明确开始新计划；先核对世界事实，不要用新请求盲重试旧动作。

## 5. 失败时留下什么

记下 Git SHA、Node/ABI、入口/profile、是否内存库、触发命令、预期与实际、错误码、执行 ID、requestId（如有）及前后状态。标注哪个值来自输入接收端、哪个来自观测，哪个是 unknown。若只知道动作可能已派发，先保留回执，**不要重发来验证**。服务拒绝接管未正常关闭的库时，保留原库，不清锁、不伪造 clean。

每次试验单独记录，别混用两个终端或两次启动的输出。需要持久化测试时，每次新实验用自己的 `--db` 路径；同库重启试验只在该次实验内复用该路径，不与其他实例共享。

只提交脱敏的最小片段，可以复制下面的模板。不要上传原始 SQLite（含 `-wal`、`-shm`、备份）、原始 trace、整个终端日志、账号、聊天正文、绝对路径、API key、pairing code、cookie、bearer 或 CSRF。特别不要粘贴 serve 的完整启动 JSON：交互启动时其中可能显示配对码。先在本地检查报告；只读不等于可公开。

```text
源码 SHA / ZIP 校验值：
本次入口和模式 / Node 与 ABI（如适用）：
内存库或独立测试库（不填路径）：
首次失败步骤 / 阶段码 / 退出码（如有）：
预期 / 实际（仅脱敏最小片段）：
关闭结果：已确认 / 强制结束 / 未确认
```
