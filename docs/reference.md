# dsh-rtk-workbench 参考手册

> 本文对应 1.3.3；已发布版本以 npm / GitHub tag 为准。

适用：DSH `0.2.x` 与 `0.3.0-rc.4`（见下方声明范围；发布目标以 `dshTarget` 为准）、rtk `1.4.0`、Node `^22.19.0 || >=24`。安装后需要重启 `dsh web`（bundle 变更不是刷新页面）。

## 1. 安装与验证

```sh
dsh plugin --profile <profile> add dsh-rtk-workbench
```

装完重启，然后：

```
/rtk status     # 二进制、来源、pipeline 健康、开关、本会话省量
/rtk doctor     # 深度自检：版本、pipeline、一次真实往返、recall、trust
/rtk tools      # 每个可见工具如何被识别（规范名 / 别名 / 显式配置）
```

`binary` 行写明来源：`bundled`（随包二进制，推荐）、`path`（PATH 上的 rtk）、`config`/`env`（显式指定）。解析顺序：`rtkPath` → `RTK_BIN` / `DSH_RTK_BIN` → 内置平台包 → PATH 上的 `rtk`。

## 2. 命令参考

| 命令 | 作用 |
|---|---|
| `/rtk status` | 二进制与来源、探测结果、版本、recall 库状态、pipeline 模式与健康、改写/压缩/说明开关、已打补丁的工具、本会话省量与跳过原因 |
| `/rtk stats [--json]` | 本会话完整报告：压缩次数、输入/输出 UTF-8 字节、净节省（可为负）、旧口径标识、耗时、按工具拆分、改写次数与回退、学习到的禁用动词、错误计数 |
| `/rtk tools` | 工具识别明细：`canonical`（官方名）、`alias`（如 `ops_bash`）、`explicit`（仅被显式列出） |
| `/rtk explain <命令>` | 为什么这条命令会/不会被改写：本地预过滤（方言、排除表、熔断、`command`/`builtin`/`exec` 跳过、Windows grep 反斜杠风险）+ `rtk hook check` 的正式判定 |
| `/rtk doctor` | 逐项自检：二进制、`pipeline show/validate/status`、`methods`、`trust`、`hook claude` 往返、recall |
| `/rtk gain` | 转发 `rtk gain`：rtk 全库统计（不是本会话）；本会话请看 `status` 的 `session` 行。插件在输出末尾追加一行口径提示（当前内置 rtk 的 shadow/headline 已知偏差；实测确认消除前不移除） |
| `/rtk recall <hash\|last>` | 在宿主进程里恢复 rtk 省略的原文（模型 shell 被沙箱隔离时用它）；`last` 复用本会话最近一次的 hash，只有落盘路径时报告路径与读取提示 |
| `/rtk on\|off <rewrite\|compress\|ui>` | 开关；`rewrite`/`compress` 只对本会话生效（`/rtk off compress` 可用来排查另一个结果变换器），`ui` 会写回 profile 配置并**持久**（重启后保持），直到 `/rtk on ui` |
| `/rtk help [topic]` | 命令列表；`topic` 可取 `pipeline`、`sandbox`、`recovery`、`config` |

输入 `/rtk ` 时宿主的幽灵提示只列短语法 `help · status · on/off <switch>`；完整子命令见上表或 `/rtk help`。

