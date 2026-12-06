// ModelScope Magicube companion for magpie — v0.3
// Model calls (official OpenAI-compatible API), usage card, daily sign-in and
// like tasks. All write actions are the account-holder's own: the plugin only
// performs what a logged-in user does on the site (daily login, starring
// models), bounded by the site's own daily caps and rewards reported from the
// site's own counters.

const PROVIDER_ID = "msmoli-plus"
const PROVIDER_NAME = "ModelScope 魔粒+"
const API_BASE = "https://api-inference.model\u0073cope.cn/v1"
const API_ORIGIN = new URL(API_BASE).origin
const SITES = ["https://model\u0073cope.cn", "https://model\u0073cope.ai"]
const UA = "magpie-plugin-msmoli-plus/0.3 (+https://model\u0073cope.cn)"
const MAX_BODY = 256 * 1024
const REQUEST_TIMEOUT_MS = 10_000
const DEFAULT_MODEL = "Qwen/Qwen3.5-35B-A3B"
const PAGE_SIZE = 50
const MAX_PAGES = 8
const MAX_LIKE_ATTEMPTS = 16
const AUTH_PATH = "/api/v1/users/login/info"
const BALANCE_PATH = "/openapi/v1/magicubes/balance"
const LEDGER_PATH = "/openapi/v1/magicubes/transactions"
const RULES_PATH = "/openapi/v1/magicubes/earn/rules"
const RATE_PATH = "/api/v1/inference/rate-limit"
const STARS_PATH = "/api/v1/models/{model}/stars"
// Measured 2026-12-06: the site's business code for "not signed in".
const NOT_SIGNED_IN_CODE = "10010101003"

// Models measured usable for this account (2026-12-06, minimal chat call 200):
// the /v1/models catalog lists far more ids than the account can actually
// reach ("has no provider supported", no-permission 401/403, internal models).
// The catalog is still fetched live, then intersected with this set; when the
// catalog is unreachable the set itself is the fallback.
const LIVE_MODELS = [
  "deepseek-ai/DeepSeek-V4-Pro-0813",
  "deepseek-ai/DeepSeek-V4.1-Flash-1017",
  "MiniMax/MiniMax-M1-80k",
  "mistralai/Mistral-Large-Instruct-2407",
  "opencompass/CompassJudger-1-32B-Instruct",
  "Qwen/Qwen3.5-122B-A10B",
  "Qwen/Qwen3.5-27B",
  "Qwen/Qwen3.5-35B-A3B",
  "Qwen/Qwen3.5-397B-A17B",
  "Qwen/Qwen3.8-27B",
  "Qwen/Qwen3.8-Flash-Next",
  "Qwen/Qwen4-35B-A3B",
  "Shanghai_AI_Laboratory/Intern-S2-Preview",
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2412",
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2504",
  "XingChen-AGI/Xing4.1-Preview",
  "ZhipuAI/GLM-5.2",
  "ZhipuAI/GLM-4.7-Flash", // 429 during the probe = rate-limited, not unavailable
]
const LIVE_MODEL_SET = new Set(LIVE_MODELS)
if (!LIVE_MODEL_SET.has(DEFAULT_MODEL)) LIVE_MODELS.push(DEFAULT_MODEL)

// Default like targets: models confirmed live on ModelScope API-Inference
// (measured 2026-12-06 via /v1/models). Unknown or delisted ids are skipped.
const DEFAULT_LIKE_MODELS = [
  "Qwen/Qwen3.5-35B-A3B",
  "Qwen/Qwen3.8-27B",
  "deepseek-ai/DeepSeek-V4.1-Flash-1017",
  "ZhipuAI/GLM-5.2",
  "MiniMax/MiniMax-M1-80k",
  "Qwen/Qwen3.5-122B-A10B",
  "Qwen/Qwen4-35B-A3B",
  "Shanghai_AI_Laboratory/Intern-S2-Preview",
]

const isRecord = (x) => x !== null && typeof x === "object" && !Array.isArray(x)
const numeric = (x) => (typeof x === "number" || (typeof x === "string" && x.trim() !== "")) && Number.isFinite(Number(x))
const money = (x) => Number(Number(x).toFixed(2))

function tokenOf(auth) {
  if (auth?.type !== "api" || typeof auth.key !== "string") return ""
  const key = auth.key.trim()
  return /^ms-[\x21-\x7e]+$/.test(key) ? key : ""
}

