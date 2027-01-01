# P5.1 记忆重启、写入回滚与跨代证据（2027-01-01）

**基线**：`ae3ce90`（历史迁移后）。本文件只记录本任务写域内实际跑出的证据与边界。
**运行口径**：Node `v22.23.4`，`vitest run --dir tests`（单 worker），未重建依赖。
**改动文件**：`tests/integration/memory-scope-restart.test.ts`（3 → 8 用例）、`src/persistence/store.ts`（仅 `saveEpisode` 事务边界，+7 行）。

## 1. 测试扩写（对照联合验收 `2027-01-01-p41-p51-acceptance.md` 12–16 行）

原 3 例为“已有行为刻画”且两处名不副实，本次重写为经 `MemoryService` 的有效观察驱动，并按验收报告逐条补齐：

| 用例 | 覆盖的验收要求 |
| --- | --- |
| persists a verified place across restart… | 真实关闭重开文件库；断言 `verified` + 坐标 + **来源/证据引用**（`provenance.source`/`evidenceRef`/`recordedAt`）随重启存活；异世界缺失。 |
| rejects an observation with no evidence before writing any place row | 把原“失败事务”误名改为**写前校验**（`memory.ts` 在 `savePlace` 之前抛 `observation-evidence-required`），并断言 `places` 计数为 0；明确它不是回滚证据。 |
| lets a new body in the same world read durable history… | 同世界**新 connection/body epoch** 可读旧地点历史（稳定索引不含 bodyEpoch），但 `lastVerifiedAt`/`revision` 不变——读历史**不充当新观察**；`T_LATER` 过期后仍可读但 `stale`、`returnToPlaceTarget` 为 undefined、`resolveReturnToPlace=place-stale`；须新观察（current 代）重绑才能再成目标。 |
| keeps same-named places separate across account and dimension | 同名点跨 account（`acct-b`）与跨维度（`nether`）各自独立、证据引用不串。 |
| persists episodic evidence across restart… | episode **真实重开**后可读，断言 `eventRefs`、`summary.evidence`（含 detail）内容与 `authorizesAction:false`/`authorizesWorldRule:false`；异世界/异维度为空。 |
| rolls back a place write through MemoryService… | **经 MemoryService** 而非 store 单测：第二只读连接观测，写入连接用 TEMP 触发器在 `memory_scope` 的 UPDATE/INSERT 上 `RAISE(ABORT)`，事务中途失败后 `places`/`memory_scope` 均无变化，重开一致。 |
| rolls back an episode write through MemoryService… | 同上，episode 路径中途失败不得残留半记录（见 §2 缺陷与修复）。 |
| commits the place before invoking onSaved… | 标明 `onSaved` 在 immediate 事务**提交之后**执行，回调抛错不是回滚；记录提交边界。 |

## 2. 发现的缺陷与修复（RED → GREEN）

**缺陷**：`src/persistence/store.ts` 的 `saveEpisode` 首次写时先 `INSERT episodes` 再 `touchScope(memory_scope)`，两步**不在同一事务**。当 `memory_scope` 的写入中途失败时，`episodes` 行已提交，重开可见“半写” episode。`savePlace` 已用 `db.transaction(...).immediate()` 包住，episode 没有。

- **RED**：新增用例在修复前失败——`expected [ { episode_id: 'episode-half' } ] to deeply equal []`，重开后 `queryEpisodic` 仍读到半写行。
- **GREEN**：`saveEpisode` 改为 `return this.db.transaction(() => this.writeEpisodeAndScope(episode)).immediate();`，逻辑抽到 `private writeEpisodeAndScope`。与 `savePlace` 同一 immediate 事务边界。
- 修复后 8/8 通过；`place-atomic`（store 级）2/2 通过；`tsc --noEmit` 退出 0。

## 3. 证据边界（未覆盖 / 不在本任务）

- 本次只覆盖 `places` + `episodes` + `memory_scope` 三表；**未**交付 `src/autonomous/map-memory.ts`（该文件在本树不存在）、统一索引、提交后重建 `memory/*.md`、可信地图来源/未知值、多表中途失败与迁移。不得将本文件折算为地图已验收。
- 三例迁移前为“已有行为刻画”；其中新增的回滚两例建立在 `savePlace` 既有事务之上，episode 回滚才是本任务新增的 RED→GREEN。
- 未发现“半写 place”缺陷（`savePlace` 事务本就正确）。

## 4. 回归核对（如实记录，含既有失败）

- `vitest run --dir tests memory-scope-restart`：**8/8 pass**。
- 关联套件 `s07-memory-scope-time`(9)、`memory-p20`(7)、`autonomous`(9)、`place-atomic`(2)、`integration-wiring`(39)：全绿。
- `tsc --noEmit -p tsconfig.json`：exit 0。
- 全量 `--dir tests` 单 worker 存在**与本改动无关的偶发/既有失败**，已逐项定位：
  - `navigation-replan`(P4.2)、`action-ledger-four-paths`：整跑偶发，独立跑分别 36/36、74/74 全绿——单 fork 高负载抖动。
  - `quarry-task > no-pickup evidence`：独立跑亦失败；已用 `git show HEAD:src/persistence/store.ts` 临时还原基线复跑，**同样失败**，证明为既有问题、与本 `saveEpisode` 改动无关；该用例不涉及 episode/memory 写入。核对后已按原样恢复 `store.ts`（sha256 `24308c3b…` 复原）。
  - `tests/e2e/*.spec.ts` 4 个“0 test”：`--dir tests` 覆盖了 config 的 `tests/e2e/**` 排除且本机无 Playwright，属环境筛选产物，非回归。
- 集成复验：`quarry-task` 的无拾取夹具曾返回固定命令号，与动作层预分配命令不符。改为复用模拟器挖掘并将背包与回执拾取数量置零后，原有 partial、无移动、无记忆和重开断言均通过（6/6）；未放宽生产验证。