**界面药丸与浮层。** Web GUI 里插件在输入框下方的 composer dock 行里渲染一个药丸（与宿主的 activity/usage 同一排）——`省 12.4k tok · ↓81%`——旁边是压缩与改写次数（改写为 0 时不显示改写），守卫计数只在拒绝过之后出现。外观与宿主底栏一致：无边框、无底色，主文案用 `label-secondary`，明细用 `label-tertiary`；分隔符 `·` 两侧各留 6px、颜色用 `separator-primary`，与官方读数一致。药丸开头是一个 14px 图标加状态圆点；空间不足时药丸可被压缩，窄屏按三档收敛：≤767px 隐藏「N 次压缩 · M 次改写」，≤480px 只留「省 X tok」，≤360px 有省量时主文案收起，只留图标与圆点（待命/不可用/已关等状态词保留）。三种颜色：正常、警示（`RTK 不可用` 或注入的 pipeline 回退）、灰色（首次探测初始化、压缩已关，或状态路由始终没有应答）；首次探测较慢时显示 `RTK 初始化中`，重试成功后再转绿。点开是浮层，顺序为「健康 → 本会话 → 累计（跨重启）→ 按工具 → 最近事件 → 诊断 → 反馈与导出」；「健康」区末尾有「查看诊断 ↓」描边按钮，点击滚动到诊断区。诊断区默认折叠为「上次自检 · 时间」（请求失败为「上次自检失败 · 时间」；跨天带日期），点开看全文；运行中按钮显示「正在自检…」并提示通常需要几秒，本次成功或失败后自动展开，关闭浮层再开则默认折叠；按钮为「运行自检 / 清除 / 复制自检文本」，复制文本首行是 `自检于 …`。反馈区是「复制状态 JSON」、用途说明，以及「点击此处可查看如何解读这些数据 →」内联按钮打开的抽屉（自检怎么读 / 状态 JSON 是什么 / 为什么显示 0 / 很少 / 常见失败与下一步；Esc 或点遮罩关闭）。「本会话」的跳过原因独立成行，用中文标签加次数显示（太小 10 次 / 文件搜索 6 次 / 已带压缩标记 / 载荷过大 / 被动工具 / 试压不划算），JSON 与 `/rtk stats` 仍用原始 key。药丸在拿到第一份状态之前不显示，但首次请求失败时会显示灰色 `RTK 状态不可达` 药丸，浮层里带错误信息——这样 fail-closed 的路由是可见的，不会看起来像插件没加载。可用 `uiPill: false` 或 `/rtk off ui` 关掉；后者会写回 profile 配置，重启后仍保持关闭。

**零压缩与开关。** 只改写、没压缩的会话里，药丸显示「已改写 N 次 / 本会话没有可压缩的输出」；「本会话」显示「压缩 0 次 · 改写 N 次」，并按有压缩 / 只有改写 / 结果太小 / 什么都没有四种状态给出说明。省量按原始输出 R 到最终模型可见文本 B 的净估算（含改写与恢复提示）；`A = R + 改写标注`，只有 `tokens(A) > tokens(B)` 才替换压缩正文；改写本身的压缩收益仍不计入。净节省为负时药丸显示「多花 X tok」，旧账本（无 `measureVersion`）按旧口径显示并标注。设置 `RTK_DISABLED=1` 后，插件不再自动改写（压缩层仍会尝试；手动 `/rtk` 命令不受影响），`/rtk doctor` 会显示 `disabled   : RTK_DISABLED=1 (automatic rewrite skipped)`。插件启动的 rtk 进程默认带 `RTK_TELEMETRY_DISABLED=1`（关闭遥测）；你自己终端里的 rtk 不受影响。

**统计持久化。** 累计与会话统计都写入 `<DSH_HOME>/rtk-workbench/stats.json`（格式 v2）：会话按最后一次活动保留最近 512 个、超过 60 天自动清理；只记计数、工具名与时间，不记命令原文或输出。5 秒定时刷盘、写失败保留待写并重试，退出时等待在途写完成；新增 `netSavedTokens`/`measureVersion`，旧账本不回算，读取时标记旧口径。宿主重启后，同一个会话的药丸会恢复到重启前的数字并继续累加；`statsPersist: off` 时两者都不落盘。