function okEnvelope(body) {
  if (!isRecord(body)) return false
  if (typeof body.success === "boolean") return body.success
  if (typeof body.Success === "boolean") return body.Success
  const code = body.Code ?? body.code
  return code !== undefined && String(code) === "200"
}

// ── Set-Cookie ─────────────────────────────────────────────────────────
// A parsed Set-Cookie: name, value, and whether it deletes the cookie
// (Max-Age<=0 or an Expires in the past), which must never be written into the
// jar as a value: an empty session cookie would erase a working sign-in.
function parseSetCookie(header) {
  if (typeof header !== "string") return null
  const parts = header.split(";")
  const eq = (parts[0] ?? "").indexOf("=")
  if (eq <= 0) return null
  const name = parts[0].slice(0, eq).trim()
  const value = parts[0].slice(eq + 1).trim()
  if (!name) return null
  let deleted = false
  for (const part of parts.slice(1)) {
    const [rawKey, ...rest] = part.split("=")
    const key = rawKey.trim().toLowerCase()
    const val = rest.join("=").trim()
    if (key === "max-age" && Number(val) <= 0) deleted = true
    if (key === "expires") {
      const at = Date.parse(val)
      if (Number.isFinite(at) && at <= Date.now()) deleted = true
    }
  }
  if (value === "") deleted = true
  return { name, value, deleted }
}

// cookieJarFrom keeps the site's session cookies for one account. Only a
// successful, signed-in response may replace m_session_id: measured, a 401 is
// accompanied by session cookies of its own, and writing those in would
// destroy a working sign-in.
function cookieJarFrom(token) {
  const jar = new Map()
  jar.set("m_session_id", token)
  const setCookieNames = new Set(["csrf_token", "csrf_session", "source"])
  const set = (headers, { allowSession = false } = {}) => {
    let rotated = false
    const values = typeof headers?.getSetCookie === "function" ? headers.getSetCookie()
      : typeof headers?.get === "function" && headers.get("set-cookie") ? [headers.get("set-cookie")]
        : []
    for (const raw of values) {
      const parsed = parseSetCookie(raw)
      if (!parsed || parsed.deleted) continue
      if (parsed.name === "m_session_id") {
        if (!allowSession) continue
        if (jar.get("m_session_id") !== parsed.value) rotated = true
        jar.set("m_session_id", parsed.value)
      } else if (setCookieNames.has(parsed.name)) {
        jar.set(parsed.name, parsed.value)
      }
    }
    return rotated
  }
  return {
    jar,
    get token() { return jar.get("m_session_id") || "" },
    header() {
      return [...jar.entries()].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join("; ")
    },
    csrf() {
      const raw = jar.get("csrf_token") || ""
      if (!raw) return ""
      try { return decodeURIComponent(raw) } catch { return raw }
    },
    set,
  }
}

async function requestJson(site, jar, path, { method = "GET", body, fetchImpl = fetch, allowSession = false } = {}) {
  const url = `${site}${path}`
  const headers = {
    Accept: "application/json",
    "User-Agent": UA,
    Referer: `${site}/`,
    Origin: site,
  }
  const cookie = jar.header()
  if (cookie) headers.Cookie = cookie
  if (body !== undefined) headers["Content-Type"] = "application/json"
  const write = method === "POST" || method === "PUT" || method === "DELETE"
  if (write && jar.csrf()) headers["X-CSRF-TOKEN"] = jar.csrf()
  const response = await fetchImpl(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const length = Number(response.headers?.get?.("content-length") ?? NaN)
  if (Number.isFinite(length) && length > MAX_BODY) throw new Error("响应过大")
  const text = await response.text()
  if (new TextEncoder().encode(text).byteLength > MAX_BODY) throw new Error("响应过大")
  let parsed = null
  try { parsed = text ? JSON.parse(text) : {} } catch { throw new Error("ModelScope 返回了非 JSON 响应") }
  const signedIn = response.ok && okEnvelope(parsed)
  const rotated = jar.set(response.headers, { allowSession: allowSession && signedIn })
  return { response, body: parsed, rotated }
}

// ── Model catalog ──────────────────────────────────────────────────────
function modelEntry(id, name = id) {
  return {
    id,
    name,
    apiId: id,
    api: { id, url: "", npm: "@ai-sdk/openai-compatible" },
    status: "active",
    variants: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 0, output: 0 },
    modalities: { input: ["text"], output: ["text"] },
    capabilities: {
      temperature: true,
      reasoning: false,
      toolcall: true,
      attachment: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    owned_by: "ModelScope",
  }
}

function catalogFrom(payload, liveSet = LIVE_MODEL_SET) {
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : []
  const catalog = {}
  for (const row of rows) {
    const id = typeof row?.id === "string" ? row.id.trim() : ""
    if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id) || catalog[id]) continue
    // Only expose ids the account can actually reach; everything else in the
    // catalog is noise ("no provider supported", no-permission models).
    if (!liveSet.has(id)) continue
    catalog[id] = modelEntry(id, typeof row.name === "string" && row.name.trim() ? row.name.trim() : id)
  }
  // The live set itself is the floor: a catalog that lost every usable id
  // (a rename, a delisting) must not empty the model list.
  if (!Object.keys(catalog).length) {
    for (const id of liveSet) catalog[id] = modelEntry(id)
  }
  if (!catalog[DEFAULT_MODEL]) catalog[DEFAULT_MODEL] = modelEntry(DEFAULT_MODEL)
  return catalog
}

