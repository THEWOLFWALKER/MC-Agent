# 森林第三场：落地授权与真实守卫联测

`P4.3-forest-3`。保留[首次无平路](p4-survival-wood.md)与[上阶未决](p4-survival-step.md)，不追认上一场。冻结版本 `f76365da8db3fc8cdd5aa2f8fe03794b4d5f570e`，同一官方 Java 26.1、原包、原配置、原存档、原保存角色，新独立观察密钥及一次性授权。无外部写游戏状态操作。

* [共用守卫](../../../tests/spikes/mc-live/survival/landing.mjs)：初始必须 grounded，先连续静止≥20物理 tick 和两次同朝向独立服侧见证，间隔≥4游戏 tick；上阶预约后仅同一条边 650 ms 内可离地，保留身份、健康、运动轨迹、支撑与净空约束，着地或中断即关窗。其余动作仍要求站立。
* [离线链](../../../tests/spikes/mc-live/survival/offline-landing.mjs)：Node 22.23.4 对原锁 `prismarine-physics` 重放真实脱敏局部地形与上次保存位置，考虑初速度归零及真实停服 `Motion=[0,0.41999998688697815,0]`。实际顺序安装会话 watch 后运行 drive；缺飞行授权、血量降低、身份失效均撤销。其余两种预测各达 5 边。时钟/连接/背包仍是模拟，不用来证明服务端动作。子集 123/123，干净归档生存测试 25/25。

## 未进游戏的独立预检中断

`P4.3-forest-3-preflight | sourceType=repo-measured | status=not-run | exit=1`。2027-01-01 UTC+8，14:44:37 原服启动，14:45:03 与 14:46:38 两次 0/2 空服预检。第一次观察进程解封后消失，启动器的唯一客户端在 `ready` 前退出 `observer-offline`，原因未证实。未调用游戏入口；无 `join` 预约、无客户端事件、无动作文件；核对整个运行窗口 journal 无登录、无独立观察器预检三连、无签名请求或签名；14:47:28 三维正常保存关闭，转发和观察进程均消失。该接口已消费，公钥永久作废。[空服日志](../../../tests/spikes/mc-live/survival/passive-preflight.txt) SHA-256 `f7f671b0b811246d5d6b615ce34005cce0e6851a9c0029be7eda9c4a5fb81e33`。仅在确认游戏登录和动作均未发生后，才允许另换独立实例、另钉新公钥；不计为游戏场次，也不能掩盖该次预检失败。
