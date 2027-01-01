# 森林第五场：自然拾取已证实，连续稳态未达门槛

`P4.3-forest-5 | sourceType=repo-measured | status=partial | exit=1`。构建 `b6ec0066f7e70bf9da0d1f31e6240924081aa7b8`，新任务 `cc01eab8-c5eb-46ee-9561-5145a68c10da`，Java 26.1 原服原存档，无主动移动、补材或旧点击。保留[上一场](p4-survival-craft.md)，不追认先前合并，**本场制台预约、点击和产出均为零**。

* [停服新基线](../../../tests/spikes/mc-live/survival/single-initial.json)：DataVersion 4786，玩家与末影箱均空，当前区块中 3 格内无方块实体，站位附近 1.5 格唯一 ground item 橡木板×4，Age 4、PickupDelay 37。仅将此物品的 16 字节网络序身份用任务隔离前缀 `forest-task66:one-oak-stack:v1:` 做本地 SHA-256 比对，拒绝数量变化、额外物品、错栈与新合并。原始物品 UUID 未导出。离线 129/129、干净构建生存 31/31，含真实插件模拟和反例，不能替代实测。
* 2027-01-01 UTC+8 15:17:50，空服日相 11380，游戏时间 35380，自然推进，Normal。15:17:53–56 唯一登录，[客户端](../../../tests/spikes/mc-live/survival/single-agent.ndjson)收到 46 槽空及空光标，实体 4 与指定摘要一致、物品号 36×4，`collect` 由本人 101 收取四片，入站 slot 36 增至四片，原实体移除。静止 23 tick。独立原服见证 35487 读到热栏 0 号位四板、周边无掉落、HP20。此为已拾取的独立快照。
* [服务端](../../../tests/spikes/mc-live/survival/single-server.txt)两批各 42 行，除 tick 外逐行相同；首次验签通过，下一批 35490，仅隔 **3 tick**，低于 4，观察端返回 `unverified`，客户端 `bad-proof` 关闭，不补签、不重试。墙钟等待 275 ms 并不保证经过 4 个服务器 tick；没有取得规定的多帧稳定授权。15:18:18 空服，15:18:19 正常停服并保存三维，独立进程和隧道已关闭。[后存档](../../../tests/spikes/mc-live/survival/single-final.json)原位在地20血、唯一库存热栏0四橡木板、附近无原掉落。可用[离线测试](../../../tests/spikes/mc-live/survival/single-archive.test.mjs)核对入站、签名和拒绝条件。真实回收结论依赖多方证据，不是对旧配方效果的追认。