async function fetchCatalog(fetchImpl = fetch) {
  // API_BASE already carries /v1; the catalog lives at <base>/models.
  const { response, body } = await requestJson(API_BASE, cookieJarFrom(""), "/models", { fetchImpl })
  if (!response.ok) throw new Error(`ModelScope 模型目录 HTTP ${response.status}`)
  return catalogFrom(body)
}

// ── Usage data ─────────────────────────────────────────────────────────
function todayCN(now = Date.now()) {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function datePart(value) {
  const s = String(value ?? "")
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ""
}

function parseBeijingTime(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(value ?? ""))
  if (!m) return ""
  const [, y, mo, d, h, mi, s] = m
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31 || +h > 23 || +mi > 59 || +s > 59) return ""
  const ms = Date.UTC(+y, +mo - 1, +d, +h - 8, +mi, +s)
  const check = new Date(ms + 8 * 60 * 60 * 1000)
  if (check.getUTCFullYear() !== +y || check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d) return ""
  return new Date(ms).toISOString()
}

function amountOf(row) {
  const value = row?.total_amount
  if (!numeric(value)) throw new Error("账单金额字段 total_amount 缺失或无效")
  return Number(value)
}

function ruleMapOf(rulesBody) {
  const rows = Array.isArray(rulesBody?.data) ? rulesBody.data : []
  const map = new Map()
  for (const row of rows) {
    if (isRecord(row) && typeof row.rule_key === "string") map.set(row.rule_key, row)
  }
  return map
}

function summarize(balanceBody, ledgerBody, rateBody, rulesBody, now = Date.now(), partial = false) {
  if (!okEnvelope(balanceBody) || !isRecord(balanceBody.data) || !numeric(balanceBody.data.available_balance)) {
    throw new Error("余额接口格式不符合预期")
  }
  if (!okEnvelope(ledgerBody) || !isRecord(ledgerBody.data) || !Array.isArray(ledgerBody.data.records)) {
    throw new Error("流水接口格式不符合预期")
  }
  const day = todayCN(now)
  let earned = 0
  let spent = 0
  let earliest = ""
  for (const row of ledgerBody.data.records) {
    if (!isRecord(row)) continue
    if (datePart(row.gmt_created) === day) {
      if (row.type === "EARN") earned += amountOf(row)
      if (row.type === "SPEND_CONFIRM") spent += amountOf(row)
    }
    if (row.type === "EARN" && typeof row.expire_at === "string") {
      const expires = parseBeijingTime(row.expire_at)
      if (expires && Date.parse(expires) > now && (!earliest || expires < earliest)) earliest = expires
    }
  }
  const available = money(Math.max(0, Number(balanceBody.data.available_balance)))
  earned = money(Math.max(0, earned))
  spent = money(Math.max(0, spent))
  const denominator = earned > 0 && (spent <= earned || available === 0) ? earned : spent + available
  const used = denominator > 0 ? Math.round((spent / denominator) * 10_000) / 100 : (available === 0 ? 100 : 0)
  const rateData = rateBody?.Data ?? rateBody?.data ?? {}
  const calls = numeric(rateData?.currentUsagePerDay) ? Number(rateData.currentUsagePerDay) : null
  const rules = ruleMapOf(rulesBody)
  const remainOf = (key) => {
    const row = rules.get(key)
    return row && numeric(row.today_remain) ? Number(row.today_remain) : null
  }
  const remainLike = remainOf("interaction_like")
  const remainDaily = remainOf("daily_active")
  const notes = [
    `今日用 ${spent} / 入账 ${earned} · 余额 ${available}`,
    ...(calls === null ? [] : [`今日 API 调用 ${calls} 次`]),
    ...(remainLike === null ? [] : [`今日还可喜欢 ${remainLike} 次`]),
    ...(remainDaily === null ? [] : [`今日登录奖励 ${remainDaily === 0 ? "已领" : "未领"}`]),
    ...(partial ? ["流水只读到最近部分记录"] : []),
  ]
  return {
    plan: "ModelScope 魔粒账户",
    balance: `${available} 魔粒可用`,
    windows: [{
      name: "魔粒",
      used,
      amount: spent,
      limit: earned,
      unit: "魔粒",
      display: notes.join(" · "),
      ...(earliest ? { resetsAt: earliest } : {}),
      span: 86400,
    }],
  }
}