浏览器半只读一条宿主半挂在该 profile webserver 上的路由：`GET /api/rtk-workbench/status`（只有计数与枚举，没有命令原文、输出或路径）与 `POST /api/rtk-workbench/doctor`（跑与 `/rtk doctor` 相同的自检）。两条端点都经过宿主 client-connection 的准入检查（Host 围栏防 DNS rebinding、Origin/`sec-fetch-site` 同源检查、签名浏览器 Cookie 认证）：未认证的请求得到 401，跨站或不可信 Host 得到 403；拿不到该服务时路由 fail-closed，一律 401。`GET /status` 接受 `?session=<id>` 返回指定会话的快照（未知 id 回 `session: null`）；浏览器半从会话作用域槽位拿到当前会话 id 传参，切换会话时立即重取，快照 key 与当前会话不一致时先显示「读取中」而不是旧会话的数字。headless profile 没有 webserver，这条路由自然不存在。`/rtk doctor` 的 `web route` 行报告当前暴露状态（已认证 / fail-closed / 未挂载）。

`/rtk status` 的 `session` 行示例：

```
session    : 12 compressions 48.2 KB → 9.1 KB (-81%, ~9.8k tok saved), 1.4 s, 3 rewrites
skipped    : size 9, scope 4, ptc 3
learned    : rewrite suppressed for ls
lifetime   : 2 831 compressions, ~1.2M tok saved since 2026-11-05
```

## 3. 配置

所有键都在 `cordis.patch.yml` 里可覆盖，加载期校验，非法值直接报错。

| 键 | 默认 | 说明 |
|---|---|---|
| `rtkPath` | `''` | 显式二进制路径；空 = `RTK_BIN`/`DSH_RTK_BIN`/内置/PATH |
| `rtkSource` | `auto` | `auto` 优先内置；`path` 只走 PATH |
| `timeoutMs` | `2000` | 稳态单次调用预算；超时 = 不改写/不压缩 |
| `coldStartTimeoutMs` | `8000` | 首次调用预算；平台扫描未签名二进制时 2.7–5.8 s 很常见。后台首次探测单独使用至少 15 s 预算，超时自动重试一次 |
| `rewriteEnabled` | `true` | 改写总开关 |
| `rewriteFallback` | `retry` | rtk 自身失败时是否重放原命令（只认 rtk 的失败签名） |
| `rewriteSandboxGuard` | `auto` | Windows 受限沙箱下跳过改写（见 `help sandbox`）；`off` 强制 |
| `rewriteSemanticGuard` | `enforce` | 校验改写结果仍在执行原命令；`off` 直接信任 rtk 的输出。`next build` → `rtk next` 被接受（rtk 会注入 `build`），`python -m pytest` → `rtk pytest` 被拒绝 |
| `shellTools` | `['bash','pwsh']` | 用于识别的 shell 名 |
| `rewriteTools` | `['bash','ops_bash','pwsh']` | 允许改写的工具名；`discoverShellTools` 打开时额外识别 shell 风格名字 |
| `rewriteExcludeCommands` | `['cat','type','bat','less','more','head','tail']` | 永远不改写的命令词 |
| `compressEnabled` | `true` | 压缩总开关 |
| `compressTools` | `['*']` | 允许压缩的工具；`*` = 全部文本结果 |
| `excludeTools` | `[]` | 任何情况下都不碰的工具 |
| `compressThresholdBytes` | `2048` | 全局压缩阈值 |
| `maxPayloadBytes` | `2097152` | 超过就跳过（rtk 的 hook stdin 上限 64 MiB） |
| `compressFileTools` | `false` | 是否也压文件读取工具的结果（默认否：宿主已限长，rtk 的 cap 会截断你要的源码） |
| `compressThresholdByFamily` | 见下 | 按命令首词的阈值覆盖，如 `pytest: 512` |
| `spillOriginal` | `auto` | 把压缩前原文写到会话私有 spill 存储：`auto`（rtk 恢复不可用时）/`always`/`off` |
| `maxSpillBytes` | `1048576` | 超过此大小不落盘 |
| `statsPersist` | `aggregate` | 把累计与会话计数（不含任何文本）持久化到 `<DSH_HOME>/rtk-workbench/stats.json`，重启后累计与本会话数字仍在（会话最多 512 条 / 60 天）；`off` 只留在内存 |
| `uiPill` | `true` | 在 Web GUI 显示省量药丸与浮层；`/rtk off ui` 会写回 profile 配置并持久（重启后保持），`/rtk on ui` 恢复 |
| `awarenessEnabled` | `true` | 注入提示段（只在探测确认 rtk 可用后注入） |
| `denyEnabled` | `false` | 遵守 rtk 的 deny 判定；DSH 无宿主权限规则，默认关 |
| `pipelineMode` | `auto` | `auto` 尊重已有用户 pipeline；`plugin-owned` 总是注入；`user` 不注入 |
| `annotateRewrites` | `true` | 是否加 `[rtk] ran:` 行 |
| `annotateStyle` | `short` | `short` 写裸 `rtk <cmd>`；`full` 带绝对二进制路径 |
| `annotateMinBytes` | `500` | 结果短于此值不加注解 |
| `rewriteCacheTtlMs` | `600000` | 同 `cwd + 命令` 的改写答案复用时长；0 关闭缓存 |
| `discoverShellTools` | `true` | 把 shell 风格的新工具名也当作 shell |

