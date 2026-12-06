# 代码审查记录（说明）

本目录的两次审查由不同的委托审查智能体完成：

| 文件 | 覆盖 | 状态 |
|---|---|---|
| `protocol.review.md` | v0.2 协议设计（登录/喜欢/轮换/CSRF） | ✅ 已完成，P0 项见其顶部「状态」段，均已在 v0.3 关闭 |
| `code-audit.review.md` | v0.1 **原型**（最早的 index.mjs） | ⚠️ 历史记录：其中 P0-1「Cookie 常量」、P0-2「缺 auth.loader」、P0-3「错误站点误判登出」在 v0.2/v0.3 已修复，阅读时请以当前 `index.mjs` 为准 |

## v0.3 的代码级复核（主代理自查，逐条对应实现）

| 项 | 实现位置 | 测试 |
|---|---|---|
| Set-Cookie 删除语义（`Max-Age<=0`/过期 `Expires`/空值） | `parseSetCookie` | "parses deletion semantics out of Set-Cookie" |
| 只有 2xx + 成功信封才允许覆盖 `m_session_id` | `cookieJarFrom().set`、`requestJson` 的 `allowSession && signedIn` | "cookie jar only rotates the session on a signed-in response" |
| 轮换令牌写回前先验证（`/balance` 200 且 `ms-` 形状） | `persistRotation` | "checkin hands a rotated session ... after it proves itself"、"never writes back a rotation that fails to authenticate" |
| `usage` 串行 + 401 时补登录再重试一次 | `readSiteData` | 实机运行通过（余额/入账/剩余三数自洽） |
| 登出判定收紧到 401 或业务码 `10010101003` | `unauthorizedOf` | "unauthorizedOf stays narrow" |
| 奖励文案以站点计数差值给出（不按 HTTP 200 推算） | `runTasks` 的 `earnedOf`/`today_used` 差值 | "reports rewards from the site's counters"、"does not sign out on a 5xx" |
| 喜欢循环以「成功次数达到站点剩余额度」停止，并带尝试上限 | `runTasks` 的 `done`/`limit` | "runTasks signs in ... until daily remain is met"（2 次即停） |
| 写请求带 `Origin`，CSRF 由登录响应下发 | `requestJson` | 实机 PUT stars 200 |

## 未能完成的委托审查

`code-audit` 在新版代码上重跑了 5 次，全部被本机 Magpie 网关挡下：`dumate/deepseek-v4-pro` 429、`croli/DeepSeek-V4.1-Flash` 403、`marvis/deepseek-v4-1-flash-261017` 502、`raccoon/sn-qwen4-max` 连续 3 次重试仍 502、`hms/deepseek-v4.1-flash-free` 读超时。这是网关侧不稳定，不是插件问题；`tools/research.py` 现已内置 429/502/503 重试（3 次，指数退避），网关恢复后可直接重跑：

```powershell
& 'D:\DSH NEXT\Harness\dsh-home\dsh-runtimes\dsh-next-primary-runtime\dependencies\python\python.exe' `
  '.\magpie-msmoli-plus\tools\research.py' review --task code-audit --model 'raccoon/sn-qwen4-max'
```
