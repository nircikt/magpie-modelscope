# modelscope

ModelScope 魔搭魔粒增强插件（Magpie）：模型调用 + 魔粒用量面板 + 每日自动登录与自动喜欢任务。

## 功能

| 能力 | 说明 |
|---|---|
| 🗓️ **每日自动登录** | 签到钩子调用 `GET /api/v1/users/login/info`，触发站点每日发放：注册并登录 +200 魔粒、绑定阿里云 +50 魔粒（当日有效，24h 过期） |
| ❤️ **自动喜欢任务** | 同一签到流程顺手对真实模型执行 `PUT /api/v1/models/<model>/stars`，收藏/喜欢任务 +2 魔粒/次，受站点当日剩余次数（`earn/rules` 的 `today_remain`）约束（每日定时默认 5 次）；自动从未收藏过的可用模型里挑目标并记住已收藏的，PUT 间隔 1.2s。**卡片按钮「立即签到+喜欢10次」与设置面板「立即喜欢10次」一次做完当日全部次数**（目标 10 次，站点剩余不足时取剩余） |
| 📊 **魔粒用量卡片** | 余额、当日入账/支出、今日 API 调用次数、今日还可喜欢次数、最近一笔魔粒到期时间（无厂商额度上限时不编造百分比） |
| 🧠 **模型调用** | 官方 OpenAI 兼容 API `https://api-inference.model%73cope.cn/v1`；目录实时读取 `/v1/models`，失败时保留兜底模型 |
| 🔄 **会话轮换自愈** | ModelScope 会用 `Set-Cookie` 轮换 `m_session_id`（实测：旧令牌立即 401）。插件维护 cookie jar，并把轮换后的令牌回写到账号，宿主重启后仍可用 |
| 🪪 **任务清单页** | `tasks.html`：官方奖励条件清单，可本地勾选（浏览器 localStorage），用于跟踪需人工完成的长期任务 |
| 🖱️ **设置页点击按钮** | provider 槽面板（`magpie.panels`，`ui/panel.html`）：设置对话框里只放一个真点击按钮「立即喜欢10次」；点击后 iframe 进入回环服务页执行并回显状态与结果，不再是开关。**每日签到不重复做**：请用设置对话框「高级」里宿主自带的「立即签到」 |

插件不模拟发布 AIGC 作品、邀请新用户等需要真实内容的行为；这些规则无法也不应伪造，见下方「边界」。

## 安装

```powershell
magpie plugin add github:nircikt/magpie-modelscope
magpie plugin login msmoli-plus api
```

在提示中粘贴 ModelScope Access Token（<https://www.model%73cope.cn/my/myaccesstoken>），然后启用 `msmoli-plus` provider，并把插件签到开关打开。

### 设置页按钮（Providers → msmoli-plus → 立即喜欢面板）

插件不再声明任何选项开关（`auth.options` 为空）。设置对话框里的动作是**真点击按钮**，来自 provider 槽面板：

| 按钮 | 行为 |
|---|---|
| **立即喜欢10次** | 一次做完当日全部喜欢（目标 10 次，站点 `today_remain` 封顶），顺带触达每日登录 |
| 刷新状态 | 读取最近一次执行结果 |

**每日签到**请用设置对话框「高级」里宿主自带的「签到 ModelScope 魔粒 · 每日自动签到 / 立即签到」；面板不再重复提供签到按钮（0.4.1 起），`checkin` 动作在回环服务里直接 400 拒绝。

实现：`package.json` 的 `magpie.panels[{slot:"provider", file:"./ui/panel.html"}]` 把外壳嵌进设置对话框；外壳按钮点击后把 iframe 导航到插件自��的回环服务 `http://localhost:3510/`（仅绑 127.0.0.1），服务页拥有真按钮、实时状态与结果；写入需每次启动随机 nonce（`x-panel-nonce`），同一时刻只允许一次任务（并发返回 409），90s 自带超时。结果同时落盘 `~/.config/magpie/modelscope-like-button.json`。每日定时签到/喜欢保持内置默认（5 次/日、自动目标池），不受面板影响。

## 实测证据（2026-12-06，真实账号）

- 签到+自动喜欢实机运行：`interaction_like` 当日计数 2 → 5 → 7（每次 +2 次 +4 魔粒），与站点 `earn/rules` 计数逐次一致。
- 用量钩子实机读数：`余额 263 魔粒 · 今日用 1 / 入账 264 · 今日 API 调用 1 次 · 今日还可喜欢 3 次 · 今日登录奖励 已领`。
  三个数字互相验证：入账 264 = 登录 250（200+50）+ 喜欢 7×2；余额 263 = 264 − 消耗 1；剩余 3 = 上限 10 − 已做 7。
- 轮换令牌仍可作推理 Bearer：`GET /v1/models` 与 `POST /v1/chat/completions` 均 200（不是两套凭据）。
- 装进 Magpie 后端到端调用：`msmoli-plus/Qwen/Qwen3.5-35B-A3B` 经本机网关 200（8.3s，`loader` 注入 Bearer 生效）；provider 只暴露 18 个实测可用的模型（2026-12-06 全量探测：目录 40 个 id 中仅 17 个可正常调用，其余为“no provider supported”/无权限/内部模型，GLM-4.7-Flash 为限流非不可用）。
- 接口（仅凭 `Cookie: m_session_id=<token>`）：
  - 登录发放：`GET /api/v1/users/login/info`（同时下发 `csrf_token`/`csrf_session`）
  - 喜欢：`PUT /api/v1/models/<model>/stars`，头 `X-CSRF-TOKEN = decodeURIComponent(csrf_token)`
  - 余额：`GET /openapi/v1/magicubes/balance`
  - 流水：`GET /openapi/v1/magicubes/transactions?page=1&page_size=50`（`total_amount` 为金额字段，`EARN`/`SPEND_CONFIRM` 计数）
  - 规则目录：`GET /openapi/v1/magicubes/earn/rules`（`daily_cap`/`today_remain` 节流依据）
  - 今日调用：`GET /api/v1/inference/rate-limit` → `Data.currentUsagePerDay`
