# ModelScope 魔粒+ 插件协议审核（v0.2）

> 状态：本报告针对 v0.2 设计；下列 P0 已在新版关闭 —
> ① 仅 2xx 且信封成功时才允许覆盖 `m_session_id`（401 自带的会话 cookie 不再写坏登录）；
> ② 写回前先用 `/openapi/v1/magicubes/balance` 验证新令牌（实测轮换值确实是可用推理 Bearer，`/v1/models` 与 `chat/completions` 均 200）；
> ③ `usage` 改为串行 + 401 时补一次登录再重试；
> ④ `unauthorizedOf` 收紧到 401 或业务码 `10010101003`，403/429/5xx 不再算登出；
> ⑤ 奖励文案改由 `earn/rules` 的 `today_earned_amount`/`today_used` 差值给出，不再按 HTTP 200 次数推算；
> ⑥ 写请求补 `Origin` 头。
> 仍保留的原设计：`m_session_id` 与推理 Key 是同一凭据体系的同一个值（已实测），因此不存在报告担心的"两套凭据互相覆盖"。

> 说明：以下为静态代码/文档审阅，未执行任何测试或实机请求。所引"实机 2→5、+6"仅作为你提供的观测数据参与推理。

## 0. 总体结论

**当前设计不可靠**，核心问题不是"能不能拿到魔粒"，而是三点：
1. **凭据命名空间混用**：把 Web 会话 cookie `m_session_id` 与 API-Inference 的 `ms-` Bearer key 塞进同一个 `auth.key`，轮换写回会破坏模型调用能力。
2. **轮换处理只在 checkin 半程生效**：`usage` 路径同样会触发轮换却不写回，且并发请求 + 无条件 `jar.set` 会自造 401 → 误判登出。
3. **收益上报未经服务端验证**：`+done*2`、`200+50` 是本地推算，与你自己的实机数据（5 次 PUT 只 +3 计数）矛盾。

---

## 1. P0 缺陷（会造成账号/凭据损坏或误判登出）

### 1.1 轮换令牌写回污染 API Key（最严重）
- 证据：`writeToken()` → `client.auth.set({ ...auth, key: token })`；`tokenOf()` 要求 `/^ms-[\x21-\x7e]+$/`；`auth.loader().fetch` 用同一 `key` 作 `Authorization: Bearer`。
- 缺陷：
  - 若站点轮换下发的 `m_session_id` 不带 `ms-` 前缀（Web 会话与 API Key 是两套凭据体系），写回后 `tokenOf()` 直接返回 `""` → `usage` 报"请登录"、`checkin` 报 ineligible、**模型调用全部 401**，且原 API Key 已被覆盖、不可恢复。
  - 即便前缀偶然一致，"Web 会话令牌"也不等于"推理 API Key"，把它当 Bearer 发往 `api-inference` 属于语义错配。
- 修复：会话 cookie 与 API Key **分离存储**（独立字段/独立凭据条目），`auth.key` 永不被 cookie 覆盖；`safeError` 的脱敏正则也需覆盖新会话格式（当前只脱敏 `ms-`，非 ms- 会话会明文进日志）。

### 1.2 无条件应用 Set-Cookie，包括错误响应
- 证据：`requestJson()` 中 `jar.set(response.headers)` 在读取状态码之前、无条件执行；`checkin` 只判断 `rotated && rotated !== token` 就写回。
- 缺陷：401/403/5xx 常伴随 `Set-Cookie: m_session_id=; Max-Age=0` 或下发**匿名会话**。当前实现会：
  - 用空值/匿名会话覆盖有效令牌 → 同一轮后续请求全部未登录；
  - `parseSetCookie` 完全不解析 `Max-Age/Expires/Domain/Path`，删除语义被当成"新值"；
  - 匿名会话可能被 `writeToken` 持久化，**销毁用户凭据**。
- 修复：仅在 `response.ok && okEnvelope(body)` 且该响应被判定为"已认证"时应用会话 cookie；解析删除属性；写回前必须用新令牌做一次只读确认（如 `BALANCE_PATH`）成功才持久化。