`compressThresholdByFamily` 默认：`pytest`、`cargo`、`docker`、`git`、`npm`、`pnpm`、`yarn`、`make`、`go`、`mvn`、`gradle` 均为 512 B；未列出的用 `compressThresholdBytes`。

`RTK_DB_PATH` 与 `RTK_TEE_DIR` **刻意不覆盖**：`rtk recall` 是模型在普通 shell 里跑的，重定向 tee/DB 会让恢复彻底失效。

## 4. 模型侧会看到什么

- `[rtk] ran: rtk git status`：这条命令被改写成 rtk 形式执行（`annotateStyle: full` 时带二进制路径）。
- `[rtk] fell back: git status`：rtk 自己没能跑起来，插件重放了原命令；该命令词本会话内不再改写。
- `[rtk] <提示>`：rtk 自带的提醒，例如 Read 输出被格式转换（toon/摘要）时警告不要用转换后的文本拼 `Edit` 的 `old_string`。
- `[rtk] original saved: <path> — …`：压缩前的原文落到了会话私有 spill 文件，可直接 `read`/`grep`。
- 结果末尾的 `rtk recall <hash>`：rtk 自己的恢复指针。
- 系统提示里的一段静态说明（只在探测通过后注入）。

## 5. 恢复原文

1. 结果里有 `[rtk] original saved: <path>` → 直接读该路径（沙箱内也可以）。
2. 结果里有 `rtk recall <hash>` → 普通 shell 可读 rtk 库时执行 `rtk recall <hash>`；否则让用户运行 `/rtk recall <hash>`（宿主进程不受沙箱限制）。
3. 记得刚压缩过但不记得 hash → `/rtk recall last` 复用本会话最近一次恢复指针（进程内存，重启后不保留；只有 spill 路径时直接告诉你路径，不读取内容）。
4. 两者都没有且结果明显残缺 → `/rtk doctor` 看 recall 与 pipeline 状态。

## 6. 兼容性

| 组件 | 版本 |
|---|---|
| DeepSeek Harness | `0.2.x` 与 `0.3.0-rc.4`（兼容区间；`dshTarget 0.3.0-rc.4`） |
| rtk | `1.4.0`（内置；`dshRtkVersion`） |
| Node | `^22.19.0 || >=24` |

**已验证宿主。** 每次发布前新增或刷新一行；证据来自该提交上的门禁与实机冒烟。