function pageData(result) {
  const body = result?.body
  if (!result?.response?.ok || !okEnvelope(body) || !isRecord(body.data) || !Array.isArray(body.data.records)) {
    throw new Error("交易流水响应格式或状态异常")
  }
  return body.data
}

async function readLedger(site, jar, first, fetchImpl) {
  const firstData = pageData(first)
  const records = [...firstData.records]
  const total = numeric(firstData.total) ? Number(firstData.total) : null
  const advertisedPageSize = numeric(firstData.page_size) ? Number(firstData.page_size) : PAGE_SIZE
  const pageSize = Math.max(1, Math.min(PAGE_SIZE, advertisedPageSize))
  let page = 1
  let partial = false
  while (records.length < (total ?? pageSize) && records.length >= pageSize) {
    if (page >= MAX_PAGES) { partial = true; break }
    page++
    const next = await requestJson(site, jar, `${LEDGER_PATH}?page=${page}&page_size=${pageSize}`, { fetchImpl })
    const nextData = pageData(next)
    if (nextData.records.length === 0) break
    records.push(...nextData.records)
    if (nextData.records.length < pageSize) break
  }
  if (total !== null && records.length < total) partial = true
  return { body: { ...first.body, data: { ...firstData, records } }, partial }
}

// unauthorizedOf is deliberately narrow: only a 401 or the site's own
// "not signed in" business code counts. A 403 (CSRF/risk control), a 429 or a
// 5xx is not evidence about the sign-in, and treating it as one would have the
// host clear a working account.
function unauthorizedOf(got) {
  if (!got?.response) return false
  if (got.response.status === 401) return true
  const body = got.body
  if (!isRecord(body)) return false
  const code = String(body.Code ?? body.code ?? "")
  if (code === NOT_SIGNED_IN_CODE) return true
  const message = String(body.Message ?? body.message ?? "")
  return /user not logged in/i.test(message)
}

// ── Task engine ────────────────────────────────────────────────────────
function optionOf(input, key, fallback) {
  try {
    const value = input?.magpie?.option?.(PROVIDER_ID, key)
    return value === undefined || value === null ? fallback : value
  } catch {
    return fallback
  }
}

function listOf(value, fallback) {
  if (Array.isArray(value) && value.length) return value.map(String).filter(Boolean)
  if (typeof value === "string" && value.trim()) return value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
  return fallback
}

const earnedOf = (rule) => {
  if (!rule) return null
  if (numeric(rule.today_earned_amount)) return Number(rule.today_earned_amount)
  if (numeric(rule.today_used) && numeric(rule.amount)) return Number(rule.today_used) * Number(rule.amount)
  return null
}

async function readRules(site, jar, fetchImpl) {
  const result = await requestJson(site, jar, RULES_PATH, { fetchImpl, allowSession: true })
  if (!result.response.ok) return null
  return ruleMapOf(result.body)
}

