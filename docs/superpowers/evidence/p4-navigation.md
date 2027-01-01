# P4.2-20270101 · 模拟身体的导航恢复

**done-limited** · 本地工作树 `work/v03-takeover`，迁移后基线 `ae3ce90`。使用既有 `navigateBody → MotionController → ActionPlanner / Motor3D → MotionPlan → SimulatedBodyAdapter`。`tests/fixtures/mc-feedback-fixture.ts` 提供合成体素、可控时钟和接收记录，证据类型 `simulated-control-loop`。未接入外部寻路器；无外部路径入口，未另建无人调用的 adapter。

## 观测与判据

- 初轮 7 项中 6 项在修改前失败：活动边封路第 9 tick 才释放；缺地面观察直接结束；原地卡滞 160 ms × 4、一次卡滞 160 ms；释放失信后仍发出 4 次移动；停下时支撑被移除仍 confirmed。取消在原实现已通过。后续同格微调卡滞实测 5000 ms 才停、停稳采样冻结仍 confirmed，两项均先复现再修。
- 当前边在几何版本更新时重验，动态封路第一帧（夹具 20 ms）释放，重新取样绕行；转弯前沿行进轴接近格心，避免身体擦到内角。未收录或显式 unknown 的格子由既有稀疏世界表达，不转换为空气；`NEEDS_OBSERVATION` 在预算内释放再读，世界版本未更新则不重新搜索。`PARTIAL` 由实际路线截短后注入（本地 planner 暂无该输出），预算不足、观察超时和已知无路使用实际分支，均无运动输入。
- 运动窗口按单调时钟采样三维净位移，2 s 内不足 0.1 格时释放，临时避开失败边；换路后第二次卡滞终止。测试在 MotionPlan 下游注入无牵引力，**仅该夹具**将计划有效期相关预算调为 2500 ms，以验证两次释放时各有一个仍有效的 plan，实测 `[2000, 2000]` ms。生产默认观察年龄预算 500 ms 未放宽。取消与释放失信后均无第二次移动。同格修正没有可换的图边，释放并返回 partial。
- 终点复核当前绑定、姿态容差、落脚格几何支撑和净空。可推进夹具在终端释放后额外推进一帧，旧采样、支撑消失、跨代、滑移均不确认。集成复核补充 `no-advance`：移除虚拟推进接口后旧帧曾误判 confirmed；现按是否发出过输入要求后继，冻结帧返回 ambiguous，导航文件 37/37。未证明真实停稳。
- 台阶、坑、封路、未知带各 5 次，出生格 z 为 -1/0/1，朝向 0/45/90/135/180 度。可达 15/15 到达容差内；未知带 5/5 无派发、零误报。仅为手工布置的起伏和超平坦合成地形，不是普通或超平坦游戏世界的种子实测。

**not-done** · 外部 pathfinder、真实版本/世界验证、真实持键时延、桌面输入、真实物理及神经寻路对照均不在此次离线证据范围。未连接游戏或线上服务，未引入依赖。

## 复核

2027-01-02 增量：移动目标本身被明确占据与途中遇到未知带不是同一结果。初筛四方向和一个偏移起点，目标脚格是整块石头，远处地图未采全，原版 5/5 都是 `partial / NEEDS_OBSERVATION`，未误报到达。原因是搜索先遍历其他未知边，无法独立报告终点碰撞。现在起点稳定后，若与落脚判据相同的身体净空查询明确返回 `blocked`，直接返回 `NO_PATH_IN_KNOWN_GRAPH`，不扩展节点、不给移动命令。仅指当前已知图，不承诺等待临时障碍移开；碰到未知、未支持形状而查询未确定，不据此断言碰撞。

复用原三出生带、五朝向，在原四类地形旁新增五个已占目标，全部失败并释放，移动接收端为空；未知带五例仍返回观察不足。另测同目标碰头、上半砖、脚未知、形状未支持、恢复空气、预算、截止和取消。8 文件 163 项通过，加严原因和未支持形状断言后重跑该文件 43 项通过。原有 20 个合成地形样本不另计为新实机证据。

Node 22.23.4、Vitest 3.0.8，导航相关 6 文件 141/141（新增 36），`tsc --noEmit` 退出 0。整树回归由主线程在隔离快照执行，本记录不宣称全量结果。

```sh
node_modules/.bin/vitest run --dir tests --minWorkers=1 --maxWorkers=1 tests/integration/navigation-replan.test.ts tests/unit/mc-navigation-feedback.test.ts tests/unit/p10-p13.test.ts tests/unit/p23-provider-motor.test.ts tests/unit/mc-observation-evidence.test.ts tests/integration/mc-snapshot-navigation-feedback.test.ts
npm run typecheck
```