| 宿主 | rtk | 验证日期 | 证据 | 说明 |
|---|---|---|---|---|
| `0.3.0-rc.4` | `1.4.0` | 2026-12-22 | 1.3.3-test.1 的 win32 fat tarball：typecheck + 343 用例 + build + manifest 46/docs 14/preview + `verify-host`；headless mock：`pwsh` 改写 `git status --short`；非改写大输出 64,137 B → 8,506 B（net 13,908 tok）；web route 已认证 `200`/`OPTIONS 204`/未认证 `401`/跨源 `403`；`/rtk tools` 34 个可见工具（`getAll()`）；`/rtk status` 显示 `patched: pwsh`；`/rtk doctor` bundled rtk 1.4.0、pipeline ok、31 methods、round trip 189 B、recall reachable；`/rtk recall last` 恢复同会话原文 | 1.3.3（2026-12-23 GitHub Release）；L2 在 1.3.3-test.1 候选包上完成 |
| `0.2.2-rc.5` | `1.3.0` | 2026-11-30 | 1.3.2 fat tarball：typecheck + 313 用例 + build + manifest/docs/preview + `verify-host`；headless 改写；命令级 `/rtk tools`（40 个工具、`patched: pwsh`）、`/rtk gain`、`/rtk doctor`（bundled rtk 1.3.0、pipeline ok、31 methods、round trip 189 B、recall reachable）；压缩 `git diff` 49,009 B → 7,448 B | 1.3.2（2026-11-30 发布） |
| `0.2.3-alpha.3` | `1.3.0` | 2026-11-30 | 1.3.2 fat tarball：web/route `200/204/401`；agent 改写；`/rtk tools` 33 个工具（`getAll()`、`patched: pwsh`）、`/rtk gain`、`/rtk doctor`；压缩 49,009 B → 7,448 B | 1.3.2；L2 冒烟，非支持基线 |
| `0.2.2-rc.5` | `1.2.1` | 2026-11-27 | typecheck + 293 用例 + build + manifest 46/docs 14/preview + `verify-host`；本地 tarball 冒烟：带 cookie `200` JSON、未认证 `401` JSON、`OPTIONS 204` | 1.3.1（2026-11-27 发布） |
| `0.2.3-alpha.2` | `1.2.1` | 2026-11-27 | 上游源码核对（alpha.1 移除 `requestRejection`、handler 增加 Peer）；本机 L2 B 步：1.3.1 tarball 带 cookie `200` JSON、`OPTIONS 204`；未认证由宿主返回 `401 plain`；未做完整实机验收 | 1.3.1；alpha.3 后来在 1.3.2 完成 L2（仅冒烟） |
| `0.2.2-rc.5` | `1.2.1` | 2026-11-24 | typecheck + 285 用例 + build + manifest/docs/preview + `verify-host`；`0.2.2-rc.5` / `0.2.2-rc.3` 双基线；Windows x64 测试包 smoke-pack + 用户实机验收 | 1.3.0（2026-11-24 发布） |
| `0.2.2-rc.3` | `1.2.0` | 2026-11-15 | typecheck + 256 用例 + build + manifest/docs/preview + `verify-host`；`0.2.2-rc.3` / `0.2.1-rc.5` 双基线；npm 主包与 Windows fat tarball `smoke-pack` | 1.2.0（2026-11-15 发布） |
| `0.2.2-rc.3` | `1.2.0` | 2026-11-14 | typecheck + 235 用例 + build + manifest/docs + `verify-host`；Windows x64 与 Linux arm64（dsh-go）实机验收 | 1.1.2 |
| `0.2.2-rc.1` | `1.2.0` | 2026-11-13 | typecheck + 225 用例 + build + manifest/docs + `verify-host`；web profile 验收 | 1.1.1 |
| `0.2.2-rc.1` | `1.2.0` | 2026-11-12 | typecheck + 220 用例；`build-vendor` 5 平台 + checksums；基准复跑 | 1.1.0 |
| `0.2.2-rc.1` | `1.1.0` | 2026-11-05 | typecheck + 200 用例；`smoke-pack`；维护者桌面冒烟 | 1.0.0 目标 |
| `0.2.1-rc.5` | `1.1.0` | 2026-11-03 | typecheck + 145 用例；Windows 11 冒烟 | 0.2.0 目标，历史 |
| `0.2.1-rc.3` / `rc.4` | `1.1.0` | 2026-11-01 | M0 headless 实测（退出码、hook 往返、沙箱） | 0.1.x 线，历史 |