async function runTasks(site, jar, opts, fetchImpl) {
  const parts = []
  const startToken = jar.token
  // ① sign-in: login/info both records the daily login and issues csrf cookies.
  let login
  try {
    login = await requestJson(site, jar, AUTH_PATH, { fetchImpl, allowSession: true })
  } catch (error) {
    return { outcome: "failed", message: `每日登录失败：${String(error?.message || error).slice(0, 120)}` }
  }
  if (unauthorizedOf(login)) {
    return { outcome: "failed", message: "登录态失效：令牌被站点拒绝或已被轮换", signIn: "expired" }
  }
  if (!login.response.ok || !okEnvelope(login.body)) {
    return { outcome: "failed", message: `每日登录失败：HTTP ${login.response.status}` }
  }

  const before = (await readRules(site, jar, fetchImpl).catch(() => null)) || new Map()

  // ② auto likes: bounded by the site's remaining count and the option, and
  //    counted from the site's own reward counter rather than from HTTP 200s.
  const want = Math.max(0, Math.floor(Number(optionOf(opts.input, "auto_likes", 5)) || 0))
  let likeGain = null
  let attempts = 0
  let skipped = 0
  if (want > 0) {
    const likeRule = before.get("interaction_like")
    const remain = likeRule && numeric(likeRule.today_remain) ? Number(likeRule.today_remain) : null
    const models = listOf(optionOf(opts.input, "like_models", null), DEFAULT_LIKE_MODELS)
    const budget = remain === null ? want : Math.min(want, remain)
    if (budget <= 0) {
      parts.push(remain === 0 ? "今日喜欢次数已用完" : "今日无可用喜欢次数")
    } else {
      const limit = Math.min(MAX_LIKE_ATTEMPTS, budget + 4)
      let done = 0
      for (const model of models) {
        if (done >= budget || attempts >= limit) break
        if (!/^[A-Za-z0-9][\w.-]+\/[\w.-]+$/.test(model)) continue
        attempts++
        try {
          const res = await requestJson(site, jar, STARS_PATH.replace("{model}", model), {
            method: "PUT", body: {}, fetchImpl, allowSession: true,
          })
          if (res.response.status === 401) {
            parts.push("喜欢接口返回未登录，已停止")
            break
          }
          if (res.response.ok && okEnvelope(res.body)) done++
          else skipped++
        } catch {
          skipped++
        }
      }
    }
  }

  const after = (await readRules(site, jar, fetchImpl).catch(() => null)) || null
  // ③ Report only what the site's counters show. Before today's sign-in has
  //    landed there is no number to claim; after it, each rule's own amount is
  //    used, so an account without an Aliyun binding never sees "+50".
  const dailyKeys = ["daily_active", "aliyun_bindlogin"]
  const dailyBefore = dailyKeys.reduce((sum, key) => sum + (earnedOf(before.get(key)) ?? 0), 0)
  const dailyAfter = after ? dailyKeys.reduce((sum, key) => sum + (earnedOf(after.get(key)) ?? 0), 0) : null
  const likeAfter = after?.get("interaction_like")
  const likeBeforeUsed = before.get("interaction_like")
  const likeUsed = (rule) => (rule && numeric(rule.today_used) ? Number(rule.today_used) : null)
  if (likeAfter) {
    const a = likeUsed(likeAfter)
    const b = likeUsed(likeBeforeUsed)
    likeGain = a !== null && b !== null ? Math.max(0, a - b) : null
  }

  if (dailyAfter !== null) {
    const gain = Math.max(0, dailyAfter - dailyBefore)
    parts.push(gain > 0 ? `今日登录奖励到账 ${money(gain)} 魔粒` : "今日登录奖励此前已到账")
  } else {
    parts.push("登录已触达，奖励以官网发放记录为准")
  }
  if (likeGain !== null) {
    if (likeGain > 0) parts.push(`自动喜欢入账 ${likeGain} 次（约 ${money(likeGain * (Number(likeAfter?.amount) || 2))} 魔粒）`)
    else if (attempts > 0) parts.push(`自动喜欢 ${attempts} 次未增加入账（目标可能已收藏过）`)
    else parts.push("今日喜欢次数已用完")
  }
  if (skipped > 0) parts.push(`跳过 ${skipped} 个不可用模型`)

  return { outcome: "claimed", message: parts.join("；"), rotated: jar.token !== startToken ? jar.token : "" }
}

