# modelscope

ModelScope 魔搭魔粒增强插件（Magpie）：模型调用 + 魔粒用量面板 + 每日自动登录与自动喜欢任务。

## 功能

| 能力 | 说明 |
|---|---|
| 🗓️ **每日自动登录** | 签到钩子调用 `GET /api/v1/users/login/info`，触发站点每日发放：注册并登录 +200 魔粒、绑定阿里云 +50 魔粒（当日有效，24h 过期） |
| ❤️ **自动喜欢任务** | 同一签到流程顺手对真实模型执行 `PUT /api/v1/models/<model>/stars`，收藏/喜欢任务 +2 魔粒/次，受站点当日剩余次数（`earn/rules` 的 `today_remain`）与插件开关双重约束；自动从未收藏过的可用模型里挑目标并记住已收藏的，PUT 间隔 1.2s |
| 📊 **魔粒用量卡片** | 余额、当日入账/支出、今日 API 调用次数、今日还可喜欢次数、最近到期时间 |
| 🧠 **模型调用** | 官方 OpenAI 兼容 API `https://api-inference.model%73cope.cn/v1`；目录实时读取 `/v1/models`，失败时保留兜底模型 |
| 🔄 **会话轮换自愈** | ModelScope 会用 `Set-Cookie` 轮换 `m_session_id`（实测：旧令牌立即 401）。插件维护 cookie jar，并把轮换后的令牌回写到账号，宿主重启后仍可用 |
| 🪪 **任务清单页** | `tasks.html`：官方奖励条件清单，可本地勾选（浏览器 localStorage），用于跟踪需人工完成的长期任务 |

插件不模拟发布 AIGC 作品、邀请新用户等需要真实内容的行为；这些规则无法也不应伪造，见下方「边界」。

## 安装

```powershell
magpie plugin add github:nircikt/magpie-modelscope
magpie plugin login msmoli-plus api
```

在提示中粘贴 ModelScope Access Token（<https://www.model%73cope.cn/my/myaccesstoken>），然后启用 `msmoli-plus` provider，并把插件签到开关打开。

### 选项（Providers → msmoli-plus → Options）

| 键 | 默认 | 说明 |
|---|---|---|
| `auto_likes` | `5` | 每日自动喜欢次数（0 = 关闭）；站点当日剩余不足时取较小值 |
| `like_models` | 内置 8 个线上模型 | 英文逗号分隔的模型 ID 列表，如 `Qwen/Qwen3.5-35B-A3B,Qwen/Qwen3.8-27B`；已下线的会被跳过 |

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

71 项单元测试 + 32 项交付自检；`test/live-checkin.mjs` 是可选的实机验证脚本（会真实触发登录与喜欢，谨慎使用）。

## 变更记录

- **0.3.9**：第六轮自检修复七处真实缺陷——① **取消在请求对象上丢失**：loader 只读 `init.signal`，宿主把 signal 放在 `Request` 上时取消不生效，请求白跑到 50s 首字节超时并误报 504；现在两个来源都合并，已取消则直接 499 且不发网络请求。② **头到达后取消被吞**：原先 headers 一到就摘掉 abort 监听并原样返回响应体，取消后上游流继续产出、占着单并发槽；新增 `cancellableBody`，取消时 `reader.cancel()` 且下游以 `AbortError` 结束（SSE 与非 SSE 都覆盖）。③ **非 SSE 响应体无看门狗**：JSON 头到达后 body 卡死没有任何计时器，现加空闲看门狗（50s 无字节即中止）。④ **HTTP 200 的失败目录被当成功缓存 10 分钟**：`/v1/models` 回 `success:false` 或空 rows 时归一成兜底集合并记为成功，宿主收不到 `fellBack`；现在格式不符即按失败处理（30s 短缓存 + fellBack 标记）。⑤ **取消污染目录缓存**：被取消的目录请求原先把 30s 失败缓存写死，随后健康调用 30s 内全被拒；现在 AbortError 直接抛出、不写缓存。⑥ **签到/额度在双站点上短路与轮换竞态**：`checkinCore` 首站失败即返回，`.ai` 账号被 `.cn` 拒绝就再也不会尝试第二站（还会把账号标成 `signIn:"expired"`）；同时令牌在等锁前捕获，等锁期间发生的轮换被忽略。现在只有最后一站拒绝才判失效，进锁后重读凭据并切换到新令牌（`lockAndRefresh`）。⑦ **工具链路与杂项**：`ctx.abort` 合并而非覆盖 `requestJson` 的 10s 单请求超时；喜欢循环与 1.2s 节拍可被取消（不再白占锁 13s 并谎报成功）；`getAuth` 存储异常返回 503 而非 401 鉴权失败；`Max-Age` 按 RFC 6265 优先于 `Expires`；错误响应不再注入 CSRF cookie；SSE 的 `data:` 被 TCP 分段切开时不再误判空闲。新增 12 项回归测试（71 项全绿）。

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