**声明范围。**

| 字段 | 范围 | 含义 |
|---|---|---|
| `engines.dsh` | `>=0.2.0-0 <0.3.0-0 \|\| >=0.3.0-0 <0.4.0-0` | 可加载的宿主线（0.2 与 0.3；显式排除 0.4 预发布） |
| `@deepseek-ai/dsh-tools`（peer） | `>=0.2.0-0 <0.3.0-0 \|\| >=0.3.0-0 <0.4.0-0` | 工具运行时契约 |
| `@deepseek-ai/cordis`（peer） | `^4.0.2` | 插件/上下文运行时 |

检查本机或指定宿主：`node scripts/verify-host.mjs`（探测本机）、`--host-version <ver>`（指定版本）、`--self-test`（自测范围匹配器）；逐项校验 `engines.dsh` 与 peer 范围，不匹配时非零退出。

"已验证"指该提交上的门禁全绿，且维护者把打好的 tarball 装进干净 profile、重启宿主后跑过 `/rtk status`、`/rtk doctor`、一次改写与一次压缩；不声称覆盖所有平台 × 沙箱 × 同装组合。

下表描述插件的**可观察行为**。`skipped` 多数是 spawn 之前的拒绝（太小、文件/搜索、已带标记、载荷过大、被动工具）；`noop` 是试过之后 rtk 判断不划算，或压缩正文加提示后的净收益不为正而放弃替换，仍算一次跳过。rtk 起不来、超时或输出无法解析会计入 `errors`，既不算压缩，也不算跳过。

| 环境 | 改写 | 压缩 | 恢复 | 说明 |
|---|---|---|---|---|
| Linux x64/arm64 原生 | 完整 | 完整 | 完整 | 首选：bash 原生、rtk 原生、库可写 |
| macOS x64/arm64 原生 | 完整 | 完整 | 完整 | 同 Linux；单测在 CI 的 macOS runner 上跑，两个 macOS 二进制由 `binary` job 冒烟 |
| Windows + `danger-full-access` | 完整 | 完整 | 完整 | 维护者机器实测；`ls`/`grep` 改写可用 |
| Windows + `workspace-write` | **跳过** | 完整 | spill | 宿主拒绝 rtk 派生子进程（`os error 5`）；`rewriteSandboxGuard: off` 强制并会失败 |
| Windows + `read-only` | **跳过** | 完整 | spill | 同样的拒绝；且没有可写目录 |
| Windows + WSL 作为 shell 后端 | 未支持 | 部分 | spill | Windows 的 `rtk.exe` 在发行版里不可见；建议 `rewriteTools: []` |
| DSH 跑在 WSL（Linux 宿主） | 完整 | 完整 | 完整 | 按 Linux 处理 |

`spill` 指 rtk 自己的 recall 不可达时，原文经宿主 spill 存储落盘并在结果里给出路径。

**共存。** 以别名重新发布的 shell 工具（如 `ops_` 前缀）通过别名表与 `discoverShellTools` 识别；改写调用工具自己的 `execute`，所以其宿主的沙箱语义仍然生效。压缩监听器永远先 `await next()`；若下游真的替换了 `content`（按键值结构判断，等值新数组不算），本层不再压缩或二次改写，只在未压缩正文达到 `annotateMinBytes` 时补独立的 `[rtk] ran:` 块，`/rtk status` 的 `observed` 计数增加，不点名插件。若别的插件持续替换我们的 `execute` 包装，插件在三次之后停止重包并在 `skipped` 里说明。已被宿主 spill 策略替换的结果带标记，不会被再次压缩。`RTK_CONFIG_DIR` 只给插件自己的 spawn 设置（且只在 `plugin-owned`/`auto` 下），用户的 `config.toml` 与 `filters.toml` 从不被覆盖。