- **会话轮换陷阱**：用 token 触发任一需要登录的接口后，站点可能通过 `Set-Cookie` 发新 `m_session_id`，旧令牌立即 401。插件每次请求吸收 `Set-Cookie`，签到末尾把新令牌写回（`client.auth.set`）。

## 边界（不能自动化的规则）

以下规则需要真实的人为行为，插件不伪造（官方规则 4.1.2 明令禁止第三方工具刷分，违规可冻结权益/拉黑）：

- 发布 AIGC 作品 / 公开 LoRA（需真实内容创作）
- 影响力激励（浏览量、下载量、反馈量达到门槛）
- 邀请拉新 / 受邀注册（需真实新用户）
- 邮箱验证、个人介绍、主页配置（一次性，需本人在网页完成）
- 勋章激励（`badge_magicube_shortterm`，触发入口未公开）

## 测试

```powershell
node --test test/plugin.test.mjs   # 单元（模拟响应，不发真实请求）
node scripts/check.mjs             # 交付自检（契约/manifest/源码卫生）
```

140 项单元测试 + 36 项交付自检；`test/live-checkin.mjs` 是可选的实机验证脚本（会真实触发登录与喜欢，谨慎使用）。`test/live-card-sweep.mjs` 实机验证卡片按钮一次扫完当日配额（打印按钮文案、PUT 次数与前后余额）。

> 上面的测试/自检数量是基线说明；当前实际为 **201 项单元测试 + 48 项交付自检**，以 `npm test`、`npm run check` 的输出为准。
>
> 插件**不向智能体暴露任何工具**（无 `tool` 钩子、无 MCP server/client/工具桥）：能力只通过 magpie 的宿主钩子（用量卡片、签到、卡片动作、模型 provider）提供。

## 变更记录

- **0.4.2**：修面板实测两处症状：iframe 卡在 620px 导致大片空白（外壳不再 `post(620)`，服务页挂载后用 `ResizeObserver`+rAF+同值去重上报真实高度，夹在 200–620），以及点击/刷新报 `Failed to fetch`（宿主沙箱 iframe 的跨源 `Origin: null` 和 `x-panel-nonce` 预检此前没有 CORS 应答）；另补 `::1` 双栈绑定、`/health` 标记+版本 follower 接管（宿主热重载后不再「on 但端口无人监听」）、Host/Origin 闸、页面「重新载入」恢复按钮。测试 201 项、自检 48 项全绿。
- **0.4.1**：按用户反馈去掉重复入口——宿主「高级」区已有「签到 ModelScope 魔粒 · 每日自动签到 / 立即签到」，面板里删掉「自动签到」按钮与 `panelRun("checkin")` 分支，只保留「立即喜欢10次」；回环服务的 `checkin` 动作直接 400 拒绝。外壳/标题/文档同步改为「立即喜欢」；面板测试改为断言「只有喜欢按钮、签到由宿主负责」。196 项测试全绿，46 项自检全绿。
- **0.4.0**：按用户要求重做设置页交互——**删掉「自动喜欢」「喜欢目标模型」两个开关**（`auth.options` 现为空，每日自动化保持内置默认），**喜欢按钮不再是开关**：改用 magpie 的 provider 槽面板（`magpie.panels`，omniai/keyruo 同款契约）在设置对话框里放**真点击按钮**「自动签到」「立即喜欢10次」。外壳 `ui/panel.html`+`panel.js` 只负责入口与高度自适应（`_magpie/bridge.js`、size postMessage、localhost 导航）；真按钮与状态在插件回环服务页（`src/panel-server.mjs`，仅 127.0.0.1:3510，每次启动随机 nonce 校验写入、单飞 409、90s 超时、CSP/no-store）。执行走与卡片/每日签到同一条 `checkinCore`：签到=0 次喜欢，喜欢=10 次扫完站点剩余。结果落盘 `modelscope-like-button.json`。移除 0.3.30–0.3.32 的 `like_now` 开关与上升沿触发代码。新增 6 项面板回归（真 HTTP：页面双按钮+nonce、无 nonce 403/未知动作 400、一次点击扫完剩余、签到不花喜欢、并发 409、仅宿主目录才绑端口），自检改 6 项面板断言。196 项测试全绿，46 项自检全绿。

- **0.3.32**：设置页按钮的触发不再只依赖 `config()`——实测宿主保存插件选项时并不调用 `config()`，因此 `auth.usage` 每次刷新也检测 `like_now` 的上升沿：保存后最迟在下一次用量刷新（或打开用量卡片）时执行按压，`config()` 若被调用则立即执行。交付自检改为隔离状态目录（`MODELSCOPE_STATE_DIR`/`MODELSCOPE_AUTH_FILE` 指向临时目录），不再读写用户真实的已收藏记忆与登录存储——原先自检第二遍会因目标已被标记收藏而误报。195 项测试全绿，41 项自检全绿（连跑两遍一致）。

- **0.3.31**：设置页喜欢按钮的结果落盘可查：每次按压把 `{at, outcome, message}` 原子写入 `~/.config/magpie/modelscope-like-button.json`（`MODELSCOPE_STATE_DIR` 可改），因为设置对话框本身没有地方画结果；令牌不入文件。回归补断言。194 项测试全绿，41 项自检全绿。

