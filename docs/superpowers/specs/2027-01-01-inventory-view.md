# Task113 · 玩家按需查看背包

仅离线实现和验收。复用候选状态的同一可信帧，供已配对用户在会话页主动查看；不请求模型、不启用游戏操作，不发命令，无额外游戏侧读取。测试仅限合成输入、进程内 HTTP 或本机回环，无外部请求、宿主凭据、游戏或实机声明。

## 读取合同

`GET /api/v1/status?view=inventory` 严格 opt-in，沿用 loopback/Host/Origin/配对或合法 bearer 校验；旧开放模式也必须拒绝未认证者。响应 no-store。保持已有脱敏 status，仅本变体附 `inventoryView: {state:'unknown'} | {state:'complete', revision:string, scope:'player-5-45', items:{item:string,count:number}[]}`。该对象不附身份、槽、组件、配方、原因文本。普通 status、SSE、命令回执、保存、日志、模型与工具合同不新增此投影。禁 POST operator.observe、默认轮询附带或缓存这个变体。

仅 `minecraft-26.1-candidate`、运行中、非暂停/停止、observationAvailable、minecraftReady，且 `currentBodyObservation(...,false)` 与 `minecraftBinding` 校验同一 adapter/context/epoch 的当前无 gap 样本。沿用 `ControlService.status` 单次 peek；同一 observed 的 `minecraftInventory` 和 `observationInventory` 完整总数才可用。禁 getter、第二次 peek、craft/planar/历史推断。验证唯一 5..45 槽、物品 ID、每堆整数 1..64、完整总量一致；最多 41 种全部按 ID 聚合，不取默认 16。仅明确完整且总数 0、槽列表确为空才是空；不完整、截断、缺帧、冲突均 unknown，不呈现部分为全部。范围只含热栏、主背包、装备和副手，非容器或可合成材料。

## 界面

遵循 `web/DESIGN.md`：会话页候选用户可发现的「查看背包 / View inventory」入口，不隐藏于日志，不依赖模型或操作授权。手动打开或刷新各取一次；页面内只读清单，双语、物品常用名和数量、可辨识 ID 兜底、核验时间和覆盖范围，明确“上次核验快照”而非实时；加载、确实为空、未知/部分不可核验、失联和无权区分，不展示 JSON 或旧数值。现有背包总数也不应在刷新失败等情况下误呈当前。

变体只放独立瞬态状态；校验响应形状、同响应 revision/总量/新鲜度与当前角色世界连接身份，拒绝乱序回填。刷新开始先清旧清单；失败、401/403、常规 refresh 失败、SSE 失联/gap/重启、切换身份/代次、状态不可信、总数冲突、停止、收起、离开或过期立即清除，失效后即使恢复也必须主动再取。自请求开始最多展示 10 秒（非帧有效期延长；后端仍按现有 500ms 验帧），超时迟到不可恢复。禁止本地持久化、进入对话或模型。

## 验收

独立证明授权和同帧投影、无额外读写与默认路径不扩散；尽可能用离线候选入站包，经既有投影到受保护接口，明确每个替代接缝。真实浏览器检查窄/宽/低高/大字和双语，验证迟到、换代与状态清除。实机必须另获授权，按第七场后的核验单用同角色、世界、连接、时间窗独立服侧前后逐槽、位置和相关世界投影对照，缺样未知。