// readSiteData reads one account's numbers. Requests are sequential on purpose:
// the site rotates m_session_id, so two in flight at once can answer 401 with
// different session values and look like a refused sign-in.
async function readSiteData(token, fetchImpl = fetch) {
  if (!token) throw Object.assign(new Error("缺少 ModelScope 访问令牌"), { signIn: "expired" })
  const failures = []
  let unauthorizedSites = 0
  for (const site of SITES) {
    const jar = cookieJarFrom(token)
    try {
      const balance = await requestJson(site, jar, BALANCE_PATH, { fetchImpl, allowSession: true })
      if (unauthorizedOf(balance)) {
        // One retry after a sign-in touch: the token may have been rotated by
        // an earlier session and the login call hands back the fresh value.
        const retry = await requestJson(site, jar, AUTH_PATH, { fetchImpl, allowSession: true }).catch(() => null)
        if (retry && !unauthorizedOf(retry)) {
          const again = await requestJson(site, jar, BALANCE_PATH, { fetchImpl, allowSession: true })
          if (!unauthorizedOf(again) && again.response.ok && okEnvelope(again.body)) {
            const ledger = await requestJson(site, jar, `${LEDGER_PATH}?page=1&page_size=${PAGE_SIZE}`, { fetchImpl })
            const rate = await requestJson(site, jar, RATE_PATH, { fetchImpl }).catch(() => null)
            const rules = await requestJson(site, jar, RULES_PATH, { fetchImpl }).catch(() => null)
            const walked = await readLedger(site, jar, ledger, fetchImpl)
            return { ...summarize(again.body, walked.body, rate?.body, rules?.body, Date.now(), walked.partial), rotated: jar.token !== token ? jar.token : "" }
          }
        }
        unauthorizedSites++
        failures.push(new Error("站点拒绝了访问令牌"))
        continue
      }
      if (!balance.response.ok) throw new Error(`余额接口 HTTP ${balance.response.status}`)
      if (!okEnvelope(balance.body)) throw new Error("余额接口返回失败")
      const ledger = await requestJson(site, jar, `${LEDGER_PATH}?page=1&page_size=${PAGE_SIZE}`, { fetchImpl })
      if (!ledger.response.ok) throw new Error(`流水接口 HTTP ${ledger.response.status}`)
      const rate = await requestJson(site, jar, RATE_PATH, { fetchImpl }).catch(() => null)
      const rules = await requestJson(site, jar, RULES_PATH, { fetchImpl }).catch(() => null)
      const walked = await readLedger(site, jar, ledger, fetchImpl)
      return { ...summarize(balance.body, walked.body, rate?.body, rules?.body, Date.now(), walked.partial), rotated: jar.token !== token ? jar.token : "" }
    } catch (error) {
      failures.push(error)
    }
  }
  if (unauthorizedSites === SITES.length) {
    throw Object.assign(new Error("访问令牌失效，或不属于已支持的 ModelScope 站点"), { signIn: "expired" })
  }
  throw failures.filter((e) => !/站点拒绝了访问令牌/.test(String(e?.message))).at(-1)
    || failures.at(-1)
    || new Error("读取魔粒信息失败")
}

function safeError(error, token = "") {
  let message = String(error?.message || error || "请求失败")
  if (token) message = message.split(token).join("[令牌已隐藏]")
  return message.replace(/ms-[\x21-\x7e]{8,}/g, "ms-…[已隐藏]").slice(0, 220)
}

function errorResponse(message) {
  return Response.json({ error: { message, type: "authentication_error" } }, { status: 401 })
}