- **0.3.30**：供应商设置页也有喜欢按钮。该对话框在插件契约里没有独立按钮槽位，唯一的插件面是「插件选项」，因此新增开关 **`like_now`「立即喜欢10次（按钮）」**：从关闭切到开启并保存 = 立刻在后台做一次当日全部喜欢（与卡片按钮同一条 `checkinCore` 路径，目标 `max(10, auto_likes)`，站点 `today_remain` 封顶，`auto_likes=0` 时不动），结果写进插件日志。只在「关→开」这一次上升沿触发：保持开启不会重复跑，重启/重载插件不会自动跑（实例初始化时先记录当前值），再按一次先关再开；自带 90s 超时与取消，读不到令牌只报告不抛错，`config()` 同步钩子绝不因按钮抛异常。新增 4 项回归（上升沿一次扫完、保持开启不重复、启动不触发、关闭/无令牌安全）+ 2 项自检（选项存在、默认关闭）。194 项测试全绿，41 项自检全绿。

- **0.3.29**：卡片按钮一次做完当日全部喜欢。此前「立即签到+喜欢」按 `auto_likes` 选项执行（默认 5、设 1 就只喜欢 1 次），要凑满站点 10 次/天得反复按。现在按钮改为**一次扫完当日配额**：目标 = `max(10, auto_likes)`，仍受站点 `today_remain` 上限约束；按钮文案改为「立即签到+喜欢10次」。`like_models` 显式列表短于目标时自动用未收藏的目录模型补齐，不再被列表长度卡住；`auto_likes=0`（关闭）时按钮也不喜欢，定时每日签到仍按选项值执行。新增 4 项回归（一次按 10 次、短列表补齐、关闭仍关、每日仍按选项）+ 2 项自检（按钮文案、一次按压扫完站点剩余）。190 项测试全绿，39 项自检全绿。

- **0.3.28**：按要求彻底移除对智能体暴露的工具面（即插件卡片上「给智能体的工具」一行）。删除 `index.mjs` 的整个 `tool` 钩子块（`modelscope_status` / `modelscope_models` / `modelscope_checkin`）与只服务于它的 `toolFetch` 包装；插件现在只保留 `config` / `auth`（usage、checkin、action、loader）/ `provider.models` 三类宿主钩子，`plugin.tool === undefined`，magpie 卡片不再列出任何智能体工具，也不再有任何 MCP 面。签到、自动喜欢、用量卡片、模型调用全部走原有宿主钩子，功能不减。测试同步改写：原先借工具钩子验证的轮换锁内写回、失败路径保留轮换、取消不续跑、目录降级标注、倍率与能力位一致性，全部改由 `auth.usage` / `auth.action` / `provider.models` 等价覆盖；新增「不暴露 tool 钩子」契约断言（测试 + 自检各一）。跨账号探针只在注入式传输上生效（工具路径已删），改为如实钉住 ambient 传输的豁免语义，`confirmSpentToken` 的单元覆盖保留。186 项测试全绿，37 项自检全绿。

- **0.3.27**：按用户要求精简 MCP 面。插件本体从未包含 MCP server/client/工具桥（`index.mjs` 只有 auth/usage/checkin/action/provider.models/tool 六类钩子，`package.json` 只声明 `magpie.icon`），唯一的 MCP 面是任务清单页里的「发布 MCP / Skill 并真实获得使用」卡片（`data-key="mcp-skill-impact"`，50 / 项）。该卡片已从 `tasks.html` 删除，任务清单由 14 项变为 13 项，计数与进度条按 `cards.length` 自适应，无需改脚本。`research/earn-rules.json` 保留上游 `opensource_mcp_influence` 原始记录——那是站点规则的取证快照（非 shipped 功能），删掉会让研究记录失真。186 项测试全绿，38 项自检全绿。

- **0.3.26**：第十四轮红队对抗（两路独立审计 + 变异验证），修复 2 处确证缺陷、加固 1 处逃逸面。① **别的规则的入账被当成登录奖励已到账**：`dailyKeys` 同时含 `daily_active` 与 `aliyun_bindlogin`，聚合 `dailyBefore>0` 且本次 `gain===0` 时输出「今日登录奖励此前已到账」并返回 `outcome:"claimed"`——阿里云绑定的 50 魔粒掩盖了当天从未发放的 200 魔粒登录奖，且 `claimed` 让宿主停止重试，奖励当天静默丢失。现在「此前已到账」只认 `daily_active` 自身的 `today_earned_amount`，零增益一律如实报「登录已触达，今日无新增入账（以官网发放记录为准）」。② **宿主取消传不进额度读取**：契约第三参 `usage(getAuth, provider, {signal,printOnly,asked})` 被整个忽略，卡片关掉后读取仍扫两个站点、翻完流水分页、并发出 `login/info`（正是发放当日奖励的写请求）。现在 signal 一路贯穿 `readSiteData → readLedger / readUserName → requestJson`：请求发出前先查取消、`fetch` 抛错后归一成取消、**响应头到手后的 body 逐块查取消并释放流**（reader 不认 fetch signal）、可选读（rate/rules）不再把取消吞成 null、站点遍历遇取消立即停止而不是换站重试；usage 对已取消的刷新返回中性 `{signIn:"kept"}`，不给卡片盖上「上游错误」。③ **`mergeSignals` 的逃逸面**：`AbortSignal.any` 对入参做 WebIDL brand 校验，任何「signal 形状」的非原生对象（polyfill/宿主包装/跨 realm）都会抛 `TypeError`，而该调用位于 `loader.fetch` 外层 try 之外，会以 rejected promise 冒到宿主。现在 native 分支包 try/catch 回退到手写合并，监听器注册/摘除同样兜底；`callerSignals` 只要求 `addEventListener`（此前同时要求 `removeEventListener`，会**静默丢弃**缺该方法的 signal，使取消完全失效）。新增 8 项回归测试；变异 **M-A/M-C/M-D 与 M-AB 组合 4/4 KILLED**（站点遍历的「遇取消即停」与 `requestJson` 的发出前检查互为冗余，单独摘除任一处仍被另一处覆盖，故按组合变异验证）。186 项测试全绿，38 项自检全绿。
- **0.3.25**：终局复审十二修——安全错误兜底不可抛（`safeError` 全函数 try/catch，敌意 `message` getter / `toString` 一律回「请求失败」）、守卫双端过滤、空概念不冒充事实、负数余额照实报。178 项测试全绿，38 项自检全绿。

