# magpie-modelscope

ModelScope 魔粒 provider plugin for magpie：模型调用、魔粒用量卡片、每日登录与自动喜欢。Provider id 保持 `msmoli-plus` 不变；不暴露 MCP/agent 工具。

## 安装 / 升级（权威 spec）

先备份 `plugin-auth.json`、`providers.json`、`plugins.json`、`limit-notices.json`，再执行：

```powershell
magpie plugin rm modelscope
magpie plugin add github:nircikt/magpie-modelscope#v0.4.6
magpie provider on msmoli-plus
# 仅全新安装（从未登录过）需要：
# magpie plugin login msmoli-plus api
```

- `rm` 用包短名 `modelscope`：实测命中任意已装版本（0.4.1–0.4.3 升级路径均可用）；直接写 `github:nircikt/magpie-modelscope` 或带 `#sha` 的完整 spec 会报 `no plugin`，写死某一版旧 SHA 更会失效。
- `add` 的 `#v0.4.6` 指向 annotated tag；要钉死 commit，用该 tag 的 SHA（`git rev-parse v0.4.6^{commit}`，或 Release 页给出的完整 SHA），例如 `github:nircikt/magpie-modelscope#<40位SHA>`。每个 Release 的说明里都附有当次的钉死命令。
- 升级已登录账号不需要重新 `login`；`add` 后执行一次 `magpie provider on msmoli-plus`，确保供应商开关是 on（0.4.4 实机升级时 add 后条目在但开关需要重开）。
- 验证：`magpie plugin list`（应显示 `(modelscope 0.4.6) on`、`msmoli-plus (ModelScope 魔粒, 13 models) signed in`）、`magpie providers`、`magpie quota refresh msmoli-plus`、`magpie provider test msmoli-plus Qwen/Qwen3.8-27B`（带明确模型名，避免无参探测被限流误判）、网关 SSE 实测。

## 模型集：实测可用，不随目录腐烂

`/v1/models` 目录远大于本账号真正能调的集合（大量 id 回 400 `has no provider supported` 或 401/403）。插件只暴露**实测可用集** `LIVE_MODELS`（0.4.4 起 13 个，2026-12-23 全量实测），动态目录与它取交集，目录不可达时以它兜底。默认模型为 `Qwen/Qwen3.8-27B`（standard 档、262144 上下文，实测 200）。

上游会下架和新增模型，所以这是一份会过期的声明，刷新方式：

```powershell
node scripts/measure-models.mjs --out measured.json   # 或 npm run measure
```

脚本对目录里每个 id 发一次最小 chat（`max_tokens 4`，默认间隔 7s，遵守站点 10 次/分钟限流；429 会等 30s 重试一次），再查厂商的 `list_model_providers`（每模型魔粒倍率）与 `config.json`（上下文窗口）。输出 `live / throttled / unavailable / no_access` 分类。随后按输出更新 `LIVE_MODELS / CONTEXT_MAP / RATE_MAP / DEFAULT_MODEL / DEFAULT_LIKE_MODELS` 与 `test/fixtures/model-availability.json`、`test/fixtures/model-rates.json`；`scripts/check.mjs` 会断言「暴露集 == 实测 live 集」「默认模型实测可用」「每个暴露模型都有实测上下文与厂商倍率」，过期即红。

- `throttled`（429）是未定论，不进暴露集；`unavailable` / `no_access` 永不再暴露。
- 厂商未给出倍率的模型不声明 `rate`（绝不写 0，宿主会把 0 当免费）。
- 想多暴露某个实测 live 的模型：`magpie provider models msmoli-plus +<id>`。

## 面板：按钮如实叫「立即签到 + 喜欢10次」

Provider 对话框的面板只有一个真点击按钮「立即签到 + 喜欢10次」。一次点击的实际行为：

1. 调站点 `login/info` —— 它既是**每日登录奖励**的领取动作，也是点喜欢所需 CSRF 的前置，所以一次点击 = 签到 + 喜欢；宿主「高级」区的「立即签到」仍可单独使用。
2. 给公开模型点喜欢，次数 = 站点当日剩余次数封顶、最多 10 次（`max(10, auto_likes)`，列表不够自动从公开目录补齐）。

选项兼容：插件不再声明开关（`options: []`），但老装机残留的 `auto_likes` / `like_models` 仍被读取以保持兼容。`auto_likes=0` 时卡片按钮与面板都不点喜欢（只签到）；定时每日 checkin 仍按 `auto_likes`（默认 5）执行，卡片/面板按压固定扫当日配额（≥10）。多账号时面板固定使用主账号（`msmoli-plus`，无后缀的那条记录）。

面板服务只监听 `127.0.0.1` / `::1` 的回环端口 3510：

- **10 秒 hello 看门狗**：宿主对每个面板 frame 起 10 秒计时（`HELLO_MS`），期间没收到 `hello` 就把面板换成「已停止工作 / 页面没有响应」。入口页加载宿主桥时由桥发 hello；一旦 frame 导航到本机服务页，那个文档没有桥，所以服务页**自己**发 hello（首帧一次、1.5 秒后再补一次）——宿主按 frame 的 `contentWindow` 认消息，不认来源。入口页另有一条无脚本救生索：`<meta http-equiv="refresh" content="4; url=http://localhost:3510/">`；桥正常时 `panel.js` 在 `magpie.ready` 后立即删掉它，桥没跑起来时 4 秒后自动导航，赶在 10 秒判定之前。
- 读 `/api/state` 与写 `/api/run` 都必须带本次启动的 `x-panel-nonce`（宿主沙箱 iframe 的 `Origin: null` 只用于 CORS 放行，不再单独作为鉴权——别的网站的沙箱 iframe 同样带 `Origin: null`，但没有 nonce 只能拿到 403）。
- 页面 CSP 用逐响应的 `script-src 'nonce-…'`，不再有 `unsafe-inline` 脚本。
- 热重载/升级交接按服务标记（`/health.service`）识别同服务的旧实例并跟随重绑，不要求版本号完全相等；版本只作诊断。`/health` 返回 `{service, version, startedAt, pid}`。
- 端口被别的程序占用时插件不会失败，只在宿主日志里留一条 `[modelscope] 面板服务未启动（端口 3510）…` 警告，此时面板为空。

## 开发与自检

```powershell
node scripts/check.mjs                    # 交付自检（版本一致、模型实测证据、401 契约、面板 CORS/nonce/CSP、轮换记录形状…）
node --test --test-force-exit test/plugin.test.mjs test/panel.test.mjs   # 215 项单元/回归测试
node scripts/verify-release.mjs . v0.4.6 github:nircikt/magpie-modelscope#<sha>   # 发布后七门验证
```

- 测试分两个域文件：`test/plugin.test.mjs`（核心：目录/奖励/轮换/看门狗/池/面板运行逻辑）与 `test/panel.test.mjs`（面板服务真实 HTTP）。套件通过 `__test.setLikePacing` 把 1.2s 的真实节拍在测试里缩到 5ms，并用 `--test-force-exit` 忽略常驻 unref 句柄，整套从 ~122s 降到 ~6s。
- CI：`.github/workflows/plugin-check.yml`（Node 22：自检 + 测试 + 编码扫描）。
- 任务清单页：[tasks.html](./tasks.html)（随仓库发布的独立本地清单页，直接在浏览器打开）。
- 发布流程：改版本 → 自检+测试全绿 → commit → push main → annotated tag `vX.Y.Z` → push tag → `gh release create --latest`（非 draft）→ `verify-release.mjs` 七门 → 备份配置 → rm/add → provider on → 活体验证。