### 1.3 `usage` 路径轮换不写回 + 并发自造 401
- 证据：`readSiteData()` 中 `Promise.all([balance, ledger, rate, rules])` 共用一个 jar、同一个旧 `m_session_id`；函数内**没有任何 writeToken**；`readLedger` 之后还会串行翻页。
- 缺陷：
  - 若站点"每次响应轮换、旧值立即 401"（你在 ③ 中的前提），4 个并发请求中至多 1 个成功，其余 401 → `unauthorizedSites++` → 两站点皆然 → 抛 `signIn: "expired"`，**误判登出**。
  - `jar.set` 在并发下是"最后完成者胜"，可能把较早响应的旧轮换值写成最终值（乱序覆盖）。
  - `usage` 成功轮换后不写回，下一次 `usage/checkin` 仍用旧令牌 → 再次误判登出。`usage` 与 `checkin` 之间也无互斥（`auth.maxConcurrency:1` 不覆盖 usage 内部的 `Promise.all`）。
- 修复：站点接口**串行化 + 单飞（single-flight）轮换**；每账号一把锁覆盖 usage/checkin；轮换后立刻在同一 jar 内继续；只读路径也要持久化（或改为只读路径不触发轮换的会话策略）；401 先做一次"换新令牌重试"再判 expired。

### 1.4 `unauthorizedOf` 正则过宽 → 风控/参数错误被当成登出
- 证据：`/unauthori[sz]ed|user not logged in|未登录|令牌|失效|过期/i`，且对任意状态码的 body 生效。
- 缺陷：`"令牌桶限流"`、`"参数失效"`、`"验证码已过期"`、`"活动已过期"` 都会命中 → 返回 `signIn: "expired"`，宿主可能据此清除登录态。429/5xx 也被纳入判定。
- 修复：白名单化——仅 `401`（或站点明确的未登录业务码，如测试中出现的 `10010101003`）判定；`403` 视为 CSRF/风控而非登出；`429/5xx` 一律非认证错误；删除 `令牌|失效|过期` 这类泛化词。

---

## 2. P1 缺陷（收益不可信、CSRF/风控处理缺失）

### 2.1 收益推算与实机不符（可证伪）
- 证据：`runTasks` 中 `if (res.response.ok && okEnvelope(res.body)) done++`，随后 `自动喜欢 ×${done}（+${done*2} 魔粒）`。
- 与你的实机对照：`want=5`、`remain=8` → `budget=5`，5 次 PUT 若全 200 则文案应为"×5（+10）"，但计数只 2→5（+3，+6）。说明 **PUT 返回成功 ≠ 计入奖励**（已收藏目标幂等无奖励、或非本人校验/去重）。当前文案是**虚报**。
- 附带：`models.slice(0, Math.max(budget, models.length))` 恒等于 `models`，是无效表达式；`budget` 按"尝试次数"而非"实际入账次数"消费，遇到已收藏目标会**少做**。
- 修复：奖励文案一律以 `RULES_PATH` 的 `today_used/today_earned_amount` 差值（或 `LEDGER_PATH` 中 `rule_key=interaction_like` 的当日 EARN）为准；循环条件改为"入账增量 < 目标 且 尝试数 < 上限"；`amount` 从规则读（`interaction_like.amount=2`），不硬编码。

### 2.2 `daily_active` 判定与 `200+50` 文案无依据
- 证据：`dailyToday === 1 ? "今日登录奖励已到账（200+50）"`；`outcome = login.ok ? "claimed" : "done"`。
- 缺陷：`today_used===1` 只说明"今天已发过"，不能证明**本次触发**发放；`+50` 属独立规则 `aliyun_bindlogin`（见 `research/earn-rules.json`，需已绑定阿里云），未绑定账号会被虚报。规则缺失时仍返回 `claimed`。
- 修复：以 login 前后 rules 差值判定 `claimed / already_claimed / unverified`；`aliyun_bindlogin` 单独按其 `today_used` 判定；文案金额取 `amount` 字段。

### 2.3 CSRF 生命周期无管理
- 证据：`jar.csrf()` 仅在 `POST/PUT/DELETE` 且非空时附加；csrf 只来源于 `runTasks` 起始的一次 `login/info`。
- 缺陷：
  - `login/info` 返回 200 但未下发 `csrf_token`（已持有、未变更）→ jar 无 csrf → PUT 裸发 → 403，被计入 `failed++` 并显示"跳过 N 个不可用模型"，**掩盖真实原因**。
  - 循环中若 stars 响应轮换 `m_session_id`，csrf 与新会话可能失配 → 后续全部 403，无刷新重试。
  - `decodeURIComponent` 失败时静默回退 raw，双提交 cookie/header 不一致同样 403。
  - PUT 未带 `Origin`（仅 `Referer: site/`），部分同源校验会拒绝。
- 修复：写操作前确保 csrf 存在（缺失则重取 `login/info` 一次）；遇 403/csrf 类错误**最多一次**