- **0.3.24**：第十三轮自检，两路独立终审 + 变异验证，修复 7 处确证缺陷（3 处首轮审计 + 2 处同类扫描 + 2 处终局审计）。① **传输异常冒出插件进程**：`loader.fetch` 只把 abort/TTFB 归一成 Response，DNS/TLS/ECONNRESET/死代理原样 `throw`，rejected promise 冒到宿主会让整个插件进程退出、所有 provider 一起掉线。现在最外层 catch 兜底：取消 499、首字节超时 504、其余传输/包装异常一律 `502 upstream_reset`；SSE 空闲看门狗的 `reader.cancel` 同样加同步抛错保护（定时器回调内的 uncaught 是同一类故障）。② **额度卡片编造厂商从未声明的周期**：`used%` 分母在「今日入账」与「今日支出+余额」间切换，二者都不是站点上报的额度上限；`resetsAt` 取单笔奖励的 `expire_at`，却被宿主当整池重置时间显示并参与 `used>=98` 路由淘汰。现在窗口只报真实余额与收支（`balance`/`display`），省略 `used/amount/limit/resetsAt/span`，单笔到期只在文案里如实说明。③ **三道凭据闸的认证码集合分裂**：`readSiteData` 只认 401/`10010101003`/`user not logged in`，两道轮换闸各自复制 `/InvalidAuthentication/i`；同一份 `200 + InvalidAuthentication` 被主闸判「余额接口返回失败」、被轮换闸判死凭据——账号永不登出且活轮换被丢。现在码只定义一次并并入 `unauthorizedOf`，七处调用共用。④ **目录回退静默**：`modelscope_models` 读目录失败时用内置实测清单作答却不标注，agent 会把降级结果当成站点当前全量；现在回退带 `degraded:true` 与说明。⑤ 同步更新回归断言，新增传输异常、200 认证信封、降级目录、敌意 reader 四项测试；终局审计又抓出两处：⑥ **头部构造仍在异常兜底之外**：`new Headers(init.headers)` 遇到含控制字符的值（调用方传 `x-probe: bad\nvalue`）抛 `TypeError`，发生在 transport try 之前，rejected promise 同样冒到宿主；现在单独兜成 `400 invalid_request`，且请求根本不到上游。⑦ **把厂商没报的奖励额合成后说成「到账」**：`earnedOf` 用 `today_used × amount` 造数额，而同一份 rules 回答在喜欢路径只肯报估计值；消费点的 `?? 0` 又把「未知」进一步说成「此前已到账」。现在 `earnedOf` 只认 `today_earned_amount`，缺席规则贡献 0、在场但数额缺席则整组未知，文案改为「以官网发放记录为准」。另补 capabilities 五类布尔与工具返回值可序列化的断言（此前变异成 `input.image:true` 时 163 项全绿）。变异 M1–M5 与 M30–M32 **8/8 KILLED**。167 项测试全绿，38 项自检全绿。

- **0.3.23**：凭据闸的第三处口径错误，同链收口。`persistRotation` 的 per-site 谓词原本是 `response.status !== 200 || okEnvelope(body) || authRefusal`：`okEnvelope` 为真（站点已接受会话）反而**增加拒绝计数**；改成 `status !== 200` 后仍把 201/204/400/404 当成凭据拒绝。而两道姊妹闸（`readSiteData` 的 `unauthorizedOf`、`confirmSpentToken` 的 `unauthorizedOf || InvalidAuthentication`）只认真正的认证拒绝；三处对同一回答给三种结论。单站账号的本站给出形状性回答、外站例行 401，于是 `definitive === SITES.length` → 丢活轮换 → 下次读把账号判 `expired`。现在统一为 `authRefusal`（401/`10010101003`/`user not logged in`/`InvalidAuthentication`），5xx/429/408/403 与 200 信封噪声全部 inconclusive。实测七种本站回答：只有 401 / 200 认证拒绝码丢弃轮换，其余六种（含 200 缺余额、业务信封、403、500、201、204、400、404）全部保留。新增测试覆盖十种回答，变异 M24/M25/M26 **3/3 KILLED**。160 项测试全绿，38 项自检全绿。

- **0.3.22**：0.3.21 的跨账号闸只堵了一半。`spent` 仍由「**任一站**拒绝」得出，于是本站回答 5xx / 风控 403 / 200 业务信封（代码自己在别处定性为 inconclusive）时，外站那道例行 401 单独就把旧令牌判成「已花费」，`auth.set` 照样把账号 A 的凭据覆盖成未经任何站点证明归属 A 的 candidate。改为 `refusals === SITES.length`：**每站都终局拒绝**才算已花费，与 `rejectedAll` 同口径；任一站仍认旧令牌则立即 `return false`。实测五种本站回答（200 ok / 500 / 403 / 业务信封 / 401）只有 401 放行。新增测试覆盖五种回答，变异 M21/M23 KILLED；M22（早退 `return false` 改 `continue`）为等价变异——继续循环后 `refusals` 达不到 2，结果同真。159 项测试全绿，38 项自检全绿。

