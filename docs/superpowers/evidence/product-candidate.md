# 显式 26.1 协议玩家：产品入口与独立观测

## 首次只读产品会话

2027-01-01（UTC+8）17:00–17:02，固定提交 `83040f31e30db8d4b08104cb6a308016b6f0e8a4`，干净 `git archive`，Node 22.23.4 编译。使用既有 `serve` CLI、`createRuntime` 和配对的 ControlService。显式 profile `minecraft-26.1-candidate`；普通离线玩家、独立可信锁安装（Mineflayer 4.39.0、协议 775、数据版本 4786）。入口仅连接本机受控转发，未向产品提供服务端控制权、观察器、实验密钥或模型凭据。用户配置的世界名是本地隔离作用域标签，不是由服务器证明的存档标识。没有接通正式游戏版本的通用控制门。

- 空服预检：同一专服原版森林存档，Normal、无 OP、自然时间，开服游戏时刻 73863。起点为[探阶归来](p4-survival-smelt.md)的实际存档。
- 经配对鉴权读取 `/api/v1/status` 两次：`running`、`observed-server`、`3d`、`current`、`gap:false`，revision `4973` → `21015`。坐标 `(-2.394383441674902,97,11.450681655782624)`；姿态标记 `client-feedback`，不是服务器权威位置。库存 88，执行数 0。`/api/v1/capabilities` 的 profile 和 runtimeProfile 均为候选，`inputsEnabled:false`，技能只有 `observe_ui`、`wait_for_condition`。
- 另一观察者独立从专服读出：前后仅该角色在线，游戏 tick 74573，坐标与产品一致。热栏依次为木镐（损耗 3）、土 8、落叶 1、石镐（78）、石镐（0）、圆石 64、火把 2、圆石 3，背包槽 9 板 2、槽 10 棒 5，合计 88。这里是**服侧独立逐槽核对**；这场产品仅通过状态 API 读总量，未用模型或 `get_inventory` 调用作证明。
- CLI 正常关停，关闭私域转发，确认无人后专服保存退出，17:02:03 全维保存。与上次停服同一白名单字段导出逐字节一致；未声明完整存档逐字节相同。独立观察仅为外部验收，产品不接入命令管道。

## 启动与授权

候选必须显式使用 `serve --db <持久库> --config <私有配置>`，保持本机配对。配置需要上述 profile、`targetHost` 为 IPv4 回环、非特权 `targetPort`、`allowMinecraftUpstream:true`，以及 `candidate` 中受信独立 `npm ci` 安装的绝对根目录 `root`、获授权玩家 `username`、世界隔离标识 `world`。未指定采集预算时只读。独立安装树只做版本门控，不是任意 JavaScript 的安全沙箱；不可用他人提供的未受信目录。默认 profile 不改变，模型网络开关独立。账号锁覆盖同一安装中的同一身份；服务端安全边界仍须由操作者保障，不替代白名单或鉴权。

首场已使用账号独占锁；后继将持久库原有 `RuntimeOwnershipLock` 前置至建立连接之前，由 `createMinecraftRuntime` 将同一把锁交给普通工厂生命周期。锁已占用时连接函数零调用，启动异常释放，可再次打开同一库。回归测试 `tests/integration/mc-live-candidate.test.ts`。以上不等同于模型实测、采集成功、正式模拟外合成能力，亦不覆盖 Paper、资源预算或通用上游准入。
