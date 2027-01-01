# 一次提案：非流式工具索引与空推理字段（2027-01-02）

**这是严格接收器的离线对照，不是网关抓包，也不是既往故障归因。** 测的是本项目 `deepseek-v4.1-flash-1214` 固定请求在假传输返回不同合成字节后会怎样；没有调用真实模型、授权游戏动作或改变接收条件。

## 公开资料的差异

- DeepSeek 的[创建对话补全](https://api-docs.deepseek.com/api/create-chat-completion)非流式工具结构未列工具 `index`，流式增量工具有索引。[思考模式工具示例](https://api-docs.deepseek.com/guides/thinking_mode) Turn 1.1 / 1.2 打印的非流式对象却带工具 `index=0`；示例打印不是原始 HTTP 字节。
- Vercel AI SDK [`@ai-sdk/deepseek@3.0.105` 非流式样例](https://raw.githubusercontent.com/vercel/ai/%40ai-sdk/deepseek%403.0.105/packages/deepseek/src/chat/__fixtures__/deepseek-tool-call.json) 是另一个模型 `deepseek-reasoner`，含外层选择索引、工具内层索引和字符串推理。对照[类型](https://raw.githubusercontent.com/vercel/ai/%40ai-sdk/deepseek%403.0.105/packages/deepseek/src/chat/deepseek-chat-api-types.ts)与[实现](https://raw.githubusercontent.com/vercel/ai/%40ai-sdk/deepseek%403.0.105/packages/deepseek/src/chat/deepseek-chat-language-model.ts)：非流式对象未严格禁止额外键，结果会拆分推理、文本与工具，不能用其转换后对象代替本项目待验输入。
- `openai-python` v1.109.1 [非流式工具类型](https://raw.githubusercontent.com/openai/openai-python/v1.109.1/src/openai/types/chat/chat_completion_message_function_tool_call.py)与[流式分片类型](https://raw.githubusercontent.com/openai/openai-python/v1.109.1/src/openai/types/chat/chat_completion_chunk.py)也不相同；[自动解析](https://raw.githubusercontent.com/openai/openai-python/v1.109.1/src/openai/lib/_parsing/_completions.py)还有自身对严格函数和结束原因的限制。类型里未列某键，不能证明线上不发该键。

以上均**不是**本项目通过 LaneAI 使用该型号的同版本非流式契约。未复制第三方样例内容，未套用 SDK 的放宽、投影或补值行为。

## 复现及结果

Linux / Node 22，已有依赖时运行 `npm run test:offline -- commission-stage.test.ts --minWorkers=1 --maxWorkers=1`。测试在调用前替换全局 fetch，新增对照每次提案仅一次模拟请求，不是远端收件计数，使用假文件凭据。使用原始合成 JSON 而非 SDK 结果；外层 `choices[0].index=0`，空正文、唯一合法工具、空对象参数，分别只变 `choices[0].message.tool_calls[0].index` 和 `message.reasoning_content`。

| 工具 index | 推理 null | 推理空字符串 |
|---|---|---|
| 无此键 | proposed | choice |
| 0 | envelope | envelope |

负控从无工具索引、推理 null 起：工具索引 1、null、另一未知工具键、两个工具均首拒于 `envelope`；仅外层索引改 1 首拒于 `choice`；混入非空正文为 `semantic`。新增 10 行各检查原始处理结果及首拒阶段，共 20 个断言用例，连同原对照共 68 例通过。失败对外仍为统一错误，不泄露响应，无补发；停止或撤权、无流、断流、超限不能补猜阶段。`proposed` 只指结构可接收，不能证实理解、批准、送达游戏或产生效果。

## 下一步与停止条件

既往没有记录的阶段不能补查。优先索取同版本网关的正式非流式契约；若无契约也无新的可区分证据，到此停止，不猜模型参数、不去掉额外字段、不以失败重试。若将来另有明确许可并通过最小披露审查，只在无游戏、无执行工具的隔离台用新合成输入、原请求单次运行，原错误捕获点仅对仍获授权且分类为 `response-invalid` 的原错误对象读取既有进程内阶段，最多报告固定首拒阶段或未知；不收内容、字段、计数、摘要或日志，不新增产品接口。`envelope` 不能证明是工具索引（型号、用量、数量等也可能）；`choice` 不能证明是推理；`semantic` 不能证明意图。若无许可、失权、未知或层次仍不足以区分，不再探测。
