# Magpie `msmoli-plus` 原型代码审查报告

> 说明：以下为静态审查结论，未执行任何构建/测试/网络请求。证据以函数名与关键语句定位（源码未提供行号）。

---

## P0 — 必须先修（安全/契约破损）

### P0-1 站点请求写死凭据，传入 token 完全未使用（密钥泄露 + 串号）
- **证据**：`readFromSite(site, token, path, fetchImpl)` 中 `Cookie: "m_session_id=" + token,` 是常量字面量，函数体内没有任何位置引用 `token`；`readSiteData(token, …)` 把 token 传进来后被丢弃。
- **问题**：
  1. 真实密钥被硬编码进插件源码并随包分发（占位符会在运行前替换为真实值），任何拿到插件的人都拿到该账号凭据；`safeError` 只能兜住错误文本，兜不住源码常量。
  2. 所有使用者读到的都是同一个账号的余额/流水，`tokenOf` 校验、`auth.methods` 登录框、"站点不匹配"逻辑全部形同虚设。
  3. 同一份凭据被无条件发往 `SITES` 两个不同站点（.cn/.ai），属于跨源凭据扩散。
- **修复**：
  - 删除常量 Cookie，改为由本次 `getAuth()` 得到的 token 构造请求头（按官方文档的鉴权方式：Cookie 名或 `Authorization`，以实际契约为准，不要臆造字段）；`readFromSite` 必须消费 `token` 参数，token 为空直接抛错不发请求。
  - 在仓库加"源码不得出现凭据字面量"的静态检查；CI 中扫描 `Cookie:`/`ms-` 常量。
  - 站点选择应基于 token 归属（登录时记录 site），而不是把同一凭据依次撒向所有站点。

### P0-2 provider 契约缺 `auth.loader`，模型调用必然未鉴权
- **证据**：`MsmoliPlusPlugin` 返回的 `auth` 只有 `provider / maxConcurrency / methods / usage / checkin`，没有 `loader`；`config()` 只写 `npm / api / models`，未注入任何 apiKey；`provider.models(_provider, { auth } = {})` 解构了 `auth` 却从不使用。
- **问题**：宿主拿不到把用户 token 注入 `@ai-sdk/openai-compatible` 请求的入口，`api-inference` 的 chat/completions 与个性化模型列表都会 401；`methods` 也没有对应的授权/校验回调，登录流程无法闭环。
- **修复**：实现宿主文档定义的 `auth.loader`（从存储读取 auth → `tokenOf` 校验 → 返回 SDK 所需的 apiKey/headers），并在 `provider.models` 中使用 `auth`；`loader` 内不做网络请求、不抛原始凭据；补一条契约测试断言 `typeof plugin.auth.loader === "function"` 且其输出携带当前 token。

### P0-3 错误站点 + 临时故障 ⇒ 误判登录失效并强制登出
- **证据**：`readSiteData` 中 401 分支 `failures.push(new Error("该站点不接受此访问令牌")); continue;`，末尾 `if (failures.some((e) => /401|令牌|未登录|失效|过期/i.test(...))) throw Object.assign(..., { signIn: "expired" })`。
- **问题**：
  - 只要**任一站点**拒绝（token 本就只属于另一站点），而正确站点这次遇到超时/5xx/非 JSON，`some()` 依然命中 → 宿主收到 `signIn: "expired"`，把有效登录清掉。这是典型的"错误站点导致错误登出"。
  - 用正则匹配人类文案