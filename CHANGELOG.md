# CHANGELOG

## 0.4.6 — 2026-12-23：`auto_likes` 未配置时不再被读成 0（面板「点了不点喜欢」）

**现象**：点面板「立即签到 + 喜欢10次」后只显示「今日登录奖励此前已到账」，站点的「今日还可喜欢 10 次」一次没减、也不报错。

**根因**：宿主对**未配置**的插件选项返回 `""`（magpie 插件契约实战坑 #253），而代码写的是 `Number(optionOf(input, "auto_likes", 5)) || 0` —— `Number("") === 0`，于是 `configured === 0`，`panelRun` 把 `likes` 定成 0，`checkinCore` 整段喜欢任务被跳过，只剩登录。0.4.4 把 `options` 声明清空（`options: []`）后，`auto_likes` 永远是「未配置」，所以卡片按钮、面板按钮、每日 checkin 三处一起静默退化成只签到。日志与面板均无错误，只有站点计数不动。

**修复**：新增 `likeCountOption(input, fallback)`：`null` / `undefined` / 空串 / 纯空白 → 取默认（每日 5、按钮 10）；只有真正的 `0`（数字或 `"0"`）才表示「关掉喜欢」；其余有限数字照用。四处读取（`likeCandidates` 的 want、每日 `configuredLikes`、`panelRun`、卡片动作）全部改走它。

**验证**：新增单测覆盖 `""`/空白/`undefined`/`null` → 默认、`0`/`"0"` → 0、`"7"` → 7；新增面板回归：宿主对 `auto_likes` 回 `""` 时，一次点击仍扫掉站点剩余 3 次。`check.mjs` 71/71，两套测试 215/215。

## 0.4.5 — 2026-12-23：面板不再被判「已停止工作 / 页面没有响应」

宿主对每个面板 frame 都起 10 秒看门狗（`internal/gui/assets/pluginpages.js` 的 `HELLO_MS`）：frame 里的文档必须在这段时间内通过 `_magpie/bridge.js` 发一句 `hello`，否则整块面板被替换成「{面板名} 已停止工作 / {面板名} 的页面没有响应 / 重试」，而且这个判定会一直粘着，直到点「重试」。本插件的面板此前是一条链：入口页加载 `_magpie/bridge.js` → 用户点按钮 → `location.replace` 到 `localhost:3510` 的本机服务页。链上任何一环没跑（桥的脚本被子框架拒绝、OOPIF 子资源失败、入口脚本没执行），面板就在 10 秒后变成错误卡；导航到服务页之后，那个文档根本没有桥，只能等死。

修复分两层，都不依赖宿主改行为：

1. **服务页自己说 hello**：`src/panel-server.mjs` 生成的面板页在首帧直接 `parent.postMessage({magpie:1,id:1,method:"hello"})`，1.5 秒后再补一句。宿主只按 `event.source === frame.contentWindow` 认帧，不认来源，所以从 `localhost:3510` 说 hello 同样有效；这是「frame 已经导航到本机服务页」时的唯一活路。
2. **入口页留一条无脚本救生索**：`ui/panel.html` 增加 `<meta id="bridge-fallback" http-equiv="refresh" content="4; url=http://localhost:3510/">`。桥可用时 `ui/panel.js` 在 `magpie.ready` 之后立刻把这条 meta 删掉，交互与 0.4.4 完全一致；桥没加载（脚本没执行）时，meta 在 4 秒时把 frame 带到服务页，正好赶在 10 秒看门狗之前由第 1 层发出 hello。

验证：`check.mjs` 71 项（新增「救生索存在」「服务页自己 hello」两项）、`node --test test/plugin.test.mjs test/panel.test.mjs` 213 项全绿（新增入口救生索回归）。真机效果：面板打开即显示服务页（或入口页，桥正常时），不再出现「已停止工作」。

顺手修掉套件自身的状态泄漏：`test/panel.test.mjs` 没有设 `MODELSCOPE_STATE_DIR`，面板用例驱动真实任务引擎时会把「已点过喜欢」写进读者的 `~/.config/magpie/modelscope-starred.json`，同一进程反复跑几轮后假的 12 个目标全被判为已点，面板用例开始稳定失败（本轮实见 213→211）。现在用例把状态目录一并放进自己的临时目录。