- **0.3.21**：修两处凭据闸门口径错误。①`confirmSpentToken` 把**外站例行 401** 当成「旧令牌已花费」——单站账号必然被外站拒绝，于是跨账号写回闸对**所有真实账号恒为真空**，即使本站刚以 200 证明旧令牌仍活也照样覆盖。改为 `spent && !okSeen`：任一站仍认旧令牌即否定换号，与姊妹逻辑 `rejectedAll`（每站都终局拒绝才算死）口径统一。②`persistRotation` 拿**原始** `auth.key` 与**已 trim** 的 `expected` 比较——带尾随空白的合法凭据永远写不回轮换，旧值失效后下次 usage 误判 `expired` 把健康账号登出。改为比较 trim 后的凭据本身（空白差异不是换账号）。新增 2 项测试，变异 M17/M18/M19 KILLED；M20（早退分支改用原始 key）为等价变异，调用点已先过滤 `jar.token !== token`，该分支在可达路径上进不去。另把自检的倍率门从「值属于 {0.5,1,2}」强化为与厂商存证逐条比对。159 项测试全绿，38 项自检全绿。

- **0.3.20**：补上**模型倍率徽章**。此前 `modelEntry` 从不声明 `rate`，模型选择器因此不画倍率。现按厂商公布值逐模型声明：权威来源是 `GET /api/v1/inference/list_model_providers?ModelId=<id>` 的 `Data.Providers[Name=="ModelScope"].{CostTier, EstimatedMagicGrainCost}`（即模型页「调用消耗 N魔粒/次」），官方文档定义三档 轻量 0.5 / 主流 1 / 旗舰 2 魔粒/次，本账号流水实测吻合（standard 98魔粒/98次=1，ultra 48/24=2）。18 个模型全部实测：4 个 ultra=2×，14 个 standard=1×。`rate` 直接取每次魔粒数——主流 1 魔粒即 1× 基线。同时声明 `free:false`（都消耗魔粒）；**未实测的 id 一律不声明 `rate`**，绝不填 0（宿主把 0 读成免费）。`modelscope_models` 工具输出一并给出 `rate` / `magicube_per_call`。厂商原始应答存为 `test/fixtures/model-rates.json` 作独立 oracle，防止「值看着合理但档位错」蒙混过关。新增 3 项测试 + 2 项自检，4 条变异全部 KILLED。157 项测试全绿，38 项自检全绿。

- **0.3.19**：修正确证的**错误诊断文案缺陷**（此前按低危保留，本轮收掉）。① 站点 5xx 返回 HTML 错误页时，JSON 解析失败被报成「ModelScope 返回了非 JSON 响应」，把站点故障说成解析器问题；现在非 2xx 直接报 `站点 HTTP 502，返回了非 JSON 内容`，2xx 带 HTML（验证码墙）仍报非 JSON 但附上状态码。② `redirect:"error"` 拒绝跟随时 undici 抛 `TypeError: fetch failed`（cause `unexpected redirect`），读者会去查网络故障，而实际是站点把请求弹去登录页；现在报 `站点重定向到别处（通常是登录跳转），已拒绝跟随`。只重写这一种 cause 形状，取消与真实网络故障保留原始 identity，上游取消判定不受影响。新增 2 项回归，用**真实 loopback HTTP 服务器**而非 fetch 桩（缺陷本身就在 undici 的错误形状里，桩造不出来），均经变异验证。154 项测试全绿，36 项自检全绿。

- **0.3.18**：按要求改为**喜欢池每次任务做完即清空**。此前池有 10 分钟 TTL，跨任务复用同一份目录快照；现在整次任务（两个站点、成功/失败/取消所有出口）结束时丢弃，下次任务重新拉取实时目录，不会再从「本次已收藏过一部分」的旧快照里挑目标。清空点放在 `checkinCore` 而非 `runTasks`：后者对两个站点各跑一次，若按站点清空会在同一次调用内重复拉 20 页、挤占宿主 55s 取消窗口；TTL 现在只约束**单次任务内**的复用。新增 2 项回归（成功/失败出口、取消出口），均经变异验证；真机实测 `FETCH_1 400 ids/11855ms → CACHED 0ms → AFTER_RESET 400 ids/11735ms`。**代价**：`auto_likes>0` 的每次任务多付约 11.8s 目录拉取（20 个请求）；默认 `auto_likes=5` 全程约 28s，若把 `auto_likes` 调到 20 附近，最坏路径（24 次尝试 × 1.2s 间隔 + 池 11.8s + PUT 往返）会逼近 55s 工具窗口。152 项测试全绿，36 项自检全绿。

