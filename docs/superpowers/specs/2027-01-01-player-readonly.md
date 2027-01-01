# Task122 · 给独立角色提问，不授权游戏操作

依据 task120 及市场补记，目标用户是使用独立协议角色的获准私服玩家。让他用现有网页问“背包里有多少橡木木板？”或“附近脚下是什么方块？”，不给坐标、答案、工具或挖掘预算。原版手动与本地背包直查在无需外发时更合适。此阶段不做采集、重连续做、桌面和更多模型。离线实现；不授权真实安装、登录、游戏数据外发、模型探针或真实凭据访问。

## 服务开关和隔离

新增显式 `serve --player-readonly --api-key-file <external-file>`，只在现有有效 candidate 26.1、持久库、配对回环、`allowMinecraftUpstream:true`、`allowModelNetwork:true`、maxDigs=0、无 approach 下准入。不得同时指定通用 provider/model/baseUrl/内联 key、额外 origin 或夹具；不继承模型环境密钥。沿用已有 READONLY_PROVIDER 固定 openai / deepseek-v4.1-flash-1214 / https://laneai.dev/v1 和严格外部文件、TLS、代理预检，登录前失败即停。此模式传给游戏 runtime 的 model 网络关闭，无通用模型 provider；原 message/goal 不得成为旁路。不开新开关不改变原行为。权限不是用户已批准真实外发的证明。

`createControlServer` 新选项 `playerReadonly?: ReadonlyModelOptions`，不接受任意外部 transport。仅该模式 `GET /api/v1/config` 增 `playerReadonly:{provider:'openai',model:'deepseek-v4.1-flash-1214',endpointHost:'laneai.dev'}`，不含密钥、路径。新增独立 `POST /api/v1/player-readonly` 仅同源配对 cookie + CSRF，显式拒绝 Authorization、开放模式、异源、额外 query；no-store，禁止写入回执、事件、checkpoint、模型记忆。严格 JSON `{requestId:string(UUID),question:string(trim非空≤1024 UTF8字节),allowDisclosure:true,context:{serverProfileId,accountId,worldGenerationId,dimension,connectionEpoch,bodyEpoch}}` 六值皆非空字符串，服务端精确核验，不接受其他字段。每服务仅一问在途，同会话 requestId 防重放（有界，满则拒绝而非淘汰）。响应 `200 {state:'answered',text:string,reads:('inventory'|'world')[],requests:number}` 或 `{state:'unknown',code:string}` 固定枚举错误，不透传异常/原文。无权限、失联和不可用返回适当非2xx。中断、停止、重新配对或会话过期须废弃回复并阻止后续请求。

CLI 在通用密钥读取与 provider 必填判断之前分流，不接受环境模型凭据回落。静态根必须为可信构建目录；凭据文件不得在静态根内，按真实路径检查，包括入口软链接。`createControlServer` 自行复核完整 RuntimeAssembly、真实 candidate 配对、无输入预算、无通用 provider、固定回环、配对、无额外 origin/hosts；不能仅凭 options 或 ControlService 宣告启用。服务端校验精确同源、Httponly session 与 CSRF；浏览器只有 cookie 无 CSRF 时提示重新配对，不能把 config.pairing 当作就绪。捕获该代控制 abortSignal；服务 preClose、请求断开或 reply.raw 提前关闭、session 到期定时器、暂停/停机均立即 abort，清理监听器，恢复不能复活旧请求。

## 正式只读路径