**共存矩阵。** "不可"表示两者抢同一个宿主缝，同一时刻只能有一个生效。

| 同装插件 | 结果 | 处理 |
|---|---|---|
| 执行器替换类（`dsh-rtk`、`dsh-bash-rtk`、`dsh-pwsh-rtk-rewrite`） | **不可同装**：都替换 `ctx.shell`，宿主每个 context 只允许一个实现 | 只选一个，其余禁用 |
| `dsh-rtk-bridge`（也包装 `execute`） | 两者争同一个包装；其中一方在三次重包后停止并在 `skipped` 里说明 | 只留一个改写器；看 `/rtk status` |
| `dsh-router-ext-rtk`（短路 `tools/execute`） | 它先改写；本插件看到 `rtk` 前缀就跳过改写，压缩照常 | 安全，只会改写一次 |
| `dsh-token-saver`（在 `tools/post-execute` 裁剪） | 安全：它的裁剪标记会被识别，本层不再动那段文本 | 不会二次裁剪 |
| `billion-context`（折叠旧对话、ACP 标记） | 安全：带 ACP 标记的内容直接跳过 | 无需处理 |

**语义守卫。** 执行改写结果前，插件逐段确认它仍在执行原命令：普通前缀（`git status` → `rtk git status`）、`gradle` → `gradlew` 映射、`next build [args]` → `rtk next [args]` 映射（rtk 的 `next` 固定注入 `build` 子命令，所以没有丢参数）、路径与行数都保留的 `read` 映射，或透明包装内的 rtk 插入（`env`/`timeout`/`time`/`nohup`/`nice`/`uv run`/`nocorrect`/`noglob`；包装参数与内层命令逐词保留（空白按 shell 语义规范化），`command`/`builtin`/`exec` 永不接受）。复合命令按段组装：守卫拒绝的段保留原文，通过的段用 rtk 形态（`command grep … && git status` → `command grep … && rtk git status`）。补丁类命令（`git diff`、`git show`、`git log -p`、`git stash show -p`）的 stdout 被管道交给下游时不改写：rtk 会把补丁换成摘要表，`head`/`grep`/脚本会读到另一份字节；该段保留原文，其余段仍按上面的规则处理。Windows 下 `grep` 段含反斜杠转义时本地暂缓改写（rtk 1.4.0 的 MSYS argv 会丢反斜杠，上游 #5579；修复 #5580 稳定版发布后移除）。任何丢了参数的提案——包括 `pnpm lint` → `rtk lint`——会被拒绝，原命令照跑，并在 `/rtk stats` 的 `guard` 计数里体现。`/rtk explain <命令>` 给出判定并说明是哪种映射证明的等价。被拒的改写仍会照常走 post-execute 压缩。

**token 口径。** 估算公式：ASCII 稠密字符按每字符 0.25 token，汉字与全角形式按每字符 0.6 token；绝不用字节差反推。`savedTokens` 只算压缩正文；`netSavedTokens = tokens(R) − tokens(B)` 从原始输出 R 到最终可见文本 B（含改写/恢复提示，可为负）计算；`measureVersion = 2` 标识新口径，旧账本不回算。体积统计用 UTF-8 字节（`Buffer.byteLength`），压缩/标注阈值在 1.3.3 保持既有触发语义。所有界面——`/rtk stats`、`--json`、药丸、浮层、基准脚本与 README——读同一套函数；它是估算，不是服务商计费口径。

**版本策略。** 平台子包与主包同版本并记录内置 rtk 版本；DSH 升级后按新 tag 重跑兼容检查再发版。rtk 的参考源码应与内置二进制使用同一发布 tag（当前内置 `1.4.0`；本轮不改只读 `references/`），不用 `develop`。

## 7. 故障排查