- **0.3.17**：第十二轮全面自检（逐行通读 + 三路子代理深审 + 变异测试），修复 9 处确证缺陷：① **喜欢目标池永远拿不到全量目录**（真机实测）：dolphin `PageSize:100` 单页 **860,049 字节**，超过 `MAX_BODY` 256 KiB 线缆上限 → 抛「响应过大」被 catch 吞掉 → 静默退回 42 个推理 id，约 4 天耗尽后永久报「目标已用完」。改为 `PageSize:20`（实测 164,399 字节）并把页数上限提到 20 页，真机池容量 **42 → 398**。② **跨站点轮换被丢弃**：`readSiteData` 成功返回时只看当前站点 jar 是否轮换，先前站点已下发但随后失败的新 `m_session_id` 被丢掉（错误路径早已保留，成功路径没有），宿主继续持有旧令牌；现在两条成功返回都优先沿用已捕获的 `rotated`。③ **空凭据被误标已退出登录**：`usage` 读不到令牌时回 `signIn:"expired"`，而 magpie #6078 是单向棘轮——一次瞬时空读会把健康账号钉在「已退出登录」，只有「无 signIn 且无 error」的干净读取才清得掉；改为 `kept`，卡片仍给出「请登录并填写令牌」文案。④ **宿主取消信号没有上线**：`runTasks` 只在循环间隙查 `opts.signal`，在途请求不会被取消；现在一路传到 `requestJson`，取消不再计入站点错误、不再误触熔断。⑤ **取消被当成已领取**：被取消的运行仍返回 `outcome:"claimed"`，宿主当天不再重试，静默丢掉剩余奖励；改为 `failed`（重试命中站点幂等已领分支，无副作用）。⑥ **交付自检漏扫随包分发的测试文件**：`check.mjs` 把 `test/` 整目录豁免出运行时形状扫描，而 `pkg.files` 确实分发 `test/plugin.test.mjs`——短于 16 位或含标点的真令牌贴进去仍 36/0 全绿（已实测复现）。现全量统一扫描，49 处夹具改前缀拆分写法；白名单缺失路径由静默跳过改为逐条断言失败。⑦ **used% 断言自证恒真**：旧断言用返回的 amount/limit 反推 used，任何分母都成立，0.3.14 的口径修复实际没被守住；改为数值锚定 + 三分支表。⑧ **已取消的调用仍会写站点**：`runTasks` 的首个 abort 检查在喜欢循环里，而基线 rules 读与 `login/info` 在其之前无条件执行——`login/info` 是**写操作**，会记录当日登录发放；卡片被关掉后仍会把当天奖励花在一个没人读结果的运行上。现在入口即判 aborted，一次请求都不发。⑨ **合法空 body 被误判为不支持的流**：`response.body === null`（204/304/HEAD 或显式 `new Response(null)`）落进「非 WHATWG 响应」分支抛错，而 null 正是规范里的「无 body」；改为按空信封解析，非 WHATWG 桩（无 body 字段）仍拒绝。新增 10 项回归（写请求 CSRF 头、200 失败信封带数组 data、全量池分页、在途取消、预取消零触网、合法空 body、跨账号轮换门、cookie 删除与 id 编码单元锚定等），并把 3 处「非空字符串即通过」的弱断言收紧为成功/失败可区分；9 项修复全部经变异验证（改回旧写法即红）；150 项测试全绿，36 项自检全绿。

- **0.3.16**：第十一轮独立视角复核，修复 3 处确证缺陷：① `requestJson` 遇到非标准 WHATWG Response 时原先先 `text()` 缓冲整包才检查 256KB，改为先取消响应体并拒绝，避免无界内存分配。② loader 合并调用方 headers 后未删除陈旧 `Content-Length`/`Content-Encoding`，上游按错长度读体会 400/411/挂起；现在两者删除，自定义 header 保留。③ 跨账号会话固定：注入式 fetch 路径的轮换写回新增旧 token 失效证据检查（至少一站明确拒绝旧 key），并补齐 hop 顶/请求后/`getAuth()` 后/`auth.set()` 前的取消检查，避免取消后仍落库；ambient fetch 路径因重写代理会对两个 token 都回 200，保持原写回规则以免误登出健康账号。新增 4 项回归测试（140 项全绿，36 项自检全绿）。

- **0.3.15**：第十轮收尾（契约面与交付物）：① `tasks.html` 说明原先声称「不会替你点赞、收藏」，与插件实际提供的 `auto_likes` 自动收藏功能矛盾，改为如实描述（用本人令牌触发同一次登录、按选项对真实公开模型收藏、受站点当日上限约束、不邀请不发布不造假）；② 任务页 `localStorage` 存到 `null`/数组时不再抛错白屏；③ `auth.action` 现在把宿主的 `signal` 透传进任务运行，卡片被取消后不再后台继续收藏；④ `auth.checkin` 读凭据失败改为 `failed`（原 `ineligible` 会让宿主以为账号不具备签到资格而不再提供入口）；⑤ 实机脚本 `live-usage.mjs`/`live-checkin.mjs`/`tools/research.py` 仍读改名前的 `msmoli` 账号键，改为优先 `msmoli-plus`；⑥ README 的 `like_models` 默认值说明与真实目标池构造对齐；⑦ 交付自检的令牌卫生扫描新增「运行时形状」一路（按运行时接受的 printable-ASCII 类与 8 位下限扫非测试交付物，正则源文本按元字符排除），补齐原扫描 charset/长度窄于运行时接受面的缺口。新增 3 项回归测试（136 项全绿，36 项自检全绿）。

