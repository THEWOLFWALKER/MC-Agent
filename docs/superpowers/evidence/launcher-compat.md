# 启动器、协议玩家与版本核对

## 为什么不能把 PCL / HMCL 的游戏目录交给 `--root`

这条背包入口启动的是独立协议玩家，不是桌面客户端。`--root` 要的是管理员按原锁提供的 26.1 候选运行环境，不是 `.minecraft`、实例目录、模组包、游戏 JAR，也不是 MC-Agent 的源码目录。没有候选安装就先用 `node first-bag.mjs --check-build` 检查应用包。不要移动或改写游戏文件、复制启动器登录信息、替换锁或借用本机账号缓存。

首次 `--init-state` 先检查拟建位置与父目录，再在建档**之前**复用候选锁、清单和所需入口文件检查，不执行这些入口；前置安装检查不通过就不为它创建空档。此处假设受信任的本机目录没有被并发篡改，检查与创建不是原子事务。随后重新检查新档位置并独占创建，原建档后检查、预览及启动校验仍独立执行。若已经提示目录创建成功，后续失败仍应保留目录并去掉初始化参数，不要重复建档。此次没有更改旧档恢复规则，也没有解决净机候选安装来源问题。

## 可合法利用什么

- 用户继续用自己的 [PCL 2.100.0.0](https://github.com/Meloong-Git/PCL/releases/tag/2.100.0.0) 或 [HMCL v3.17.3](https://github.com/HMCL-dev/HMCL/releases/tag/v3.17.3) 管理客户端。核对时看基础游戏版本与加载器，而非显示名。PCL 的[版本解析](https://github.com/Meloong-Git/PCL/blob/2.100.0.0/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModMinecraft.vb)与 HMCL 的[实例声明](https://github.com/HMCL-dev/HMCL/blob/v3.17.3/HMCLCore/src/main/java/org/jackhuang/hmcl/game/GameInstanceManifest.java)涉及继承和补丁，改名实例的 `id` 不是可靠版本证据。[mrpack v1 格式](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack)中的 `dependencies.minecraft` 是包声明，`versionId` 是包版本；都不能证明运行中的服务端协议。本次不扫描目录、不导入整合包、不代启或接管会话。
- [PCL 该版许可说明](https://github.com/Meloong-Git/PCL/blob/f13b0f8fbc796654b98e92bc7761076524ea5893/LICENCE)不等于对任意复制或捆绑的批准。独立的 [MeloongCore](https://github.com/Meloong-Git/MeloongCore/blob/00a88cc79ae6518e61397bedb987a74684d06b1d/LICENSE.txt) 为 Apache-2.0，不能反推启动器整体许可。[社区版](https://github.com/PCL-Community/PCL-CE/blob/4deb50b70549534392991a32f63cb2aa6743e2d0/LICENSE)亦有目录例外。
- [HMCL 该版许可](https://github.com/HMCL-dev/HMCL/blob/b81196481bdbc4d1efe5c7dcb5fe5ab0dc35d6ce/LICENSE)及[文件头规范](https://github.com/HMCL-dev/HMCL/blob/b81196481bdbc4d1efe5c7dcb5fe5ab0dc35d6ce/config/checkstyle/license-header.txt)包含 GPL 与额外条件，不能视为链接豁免。修改版分发、组合作品许可、对应源码、署名及第三方资产需逐件复核。本次只采用公开接口事实，不复制、链接或分发启动器实现、资源或依赖。

## 不把 26.3 的动作序数套到 26.1

[Mineflayer 4.39.0](https://github.com/PrismarineJS/mineflayer/blob/4.39.0/lib/version.js) 与 [minecraft-protocol 1.68.0](https://github.com/PrismarineJS/node-minecraft-protocol/blob/1.68.0/src/version.js) 的版本表不能证明 26.3 可用。[Mineflayer #4146](https://github.com/PrismarineJS/mineflayer/pull/4146) 讨论挖掘完成序数变化，作者未验证旧版；而当前适配器自行写动作，不会自动继承插件修改。

独立交叉核对：MCProtocolLib 同一提交的 [26.1 / 775 编解码器](https://github.com/GeyserMC/MCProtocolLib/blob/6f1602fd47226222cfc510b7a86fbb9be58bc0ed/protocol/src/main/java/org/geysermc/mcprotocollib/protocol/codec/MinecraftCodec.java)、[动作枚举](https://github.com/GeyserMC/MCProtocolLib/blob/6f1602fd47226222cfc510b7a86fbb9be58bc0ed/protocol/src/main/java/org/geysermc/mcprotocollib/protocol/data/game/entity/player/PlayerAction.java)与[按序号编码](https://github.com/GeyserMC/MCProtocolLib/blob/6f1602fd47226222cfc510b7a86fbb9be58bc0ed/protocol/src/main/java/org/geysermc/mcprotocollib/protocol/packet/ingame/serverbound/player/ServerboundPlayerActionPacket.java)，以及 [PacketEvents v2.15.1 跨版映射](https://github.com/retrooper/packetevents/blob/v2.15.1/api/src/main/java/com/github/retrooper/packetevents/protocol/player/DiggingAction.java)。26.1 开始、取消、完成、释放使用对应 0、1、2、5；**3 是丢弃整组，不是完成挖掘**。后者显示 26.3 对应 0、2、3、6。保留现有 26.1 的 0→2，不改值试探，不升级或自动降级。

以上是版本化公开实现的静态交叉核对，不是官方抓包、实服验证或新动作授权。版本、数据、注册表、物品组件、动作编码、安装来源与锁未逐项复核前不得开放其他版本。实际效果仍需另行授权的、同一角色与连接代次的独立服侧前后证据。
