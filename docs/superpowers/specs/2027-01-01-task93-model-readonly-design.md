# Task93：真实模型只读会话设计

> 本阶段仅批准离线实现与验证。下文的联网、游戏上下文与服务器观测是后续独立验收门，不代表已执行或已获本阶段授权。

## 目标

在明确授权 `allowModelNetwork` 且显式提供 provider、精确模型 ID、API endpoint 和外置 key file 时，让 DeepSeek OpenAI-compatible provider 能在 MC 候选 body 上执行**只读**模型回合。模型只可调用 `get_inventory` 与 `query_local_world`；工具输入必须从当前 producer-stamped、可信且同 epoch 的候选观察派生。离线阶段需证明配置 fail-closed、认证/网络/超时错误不伪装成功、scripted/injected provider 不冒充真实网络 provider、模型生成的任何写工具意图被拒绝。未经真实独立会话的外部证据，不称真实 provider 成功；未经服务端前后观测，不称游戏世界未改变。

## 非目标与安全边界

- 不启动 Minecraft、不登录游戏、不发送任何游戏上下文或个人数据，直到专门真实请求门批准且证据准备完成。
- 不提供 `start_skill`、`execute_code`、采集、移动、聊天、GUI/控制权或其它写/控制写工具。只读入口与完整 AgentLoop 分离，不复用默认工具表。
- 不读取/发现/回显宿主密钥；仅接受显式路径，key 内容不得入 argv、仓库、日志、证据、错误消息或模型上下文。
- 未显式授权、缺 key、缺/不精确 model/base URL、注入脚本 provider、离线/超时/401 等均拒绝或返回明确失败，不能返回正常答复冒充模型成功。
- observation stale/gap/unknown、候选帧缺失、epoch 改变时不发送旧状态；材料来源使用 `minecraftInventory(frame)` 权威候选投影，unknown 不变成空/零。

## 设计

新增独立只读会话入口与专用工具注册表，尽量复用现有 `ProviderSession`、canonical OpenAI-compatible provider 和 task87 `createModelContextProvider` 的可信帧/具名库存投影。ProviderSession 的 tool schema 只列两项；执行器另用独立精确 allowlist 与严格 Zod args schema 做第二层拒绝，不走 `ToolRouter.invoke` 的广泛工具分发，不复用完整 AgentLoop/defaultTools。工具响应只能读取新鲜的 producer-stamped candidate frame，按问句投影有限字段，不读取回执/历史猜测当观察。服务方声称 deepseek-v4.1-flash 上下文窗口为 1M tokens；这仅记录为服务配置能力，绝不据此传送完整历史或全世界数据。采用保守固定输入上限 32K tokens（系统/工具 schema/当前可信帧/用户当前问题合计）、输出上限 2K tokens、最多 3 次 provider 请求、单次 30 秒与全会话 60 秒 wall-clock/AbortSignal 预算，并以序列化字节界限做本地 fail-closed；服务端不接受超大上下文不影响本地短输入。每轮均重验 observation/body binding/epoch，变化即终止，不再 dispatch。provider 配置固定 OpenAI-compatible wire format、base URL `https://laneai.dev/v1`、准确模型 ID `deepseek-v4.1-flash-1214`，不允许用户覆盖工具策略或模型限制；显式 `allowModelNetwork=true` 和 `--api-key-file` 外部私密文件必需，默认不构造网络 transport。`FetchTransport` 使用既有网络 gate、redirect:error 和 abort。只读会话不初始化会写 goal/execution/receipt 的 runtime；不把完整玩家输入、候选帧、响应或 key 写入普通日志、持久历史/SQLite。传输日志仅有非敏感摘要和错误类别；为真实请求约束 TLS 证书验证、HTTPS endpoint 精确主机、重定向拒绝；代理走 Node 明确配置环境且默认禁用/拒绝不可信代理（如实现无法可靠约束则 fail closed）。

**入口建议**：增加独立的 `model-readonly` 命令（与既有 `serve` 路径分开），但离线第一阶段仅验证解析与构造门禁，不执行任何请求。确切 CLI 形态以计划为准；不能把既有全能力 `serve` 作为只读入口。

## 验收

1. 离线负控：默认不开网；无 allow flag、缺 key 文件/权限不符/空凭据、缺 model/base URL、scripted/injected provider 均失败，fetch 不调用且不登录候选 body。
2. fake HTTP 传输负控：401、连接拒绝、断流、超时/AbortSignal、截断/格式错误结果均明确失败；没有成功答复或成功状态。
3. 工具执行负控：仅两只读工具被暴露；`start_skill`/`execute_code`/未知或伪造调用在 provider response 后由只读执行层拒绝；body 写 adapter spy 零调用；同一回合若仅拒绝调用，必须仍完成 canonical tool-result 配对或明确 fail-safe，不造成下一轮工具开放。
4. observation 负控：无帧、stale、gap、binding/epoch 变化不注入旧 inventory/world；材料 unknown 明确呈 unknown；库存来自 candidate WeakMap 投影。
5. 真实模型请求另立门：使用已确认精确 ID `deepseek-v4.1-flash-1214` 与经明确授权的外部私密文件（不发现、不显示内容、不复制），无 Minecraft 连接、无游戏上下文、无工具定义，发一个最小安全的独立请求并记录 provider 请求/成功响应结构摘要与实际 response ID（仅在可安全记录时），只记 host/model/时间/状态/延迟/响应结构且不记正文、token 或 Authorization。真实请求证明只限模型 provider，不证明工具调用/模型对游戏的响应。
6. 游戏上下文和只读工具验证需要单独、安全配置后的真实会话门及服务器侧前后证据。仅本地模拟/回执不能证明候选 server 未变；当前不接入游戏，不把 provider probe 伪装成游戏实测。

## 现状依据

- `src/providers/index.ts#createConfiguredProvider` 已有 `allowModelNetwork` + `apiKey` + `model` gate；真实 fetch transport 对 injected transport 标记 offline。
- `src/providers/session.ts#ProviderSession` 支持 canonical tool pairing、abort、context budget 与 model context。
- `src/agent/model-context.ts` 已通过 producer-stamped observation 和 `minecraftInventory(frame)` 提供有界真实候选库存摘要；tool reads 需继续对 live frame 校验。
- `src/agent/router.ts#defaultTools` 包含大量非只读工具，因此不可复用。
- `src/cli/main.ts` 已有 `--api-key-file` reader，但当前只校验非空，不校验 owner/mode/symlink；本任务独立 key reader 必须 lstat/no-follow，要求当前用户 owned、mode 0600（或更严）、普通文件、拒绝 symlink，读取后不回显。不得照搬其宽松 reader。
- Task87 commit `c0572bd79adff566ab1c5ac52a8d200390bdf286` 与完整离线/Web/Chromium批次通过；这不构成本任务真实模型或实机证据。