- **0.3.14**：第十轮穷尽式自检（主代理逐行通读 + 三路子代理深审），修复 15 处确证缺陷：① **轮换丢收藏历史**：`markStarred` 迁移不再被「本轮有新收藏」门控——`auto_likes=0` 或当日额度用完时仍会轮换会话，历史必须跟随宿主保留的令牌，否则下一轮把已收藏目标全部重 PUT。② **usage 失败路径锁外写回**：`persistRotation` 移入 `lockAndRefresh` 回调内（成功与失败两条路径），排队的并发调用不再读到已作废的旧令牌而误报 `signIn:"expired"`。③ **写回覆盖用户新凭据**：`persistRotation` 增加 `expected` 守卫，校验窗口内用户换号/重登不再被静默改回旧账号的轮换值。④ **登录态复核传输失败被当拒绝**：`readSiteData` 中 login/info 复核超时/网络错/非 JSON 属不确定证据，不再计入「两站都拒绝」而误登出健康账号。⑤ **校验把 403/风控 200 当死号**：403（CSRF/风控，`runTasks` 本就会刷新重试）与非鉴权类 200 失败信封不再判定为确定性拒绝，避免丢弃活轮换。⑥ **status 工具失败丢轮换**：与 usage/checkinCore 对齐，在锁内持久化失败前已落地的轮换。⑦ **校验不可取消**：`persistRotation` 接收 `fetchImpl`/`signal`，工具路径透传 `ctx.abort`，取消后不再持锁发站点请求（原先最坏 3 hop×2 站×10s 超过宿主 55s 窗口）。⑧ **hop 上限边界写回未校验值**：第 3 跳仍轮换时直接放弃写回，不再把任何站点都没确认过的候选存进凭据。⑨ **会话门控弱于写回门控**：jar 吸收 `m_session_id` 改用与写回完全一致的形状，畸形值不再污染整轮请求。⑩ **令牌有效性三处分裂**：`tokenOf`/`readStoredAuth`/写回统一同一形状，聊天可用的 key 不再让工具报「未登录」。⑪ **checkin/action 裸 rejection**：hop 上限或意外抛错改为契约对象 `{outcome:"failed",message}`。⑫ **csrf 显式清除被忽略**：删除语义现在真正清掉 jar 里的旧 csrf（空值 + 正 Max-Age 按 RFC 6265 保留）。⑬ **熔断误伤健康站点**：模型级 4xx（下架/无权限）不再累加站点故障计数，不再误报「站点暂时不可用」；目标池耗尽但站点仍有剩余次数时不再谎报「今日喜欢次数已用完」。⑭ **口径与去重**：`used%` 与 `amount/limit` 使用同一分母；`like_models` 覆盖列表去重；无 id 的整行兜底键只跨页去重，同页两笔合法同额奖励不再被合并少计。⑮ **状态文件与锁泄漏**：`markStarred` 失败清理 tmp、按键数剪枝（保留最近 32 键），账号锁 settle 后回收。⑯ **传输层五处**：`Content-Length` 超限预检也取消响应体（不再把连接挂到 GC）；`Origin` 按 RFC 6454 只发 `scheme://host`（目录请求原先带 `/v1` 路径）；目录有效性门与 `catalogFrom` 同样按 trim 后的 id 判定（带空白的可用目录不再被当故障）；`mergeSignals` 回退分支在合并 abort 后摘除监听器；`DEFAULT_MODEL` 兜底同时补进 `LIVE_MODEL_SET`。新增 23 项回归测试（133 项全绿），其中 3 项经变异测试确认能捕获修复前缺陷。

- **0.3.13**：第九轮全面自检：① 喜欢目标池改用站点完整公开目录（Dolphin 搜索分页，无需登录），推理 `/v1/models` 仅作回退——原先只取 ~42 个聊天子集，按每日 10 次约 4 天即耗尽；空池/失败信封不再当成功缓存。② `readRules` 对 HTTP 200 失败信封或非数组 data 返回 null，杜绝把历史登录奖励虚报为本次到账。③ 喜欢汇报仅在 `auto_likes>0` 时给出，0 次不再误报「今日喜欢次数已用完」；估算金额只用站点自身 amount，缺失/0/负值不再硬编码兜底；计数不可读时如实汇报本地成功数。④ 连续 3 次站点错误（5xx/网络）即熔断停止喜欢，不再打满预算并把站点故障误归因为「不可用模型」；取消发生在 403 CSRF 刷新期间不再补发重试 PUT，取消后不再多发一次计数读取。⑤ 流水分页按「上一页原始行数是否满页」续页，首页内部重复不再提前停页；末页为空即使触顶也判完整而非 partial。⑥ `numeric` 仅认十进制/科学计数字符串，拒绝 hex/octal/binary 伪装金额；用量百分比封顶 100。⑦ SSE 空闲看门狗改为「行首 carry」判定，连续非事件流与 0 字节 chunk 不再伪造进度续命。⑧ 轮换写回与 `readSiteData` 对齐：仅当所有站点都明确拒绝才丢弃，异域常规 401 叠加发行站瞬态抖动不再误丢有效轮换。⑨ 会话与 CSRF 吸收改用同一「2xx 且信封成功」门，200 失败信封不再造成旧会话配新 CSRF 的混代；`m_session_id` 非 `ms-` 值不入 jar。⑩ `requestJson` 在网络上按字节截断超限响应（chunked 无 Content-Length 也即读即取消），不再整包入堆后才拒。新增 18 项回归测试（110 项全绿）。

- **0.3.12**：第八轮全面自检：429 响应也经过空闲看门狗与取消包装；自动喜欢使用完整公开目录与种子目标，避免 18 个聊天模型全部收藏后永久耗尽；模型 ID 排除纯点段并逐段编码；跨页流水按交易 ID 去重；基线读取失败时不虚报历史奖励为本次收益、文案去重；取消发生在喜欢节拍等待期间时停止后续 PUT；签到返回值移除契约外 `signIn` 并保留失败前的会话轮换；轮换验证跟随二次轮换、区分明确失败与网络抖动；账号锁在每次排队完成后重新读凭据；本机凭据读取统一去首尾空白；无效凭据目录回退保持全量且标记 fellBack；目录缓存增加世代守卫并隔离共享请求取消；交付自检增加唯一工厂导出、全局 Symbol、整个 files 白名单卫生扫描。新增 14 项回归测试。