## 0.4.4 — 2026-12-23：按审计 #586 修复全部 26 项

**P0 模型集**

- 全量实测 43 个目录 id（`scripts/measure-models.mjs`，证据 `test/fixtures/model-availability.json`）：13 live / 21 unavailable / 7 no-access / 2 throttled。旧 18 个里有 5 个已被上游下架（含默认 `Qwen/Qwen3.5-35B-A3B`，400 `has no provider supported`），`ZhipuAI/GLM-4.7-Flash` 连续两日 429 未定论，一并移出暴露集；新增实测可用的 `XingChen-AGI/Xing4.0-29B-A4B`、`Xing4.0-29B-Intent`。
- `DEFAULT_MODEL` → `Qwen/Qwen3.8-27B`（实测 200，standard 档 1 魔粒，262144 上下文）。
- 厂商倍率复测：`Qwen/Qwen3.8-Flash-Next` 已从 standard(1) 涨为 ultra(2)，`RATE_MAP` 与 fixture 同步；上下文全部按厂商 config.json 重录。
- 新增维护脚本 `scripts/measure-models.mjs`（分类实测 + 厂商倍率/上下文；默认 7s 间隔、429 等 30s 重试一次）；`check.mjs` 断言暴露集 == 实测 live 集、默认模型实测可用、每个暴露模型有实测上下文与厂商倍率。

**P1 凭据/并发/身份**

- 面板 `panelRun` 改走 `lockAndRefresh`：与宿主 usage 刷新 / 每日 checkin 共用同一账号锁，不再并发轮换 `m_session_id`。
- 面板不再伪造 `{type:"api",key}` 凭据：`getAuth` 返回 `readStoredAuth()` 的完整记录，轮换回写 `{...旧记录, key}` 保留 email/metadata 等字段（BUG #343 同类）。
- 版本单一来源：`VERSION` 直接读 `package.json`；`/health`、UA、面板页脚不再报 0.4.2；`check.mjs` 断言 `VERSION === pkg.version`。
- 独立复核修正：`readStoredAuth` 的合法性闸与 `tokenOf`/`persistRotation` 对齐（必须 `type:"api"`），异常或外部写入的无 type 记录不再被面板当成可用凭据（否则能签到却不会跟随/回写轮换）；新增回归测试。

**P2 安全/契约/文档**

- `/api/state` 与 `/api/run` 一样必须带本次启动的 `x-panel-nonce`：沙箱 iframe 的 `Origin: null` 只用于 CORS 放行，别的网站的沙箱 iframe 没有 nonce 只能得到 403（修正了审计里「拒绝 null」的错误方向——宿主 iframe 导航后自身就是 opaque origin，拒绝 null 会复现 0.4.2 的 Failed to fetch）。
- 未登录 loader 的 401 补齐契约字段：`X-Magpie-Sign-In: expired` + `error.code = "sign_in_required"`。
- 面板与卡片按钮统一尊重 `auto_likes=0`（面板只签到不点喜欢）；残留 `auto_likes`/`like_models` 兼容读取在 README 说明。
- 面板文案与按钮改为「立即签到 + 喜欢10次」，副标题如实说明一次点击 = 签到 + 喜欢（`login/info` 同时是登录奖励与 CSRF 前置）。
- README 安装命令：`rm` 用仓库名、`add` 用 `#v0.4.4`（钉死 SHA 写在 Release 说明与本文件下方）；CHANGELOG 补齐 0.4.0/0.4.1 与 0.3.27–0.3.32；模型数改为实测的 13。
- 面板生命周期：`/health` 增加 `startedAt`/`pid`；热重载交接按 `service` 标记跟随同服务旧版本，版本只作诊断；端口被外服务占用时写 `console.warn` 诊断而非静默。
- `check.mjs` 从 48 项扩到 69 项：版本一致、模型实测证据、401 契约、真实 HTTP 探针（无 nonce 读 state=403、带 nonce=200、opaque 预检 204、CSP script nonce）、面板 `auto_likes=0`、面板轮换回写保留 email/metadata。

**P3 健壮性/性能/工程**

