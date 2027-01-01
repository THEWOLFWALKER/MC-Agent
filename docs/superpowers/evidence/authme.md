# AuthMe：指定 Paper 上已安装，见到启用，尚未验证登录

2027-01-02（UTC+8），按[专服计划](../plans/2027-01-02-authme.md)仅维护指定 Paper 26.1.2 #74（Java 25）。未启动原静态服务，未连接原版服。未发布、未改变产品的登录能力。**没有玩家连接；正常注册、再次登录以及 MC Agent 自主认证均未验证。**

| 问题 | 观察 | 不能推出 |
| --- | --- | --- |
| 插件是否放好 | 停服备份全部 712 项，逐件比对，含内链和命名管道。预置依赖，关闭本实例 bStats，新增官方原件及独立被动见证插件。写后整树 1061 项与预期相符 | 静态服务可用 |
| 是否实际执行 | 私有网络、相同服务用户与存档的一次性空服，见到版本、加载、成功启用、依赖见证启动和完成启动 | 无错、持续可用、完整隔离或获准登录 |
| 是否安全关停 | 收尾路径在同一归属和唯一回环监听下取得一次新鲜零人回答，正常停服、三维保存，等待结果 0。最终账户进程、宿主端口占用均为 0；原静态服务仍 inactive/success；备份重核相符 | 监督程序通过；其实际退出码为 **1** |

## 来源与核验

[官方发布](https://github.com/AuthMe/AuthMeReloaded/releases/tag/6.1.0)的 [Paper 资产](https://api.github.com/repos/AuthMe/AuthMeReloaded/releases/assets/916809415) 1,185,493 字节，SHA-256 `5fcab1fe8c3bc367880c7d4c2d10788c5e654963f51e3e807acb3ada0d60ce07`，6.1.0-b2795。按 [Paper 库加载方式](https://github.com/PaperMC/Paper/blob/ver/26.1.2/paper-api/src/main/java/org/bukkit/plugin/java/LibraryLoader.java)在启动前核 15 项直接依赖，使用 [Maven Central](https://repo.maven.apache.org/maven2/) 的 68 个 POM、35 个 JAR 及对应 SHA-1 旁件（含父项、BOM 和版本分支）。均查官方 SHA-1，38 项另核官方 SHA-256；清单含本地 SHA-256，非签名证明。原有两个同路径文件经核一致；新增 204，未替换原缓存。结束时清单仍匹配。实际见到 33 条库加载记录，不表示所有预置项均被执行。

## 单场失败与退出

启动和停止由独立监督进程控制。原静态服务不动；隔离单元使用同一 Java 命令及工作目录，另以清空的环境显式指定 PATH、语言及 Maven 源。归属核对含调用、PID 及启时、专属账户、服务控制组（cgroup）、可执行程序、工作目录、输入管道、世界和网络命名空间。监督开始后 1.908 秒触发严格失败：私有 `/run` 非空。此前已见独立网络命名空间、仅回环和预期环境，但未完成文件套接字隔离核验。**非空的内容与影响未知**，不能倒推外联成功，也不能证明没有出口。没有重启或事后放宽条件。

按同一调用、单元、PID 筛出 229 条日志，以下为从 0 起的行序号；独立复核使用脱敏标签而非原始内容。96、114、119：AuthMe 版本、启用与成功启用；120–121：依赖见证启动；133：服务完成启动。出现 PacketEvents 警告、Mojang 公钥及 Paper 版本查询问题、GeoIP 的 Downloading 提示及缺配置、缺文件等；`ERROR` 4 条、`Exception` 5 条（标签可重叠）。[GeoIP 服务](https://github.com/AuthMe/AuthMeReloaded/blob/6.1.0/authme-core/src/main/java/fr/xephi/authme/service/GeoIpService.java)的提示不等于下载成功。即便排除 `/run` 断言，也没有通过严格日志和两次零人门。

189：唯一一次零人；191：正常开始停止；194–195：见证结束、AuthMe 禁用；200、207、214：同一存档主世界、下界、末地保存；221–224：三份区块保存和全部维度完成。不混入启动时较早的一轮保存。监督约 16.8 秒走兜底发停，约 21.8 秒记录进程退出并复核备份，未见残留服务控制组或仍处于该网络命名空间的进程。监督失败状态保留；没有删库、回滚世界或用另一场覆盖。本次是控制验证失败，未见插件本身未能启用的证据，未擅自卸载。

## 为什么不提交身份凭证

白名单只有获准非 OP 测试角色。仅比较生成配置的预定非秘密项：SQLite、注册开启且强制、密码加确认、会话恢复关闭、单会话限制开启、加入前与加入后表单均开启。配置不证明任何连接收到表单。未创建测试凭证或检查账号库。首先空服门未过；其次，[公开 API](https://github.com/AuthMe/AuthMeReloaded/blob/6.1.0/authme-core/src/main/java/fr/xephi/authme/api/v3/AuthMeApi.java) 的 `isAuthenticated` 需要真实 Player；预加入尚无实体，不能把缺失当成 false。冷启动、已注册与否、[禁用会话恢复](https://github.com/AuthMe/AuthMeReloaded/blob/6.1.0/authme-core/src/main/java/fr/xephi/authme/service/SessionService.java)也不能代替该连接的认证前样。客户端看到[表单](https://github.com/AuthMe/AuthMeReloaded/blob/6.1.0/authme-paper-common/src/main/java/fr/xephi/authme/listener/PaperDialogFlowListener.java)或发送回应都不是独立服侧证明。故到此止步。不改变认证策略，不执行密码命令或绕过登录，不在不确定状态重试。未来须先单独验证隔离条件与无玩家退出路径，另行审定真正可取的认证前后证据；原窗口不可重放。