控制层用当前服务 `abortSignal` + HTTP 断开、配对有效门；仅运行中未暂停/停止、无输入、真实 approvedMinecraft 配对、observationAvailable、minecraftReady、同绑定 currentBodyObservation 与 minecraftBinding，无缺口和过期。每次发送前、工具执行及终答前复核，换代、无样或过期即停；不能用新帧给旧结果续期。使用 `createBodyReadonlyFrameSource` 及 `runReadonlySession`，不走通用 loop/router，不读取地点、历史、目标、动作、GUI 缓存或 craft。暴露且只暴露 get_inventory 与 query_local_world；调用由模型自由选，首轮只给问题、固定只读指令和工具；每次至多一个调用。只转发已请求的最小投影：完整持有物 ID 与数量，或维度、姿态位置朝向和半径至多4的至多64个已观测格（未列为未知），不发身份、epoch、槽细节。未核验库存、无有效世界事实、无成功读取的猜测、禁用调用、混批、异常参数、重 ID、无终答均 unknown；自由文本标为模型回答，不判定语义正确，更不作为行动证据。每题独立不带历史。

传输复用104固定配置/原始 envelope 与 usage 检查；每次重新核验外部文件及传输安全，禁止重定向和隐藏重试。最多3 POST，30s/次、总60s，32KiB 真实序列化请求、64KiB 原响应、归一化输出 2KiB、输入/输出 32768/2048 tokens。检查原始 ID 与实际后继配对、词法参数仅 JSON 空白 + `{}` 或 world 唯一 `radius` 整数1..4。停止不重试；外部 AbortSignal 到达 Fetch。系统不承诺撤回已发内容。

每次携带工具结果的后继 POST 在文件和传输检查之后复核待发送原样本年龄 ≤500ms，不可换样续期（含同作用域换帧）。请求一旦发出，该样本成为历史；允许模型 >500ms 才答复，返回前仍需新的可信当前帧、同身份及无已知中断。不能用回复证明当前库存。测试 501ms 阻塞拒绝转发、慢终答同身份允许、换代或暂停后恢复仍取消。

B 可扩展既有只读 source 的本地回调，捕获工具所用原帧，严查 113 的逐槽与总量、原帧年龄/当前 revision/绑定。仅在待发后继存在时要求工具原样本仍有效；同版本新 peek 不代替原年龄。源对象不序列化；unknown/失败/禁用调用不再 POST，第 3 次回复若仍请求工具不再执行；只发最近一个批次，reads 仅标实际已发送的合法结果。C 在新模式 commands 解析后派发前拒绝 message、goal.* 等旁路，不依赖通用未配置。原控制生命周期接口保留。

## 页面与验收

一次外发许可明确涵盖**两类**数据，不是意图分类。发送前须明示：问题原文（不保证用户自填身份脱敏）；即便只问背包仍可能传完整物品 ID/数量、维度、绝对位置和朝向、附近已观察格（每次≤64格，半径≤4）；最多 3 次模型请求、2 次读，可能计费；取消不能撤回已发内容。模型回复只渲染为不可信纯文本，禁止 Markdown 资源、自动打开网址或转入通用消息。

会话页双语入口，仅配置新模式才启用，不能依赖游戏写预算和普通 model connection.key。说清独立角色、26.1、已配对、状态/缺件、只读无操作、外发给谁、费用和发送字段；默认不勾，每问显式许可，改题/发送/撤销/失联即复位；查询中可取消，不自动重发。禁止通用消息回退；本地直查保留。代际/身份、流中断、缺口、普通刷新失败、切页、关闭、暂停、重启、鉴权变化时同步废弃许可、在途和旧答复；恢复重新确认，无持久化。成功回答标明模型回复、实际读取种类、有限范围和非结果保证。历史读操作完成后显示，不称持续当前。遵守 web/DESIGN.md。

独立离线验收须包含实际构建网页→配对与受保护 HTTP→产品控制链→候选解码入站夹具→真实只读会话→拦截外发的模型替身；端点不得外联，不增加生产测试钩。两题均核对合成事实、实际请求次数与范围、零写、原生无模型禁用、拒绝与断连反例。真实模型决策、真实结果与竞品比较均未测；若有泄漏、越界或重复请求立即阻断。正式实机另授权，独立服侧同角色、世界、维度、连接、时间窗前后逐槽和位置、相关方块/支撑/掉落核验，缺样 unknown。