- `requestJson` 读体与同一个总预算赛跑：头部到达后流挂死也会在 `requestTimeoutMs`（默认 10s）内报「站点响应超时」并取消 reader，不再占住账号锁。
- `idleWatchBody` 增加 `totalMs` 硬上限：非 SSE JSON 响应总预算 60s，滴字节上游不能靠重置空闲计时器长期占用并发槽。
- `summarize` 单条坏流水只跳过该行并在窗口说明「N 条流水金额异常，未计入今日统计」，不再让整张用量卡失败；`amountOf` 本身仍对非法金额抛错。
- `likePoolIds` 按本次任务目标提前停止分页（不再每次拉满 20 页/400 id）；页过大时自适应减半 `PageSize` 重试同页；降级得到的池本次可用但不写入缓存。
- `readUserName` 同时按起始与轮换后的 token 缓存（上限 64 条）；`readStoredAuth` 只认 `msmoli-plus` 与 `msmoli-plus#…` 记录，不再全文件扫任意 `ms-` key，且优先主账号。
- `mergeSignals` 先注册清理监听再挂接各信号，遇到已 aborted 信号时不会泄漏已挂的监听器。
- 删除死产物 `modelscope-like-button.json` 及 `recordLikeButton`/`likeButtonFile`（只有测试读它，面板已自绘状态）。
- 测试拆分：`test/panel.test.mjs`（面板服务真实 HTTP）独立于 `test/plugin.test.mjs`；`__test.setLikePacing` 让套件用 5ms 节拍，`--test-force-exit` 忽略常驻 unref 句柄，整套 122s → ~6s；新增 10 项回归（共 211）。
- 新增 `.github/workflows/plugin-check.yml`（Node 22：自检 + 测试 + 编码扫描）；新增 `scripts/verify-release.mjs`（七门发布验证，支持 `--offline`，provider id 从 `PROVIDER_ID` 读取）。
- README 增加任务清单页 `tasks.html` 入口。

**P4 次要/加固**

- CSP：`script-src` 改为逐响应 nonce，去掉 `'unsafe-inline'`；`frame-ancestors` 仍只允许 wails / 本机回环宿主。
- `package.json` 增加 `magpie.name`（ModelScope 魔粒）与内嵌 data-URI SVG 图标（离线可用）；面板标题改为「立即签到与喜欢」。
- `check.mjs` 断言外壳端口与 `PANEL_PORT` 一致。
- 未做（记录在案）：`frame-ancestors` 仍允许回环端口（宿主嵌入 origin 随运行方式变化，收紧可能破坏面板嵌入）；面板固定 3510 端口未改为动态。

## 0.4.3

- README 改为 WorkBuddy 风格的简洁介绍：一段能力说明、权威安装 spec、备份/验证命令、开发命令与面板行为。
- 运行时代码与 0.4.2 完全相同；本次只改文档与版本号。

## 0.4.2

- 修复 provider 面板 iframe 高度过大与点击/刷新 `Failed to fetch`：外壳不再上报固定 620px，服务页按真实高度回报；补 `Origin: null` 与预检 CORS 应答、`::1` 双栈、版本 health 接管、Host/Origin 闸与「重新载入」。
- 201 项单元测试 + 48 项交付自检全绿。

## 0.4.1

- 面板去掉与宿主「高级」区重复的签到按钮，只留「立即喜欢10次」。

## 0.4.0

- 设置页改为 provider 槽面板里的真点击按钮（自动签到 / 立即喜欢10次），删除插件选项开关。

## 0.3.27–0.3.32

- 0.3.27 精简任务清单页里不实的 MCP/Skill 影响力卡片；0.3.28 移除对智能体暴露的 tool 钩子（status/models/checkin），插件不再有任何工具/MCP 面；0.3.29 卡片按钮一次扫完当日喜欢配额（`max(10, auto_likes)`、短列表补齐、0 仍关闭）并补实机验证脚本；0.3.30–0.3.31 设置页喜欢按钮（`like_now` 上升沿触发、结果落盘 `modelscope-like-button.json`）；0.3.32 设置页按钮改由用量刷新拾取上升沿，自检隔离状态目录。

更早的变更记录见 Git 历史：`git log --oneline`。