- **0.3.11**：补修 0.3.10 未实际落地的 0.3.10 变更（版本文档先行、代码遗漏），并增加两处审计发现——① `isAbort` 现仅认 `AbortError`（`TimeoutError` 的 message 含 "aborted"，旧写法跳过负缓存并让 models 工具直接抛）；② SSE 空闲判定改为仅认行首 `data:`，注释帧 `: data: ping` 不再续命；③ `auth.action` 也接入 `lockAndRefresh`；④ `readSiteData` 在任意站点读取失败时保留已发生的会话轮换并挂到 error 上，usage 侧持久化；⑤ 401 重试链中 login/info 已成功即证明令牌有效，第二次 balance 瞬态失败不再被当失效而误标账号；⑥ `modelscope_status` 在锁内写回轮换令牌，避免并发调用读到旧令牌。新增 7 项回归测试（78 项全绿）。

- **0.3.10**：第七轮自检修复 3 处真实缺陷——① **`isAbort` 过宽误杀超时**：`/abort/i` 匹配了 Node `TimeoutError`（"The operation was aborted due to timeout"），导致 `requestJson` 的 10s 单请求超时被当成调用方取消，跳过 30s 目录失败缓存并让 models 工具直接抛错；改为仅认 `name==="AbortError"`。② **卡片动作未走 `lockAndRefresh`**：`auth.action` 仍用旧 `withAccountLock`，等锁期间发生的轮换被忽略，第二个并发 action 拿旧令牌打两站全 401 并报「登录态失效」；改为与 `checkin` 一致的 `lockAndRefresh`。③ **`readSiteData` 部分成功丢失轮换**：balance/login 拿到新 session 但后续 ledger 抛错时，catch 只推入 error 而丢弃 `jar.token`，`usage` 钩子无法持久化新令牌、下次仍从死令牌开始；现在在 catch 中捕获 `jar.token` 变化并挂到抛出的 error 上，`usage` 侧在重抛前调用 `persistRotation`。新增 4 项回归测试（75 项全绿）。

- **0.3.7**：全面自检修复三处真实 bug——① **会话轮换后去重记忆丢失**：`runTasks` 原先只按起始令牌哈希保存已收藏集合，而宿主回写的是轮换后的令牌，下次签到读不到旧记忆 → 重新收藏已收藏目标、白白消耗喜欢次数（#317 死喜欢在轮换场景下复发）。改为同时按起始令牌与最终令牌双键持久化。② **tool 钩子轮换回写丢字段**：`modelscope_status`/`modelscope_checkin` 原先用伪造的 `{type:"api",key}` 记录回写轮换令牌，会抹掉宿主存在账号上的其它字段；新增 `readStoredAuth()` 返回完整记录，回写时合并保留。③ **模型条目缺顶层工具拼写**：`modelEntry` 只写了 `capabilities.toolcall`，缺契约要求的顶层 `toolcall`（动态目录）/`tool_call`（静态 config）——写错位置宿主静默判为不支持工具；补齐两种拼写与顶层 `attachment`。
- **0.3.6**：功能补全——按各模型权威 `config.json`（`max_position_embeddings`）实测填入 `limit.context`（18 个在用模型；MiniMax-M1-80k 按其服务窗口取 80k，未知模型保持 0 不臆造）；额度卡片显示**真实账号名**（login/info 的 `Data.Name`，按令牌缓存）；新增**同包 tool 钩子** `modelscope_status`/`modelscope_models`/`modelscope_checkin`（复用本插件登录态，透传 `ctx.abort` 55s 信号）。
- **0.3.5**：稳定性补全——loader 加 **SSE 空闲看门狗**（45s 无真实 `data:` 事件即中止，keepalive 不算进度）+ **首字节超时**（60s，超时 504、用户取消 499）；usage/checkin/卡片动作按账号**互斥串行**消除会话轮换竞态；喜欢遇 403 自动重取 CSRF 并重试一次；新增**卡片按钮「立即签到+喜欢」**（`magpie.cardActions===true` 才声明）。
- **0.3.4**：修复自动喜欢「死功能」——站点按实体永久去重（重复收藏回 400 `10010901002`），静态 8 目标在头一两天后全部撞去重、每日 0 入账。改为：持久化已收藏集合（`modelscope-starred.json`，按令牌哈希键控）+ 从实测可用目录自动挑未收藏目标 + PUT 间隔 1.2s + 把去重码识别为「已收藏、记住并跳过」。日奖励基线改到登录调用之前读取（此前快照在登录后取，永远误报「此前已到账」）。按 usage.jsonl 实测给 5 个会思考的模型声明 `reasoning:true`。目录失败回退给全量实测可用集并打 `magpie.fellBack` 标记 + 成功 10min/失败 30s 缓存与 inflight 去重。上游 429 无 `Retry-After` 时补默认值。清理 legacy `apiId`、config 不再覆盖用户自定义模型条目。
- **0.3.3**：供应商显示名去掉加号（ModelScope 魔粒）。

## 官方资料

- [魔粒体系说明](https://www.model%73cope.cn/docs/magicube/intro.md)
- [API-Inference 介绍](https://www.model%73cope.cn/docs/model-service/API-Inference/intro.md)
- [API-Inference 使用限制](https://www.model%73cope.cn/docs/model-service/API-Inference/limits.md)
- [魔粒账户页](https://www.model%73cope.cn/magicube/usage?tab=earn)

## License

MIT