| 症状 | 原因 | 处理 |
|---|---|---|
| `rtk is not usable` | 二进制缺失/超时 | 看 `status` 的 `probe` 行；冷启动多等一次；或设 `rtkPath` |
| 压缩从不生效 | 结果低于阈值、被 `scope` 跳过、pipeline 回退 | `/rtk stats` 看 `skipped`；`/rtk doctor` 看 `validate`/`pl status` |
| `compress : on` 但省量为 0 | injected pipeline 失效（回退 `rtk:default`） | `status` 的 `pipeline` 行与 `compress` 告警；`/rtk doctor` |
| 命令莫名失败 | rtk 派生子进程被拒（沙箱） | `rewriteSandboxGuard` 默认已抑制；若强制打开则关掉 |
| `rtk recall` 报 store 错误 | shell 被沙箱隔离 | 让用户 `/rtk recall`，或读 spill 路径 |
| 一个动词反复失败 | 运行环境跑不了该动词 | 已被熔断；`status` 的 `learned` 行确认 |
| 改写后像是另一条命令 | rtk 的提案丢了参数（`python -m pytest` → `rtk pytest`） | 语义守卫会跑原命令；看 `/rtk stats` 的 `guard` 与 `/rtk explain <命令>` |
| 结果被别的插件改过 | 另一个结果变换器在跑 | `status` 的 `observed` 行；`/rtk off compress` 对比 |
| 界面药丸不出现 | headless profile（没有 webserver）、路由挂载失败，或 UI 开关被关 | `/rtk status` 仍可用；检查 `uiPill` 与 `/rtk on ui` |
| `/rtk doctor` 显示 `platform pkg: none for …` | rtk 没有为该平台发布构建（如 Windows arm64） | 用 `rtkPath` 指向 PATH 或 WSL 里的 rtk，或换用别的插件 |

## 8. 已知限制（宿主差异，不是实现缺陷）

- DSH 没有 PreToolUse 命令改写钩子，插件只能包装工具执行；无法让宿主本身改写命令。
- DSH 没有 `RTK.md` 注入机制，改用静态提示段。
- `rtk session` / `discover` / `learn` 读 Claude Code 的历史数据，对 DSH 无意义。
- rtk 的 deny 规则读 `~/.claude` 权限配置，DSH 没有这套语义，因此默认关闭。
- Windows 受限沙箱下 rtk 无法派生真实命令，改写物理不可用（压缩不受影响）。
- `fish` 脚本包装、`rtk init` 认领 DSH、Windows 上的 WSL 后端均无对应支持。
- 药丸与浮层只存在于 Web GUI；headless 与纯 CLI 场景用 `/rtk status`。
- token 数字是固定启发式的估算；离线拿不到服务商分词器。

## 9. 设计说明

- 包装 `ToolDefinition.execute` 而不重派发，保留注册表的信号融合与记账。
- 把 rtk 当纯函数用（`rtk rewrite` 字符串进出、`rtk hook claude` JSON 进出）；DSH 没有可装的 hook。
- pipeline 通过 `RTK_CONFIG_DIR` 自管；`auto` 在用户 pipeline 已能压缩时撤掉覆盖。
- 改写失败重放原命令并拉黑该动词，坏环境退化成"普通命令"而不是"坏命令"。
- 压缩范围按调用形状决定（文件/搜索不动）；下游改过的内容不二次压缩；rtk recall 不可达时把原文落盘；最终提示计入净收益门。
- 会话计数与累计都会写入 `<DSH_HOME>/rtk-workbench/stats.json`（v2）：会话按最后活动保留最近 512 个、超过 60 天清理；只存计数，不存命令与输出。
- 节省量按 R→B 净估算累计（旧字段保留压缩正文口径，旧账本标记），体积用 UTF-8 字节；不是服务商计费口径。
- 浏览器半不写任何东西：只读一条路由、只渲染，随插件生命周期释放轮询与样式。
- Windows 受限沙箱直接跳过改写（rtk 无法派生子进程），压缩不受影响。
- 改写结果先过语义守卫：只接受前缀、`gradle→gradlew`、参数保留的 `next build→rtk next` 与 `read` 映射，其余退回原命令。