// ── Plugin ─────────────────────────────────────────────────────────────
async function MsmoliPlusPlugin(input = {}) {
  const client = input?.client
  // A rotated m_session_id is only persisted after it proves itself: measured,
  // the rotated value still authenticates inference (chat/completions 200), but
  // a future rotation that is not an `ms-` key, or does not work, must never
  // overwrite the sign-in.
  const persistRotation = async (getAuth, token) => {
    if (!client?.auth?.set || !token || !/^ms-[A-Za-z0-9._-]{8,}$/.test(token)) return false
    try {
      const { response } = await requestJson("https://model\u0073cope.cn", cookieJarFrom(token), BALANCE_PATH, { fetchImpl: fetch })
      if (!response.ok) return false
      const auth = await getAuth()
      if (!auth || auth.type !== "api" || auth.key === token) return false
      await client.auth.set({ ...auth, key: token })
      return true
    } catch {
      return false
    }
  }

  return {
    config(config) {
      if (!isRecord(config.provider)) config.provider = {}
      const previous = isRecord(config.provider[PROVIDER_ID]) ? config.provider[PROVIDER_ID] : {}
      config.provider[PROVIDER_ID] = {
        ...previous,
        name: previous.name || PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: API_BASE,
        models: { ...(isRecord(previous.models) ? previous.models : {}), [DEFAULT_MODEL]: modelEntry(DEFAULT_MODEL) },
      }
    },
    auth: {
      provider: PROVIDER_ID,
      maxConcurrency: 1,
      options: [
        {
          key: "auto_likes",
          label: "自动喜欢",
          description: "每日自动给模型点喜欢（收藏/喜欢任务，约 2 魔粒/次，站点上限 10 次/天；以站点剩余次数为准）。",
          default: 5,
        },
        {
          key: "like_models",
          label: "喜欢目标模型",
          description: "英文逗号分隔的 ModelScope 模型 ID 列表；站点下线或已收藏的会被跳过。",
          default: "",
        },
      ],
      methods: [{
        type: "api",
        label: "ModelScope Access Token",
        placeholder: "ms-…",
      }],
      async loader(getAuth) {
        return {
          baseURL: API_BASE,
          apiKey: "",
          async fetch(reqInput, init = {}) {
            let url = ""
            try {
              url = reqInput instanceof Request ? reqInput.url : reqInput instanceof URL ? reqInput.href : String(reqInput)
              if (new URL(url, API_BASE).origin !== API_ORIGIN) return Response.json({ error: { message: "已阻止向非 ModelScope 主机发送令牌" } }, { status: 403 })
            } catch {
              return Response.json({ error: { message: "无效的模型请求 URL" } }, { status: 400 })
            }
            let token = ""
            try { token = tokenOf(await getAuth()) } catch (error) { return errorResponse(safeError(error)) }
            if (!token) return errorResponse("ModelScope Access Token 缺失或格式无效")
            const headers = new Headers(reqInput instanceof Request ? reqInput.headers : undefined)
            new Headers(init.headers).forEach((value, key) => headers.set(key, value))
            headers.set("Authorization", `Bearer ${token}`)
            return fetch(reqInput, { ...init, headers })
          },
        }
      },
      async usage(getAuth) {
        let token = ""
        try { token = tokenOf(await getAuth()) } catch (error) { return { error: safeError(error) } }
        if (!token) return { error: "请登录并填写 ModelScope ms- 访问令牌", signIn: "expired" }
        try {
          const data = await readSiteData(token)
          if (data.rotated) await persistRotation(getAuth, data.rotated)
          const { rotated, ...usage } = data
          return usage
        } catch (error) {
          return { error: safeError(error, token), ...(error?.signIn ? { signIn: error.signIn } : {}) }
        }
      },
      async checkin(getAuth) {
        let token = ""
        try { token = tokenOf(await getAuth()) } catch (error) { return { outcome: "ineligible", message: safeError(error) } }
        if (!token) return { outcome: "ineligible", message: "请先配置 ModelScope ms- 访问令牌" }
        const failures = []
        for (const site of SITES) {
          const jar = cookieJarFrom(token)
          try {
            const result = await runTasks(site, jar, { input }, fetch)
            if (result.signIn) return result
            const rotated = jar.token
            if (rotated && rotated !== token) await persistRotation(getAuth, rotated)
            const { rotated: _r, ...answer } = result
            return answer
          } catch (error) {
            failures.push(error)
          }
        }
        return { outcome: "failed", message: failures.map((e) => safeError(e, token)).join("；").slice(0, 220) }
      },
    },
    provider: {
      id: PROVIDER_ID,
      async models(_provider, { auth } = {}) {
        if (auth && !tokenOf(auth)) return { [DEFAULT_MODEL]: modelEntry(DEFAULT_MODEL) }
        try { return await fetchCatalog() }
        catch { return { [DEFAULT_MODEL]: modelEntry(DEFAULT_MODEL) } }
      },
    },
  }
}

// Object export only: magpie treats exported functions as plugin entry points.
export const __test = {
  tokenOf, okEnvelope, catalogFrom, todayCN, datePart, parseBeijingTime,
  amountOf, summarize, safeError, modelEntry, cookieJarFrom, parseSetCookie,
  listOf, optionOf, runTasks, unauthorizedOf, ruleMapOf, earnedOf,
  PROVIDER_ID, API_BASE, DEFAULT_MODEL, DEFAULT_LIKE_MODELS, LIVE_MODELS, LIVE_MODEL_SET,
}
export default MsmoliPlusPlugin
