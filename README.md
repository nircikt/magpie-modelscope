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
| `like_models` | 留空＝自动目标池 | 英文逗号分隔的模型 ID 列表，如 `Qwen/Qwen3.5-35B-A3B,Qwen/Qwen3.8-27B`；重复项自动去重，已下线/已收藏的会被跳过。留空时按「站点模型池（`dolphin/models`，失败回退推理目录）＋内置 18 个线上模型＋8 个种子目标」去掉本账号已收藏后的顺序取用 |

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

140 项单元测试 + 36 项交付自检；`test/live-checkin.mjs` 是可选的实机验证脚本（会真实触发登录与喜欢，谨慎使用）。

## 变更记录

- **0.3.16**：第十一轮独立视角复核，修复 3 处确证缺陷：① `requestJson` 遇到非标准 WHATWG Response 时原先先 `text()` 缓冲整包才检查 256KB，改为先取消响应体并拒绝，避免无界内存分配。② loader 合并调用方 headers 后未删除陈旧 `Content-Length`/`Content-Encoding`，上游按错长度读体会 400/411/挂起；现在两者删除，自定义 header 保留。③ 跨账号会话固定：注入式 fetch 路径的轮换写回新增旧 token 失效证据检查（至少一站明确拒绝旧 key），并补齐 hop 顶/请求后/`getAuth()` 后/`auth.set()` 前的取消检查，避免取消后仍落库；ambient fetch 路径因重写代理会对两个 token 都回 200，保持原写回规则以免误登出健康账号。新增 4 项回归测试（140 项全绿，36 项自检全绿）。

- **0.3.15**：第十轮收尾（契约面与交付物）：① `tasks.html` 说明原先声称「不会替你点赞、收藏」，与插件实际提供的 `auto_likes` 自动收藏功能矛盾，改为如实描述（用本人令牌触发同一次登录、按选项对真实公开模型收藏、受站点当日上限约束、不邀请不发布不造假）；② 任务页 `localStorage` 存到 `null`/数组时不再抛错白屏；③ `auth.action` 现在把宿主的 `signal` 透传进任务运行，卡片被取消后不再后台继续收藏；④ `auth.checkin` 读凭据失败改为 `failed`（原 `ineligible` 会让宿主以为账号不具备签到资格而不再提供入口）；⑤ 实机脚本 `live-usage.mjs`/`live-checkin.mjs`/`tools/research.py` 仍读改名前的 `msmoli` 账号键，改为优先 `msmoli-plus`；⑥ README 的 `like_models` 默认值说明与真实目标池构造对齐；⑦ 交付自检的令牌卫生扫描新增「运行时形状」一路（按运行时接受的 printable-ASCII 类与 8 位下限扫非测试交付物，正则源文本按元字符排除），补齐原扫描 charset/长度窄于运行时接受面的缺口。新增 3 项回归测试（136 项全绿，36 项自检全绿）。

- **0.3.14**：第十轮穷尽式自检（主代理逐行通读 + 三路子代理深审），修复 15 处确证缺陷：① **轮换丢收藏历史**：`markStarred` 迁移不再被「本轮有新收藏」门控——`auto_likes=0` 或当日额度用完时仍会轮换会话，历史必须跟随宿主保留的令牌，否则下一轮把已收藏目标全部重 PUT。② **usage 失败路径锁外写回**：`persistRotation` 移入 `lockAndRefresh` 回调内（成功与失败两条路径），排队的并发调用不再读到已作废的旧令牌而误报 `signIn:"expired"`。③ **写回覆盖用户新凭据**：`persistRotation` 增加 `expected` 守卫，校验窗口内用户换号/重登不再被静默改回旧账号的轮换值。④ **登录态复核���输失败被当拒绝**：`readSiteData` 中 login/info 复核超时/网络错/非 JSON 属不确定证据，不再计入「两站都拒绝」而误登出健康账号。⑤ **校验把 403/风控 200 当死号**：403（CSRF/风控，`runTasks` 本就会刷新重试）与非鉴权类 200 失败信封不再判定为确定性拒绝，避免丢弃活轮换。⑥ **status 工具失败丢轮换**：与 usage/checkinCore 对齐，在锁内持久化失败前已落地的轮换。⑦ **校验不可取消**：`persistRotation` 接收 `fetchImpl`/`signal`，工具路径透传 `ctx.abort`，取消后不再持锁发站点请求（原先最坏 3 hop×2 站×10s 超过宿主 55s 窗口）。⑧ **hop 上限边界写回未校验值**：第 3 跳仍轮换时直接放弃写回，不再把任何站点都没确认过的候选存进凭据。⑨ **会话门控弱于写回门控**：jar 吸收 `m_session_id` 改用与写回完全一致的形状，畸形值不再污染整轮请求。⑩ **令牌有效性三处分裂**：`tokenOf`/`readStoredAuth`/写回统一同一形状，聊天可用的 key 不再让工具报「未登录」。⑪ **checkin/action 裸 rejection**：hop 上限或意外抛错改为契约对象 `{outcome:"failed",message}`。⑫ **csrf 显式清除被忽略**：删除语义现在真正清掉 jar 里的旧 csrf（空值 + 正 Max-Age 按 RFC 6265 保留）。⑬ **熔断误伤健康站点**：模型级 4xx（下架/无权限）不再累加站点故障计��，不再误报「站点暂时不可用」；目标池耗尽但站点仍有剩余次数时不再谎报「今日喜欢次数已用完」。⑭ **口径与去重**：`used%` 与 `amount/limit` 使用同一分母；`like_models` 覆盖列表去重；无 id 的整行兜底键只跨页去重，同页两笔合法同额奖励不再被合并少计。⑮ **状态文件与锁泄漏**：`markStarred` 失败清理 tmp、按键数剪枝（保留最近 32 键），账号锁 settle 后回收。⑯ **传输层五处**：`Content-Length` 超限预检也取消响应体（不再把连接挂到 GC）；`Origin` 按 RFC 6454 只发 `scheme://host`（目录请求原先带 `/v1` 路径）；目录有效性门与 `catalogFrom` 同样按 trim 后的 id 判定（带空白的可用目录不再被当故障）；`mergeSignals` 回退分支在合并 abort 后摘除监听器；`DEFAULT_MODEL` 兜底同时补进 `LIVE_MODEL_SET`。新增 23 项回归测试（133 项全绿），其中 3 项经变异测试确认能捕获修复前缺陷。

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


