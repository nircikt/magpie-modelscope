import test from "node:test"
import { mock } from "node:test"
import assert from "node:assert/strict"
import pluginFactory, { __test } from "../index.mjs"

const { tokenOf, okEnvelope, catalogFrom, todayCN, datePart, parseBeijingTime, summarize, safeError, cookieJarFrom, parseSetCookie, listOf, runTasks, unauthorizedOf, earnedOf, PROVIDER_ID, API_BASE } = __test

const SITE = "https://model\u0073cope.cn"

test("accepts only a string API token with the expected prefix", () => {
  assert.equal(tokenOf({ type: "api", key: "ms-" + "abcDEF123" }), "ms-" + "abcDEF123")
  assert.equal(tokenOf({ type: "api", key: "  ms-" + "token-value  " }), "ms-" + "token-value")
  assert.equal(tokenOf({ type: "oauth", key: "ms-" + "token-value" }), "")
  assert.equal(tokenOf({ type: "api", key: ["ms-" + "token-value"] }), "")
  assert.equal(tokenOf({ type: "api", key: "not-a-token" }), "")
  assert.equal(tokenOf({ type: "api", key: "ms-bad\nvalue" }), "")
  // One shape everywhere: a key too short for the tools is not a chat key either.
  assert.equal(tokenOf({ type: "api", key: "ms-short" }), "")
})

test("recognizes API response envelopes without accepting unmarked bodies", () => {
  assert.equal(okEnvelope({ success: true }), true)
  assert.equal(okEnvelope({ Success: true }), true)
  assert.equal(okEnvelope({ Code: 200 }), true)
  assert.equal(okEnvelope({ success: false, Code: 200 }), false)
  assert.equal(okEnvelope({ data: {} }), false)
})

test("normalizes live model list and preserves a fallback model", () => {
  const catalog = catalogFrom({ data: [
    { id: "Qwen/Qwen3.5-35B-A3B", name: "千问3.5" },
    { id: "Qwen/Qwen3.5-35B-A3B", name: "duplicate" },
    { id: "deepseek-ai/DeepSeek-V4.1-Flash-1017", name: "DS" },
    { id: "org/not-usable", name: "filtered out" },
    { id: "bad\nmodel" },
    { id: 4 },
    null,
  ] })
  assert.equal(catalog["Qwen/Qwen3.5-35B-A3B"].name, "千问3.5")
  assert.equal(catalog["deepseek-ai/DeepSeek-V4.1-Flash-1017"].name, "DS")
  assert.equal(catalog["org/not-usable"], undefined)
  assert.ok(catalog[__test.DEFAULT_MODEL])
  assert.equal(Object.keys(catalog).length, 2)
})

test("catalog falls back to the measured live set when every id is filtered", () => {
  const catalog = catalogFrom({ data: [{ id: "org/only-unusable" }] })
  assert.ok(Object.keys(catalog).length >= __test.LIVE_MODELS.length - 1)
  assert.ok(catalog["Qwen/Qwen3.5-35B-A3B"])
})

test("uses Beijing calendar date regardless of host timezone", () => {
  assert.equal(todayCN(Date.parse("2026-12-06T16:30:00.000Z")), "2026-12-07")
  assert.equal(datePart("2026-12-07 08:15:00"), "2026-12-07")
  assert.equal(datePart("not-a-date"), "")
})

test("converts naive ledger expiry from Beijing time to UTC", () => {
  assert.equal(parseBeijingTime("2026-12-07 09:00:00"), "2026-12-07T01:00:00.000Z")
  assert.equal(parseBeijingTime("2026-02-30 09:00:00"), "")
  assert.equal(parseBeijingTime("2026-12-07T09:00:00Z"), "")
})

test("parses deletion semantics out of Set-Cookie", () => {
  assert.deepEqual(parseSetCookie("m_session_id=ms-new; Path=/"), { name: "m_session_id", value: "ms-new", deleted: false })
  assert.equal(parseSetCookie("m_session_id=; Max-Age=0").deleted, true)
  assert.equal(parseSetCookie("m_session_id=; Expires=Thu, 01 Jan 1970 00:00:00 GMT").deleted, true)
  assert.equal(parseSetCookie("garbage"), null)
})

test("cookie jar only rotates the session on a signed-in response", () => {
  const jar = cookieJarFrom("ms-" + "original-token")
  const headers = { getSetCookie: () => ["m_session_id=ms-" + "rotated-token; Path=/", "csrf_token=a%2Fb; Path=/"] }
  assert.equal(jar.set(headers, { allowSession: false }), false)
  assert.equal(jar.token, "ms-" + "original-token")
  assert.equal(jar.set(headers, { allowSession: true }), true)
  assert.equal(jar.token, "ms-" + "rotated-token")
  assert.equal(jar.csrf(), "a/b")
  // a deleting cookie never replaces a working session
  jar.set({ getSetCookie: () => ["m_session_id=; Max-Age=0"] }, { allowSession: true })
  assert.equal(jar.token, "ms-" + "rotated-token")
  // a malformed session value must not poison the run either
  jar.set({ getSetCookie: () => ["m_session_id=ms-x; Path=/"] }, { allowSession: true })
  assert.equal(jar.token, "ms-" + "rotated-token")
})

test("summarizes ledger, rate limit and remaining task counters", () => {
  const now = Date.parse("2026-12-06T20:00:00.000Z") // 2026-12-07 in Beijing
  const result = summarize(
    { success: true, data: { available_balance: "249.5" } },
    { success: true, data: { page: 1, page_size: 50, total: 5, records: [
      { type: "EARN", total_amount: 200, gmt_created: "2026-12-07 08:00:00", expire_at: "2026-12-08 08:00:00" },
      { type: "EARN", total_amount: "50", gmt_created: "2026-12-07", rule_key: "aliyun_bindlogin" },
      { type: "SPEND_CONFIRM", total_amount: "0.5", gmt_created: "2026-12-07 08:10:00" },
      { type: "SPEND_CONFIRM", total_amount: 80, gmt_created: "2026-12-06 22:00:00" },
      { type: "EXPIRE", total_amount: 3, gmt_created: "2026-12-07 08:30:00" },
    ] } },
    { Success: true, Data: { currentUsagePerDay: 9 } },
    { success: true, data: [
      { rule_key: "daily_active", daily_cap: 1, today_used: 1, today_remain: 0, today_earned_amount: 200 },
      { rule_key: "interaction_like", today_remain: 7 },
    ] },
    now,
  )
  assert.equal(result.balance, "249.5 魔粒可用")
  // The site reports a balance and a ledger, never an allowance ceiling or a
  // period boundary: the window must not invent used/amount/limit/resetsAt.
  assert.equal(result.windows[0].used, undefined)
  assert.equal(result.windows[0].amount, undefined)
  assert.equal(result.windows[0].limit, undefined)
  assert.equal(result.windows[0].resetsAt, undefined)
  assert.equal(result.windows[0].span, undefined)
  assert.match(result.windows[0].display, /今日用 0.5 \/ 入账 250/)
  assert.match(result.windows[0].display, /最近一笔魔粒 2026-12-08 08:00:00 到期/)
  assert.match(result.windows[0].display, /今日 API 调用 9 次/)
  assert.match(result.windows[0].display, /今日还可喜欢 7 次/)
  assert.match(result.windows[0].display, /今日登录奖励 已领/)
})

// `today_remain === 0` also describes a rule with no daily quota at all — the
// live rules table has a dozen entries shaped {daily_cap:0, today_used:0,
// today_remain:0}. Reading that as "已领" stated a claim the payload contradicts.
test("does not call a zero-quota rule '已领'", () => {
  const now = Date.parse("2026-12-06T20:00:00.000Z")
  const display = (rule) => summarize(
    { success: true, data: { available_balance: "1" } },
    { success: true, data: { records: [] } },
    null,
    { success: true, data: [rule] },
    now,
  ).windows[0].display
  // No cap, nothing used, nothing earned: no status claim at all.
  assert.doesNotMatch(display({ rule_key: "daily_active", daily_cap: 0, today_used: 0, today_remain: 0, today_earned_amount: 0 }), /已领|未领/)
  // A real cap of 1 with remain 0 and no usage/earning evidence: still no claim.
  assert.doesNotMatch(display({ rule_key: "daily_active", daily_cap: 1, today_remain: 0 }), /已领|未领/)
  // Positive evidence from the same payload is what earns the claim.
  assert.match(display({ rule_key: "daily_active", daily_cap: 1, today_used: 1, today_remain: 0, today_earned_amount: 200 }), /今日登录奖励 已领/)
  assert.match(display({ rule_key: "daily_active", daily_cap: 1, today_used: 0, today_remain: 1 }), /今日登录奖励 未领/)
})

// available_balance is a reported fact; clamping a negative to 0 hid a real
// account state from the host and from the usage hook.
test("reports a negative balance instead of clamping it to zero", () => {
  const now = Date.parse("2026-12-06T20:00:00.000Z")
  const result = summarize(
    { success: true, data: { available_balance: "-12.5" } },
    { success: true, data: { records: [] } },
    null, null, now,
  )
  assert.equal(result.balance, "-12.5 魔粒可用")
  assert.match(result.windows[0].display, /余额为负/)
})

test("rejects malformed usage payload rather than reporting zero", () => {
  assert.throws(() => summarize({ success: true, data: {} }, { success: true, data: { records: [] } }), /余额接口格式/)
  assert.throws(() => summarize({ success: true, data: { available_balance: 0 } }, { success: true, data: { records: "bad" } }), /流水接口格式/)
  assert.throws(() => summarize({ success: true, data: { available_balance: 0 } }, { success: true, data: { records: [{ type: "EARN", gmt_created: todayCN() }] } }), /total_amount/)
})

test("redacts a token if an upstream error echoes it", () => {
  assert.equal(safeError(new Error(("bad ms-" + "secret-token-123456789"))), "bad ms-…[已隐藏]")
  assert.equal(safeError(new Error(("header contains ms-" + "secret-token-123456789")), ("ms-" + "secret-token-123456789")), "header contains [令牌已隐藏]")
})

test("listOf parses comma/space separated model ids", () => {
  assert.deepEqual(listOf("Qwen/Qwen1,Qwen/Qwen2", []), ["Qwen/Qwen1", "Qwen/Qwen2"])
  assert.deepEqual(listOf(["a/b", "c/d"], ["x/y"]), ["a/b", "c/d"])
  assert.deepEqual(listOf("", ["x/y"]), ["x/y"])
})

test("unauthorizedOf stays narrow: no sign-out on 403, 429 or generic text", () => {
  assert.equal(unauthorizedOf({ response: { status: 401 }, body: {} }), true)
  assert.equal(unauthorizedOf({ response: { status: 200 }, body: { Code: 10010101003, Message: "user not logged in" } }), true)
  assert.equal(unauthorizedOf({ response: { status: 403 }, body: { Message: "csrf token expired" } }), false)
  assert.equal(unauthorizedOf({ response: { status: 429 }, body: { Message: "活动已过期" } }), false)
  assert.equal(unauthorizedOf({ response: { status: 200 }, body: { success: false, message: "余额不足" } }), false)
})

test("earnedOf reads the site's own amount fields", () => {
  assert.equal(earnedOf({ today_earned_amount: 200, today_used: 1, amount: 200 }), 200)
  // A `today_used × amount` product is a synthesis the site never reported:
  // reporting it as a credited grant is exactly what the like path refuses.
  assert.equal(earnedOf({ today_used: 2, amount: 50 }), null)
  assert.equal(earnedOf({}), null)
})

function fakeSite(plan) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET" })
    const ruleIndex = calls.filter((c) => c.url.endsWith("/earn/rules")).length
    if (url.endsWith("/api/v1/users/login/info")) return plan.login()
    if (url.endsWith("/openapi/v1/magicubes/earn/rules")) return plan.rules(ruleIndex)
    if (url.includes("/stars")) return plan.stars(url)
    if (url.endsWith("/openapi/v1/magicubes/balance")) return plan.balance()
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }
  return { fetchImpl, calls }
}

const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), { status, headers })

test("runTasks reports rewards from the site's counters, not from HTTP 200s", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const { fetchImpl, calls } = fakeSite({
    login: () => json({ success: true, data: {} }, 200, { "Set-Cookie": "csrf_token=x; Path=/" }),
    rules: (n) => n === 1
      // baseline (pre-login): daily not yet granted, 2 likes already used today
      ? json({ success: true, data: [
          { rule_key: "daily_active", today_used: 0, today_remain: 1, today_earned_amount: 0, amount: 200 },
          { rule_key: "aliyun_bindlogin", today_used: 0, today_remain: 1, today_earned_amount: 0, amount: 50 },
          { rule_key: "interaction_like", today_used: 2, today_remain: 2, amount: 2 },
        ] })
      : n === 2
        // post-login, pre-likes: the login grant landed, likes still at 2
        ? json({ success: true, data: [
            { rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 },
            { rule_key: "aliyun_bindlogin", today_used: 0, today_remain: 1, today_earned_amount: 0, amount: 50 },
            { rule_key: "interaction_like", today_used: 2, today_remain: 2, amount: 2 },
          ] })
        // after likes: 4 used
        : json({ success: true, data: [
            { rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 },
            { rule_key: "aliyun_bindlogin", today_used: 0, today_remain: 1, today_earned_amount: 0, amount: 50 },
            { rule_key: "interaction_like", today_used: 4, today_remain: 0, amount: 2 },
          ] }),
    stars: () => json({ Code: 200, Success: true }),
  })
  const result = await runTasks(SITE, jar, { input: { magpie: { option: (p, k) => (k === "auto_likes" ? 5 : null) } } }, fetchImpl)
  assert.equal(result.outcome, "claimed")
  // daily gain is 200 only: the Aliyun rule did not land for this account.
  assert.match(result.message, /今日登录奖励到账 200 魔粒/)
  // like gain is 2 (4-2), from the counters; 2 stars succeeded but only 2 count.
  assert.match(result.message, /自动喜欢入账 2 次/)
  assert.equal(calls.filter((c) => c.url.includes("/stars")).length, 2)
})

test("runTasks stops starring when the site says the session is gone", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const { fetchImpl, calls } = fakeSite({
    login: () => json({ success: true }),
    rules: () => json({ success: true, data: [{ rule_key: "interaction_like", today_used: 0, today_remain: 5 }] }),
    stars: () => json({ Code: 10010101003, Message: "user not logged in" }, 401),
  })
  const result = await runTasks(SITE, jar, { input: { magpie: { option: (p, k) => (k === "auto_likes" ? 3 : null) } } }, fetchImpl)
  assert.match(result.message, /喜欢接口返回未登录/)
  assert.equal(calls.filter((c) => c.url.includes("/stars")).length, 1)
})

test("runTasks reports an already-claimed day without inventing amounts", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const claimed = { rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 }
  const { fetchImpl } = fakeSite({
    login: () => json({ success: true }),
    rules: () => json({ success: true, data: [claimed, { rule_key: "interaction_like", today_used: 10, today_remain: 0 }] }),
    stars: () => json({}, 500),
  })
  const result = await runTasks(SITE, jar, { input: { magpie: { option: () => 5 } } }, fetchImpl)
  assert.match(result.message, /今日登录奖励此前已到账/)
  assert.match(result.message, /今日喜欢次数已用完/)
})

test("runTasks returns expired only for a real refusal", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const { fetchImpl } = fakeSite({
    login: () => json({ Code: 10010101003, Message: "user not logged in" }),
    rules: () => json({}),
    stars: () => json({}),
  })
  const result = await runTasks(SITE, jar, { input: {} }, fetchImpl)
  assert.equal(result.outcome, "failed")
  assert.equal(result.signIn, "expired")
})

test("runTasks does not sign out on a 5xx from the login call", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const { fetchImpl } = fakeSite({ login: () => json({ success: false }, 502), rules: () => json({}), stars: () => json({}) })
  const result = await runTasks(SITE, jar, { input: {} }, fetchImpl)
  assert.equal(result.outcome, "failed")
  assert.equal(result.signIn, undefined)
  assert.match(result.message, /HTTP 502/)
})

test("registers a distinct provider using the official API origin", async () => {
  assert.equal(new URL(API_BASE).origin, "https://api-inference.model\u0073cope.cn")
  assert.equal(PROVIDER_ID, "msmoli-plus")
  const plugin = await pluginFactory({})
  const config = { provider: {} }
  plugin.config(config)
  assert.equal(config.provider[PROVIDER_ID].api, API_BASE)
  assert.equal(config.provider[PROVIDER_ID].npm, "@ai-sdk/openai-compatible")
  assert.ok(config.provider[PROVIDER_ID].models[__test.DEFAULT_MODEL])
  assert.ok(Array.isArray(plugin.auth.options))
})

test("injects the signed-in token only for ModelScope model requests", async () => {
  const plugin = await pluginFactory({})
  const fetchHook = await plugin.auth.loader(async () => ({ type: "api", key: ("ms-" + "test-account-token") }))
  const originalFetch = globalThis.fetch
  let seen
  globalThis.fetch = async (_input, init) => {
    seen = new Headers(init.headers).get("authorization")
    return new Response("ok", { status: 200 })
  }
  try {
    const result = await fetchHook.fetch(`${API_BASE}/chat/completions`, { headers: { Authorization: "Bearer stale" } })
    assert.equal(result.status, 200)
    assert.equal(seen, ("Bearer ms-" + "test-account-token"))
    const blocked = await fetchHook.fetch("https://attacker.invalid/collect", {})
    assert.equal(blocked.status, 403)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("checkin hands a rotated session to the host only after it proves itself", async () => {
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (auth) => { saved.push(auth) } } } })
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET" })
    if (url.endsWith("/login/info")) return json({ success: true }, 200, { "Set-Cookie": "m_session_id=ms-" + "rotated-token; Path=/" })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 0 }] })
    if (url.endsWith("/balance")) return json({ success: true, data: { available_balance: 1 } })
    return json({ success: true })
  }
  try {
    const result = await plugin.auth.checkin(async () => ({ type: "api", key: "ms-" + "original-token" }))
    assert.equal(result.outcome, "claimed")
    assert.equal(saved.length, 1)
    assert.equal(saved[0].key, "ms-" + "rotated-token")
    assert.ok(calls.some((c) => c.url.endsWith("/balance")), "rotation must be verified before writing back")
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("checkin never writes back a rotation that fails to authenticate", async () => {
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (auth) => { saved.push(auth) } } } })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.endsWith("/login/info")) return json({ success: true }, 200, { "Set-Cookie": "m_session_id=ms-" + "bogus-token; Path=/" })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [] })
    if (url.endsWith("/balance")) return json({ success: false, code: "InvalidAuthentication" }, 401)
    return json({ success: true })
  }
  try {
    const result = await plugin.auth.checkin(async () => ({ type: "api", key: "ms-" + "original-token" }))
    assert.equal(result.outcome, "claimed")
    assert.equal(saved.length, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── v0.3.4 regression: dead like feature, reasoning, fallback, 429, ordering ──
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import nodePath from "node:path"
import { getEventListeners } from "node:events"
import { fileURLToPath } from "node:url"
const STATE_TMP = mkdtempSync(nodePath.join(tmpdir(), "msmoli-test-"))
process.env.MODELSCOPE_STATE_DIR = STATE_TMP
const { duplicateOf, modelEntry, REASONING_MODELS, FELL_BACK, resetCatalogCache, markStarred, readStarred, likeCandidates } = __test

test("duplicateOf recognizes the already-starred business code and text", () => {
  assert.equal(duplicateOf({ Code: 10010901002, Message: "重复操作，请稍后重试。" }), true)
  assert.equal(duplicateOf({ Code: 200, Message: "重复操作" }), true)
  assert.equal(duplicateOf({ Code: 200, Success: true }), false)
  assert.equal(duplicateOf(null), false)
})

test("modelEntry declares reasoning only for measured reasoning models", () => {
  for (const id of REASONING_MODELS) assert.equal(modelEntry(id).capabilities.reasoning, true, id)
  assert.equal(modelEntry("ZhipuAI/GLM-5.2").capabilities.reasoning, false)
  assert.equal(modelEntry("Qwen/Qwen3.5-35B-A3B").capabilities.reasoning, true)
  // apiId legacy field is gone; api.id carries the upstream id
  assert.equal(modelEntry("Qwen/Qwen3.5-35B-A3B").apiId, undefined)
  assert.equal(modelEntry("Qwen/Qwen3.5-35B-A3B").api.id, "Qwen/Qwen3.5-35B-A3B")
})

test("runTasks skips already-starred targets, remembers them, and still counts fresh ones", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const starredCalls = []
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/api/v1/users/login/info")) return json({ success: true }, 200, { "Set-Cookie": "csrf_token=x; Path=/" })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_used: 0, today_remain: 5, amount: 2 }] })
    if (url.includes("/stars")) {
      const id = decodeURIComponent(url.split("/models/")[1].split("/stars")[0])
      starredCalls.push(id)
      // first candidate already starred → 400 duplicate; the rest succeed
      if (starredCalls.length === 1) return json({ Code: 10010901002, Message: "重复操作，请稍后重试。", Success: false }, 400)
      return json({ Code: 200, Success: true, Data: { Stars: 1 } })
    }
    if (url.endsWith("/models")) return json({ data: [] })
    return json({ success: true, data: {} })
  }
  const result = await runTasks(SITE, jar, { input: { magpie: { option: (p, k) => (k === "auto_likes" ? 3 : null) } } }, fetchImpl)
  assert.equal(result.outcome, "claimed")
  assert.match(result.message, /已收藏过/)
  // 3 rewards wanted: 1 duplicate skipped + 3 fresh successes = 4 PUTs
  assert.equal(starredCalls.length, 4)
  const remembered = readStarred("ms-" + "test-token")
  for (const id of starredCalls) assert.ok(remembered.has(id), `remembered ${id}`)
})

test("likeCandidates excludes previously starred models", async () => {
  markStarred("ms-" + "pool-token", ["Qwen/Qwen3.5-35B-A3B", "Qwen/Qwen3.8-27B"])
  const starred = readStarred("ms-" + "pool-token")
  const fetchImpl = async () => json({ data: [] })
  const pool = await likeCandidates({ input: {} }, starred, fetchImpl)
  assert.ok(!pool.includes("Qwen/Qwen3.5-35B-A3B"))
  assert.ok(!pool.includes("Qwen/Qwen3.8-27B"))
  assert.ok(pool.length > 0)
})

test("provider.models marks fellBack and returns the full live set when the catalog is unreachable", async () => {
  resetCatalogCache()
  const plugin = await pluginFactory({})
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error("network down") }
  try {
    const models = await plugin.provider.models(null, { auth: { type: "api", key: "ms-" + "test-token" } })
    assert.equal(models[FELL_BACK], true)
    assert.ok(Object.keys(models).length >= __test.LIVE_MODELS.length - 1)
    assert.ok(models["Qwen/Qwen3.5-35B-A3B"])
  } finally {
    globalThis.fetch = originalFetch
    resetCatalogCache()
  }
})

test("loader.fetch adds Retry-After to a 429 that lacks one, and keeps an existing one", async () => {
  const plugin = await pluginFactory({})
  const hook = await plugin.auth.loader(async () => ({ type: "api", key: "ms-" + "test-token" }))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "insufficient balance" } }), { status: 429, headers: { "Content-Type": "application/json" } })
  try {
    const r = await hook.fetch(`${API_BASE}/chat/completions`, { method: "POST", body: "{}" })
    assert.equal(r.status, 429)
    assert.equal(r.headers.get("retry-after"), "30")
  } finally { globalThis.fetch = originalFetch }
  globalThis.fetch = async () => new Response("x", { status: 429, headers: { "Retry-After": "7" } })
  try {
    const r = await hook.fetch(`${API_BASE}/chat/completions`, { method: "POST", body: "{}" })
    assert.equal(r.headers.get("retry-after"), "7")
  } finally { globalThis.fetch = originalFetch }
})

test("daily gain is attributed to this run when login triggers the grant (baseline before login)", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  let rulesCalls = 0
  const fetchImpl = async (url) => {
    if (url.endsWith("/login/info")) return json({ success: true })
    if (url.endsWith("/earn/rules")) {
      rulesCalls++
      // baseline (call 1) pre-grant; every later call shows the grant landed
      const earned = rulesCalls === 1 ? 0 : 200
      return json({ success: true, data: [{ rule_key: "daily_active", today_used: rulesCalls === 1 ? 0 : 1, today_remain: rulesCalls === 1 ? 1 : 0, today_earned_amount: earned, amount: 200 }] })
    }
    return json({ success: true, data: {} })
  }
  const result = await runTasks(SITE, jar, { input: { magpie: { option: () => 0 } } }, fetchImpl)
  assert.match(result.message, /今日登录奖励到账 200 魔粒/)
})

test("config does not overwrite a user-customized default model entry", async () => {
  const plugin = await pluginFactory({})
  const config = { provider: { [PROVIDER_ID]: { models: { [__test.DEFAULT_MODEL]: { name: "我的别名", limit: { context: 999 } } } } } }
  plugin.config(config)
  assert.equal(config.provider[PROVIDER_ID].models[__test.DEFAULT_MODEL].name, "我的别名")
})

// ── v0.3.5: watchdog, TTFB/abort, mutex, CSRF retry, card action ──
const { idleWatchSSE, withAccountLock } = __test
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const enc = new TextEncoder()
function streamFrom(chunks, { stallAfter = -1 } = {}) {
  let i = 0
  return new ReadableStream({
    pull(controller) {
      if (i < chunks.length) { controller.enqueue(enc.encode(chunks[i++])); return }
      if (stallAfter >= 0) return new Promise(() => {}) // never resolves → stall
      controller.close()
    },
  })
}
async function drain(stream) {
  const reader = stream.getReader()
  const out = []
  for (;;) { const { done, value } = await reader.read(); if (done) break; out.push(new TextDecoder().decode(value)) }
  return out.join("")
}

test("idleWatchSSE passes a normal stream through intact without firing", async () => {
  let fired = false
  const wrapped = idleWatchSSE(streamFrom(["data: a\n\n", "data: b\n\n", "data: [DONE]\n\n"]), 200, () => { fired = true })
  const text = await drain(wrapped)
  assert.equal(text, "data: a\n\ndata: b\n\ndata: [DONE]\n\n")
  assert.equal(fired, false)
})

test("idleWatchSSE fires and errors when real events stop", async () => {
  let fired = false
  const wrapped = idleWatchSSE(streamFrom(["data: a\n\n"], { stallAfter: 0 }), 40, () => { fired = true })
  await assert.rejects(() => drain(wrapped))
  assert.equal(fired, true)
})

test("idleWatchSSE does not treat keepalive-only frames as progress", async () => {
  let fired = false
  const wrapped = idleWatchSSE(streamFrom([": keepalive\n\n"], { stallAfter: 0 }), 40, () => { fired = true })
  await assert.rejects(() => drain(wrapped))
  assert.equal(fired, true)
})

test("loader.fetch returns 499 when the caller aborts", async () => {
  const plugin = await pluginFactory({})
  const hook = await plugin.auth.loader(async () => ({ type: "api", key: "ms-" + "test-token" }))
  const orig = globalThis.fetch
  globalThis.fetch = async (_i, init) => {
    if (init.signal?.aborted) throw new Error("aborted")
    return new Promise((_res, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))))
  }
  try {
    const ctrl = new AbortController(); ctrl.abort()
    const r = await hook.fetch(`${API_BASE}/chat/completions`, { method: "POST", body: "{}", signal: ctrl.signal })
    assert.equal(r.status, 499)
  } finally { globalThis.fetch = orig }
})

test("loader.fetch wraps an SSE response with the idle watchdog", async () => {
  const plugin = await pluginFactory({})
  const hook = await plugin.auth.loader(async () => ({ type: "api", key: "ms-" + "test-token" }))
  const orig = globalThis.fetch
  globalThis.fetch = async () => new Response(streamFrom(["data: x\n\n"], { stallAfter: 0 }), { status: 200, headers: { "Content-Type": "text/event-stream" } })
  try {
    const r = await hook.fetch(`${API_BASE}/chat/completions`, { method: "POST", body: "{}" })
    assert.equal(r.status, 200)
    // the watched body must error once events stop (SSE_IDLE_MS is 45s; assert it is a stream wrapper)
    assert.ok(r.body instanceof ReadableStream)
    await r.body.cancel()
  } finally { globalThis.fetch = orig }
})

test("withAccountLock serializes concurrent site work per account", async () => {
  const order = []
  const job = (name, ms) => withAccountLock("k", async () => { order.push(name + ":start"); await sleep(ms); order.push(name + ":end") })
  await Promise.all([job("a", 30), job("b", 10)])
  assert.deepEqual(order, ["a:start", "a:end", "b:start", "b:end"])
})

test("runTasks refreshes CSRF once on a 403 and retries the target", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  let starCalls = 0, loginCalls = 0
  const fetchImpl = async (url) => {
    if (url.endsWith("/login/info")) { loginCalls++; return json({ success: true }, 200, { "Set-Cookie": "csrf_token=x; Path=/" }) }
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_used: 0, today_remain: 5, amount: 2 }] })
    if (url.includes("/stars")) { starCalls++; return starCalls === 1 ? json({ Code: 403, Message: "csrf invalid" }, 403) : json({ Code: 200, Success: true }) }
    if (url.endsWith("/models")) return json({ data: [] })
    return json({ success: true, data: {} })
  }
  const result = await runTasks(SITE, jar, { input: { magpie: { option: (p, k) => (k === "auto_likes" ? 1 : null) } } }, fetchImpl)
  assert.equal(result.outcome, "claimed")
  assert.ok(loginCalls >= 2, "login refreshed for csrf")
  assert.ok(starCalls >= 2, "star retried after 403")
})

test("usage exposes a checkin card action only when cardActions is enabled, and action runs it", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.endsWith("/login/info")) return json({ success: true })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 0 }] })
    if (url.endsWith("/balance")) return json({ success: true, data: { available_balance: 5 } })
    if (url.includes("/transactions")) return json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    return json({ success: true, data: {} })
  }
  try {
    const getAuth = async () => ({ type: "api", key: "ms-" + "test-token" })
    const on = await pluginFactory({ magpie: { cardActions: true } })
    const u = await on.auth.usage(getAuth)
    assert.ok(Array.isArray(u.actions) && u.actions[0].id === "checkin")
    assert.match(u.actions[0].label, /10次/, "the button must say it sweeps the whole day")
    const act = await on.auth.action(getAuth, null, { id: "checkin" })
    assert.ok(typeof act.message === "string" && act.message.length > 0)
    // A non-empty string alone also passes for "登录态失效"/"站点暂时不可用":
    // pin that this healthy mock actually produced a success report.
    assert.ok(!/失败|不可用|失效|取消/.test(act.message), act.message)
    const off = await pluginFactory({ magpie: { cardActions: false } })
    const u2 = await off.auth.usage(getAuth)
    assert.equal(u2.actions, undefined)
  } finally { globalThis.fetch = orig }
})

// ── v0.3.6: context map, account naming, tool hooks ──
const { CONTEXT_MAP, readStoredToken, nameFromInfo, readSiteData } = __test
const AUTH_TMP = nodePath.join(STATE_TMP, "plugin-auth.json")

test("modelEntry carries measured context, unknown models stay 0", () => {
  assert.equal(modelEntry("Qwen/Qwen3.8-27B").limit.context, 262144)
  assert.equal(modelEntry("MiniMax/MiniMax-M1-80k").limit.context, 80000)
  assert.equal(modelEntry("deepseek-ai/DeepSeek-V4.1-Flash-1017").limit.context, 1048576)
  assert.equal(modelEntry("some/Unknown-Model").limit.context, 0)
  assert.equal(CONTEXT_MAP["ZhipuAI/GLM-4.7-Flash"], 202752)
})

test("nameFromInfo extracts the account name defensively", () => {
  assert.equal(nameFromInfo({ Data: { Name: "catnir" } }), "catnir")
  assert.equal(nameFromInfo({ Data: { NickName: "nick" } }), "nick")
  assert.equal(nameFromInfo({ data: { FullName: "Full Name" } }), "Full Name")
  assert.equal(nameFromInfo({ Data: { Name: "  " } }), "")
  assert.equal(nameFromInfo(null), "")
  assert.equal(nameFromInfo({ Data: { Name: 42 } }), "")
})

test("readStoredToken prefers the msmoli-plus account entry", () => {
  writeFileSync(AUTH_TMP, JSON.stringify({
    "other-provider": { type: "api", key: "ms-" + "other-key-999" },
    "msmoli-plus": { type: "api", key: "ms-" + "preferred-key-1" },
  }), "utf8")
  const prev = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = AUTH_TMP
  try { assert.equal(readStoredToken(), "ms-" + "preferred-key-1") }
  finally { if (prev === undefined) delete process.env.MODELSCOPE_AUTH_FILE; else process.env.MODELSCOPE_AUTH_FILE = prev }
})

function siteMock(name) {
  return async (url, init) => {
    if (init?.signal?.aborted) throw new Error("aborted")
    if (url.endsWith("/users/login/info")) return json({ success: true, Data: { Name: name } })
    if (url.endsWith("/magicubes/balance")) return json({ success: true, data: { available_balance: 7 } })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 3, today_used: 2, amount: 2 }] })
    if (url.includes("/transactions")) return json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    if (url.endsWith("/models")) return json({ data: [{ id: "Qwen/Qwen3.8-27B" }, { id: "ZhipuAI/GLM-5.2" }] })
    if (url.includes("/stars")) return json({ Code: 200, Success: true })
    return json({ success: true, data: {} })
  }
}

test("readSiteData surfaces the account name as user", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = siteMock("catnir")
  try {
    const data = await readSiteData(("ms-" + "user-naming-token"))
    assert.equal(data.user, "catnir")
    assert.ok(data.windows || data.balance !== undefined)
  } finally { globalThis.fetch = orig }
})

test("plugin exposes no agent tool hooks (0.3.28)", async () => {
  const plugin = await pluginFactory({})
  assert.equal(plugin.tool, undefined)
  assert.equal("tool" in plugin, false)
})

test("provider.models lists live models with context", async () => {
  const plugin = await pluginFactory({})
  const orig = globalThis.fetch
  __test.resetCatalogCache()
  globalThis.fetch = siteMock("catnir")
  try {
    const catalog = await plugin.provider.models(null, { auth: { type: "api", key: "ms-" + "catalog-token" } })
    const ids = Object.keys(catalog)
    assert.ok(ids.length >= 2)
    const q = catalog["Qwen/Qwen3.8-27B"]
    assert.equal(q.limit.context, 262144)
    assert.equal(typeof q.capabilities.reasoning, "boolean")
  } finally { globalThis.fetch = orig; __test.resetCatalogCache() }
})

test("usage hook returns balance and account name", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = siteMock("catnir")
  try {
    const plugin = await pluginFactory({})
    const getAuth = async () => ({ type: "api", key: "ms-" + "usage-token" })
    const r = await plugin.auth.usage(getAuth, null, {})
    assert.equal(r.user, "catnir")
    assert.ok(r.balance !== undefined)
  } finally {
    globalThis.fetch = orig
  }
})

test("usage hook reports a missing login instead of throwing", async () => {
  const plugin = await pluginFactory({})
  const r = await plugin.auth.usage(async () => null, null, {})
  assert.match(r.error, /登录|令牌/)
  assert.equal(r.signIn, "kept")
})

test("action checkin runs the sign-in core and threads abort", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = siteMock("catnir")
  try {
    const plugin = await pluginFactory({ magpie: { option: (_p, k) => (k === "auto_likes" ? 1 : null) } })
    const getAuth = async () => ({ type: "api", key: "ms-" + "checkin-token" })
    const r = await plugin.auth.action(getAuth, null, { id: "checkin" })
    assert.ok(typeof r.message === "string" && r.message.length > 0)
    assert.ok(!/失败|不可用|失效|取消/.test(r.message), r.message)
    // an already-aborted signal must surface as a failure, not a hang
    const ctrl = new AbortController(); ctrl.abort()
    const r2 = await plugin.auth.action(getAuth, null, { id: "checkin", signal: ctrl.signal })
    assert.match(r2.message, /取消/)
  } finally {
    globalThis.fetch = orig
  }
})

// One press of the card button must do the whole day's like quota, not one like
// per press: the sweep is independent of the (smaller) auto_likes option.
test("the card button sweeps ten likes in one press even when auto_likes is 1", async () => {
  const orig = globalThis.fetch
  let puts = 0
  const targets = Array.from({ length: 12 }, (_, i) => `Qwen/Sweep-Target-${i + 1}`)
  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith("/login/info")) return json({ success: true })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: puts, amount: 2 }] })
    if (url.includes("/stars") && init.method === "PUT") { puts++; return json({ Code: 200, Success: true }) }
    return json({ success: true, data: {} })
  }
  try {
    const plugin = await pluginFactory({ magpie: { option: (_p, k) => (k === "auto_likes" ? 1 : k === "like_models" ? targets.join(",") : null) } })
    const r = await plugin.auth.action(async () => ({ type: "api", key: "ms-" + "sweep-token" }), null, { id: "checkin" })
    assert.equal(puts, 10, `one press must do the day's ten likes, got ${puts}: ${r.message}`)
    assert.match(r.message, /自动喜欢入账 10 次/)
  } finally { globalThis.fetch = orig }
})

test("a short like_models list is topped up so one press still reaches ten", async () => {
  const orig = globalThis.fetch
  let puts = 0
  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith("/login/info")) return json({ success: true })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: puts, amount: 2 }] })
    if (url.includes("/dolphin/models")) return json({ Success: true, Data: { Model: { Models: Array.from({ length: 12 }, (_, i) => ({ Path: "pool", Name: `Top-Up-${i + 1}` })) } } })
    if (url.includes("/stars") && init.method === "PUT") { puts++; return json({ Code: 200, Success: true }) }
    return json({ success: true, data: {} })
  }
  try {
    __test.resetLikePool()
    const plugin = await pluginFactory({ magpie: { option: (_p, k) => (k === "auto_likes" ? 2 : k === "like_models" ? "Qwen/Only-One,Qwen/Only-Two" : null) } })
    const r = await plugin.auth.action(async () => ({ type: "api", key: "ms-" + "topup-token" }), null, { id: "checkin" })
    assert.equal(puts, 10, `a two-id list must not cap the sweep: ${puts} (${r.message})`)
  } finally { globalThis.fetch = orig; __test.resetLikePool() }
})

test("auto_likes=0 keeps the card button from liking", async () => {
  const orig = globalThis.fetch
  let puts = 0
  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith("/login/info")) return json({ success: true })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: 0, amount: 2 }] })
    if (url.includes("/stars") && init.method === "PUT") { puts++; return json({ Code: 200, Success: true }) }
    return json({ success: true, data: {} })
  }
  try {
    const plugin = await pluginFactory({ magpie: { option: () => 0 } })
    await plugin.auth.action(async () => ({ type: "api", key: "ms-" + "likes-off-token" }), null, { id: "checkin" })
    assert.equal(puts, 0, "a switched-off option must stay off on the card path too")
  } finally { globalThis.fetch = orig }
})

test("the scheduled daily checkin still honours auto_likes", async () => {
  const orig = globalThis.fetch
  let puts = 0
  const targets = Array.from({ length: 12 }, (_, i) => `Qwen/Daily-Target-${i + 1}`)
  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith("/login/info")) return json({ success: true })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: puts, amount: 2 }] })
    if (url.includes("/stars") && init.method === "PUT") { puts++; return json({ Code: 200, Success: true }) }
    return json({ success: true, data: {} })
  }
  try {
    const plugin = await pluginFactory({ magpie: { option: (_p, k) => (k === "auto_likes" ? 2 : k === "like_models" ? targets.join(",") : null) } })
    await plugin.auth.checkin(async () => ({ type: "api", key: "ms-" + "daily-token" }))
    assert.equal(puts, 2, "the daily run keeps the configured option, not the button sweep")
  } finally { globalThis.fetch = orig }
})

// The provider dialog has one real click button in the provider-slot panel
// (magpie.panels): the shell navigates the iframe to the loopback service, whose
// button POSTs /api/run. Sign-in stays with the host's 高级 → 立即签到 entry.
// These tests drive that service over real HTTP on an ephemeral port.
function triggerSite(remain = 3) {
  let puts = 0
  const targets = Array.from({ length: 12 }, (_, i) => `Qwen/Trigger-Target-${i + 1}`)
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/login/info")) return json({ success: true })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: remain, today_used: puts, amount: 2 }] })
    if (url.includes("/stars") && init.method === "PUT") { puts++; return json({ Code: 200, Success: true }) }
    return json({ success: true, data: {} })
  }
  return { fetchImpl, targets, count: () => puts }
}

function triggerAuthFile(name) {
  const file = nodePath.join(STATE_TMP, `plugin-auth-${name}.json`)
  writeFileSync(file, JSON.stringify({ "msmoli-plus": { type: "api", key: "ms-" + `${name}-token` } }), "utf8")
  const prev = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = file
  return () => { if (prev === undefined) delete process.env.MODELSCOPE_AUTH_FILE; else process.env.MODELSCOPE_AUTH_FILE = prev }
}

// Panel HTTP must use the REAL fetch: these tests replace globalThis.fetch with
// a site mock, which would otherwise swallow the loopback calls too.
const realFetch = globalThis.fetch.bind(globalThis)
const panelPost = (srv, action) => realFetch(`http://127.0.0.1:${srv.port}/api/run`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-panel-nonce": srv.nonce },
  body: JSON.stringify({ action }),
})

test("the provider panel keeps ONLY the like button — sign-in is the host's job", async () => {
  const srv = await __test.startPanelServer({ port: 0, run: async () => ({ outcome: "claimed", message: "ok" }), state: () => ({ at: "2026-01-01T00:00:00Z", outcome: "claimed", message: "ok" }), version: "0.4.1" })
  try {
    const base = `http://127.0.0.1:${srv.port}`
    const page = await (await realFetch(base + "/")).text()
    assert.ok(page.includes("立即喜欢10次"), "the like click button is on the panel page")
    assert.ok(!page.includes("自动签到"), "the duplicate sign-in button is gone")
    assert.ok(page.includes("高级"), "the page points sign-in to the host's 高级 entry")
    assert.ok(page.includes(`data-nonce="${srv.nonce}"`), "the page carries the boot nonce")
    const state = await (await realFetch(base + "/api/state")).json()
    assert.equal(state.message, "ok")
  } finally { await srv.close() }
})

test("panel writes require the nonce and reject sign-in actions", async () => {
  const srv = await __test.startPanelServer({ port: 0, run: async () => ({ outcome: "claimed", message: "ok" }) })
  try {
    const base = `http://127.0.0.1:${srv.port}`
    const noNonce = await realFetch(base + "/api/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "likes" }) })
    assert.equal(noNonce.status, 403)
    const checkin = await realFetch(base + "/api/run", { method: "POST", headers: { "content-type": "application/json", "x-panel-nonce": srv.nonce }, body: JSON.stringify({ action: "checkin" }) })
    assert.equal(checkin.status, 400)
    const bad = await realFetch(base + "/api/run", { method: "POST", headers: { "content-type": "application/json", "x-panel-nonce": srv.nonce }, body: JSON.stringify({ action: "nope" }) })
    assert.equal(bad.status, 400)
  } finally { await srv.close() }
})

// The host iframe keeps its sandbox flags after navigating to the loopback page:
// fetch is cross-origin with Origin:"null" and the custom nonce header triggers a
// preflight. Missing CORS/preflight turned every click into "Failed to fetch".
test("panel CORS: opaque iframe preflight and read pass, foreign origin and Host are refused", async () => {
  const srv = await __test.startPanelServer({ port: 0, version: "0.4.2-cors", run: async () => ({ outcome: "claimed", message: "ok" }), state: () => ({ at: "2026-01-01T00:00:00Z", outcome: "claimed", message: "ok" }) })
  try {
    const base = `http://127.0.0.1:${srv.port}`
    const pre = await realFetch(base + "/api/run", { method: "OPTIONS", headers: { origin: "null", "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-panel-nonce" } })
    assert.equal(pre.status, 204, "preflight must answer before the nonce gate")
    assert.equal(pre.headers.get("access-control-allow-origin"), "null", "opaque origin is echoed, never dropped")
    assert.match(pre.headers.get("access-control-allow-headers") || "", /x-panel-nonce/)
    assert.match(pre.headers.get("access-control-allow-methods") || "", /POST/)
    assert.equal(pre.headers.get("access-control-allow-origin"), "null")

    const opaque = await realFetch(base + "/api/state", { headers: { origin: "null" } })
    assert.equal(opaque.status, 200)
    assert.equal(opaque.headers.get("access-control-allow-origin"), "null")
    assert.match(opaque.headers.get("vary") || "", /Origin/i)
    assert.equal((await opaque.json()).message, "ok")

    const sameOrigin = await realFetch(base + "/api/state")
    assert.equal(sameOrigin.status, 200, "top-document GET carries no Origin and must pass")
    assert.equal(sameOrigin.headers.get("access-control-allow-origin"), "null", "undefined Origin is never written as a header value")

    const write = await realFetch(base + "/api/run", { method: "POST", headers: { origin: "null", "content-type": "application/json", "x-panel-nonce": srv.nonce }, body: JSON.stringify({ action: "likes" }) })
    assert.equal(write.status, 200)
    assert.equal(write.headers.get("access-control-allow-origin"), "null")
    assert.equal((await write.json()).message, "ok")

    const evil = await realFetch(base + "/api/state", { headers: { origin: "http://evil.example" } })
    assert.equal(evil.status, 403, "named external origins are still refused")

    const health = await (await realFetch(base + "/health")).json()
    assert.equal(health.service, __test.PANEL_SERVICE)
    assert.equal(health.version, "0.4.2-cors")

    // fetch() cannot set Host; use node:http to prove the DNS-rebinding gate.
    const { request } = await import("node:http")
    const raw = await new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: srv.port, path: "/api/state", method: "GET", headers: { host: `evil.example:${srv.port}` } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)) })
      req.on("error", reject); req.end()
    })
    assert.equal(raw, 403, "a non-loopback Host header is refused")
  } finally { await srv.close() }
})

test("panel page reports its real compact height and offers reload after a host reload", async () => {
  const srv = await __test.startPanelServer({ port: 0, run: async () => ({ outcome: "claimed", message: "ok" }), state: () => ({}), version: "0.4.2" })
  try {
    const page = await (await realFetch(`http://127.0.0.1:${srv.port}/`)).text()
    assert.ok(page.includes('method: "size"'), "service page negotiates the iframe height with the host")
    assert.ok(page.includes("Math.max(200, Math.min(620"), "reported height is clamped to the host's service range")
    assert.ok(page.includes("lastSize"), "same-value height reports are deduped")
    assert.ok(page.includes("ResizeObserver"), "height follows content changes")
    assert.ok(page.includes("重新载入") && page.includes("location.reload()"), "stale page after a host reload has a recovery button")
    assert.ok(!page.includes("post(620)") && !page.includes("height:620"), "nothing parks the iframe at 620px")
    const shell = readFileSync(new URL("../ui/panel.js", import.meta.url), "utf8")
    assert.ok(!shell.includes("post(620)"), "the entry shell no longer asks the host for a 620px frame")
    assert.ok(shell.includes("post(160)"), "pre-navigation size is compact")
  } finally { await srv.close() }
})

test("panel answers on the IPv6 loopback too (localhost may resolve ::1 first)", async (t) => {
  const srv = await __test.startPanelServer({ port: 0, version: "0.4.2-v6", run: async () => ({ outcome: "claimed", message: "ok" }) })
  try {
    let res
    try { res = await realFetch(`http://[::1]:${srv.port}/health`) } catch { t.skip("IPv6 loopback unavailable on this host"); return }
    assert.equal(res.status, 200)
    assert.equal((await res.json()).version, "0.4.2-v6")
  } finally { await srv.close() }
})

test("a matching follower takes the panel port over after the owner closes (no on-but-dead vacuum)", async () => {
  const version = "0.4.2-follower"
  const first = await __test.startPanelServer({ port: 0, version, followerIntervalMs: 60, run: async () => ({ outcome: "claimed", message: "one" }), state: () => ({ message: "one" }) })
  let second
  try {
    second = await __test.startPanelServer({ port: first.port, version, followerIntervalMs: 60, run: async () => ({ outcome: "claimed", message: "two" }), state: () => ({ message: "two" }) })
    assert.equal(second.reused, true, "matching service on the port -> follower")
    assert.equal(second.owned, false, "a matching health response never grants ownership")
    assert.equal((await (await realFetch(`http://127.0.0.1:${first.port}/api/state`)).json()).message, "one")
    await first.close()
    let owned = false
    for (let i = 0; i < 60 && !owned; i++) { await new Promise((r) => setTimeout(r, 50)); owned = second.owned }
    assert.equal(owned, true, "follower binds once the old owner releases the port")
    const after = await (await realFetch(`http://127.0.0.1:${first.port}/api/state`)).json()
    assert.equal(after.message, "two")
  } finally { await second?.close?.(); await first.close().catch(() => {}) }
})

test("a foreign service on the panel port is not treated as a matching owner", async () => {
  const { createServer } = await import("node:http")
  const foreign = createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ service: "something-else", version: "9.9.9" })) })
  await new Promise((resolve) => foreign.listen(0, "127.0.0.1", resolve))
  try {
    await assert.rejects(() => __test.startPanelServer({ port: foreign.address().port, version: "0.4.2", run: async () => ({}) }), /占用/)
  } finally { await new Promise((resolve) => foreign.close(resolve)) }
})

test("the panel like button sweeps the site's remaining quota in one click", async () => {
  const site = triggerSite()
  const orig = globalThis.fetch
  globalThis.fetch = site.fetchImpl
  const restoreAuth = triggerAuthFile("panel-likes")
  await pluginFactory({ magpie: { option: (_p, k) => (k === "auto_likes" ? 1 : k === "like_models" ? site.targets.join(",") : null) } })
  const srv = await __test.startPanelServer({ port: 0, run: __test.panelRun, state: __test.panelState })
  try {
    const res = await panelPost(srv, "likes")
    const j = await res.json()
    assert.equal(res.status, 200)
    assert.equal(site.count(), 3, `one click sweeps the remaining quota: ${site.count()} (${j.message})`)
    assert.ok(j.message)
    const note = JSON.parse(readFileSync(__test.likeButtonFile(), "utf8"))
    assert.ok(note.at && note.message, "the click leaves an inspectable result note")
  } finally { await srv.close(); globalThis.fetch = orig; restoreAuth() }
})

test("the panel checkin action is refused: the host 高级 entry owns sign-in", async () => {
  const site = triggerSite()
  const orig = globalThis.fetch
  globalThis.fetch = site.fetchImpl
  const restoreAuth = triggerAuthFile("panel-refused-checkin")
  await pluginFactory({ magpie: { option: () => null } })
  const srv = await __test.startPanelServer({ port: 0, run: __test.panelRun, state: __test.panelState })
  try {
    const res = await panelPost(srv, "checkin")
    assert.equal(res.status, 400)
    assert.equal(site.count(), 0, "no likes spent on a rejected action")
  } finally { await srv.close(); globalThis.fetch = orig; restoreAuth() }
})

test("the panel refuses a second concurrent run", async () => {
  const site = triggerSite()
  const inner = site.fetchImpl
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (url.includes("/stars") && init.method === "PUT") await new Promise((r) => setTimeout(r, 200))
    return inner(url, init)
  }
  const restoreAuth = triggerAuthFile("panel-busy")
  await pluginFactory({ magpie: { option: (_p, k) => (k === "like_models" ? site.targets.join(",") : null) } })
  const srv = await __test.startPanelServer({ port: 0, run: __test.panelRun, state: __test.panelState })
  try {
    const first = panelPost(srv, "likes")
    await new Promise((r) => setTimeout(r, 80))
    const second = await panelPost(srv, "likes")
    assert.equal(second.status, 409)
    await first
    assert.equal(site.count(), 3)
  } finally { await srv.close(); globalThis.fetch = orig; restoreAuth() }
})

test("the loopback panel binds only when the host passes a state directory", async () => {
  // The GUI host may already hold 3510: the plugin tolerates a busy port (the
  // running host serves it) and must not fail, so assert the plugin binds when
  // free OR surfaces the host's panel on that port.
  const probe = await realFetch("http://127.0.0.1:3510/").catch(() => null)
  if (!probe || !probe.ok) {
    await pluginFactory({ directory: STATE_TMP, magpie: { option: () => null } })
    const p = __test.panel()
    assert.ok(p && p.port > 0, "a free port binds to a loopback panel")
    await p.close()
  }
  await pluginFactory({ magpie: { option: () => null } })
  assert.equal(__test.panel(), null, "unit-test instances bind no port")
})

// ── v0.3.7 regression: dedupe survives rotation, tool spellings, full auth record ──
const { readStoredAuth } = __test

test("modelEntry declares both top-level tool spellings and attachment", () => {
  const e = modelEntry("Qwen/Qwen3.8-27B")
  assert.equal(e.toolcall, true)
  assert.equal(e.tool_call, true)
  assert.equal(e.attachment, false)
  assert.equal(e.capabilities.toolcall, true)
})

test("readStoredAuth returns the whole record so rotation merges without field loss", () => {
  const key = "ms-" + "authrecord123"
  writeFileSync(AUTH_TMP, JSON.stringify({
    "msmoli-plus": { type: "api", key, label: "catnir", extra: 1 },
  }), "utf8")
  const prev = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = AUTH_TMP
  try {
    const rec = readStoredAuth()
    assert.equal(rec.key, key)
    assert.equal(rec.label, "catnir")
    assert.equal(rec.extra, 1)
    assert.equal(readStoredToken(), key)
  } finally { if (prev === undefined) delete process.env.MODELSCOPE_AUTH_FILE; else process.env.MODELSCOPE_AUTH_FILE = prev }
})

test("starred dedupe memory survives a mid-run session rotation", async () => {
  resetCatalogCache()
  const startTok = "ms-" + "rotatestart1"
  const newTok = "ms-" + "rotatenew9"
  let putCount = 0
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (url.endsWith("/users/login/info")) {
      const h = new Headers({ "content-type": "application/json" })
      h.append("set-cookie", `m_session_id=${newTok}; Path=/`)
      return new Response(JSON.stringify({ success: true, Data: { Name: "catnir" } }), { status: 200, headers: h })
    }
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [
      { rule_key: "interaction_like", today_remain: 5, today_used: putCount, amount: 2 },
      { rule_key: "daily_active", today_remain: 0, today_earned_amount: 10 },
    ] })
    if (url.includes("/stars") && init?.method === "PUT") { putCount++; return json({ Code: 200, Success: true }) }
    if (url.endsWith("/models")) return json({ data: [{ id: "Qwen/Qwen3.8-27B" }] })
    return json({ success: true, data: {} })
  }
  try {
    const jar = cookieJarFrom(startTok)
    const opts = { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 1 : null) } } }
    const result = await runTasks(SITE, jar, opts, globalThis.fetch)
    assert.equal(result.outcome, "claimed")
    assert.equal(result.rotated, newTok, "session must have rotated")
    const starredModel = __test.LIVE_MODELS[0]
    assert.ok(readStarred(startTok).has(starredModel), "dedupe kept under the starting token")
    assert.ok(readStarred(newTok).has(starredModel), "dedupe also kept under the rotated token (next run finds it)")
  } finally { globalThis.fetch = orig; resetCatalogCache() }
})

// ── v0.3.8 regression: TTFB lead, lock arg hygiene, walk depth, fallback, static set ──
const { cachedCatalog, TTFB_MS, LIVE_MODELS, PROVIDER_ID: PID } = __test

test("TTFB guard constant stays ahead of the host 55s abort window", () => {
  assert.ok(TTFB_MS < 55_000, `TTFB_MS ${TTFB_MS} must lead the 55s host abort`)
})

test("withAccountLock never leaks a prior rejection reason into the next task", async () => {
  const seen = []
  await assert.rejects(withAccountLock("v038-lock", async () => { seen.push("first"); throw new Error("boom") }), /boom/)
  await withAccountLock("v038-lock", (arg) => { seen.push(arg) })
  assert.equal(seen[0], "first")
  assert.ok(seen[1] === void 0, "next fn must be called with no arguments")
})

test("readStoredAuth walk has a depth bound and does not crash on deep nesting", () => {
  // A valid record buried beyond the depth cap must be ignored, not crash the walk.
  let deep = { type: "api", key: "ms-" + "deepbutvalid9" }
  for (let i = 0; i < 14; i++) deep = { child: deep }
  writeFileSync(AUTH_TMP, JSON.stringify({ "msmoli-plus": deep }), "utf8")
  const prev = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = AUTH_TMP
  try {
    const rec = readStoredAuth()
    assert.equal(rec, null, "record beyond the depth cap is not surfaced")
  } finally { if (prev === undefined) delete process.env.MODELSCOPE_AUTH_FILE; else process.env.MODELSCOPE_AUTH_FILE = prev }
})

test("cachedCatalog normalizes a non-Error throw and still attaches the fallback", async () => {
  resetCatalogCache()
  const orig = globalThis.fetch
  globalThis.fetch = async () => { throw "network-string-error" }
  try {
    const e = await cachedCatalog().then(() => null, (err) => err)
    assert.ok(e instanceof Error, "a raw string throw becomes an Error")
    assert.ok(e.fallback, "the fallback catalog is attached")
    assert.ok(Object.keys(e.fallback).length >= __test.LIVE_MODELS.length - 1)
  } finally { globalThis.fetch = orig; resetCatalogCache() }
})

test("config static model table carries the full measured live set as fallback", async () => {
  const plugin = await pluginFactory({})
  const config = { provider: {} }
  plugin.config(config)
  const models = config.provider[PID].models
  for (const id of LIVE_MODELS) assert.ok(models[id], `static fallback missing ${id}`)
  // a user customization still wins over the plugin-provided entry
  const custom = { provider: { [PID]: { models: { [__test.DEFAULT_MODEL]: { name: "别名", limit: { context: 7 } } } } } }
  plugin.config(custom)
  assert.equal(custom.provider[PID].models[__test.DEFAULT_MODEL].name, "别名")
})

test("rotation rejects an HTTP 200 failed business envelope", async () => {
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (auth) => saved.push(auth) } }, magpie: { option: () => 0 } })
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.endsWith("/login/info")) return json({ success: true }, 200, { "Set-Cookie": "m_session_id=ms-" + "bogus-token; Path=/" })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [] })
    return json({ success: false, code: "InvalidAuthentication" }, 200)
  }
  try {
    await plugin.auth.checkin(async () => ({ type: "api", key: "ms-" + "original-token" }))
    assert.equal(saved.length, 0, "failed envelope must not replace a working token")
  } finally { globalThis.fetch = orig }
})

test("rotation rejects HTTP 200 carrying the not-signed-in business code", async () => {
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (auth) => saved.push(auth) } }, magpie: { option: () => 0 } })
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.endsWith("/login/info")) return json({ success: true }, 200, { "Set-Cookie": "m_session_id=ms-" + "bogus-token; Path=/" })
    if (url.endsWith("/earn/rules")) return json({ success: true, data: [] })
    return json({ Code: "10010101003", Message: "user not logged in" }, 200)
  }
  try {
    await plugin.auth.checkin(async () => ({ type: "api", key: "ms-" + "original-token" }))
    assert.equal(saved.length, 0, "200 + not-signed-in code must not replace a working token")
  } finally { globalThis.fetch = orig }
})

// ── Round 6 regressions: cancellation, catalog honesty, rotation race ────
const T6 = __test
const R6_KEY = "ms-" + "round-six-fixture"
const r6Hook = async () => (await pluginFactory({})).auth.loader(async () => ({ type: "api", key: R6_KEY }))
const r6enc = (s) => new TextEncoder().encode(s)

test("loader.fetch honours an already aborted Request signal before any network work", async () => {
  const hook = await r6Hook()
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  ctrl.abort()
  let called = 0
  globalThis.fetch = async () => { called++; return new Response("ok") }
  try {
    const r = await hook.fetch(new Request(`${API_BASE}/chat/completions`, { signal: ctrl.signal }))
    assert.equal(r.status, 499)
    assert.equal(called, 0)
  } finally { globalThis.fetch = orig }
})

test("caller cancellation after headers cancels the upstream SSE reader", async () => {
  const hook = await r6Hook()
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  let cancelled = false
  globalThis.fetch = async () => new Response(new ReadableStream({ pull() { return new Promise(() => {}) }, cancel() { cancelled = true } }), { headers: { "content-type": "text/event-stream" } })
  try {
    const r = await hook.fetch(`${API_BASE}/chat/completions`, { signal: ctrl.signal })
    const reader = r.body.getReader()
    const pending = reader.read()
    ctrl.abort()
    await assert.rejects(() => pending, { name: "AbortError" })
    assert.equal(cancelled, true)
  } finally { globalThis.fetch = orig }
})

test("caller cancellation after headers cancels a plain JSON body too", async () => {
  const hook = await r6Hook()
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  let cancelled = false
  globalThis.fetch = async () => new Response(new ReadableStream({ pull() { return new Promise(() => {}) }, cancel() { cancelled = true } }))
  try {
    const r = await hook.fetch(`${API_BASE}/chat/completions`, { signal: ctrl.signal })
    const reader = r.body.getReader()
    const pending = reader.read()
    ctrl.abort()
    await assert.rejects(() => pending, { name: "AbortError" })
    assert.equal(cancelled, true)
  } finally { globalThis.fetch = orig }
})

test("a stalled non-SSE body is guarded after its headers arrive", async () => {
  let fired = false
  const body = new ReadableStream({ pull() { return new Promise(() => {}) } })
  const watched = T6.idleWatchBody(body, 40, () => { fired = true })
  await assert.rejects(() => watched.getReader().read())
  assert.equal(fired, true)
})

test("an SSE marker split across two chunks still counts as progress", async () => {
  let fired = false
  const chunks = [r6enc("da"), r6enc("ta: x\n\n")]
  let i = 0
  const body = new ReadableStream({ pull(c) { if (i < chunks.length) { c.enqueue(chunks[i++]); return } return new Promise(() => {}) } })
  const watched = T6.idleWatchSSE(body, 300, () => { fired = true })
  const reader = watched.getReader()
  await reader.read()
  await sleep(100)
  await reader.read()
  await sleep(100)
  assert.equal(fired, false)
  await reader.cancel()
})

test("HTTP 200 with a failed catalog envelope is reported as a fallback, not a live success", async () => {
  const plugin = await pluginFactory({})
  const orig = globalThis.fetch
  T6.resetCatalogCache()
  globalThis.fetch = async () => json({ success: false, code: "upstream_error" })
  try {
    const models = await plugin.provider.models()
    assert.equal(models[T6.FELL_BACK], true)
  } finally { globalThis.fetch = orig; T6.resetCatalogCache() }
})

test("Max-Age wins over an already expired Expires attribute", () => {
  assert.equal(parseSetCookie("csrf_token=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=3600").deleted, false)
})

test("error responses never inject a CSRF cookie", () => {
  const jar = cookieJarFrom("ms-" + "cookie-fixture")
  jar.set({ getSetCookie: () => ["csrf_token=good"] }, { ok: true })
  jar.set({ getSetCookie: () => ["csrf_token=bad"] }, { ok: false })
  assert.equal(jar.csrf(), "good")
})

test("a broken auth store is reported as 503, not as an authentication failure", async () => {
  const plugin = await pluginFactory({})
  const hook = await plugin.auth.loader(async () => { throw new Error("storage down") })
  const r = await hook.fetch(`${API_BASE}/chat/completions`, { method: "POST", body: "{}" })
  assert.equal(r.status, 503)
  assert.equal((await r.json()).error.type, "api_error")
})

test("a cancelled like run stops pacing instead of claiming success", async () => {
  const ctrl = new AbortController()
  let stars = 0
  const fetchImpl = async (url) => {
    if (url.endsWith("/login/info")) return json({ success: true }, 200, { "Set-Cookie": "csrf_token=x" })
    if (url.includes("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 20, today_used: 0, amount: 2 }] })
    if (url.includes("/stars")) { stars++; if (stars === 1) ctrl.abort(); return json({ success: true }) }
    return json({ success: true, data: { available_balance: 100 } })
  }
  const started = Date.now()
  const out = await runTasks(SITE, cookieJarFrom(R6_KEY), { input: { magpie: { option: () => 20 } }, signal: ctrl.signal }, fetchImpl)
  assert.ok(Date.now() - started < 400, `elapsed ${Date.now() - started}ms`)
  assert.ok(stars <= 2, `stars ${stars}`)
  assert.match(out.message, /取消/)
})

test("checkin uses a token rotated while it waited for the lock", async () => {
  const T1 = "ms-" + "race-old-0001"
  const T2 = "ms-" + "race-new-0002"
  let current = T1
  const store = { type: "api", key: T1 }
  const plugin = await pluginFactory({ client: { auth: { set: async (auth) => { store.key = auth.key; current = auth.key } } } })
  const getAuth = async () => ({ ...store })
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
    if (tok !== current) return json({ Code: "10010101003", Message: "user not logged in" }, 401)
    if (url.endsWith("/login/info")) {
      if (current === T1) { current = T2; return json({ success: true }, 200, { "Set-Cookie": `m_session_id=${T2}; Path=/` }) }
      return json({ success: true })
    }
    if (url.includes("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 0, today_used: 0 }] })
    return json({ success: true, data: { available_balance: 120 } })
  }
  try {
    const [first, second] = await Promise.all([plugin.auth.checkin(getAuth), plugin.auth.checkin(getAuth)])
    assert.equal(first.outcome, "claimed")
    assert.equal(second.outcome, "claimed", JSON.stringify(second))
    assert.equal(store.key, T2)
  } finally { globalThis.fetch = orig }
})

test("an already-aborted usage refresh does not touch the wire", async () => {
  const plugin = await pluginFactory({})
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  ctrl.abort()
  let calls = 0
  globalThis.fetch = async () => { calls++; return json({}) }
  try {
    const r = await plugin.auth.usage(async () => ({ type: "api", key: "ms-" + "abort-token" }), null, { signal: ctrl.signal })
    assert.equal(r.signIn, "kept")
    assert.equal(calls, 0)
  } finally { globalThis.fetch = orig }
})

// ── Round 7 regressions: abort width, rotation propagation, retry truth ───
test("a TimeoutError with 'aborted' in its message is not treated as caller cancellation", async () => {
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })
  T6.resetCatalogCache()
  let calls = 0
  const fetchImpl = async () => { calls++; throw timeout }
  try {
    await assert.rejects(() => T6.cachedCatalog(fetchImpl), (e) => !!e?.fallback)
    await assert.rejects(() => T6.cachedCatalog(fetchImpl), (e) => !!e?.fallback)
    assert.equal(calls, 1, "a timed-out catalog must use the 30s negative cache")
  } finally { T6.resetCatalogCache() }
})

test("an SSE comment whose payload contains 'data:' does not keep a dead stream alive", async () => {
  let fired = false
  const chunks = [r6enc(": data: ping\n\n"), r6enc(": data: ping\n\n")]
  let i = 0
  const body = new ReadableStream({ pull(c) { if (i < chunks.length) { c.enqueue(chunks[i++]); return } return new Promise(() => {}) } })
  const watched = T6.idleWatchSSE(body, 60, () => { fired = true })
  const reader = watched.getReader()
  await assert.rejects(async () => { for (let i = 0; i < 5; i++) await reader.read() })
  assert.equal(fired, true)
})

test("readSiteData surfaces a rotation that landed before a later step failed", async () => {
  const OLD = "ms-" + "r7-partial-old", NEW = "ms-" + "r7-partial-new"
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/balance")) return json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    if (url.includes("/transactions")) throw new Error("ledger bounce")
    return json({ success: true })
  }
  try {
    await assert.rejects(() => T6.readSiteData(OLD), (e) => e?.rotated === NEW)
  } finally { globalThis.fetch = orig }
})

test("usage persists a rotation discovered by a failing read", async () => {
  const OLD = "ms-" + "r7-usage-old", NEW = "ms-" + "r7-usage-new"
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => saved.push(a.key) } } })
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/balance")) return json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    if (url.includes("/transactions")) throw new Error("ledger bounce")
    return json({ success: true })
  }
  try {
    const out = await plugin.auth.usage(async () => ({ type: "api", key: OLD }))
    assert.ok(out.error)
    assert.ok(saved.includes(NEW), JSON.stringify(saved))
  } finally { globalThis.fetch = orig }
})

test("a transient balance failure after a successful login is not signIn expired", async () => {
  const OLD = "ms-" + "r7-retry-old"
  const orig = globalThis.fetch
  let balances = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/balance")) { balances++; return balances === 1 || balances === 3 ? json({ Code: "10010101003", Message: "not signed in" }, 401) : new Response("bounce", { status: 503 }) }
    return json({ success: true })
  }
  try {
    await assert.rejects(() => T6.readSiteData(OLD), (e) => e?.signIn !== "expired")
    assert.equal(balances, 4)
  } finally { globalThis.fetch = orig }
})

test("card action re-reads a token rotated while it waited for the lock", async () => {
  const OLD = "ms-" + "r7-action-old", NEW = "ms-" + "r7-action-new"
  let current = OLD
  const store = { type: "api", key: OLD }
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { store.key = a.key; current = a.key } } } })
  const getAuth = async () => ({ ...store })
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
    if (tok !== current) return json({ Code: "10010101003", Message: "not signed in" }, 401)
    if (url.endsWith("/login/info")) {
      if (current === OLD) { current = NEW; return json({ success: true, Data: { Name: "probe" } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` }) }
      return json({ success: true })
    }
    if (url.includes("/earn/rules")) return json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 0, today_used: 0 }] })
    return json({ success: true, data: { available_balance: 100 } })
  }
  try {
    const [a, b] = await Promise.all([
      plugin.auth.action(getAuth, null, { id: "checkin" }),
      plugin.auth.action(getAuth, null, { id: "checkin" }),
    ])
    assert.ok(!/失效/.test(a.message), JSON.stringify(a))
    assert.ok(!/失效/.test(b.message), JSON.stringify(b))
    assert.equal(store.key, NEW)
  } finally { globalThis.fetch = orig }
})

test("usage writes a rotation back before releasing the account lock", async () => {
  const OLD = "ms-" + "r7-status-old", NEW = "ms-" + "r7-status-new"
  const authFile = nodePath.join(STATE_TMP, "plugin-auth-r7.json")
  writeFileSync(authFile, JSON.stringify({ "msmoli-plus": { type: "api", key: OLD } }), "utf8")
  const prevFile = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = authFile
  let current = OLD
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { current = a.key; writeFileSync(authFile, JSON.stringify({ "msmoli-plus": a }), "utf8") } } } })
  const getAuth = async () => JSON.parse(readFileSync(authFile, "utf8"))["msmoli-plus"]
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
    if (url.includes("/balance")) {
      if (tok !== current) return json({ Code: "10010101003", Message: "not signed in" }, 401)
      if (current === OLD) { current = NEW; return json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` }) }
      return json({ success: true, data: { available_balance: 100 } })
    }
    if (url.includes("/transactions")) return json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    return json({ success: true })
  }
  try {
    const [a, b] = await Promise.all([
      plugin.auth.usage(getAuth, null, {}),
      plugin.auth.usage(getAuth, null, {}),
    ])
    assert.equal(a.balance, "100 魔粒可用")
    assert.equal(b.balance, "100 魔粒可用", JSON.stringify(b))
    assert.equal(current, NEW)
  } finally {
    globalThis.fetch = orig
    if (prevFile === undefined) delete process.env.MODELSCOPE_AUTH_FILE
    else process.env.MODELSCOPE_AUTH_FILE = prevFile
  }
})

// ── Round 8 regressions: pool width, contract, ledger dedupe, lock hops ──
const T8 = __test
const R8_TOKEN = "ms-" + "round-eight-fixture"
const r8json = (v, status = 200, headers = {}) => new Response(JSON.stringify(v), { status, headers })
const r8day = (offset = 0) => new Date(Date.now() + 8 * 3600e3 + offset).toISOString().slice(0, 10)

test("like targets are drawn from the full catalog, not the 18-model chat set", async () => {
  const orig = globalThis.fetch
  const rows = Array.from({ length: 300 }, (_, i) => ({ id: `org${i}/model${i}` }))
  rows.push({ id: T8.DEFAULT_MODEL })
  globalThis.fetch = async () => r8json({ data: rows })
  try {
    T8.resetCatalogCache()
    const pool = await T8.likeCandidates({ input: {} }, new Set(), globalThis.fetch)
    assert.ok(pool.length > 100, `pool ${pool.length} must exceed the chat set`)
    assert.ok(pool.some((m) => !T8.LIVE_MODEL_SET.has(m)), "pool must include non-chat models")
    const exhausted = await T8.likeCandidates({ input: {} }, new Set(T8.LIVE_MODELS), globalThis.fetch)
    assert.ok(exhausted.length > 0, "starring every chat model must not exhaust the pool")
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("a dot-dot model id is rejected and real ids are path-encoded", async () => {
  assert.equal(T8.validModelId("Qwen/.."), false)
  assert.equal(T8.validModelId("a/b"), true)
  assert.equal(T8.validModelId("Qwen/Qwen3.5-35B-A3B"), true)
  assert.equal(new URL("https://modelscope.cn/api/v1/models/Qwen/../stars").pathname.includes("/models/stars"), true)
  assert.equal(T8.modelPath("Qwen/Qwen3.5-35B-A3B"), "Qwen/Qwen3.5-35B-A3B")
})

test("ledger pagination dedupes a row repeated across a page boundary", async () => {
  const orig = globalThis.fetch
  const mk = (id) => ({ id, type: "EARN", total_amount: 1, gmt_created: `${r8day()} 10:00:00` })
  const page1 = Array.from({ length: 50 }, (_, i) => mk(i + 1))
  const page2 = [mk(50), ...Array.from({ length: 9 }, (_, i) => mk(51 + i))]
  globalThis.fetch = async (url) => {
    if (url.includes("/balance")) return r8json({ success: true, data: { available_balance: 100 } })
    return r8json({ success: true, data: { records: url.includes("page=2") ? page2 : page1, total: 59, page_size: 50 } })
  }
  try {
    const data = await T8.readSiteData(R8_TOKEN)
    assert.match(data.windows[0].display, /入账 59/, "a row repeated across the boundary must count once")
  } finally { globalThis.fetch = orig }
})

test("a failed baseline read cannot report the whole historical grant as today's gain", async () => {
  const orig = globalThis.fetch
  let rulesCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) {
      rulesCalls++
      if (rulesCalls === 1) return new Response("x", { status: 500 })
      return r8json({ success: true, data: [{ rule_key: "daily_active", today_earned_amount: 250, today_remain: 0 }, { rule_key: "interaction_like", today_remain: 0, today_used: 0 }] })
    }
    return r8json({ success: true })
  }
  try {
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R8_TOKEN), { input: {} }, globalThis.fetch)
    assert.ok(!/到账 250/.test(r.message), r.message)
    assert.ok(/官网发放记录/.test(r.message), r.message)
    const parts = r.message.split("；")
    assert.equal(parts.length, new Set(parts).size, `duplicate messages: ${r.message}`)
  } finally { globalThis.fetch = orig }
})

test("auth.checkin never answers the contract's forbidden signIn field", async () => {
  const orig = globalThis.fetch
  const plugin = await pluginFactory({})
  globalThis.fetch = async () => r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
  try {
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: R8_TOKEN }))
    assert.equal(r.outcome, "failed")
    assert.deepEqual(Object.keys(r).sort(), ["message", "outcome"])
  } finally { globalThis.fetch = orig }
})

test("cancellation during like pacing spends no extra call and is not a skipped model", async () => {
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  let puts = 0
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === "PUT" && url.includes("/stars")) { puts++; return r8json({ success: true }) }
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 5, today_used: 0, amount: 2 }] })
    return r8json({ success: true })
  }
  try {
    setTimeout(() => ctrl.abort(), 150)
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R8_TOKEN), { input: {}, signal: ctrl.signal }, globalThis.fetch)
    assert.ok(/已被取消/.test(r.message), r.message)
    assert.ok(!/跳过 1 个不可用模型/.test(r.message), r.message)
    assert.ok(puts <= 1, `cancelled run made ${puts} PUTs`)
  } finally { globalThis.fetch = orig }
})

test("a stored key with trailing whitespace is still a usable credential", () => {
  const file = nodePath.join(STATE_TMP, "plugin-auth-r8.json")
  writeFileSync(file, JSON.stringify({ "msmoli-plus": { type: "api", key: `${R8_TOKEN}\n` } }), "utf8")
  const prev = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = file
  try {
    assert.equal(T8.readStoredToken(), R8_TOKEN)
    assert.equal(T8.tokenOf(T8.readStoredAuth()), R8_TOKEN)
  } finally {
    if (prev === undefined) delete process.env.MODELSCOPE_AUTH_FILE
    else process.env.MODELSCOPE_AUTH_FILE = prev
  }
})

test("rotation writeback follows a session the validation call rotated again", async () => {
  const A = "ms-" + "r8-hop-aaaa", B = "ms-" + "r8-hop-bbbb", C = "ms-" + "r8-hop-cccc"
  let valid = A, stored = A
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { stored = a.key } } } })
  const orig = globalThis.fetch
  const tokOf = (init) => (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
  globalThis.fetch = async (url, init = {}) => {
    const tok = tokOf(init)
    if (url.includes("/balance")) {
      if (tok !== valid) return r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
      const next = tok === A ? B : tok === B ? C : null
      if (next) valid = next
      return r8json({ success: true, data: { available_balance: 1 } }, 200, next ? { "Set-Cookie": `m_session_id=${next}; Path=/` } : {})
    }
    if (url.includes("/transactions")) return r8json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    return r8json({ success: true })
  }
  try {
    await plugin.auth.usage(async () => ({ type: "api", key: stored }))
    assert.equal(stored, C, "the writeback must keep the session the site still accepts")
    const again = await plugin.auth.usage(async () => ({ type: "api", key: stored }))
    assert.ok(!again.error, JSON.stringify(again).slice(0, 120))
  } finally { globalThis.fetch = orig }
})

test("an inconclusive validation keeps the rotation that already happened", async () => {
  const A = "ms-" + "r8-neterr-aaaa", B = "ms-" + "r8-neterr-bbbb"
  let valid = A, stored = A, hits = 0, bFailed = 0
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { stored = a.key } } } })
  const orig = globalThis.fetch
  const tokOf = (init) => (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
  globalThis.fetch = async (url, init = {}) => {
    const tok = tokOf(init)
    if (url.includes("/balance")) {
      hits++
      if (tok === A && hits === 1) { valid = B; return r8json({ success: true, data: { available_balance: 1 } }, 200, { "Set-Cookie": `m_session_id=${B}; Path=/` }) }
      // The validation request for B hits a transport failure once; the site
      // itself keeps accepting B afterwards.
      if (tok === B && ++bFailed === 1) throw new Error("network down")
      if (tok === valid) return r8json({ success: true, data: { available_balance: 1 } })
      return r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
    }
    if (url.includes("/transactions")) return r8json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    return r8json({ success: true })
  }
  try {
    const first = await plugin.auth.usage(async () => ({ type: "api", key: stored }))
    assert.ok(!first.error, "the read itself succeeded")
    assert.equal(stored, B, "a transport failure must not discard the rotation")
    const second = await plugin.auth.usage(async () => ({ type: "api", key: stored }))
    assert.ok(!second.error, JSON.stringify(second).slice(0, 120))
  } finally { globalThis.fetch = orig }
})

test("a 429 body still honours the idle watchdog and caller cancellation", async () => {
  const hook = await pluginFactory({}).then((p) => p.auth.loader(async () => ({ type: "api", key: R8_TOKEN })))
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  let upstreamCancelled = false
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull() { return new Promise(() => {}) },
    cancel() { upstreamCancelled = true },
  }), { status: 429, headers: { "content-type": "application/json" } })
  try {
    const r = await hook.fetch(`${API_BASE}/chat/completions`, { signal: ctrl.signal })
    assert.equal(r.status, 429)
    assert.equal(r.headers.get("retry-after"), "30")
    const reader = r.body.getReader()
    const pending = reader.read()
    ctrl.abort()
    await assert.rejects(() => pending, { name: "AbortError" })
    assert.equal(upstreamCancelled, true, "the upstream reader must be cancelled")
  } finally { globalThis.fetch = orig }
})

test("an invalid stored key still lists the full catalog and marks the fallback", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async () => { throw new Error("catalog down") }
  try {
    const plugin = await pluginFactory({})
    T8.resetCatalogCache()
    const models = await plugin.provider.models(null, { auth: { type: "api", key: "not-a-token" } })
    assert.ok(Object.keys(models).length > 1, "invalid key must not shrink the catalog to one model")
    assert.equal(models[T8.FELL_BACK], true, "a fallback must carry the fell-back marker")
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("a reset during an in-flight catalog fetch cannot poison the fresh cache", async () => {
  const orig = globalThis.fetch
  let release
  const gate = new Promise((r) => { release = r })
  let served = 0
  globalThis.fetch = async () => { served++; await gate; return r8json({ data: [{ id: "ZhipuAI/GLM-4.7-Flash" }] }) }
  try {
    T8.resetCatalogCache()
    const stale = T8.cachedCatalog().catch(() => null)
    T8.resetCatalogCache()
    let freshCalls = 0
    globalThis.fetch = async () => { freshCalls++; return r8json({ data: [{ id: T8.DEFAULT_MODEL }] }) }
    const fresh = await T8.cachedCatalog()
    assert.ok(fresh[T8.DEFAULT_MODEL], "the post-reset read must serve its own result")
    assert.equal(freshCalls, 1)
    release()
    await stale
    const after = await T8.cachedCatalog()
    assert.ok(!after["ZhipuAI/GLM-4.7-Flash"], "the pre-reset response must not become the cache")
    assert.equal(served, 1)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("one caller's cancellation does not fail another caller's catalog read", async () => {
  const orig = globalThis.fetch
  let goodCalls = 0
  globalThis.fetch = async () => { goodCalls++; return r8json({ data: [{ id: T8.DEFAULT_MODEL }] }) }
  const cancelledImpl = async () => { throw Object.assign(new Error("请求已取消"), { name: "AbortError" }) }
  try {
    T8.resetCatalogCache()
    // The cancelled caller owns the shared in-flight request; the live caller
    // joins it and must retry on its own instead of inheriting the abort.
    const victim = T8.cachedCatalog(cancelledImpl).catch((e) => e)
    const innocent = T8.cachedCatalog().catch((e) => e)
    const [a, b] = await Promise.all([victim, innocent])
    assert.equal(a?.name, "AbortError")
    assert.ok(!(b instanceof Error), `live caller got ${b?.name}: ${b?.message}`)
    assert.ok(b[T8.DEFAULT_MODEL], "live caller must get a real catalog")
    assert.ok(goodCalls >= 1)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("validation must reject the final token even if an earlier hop succeeded", async () => {
  const A = "ms-" + "r8-last-aaaa", B = "ms-" + "r8-last-bbbb", C = "ms-" + "r8-last-cccc"
  let stored = A
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { stored = a.key } } } })
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1]
    if (url.includes("/balance")) {
      if (tok === C) return r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
      return r8json({ success: true, data: { available_balance: 1 } }, 200, { "Set-Cookie": `m_session_id=${tok === A ? B : C}; Path=/` })
    }
    if (url.includes("/transactions")) return r8json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    return r8json({ success: true })
  }
  try {
    await plugin.auth.usage(async () => ({ type: "api", key: stored }))
    assert.equal(stored, A, "a refused final hop must not be saved")
  } finally { globalThis.fetch = orig }
})

// ── Round 9 regressions: rules baseline, pool source, like honesty, ledger
//    pagination, numeric strictness, SSE watchdog, rotation cross-site ──────
const R9_TOKEN = "ms-" + "round-nine-fixture"
const r9enc = (s) => new TextEncoder().encode(s)

test("a 200 failed rules envelope is not an empty baseline (no phantom login gain)", async () => {
  const orig = globalThis.fetch
  let rulesCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) {
      rulesCalls++
      if (rulesCalls <= 2) return r8json({ success: false, data: null })
      return r8json({ success: true, data: [{ rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 }, { rule_key: "interaction_like", today_remain: 0, today_used: 10, amount: 2 }] })
    }
    return r8json({ success: true })
  }
  try {
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R9_TOKEN), { input: { magpie: { option: () => 0 } } }, globalThis.fetch)
    assert.equal(r.outcome, "claimed")
    assert.ok(!/到账 200/.test(r.message), `phantom gain: ${r.message}`)
    assert.ok(/官网发放记录/.test(r.message), r.message)
  } finally { globalThis.fetch = orig }
})

test("like pool pages the full Dolphin site catalog, not just the inference subset", async () => {
  const orig = globalThis.fetch
  let dolphinCalls = 0, inferCalls = 0
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes("/dolphin/models")) {
      dolphinCalls++
      const page = Number(JSON.parse(init.body).PageNumber)
      const rows = page <= 2
        ? Array.from({ length: 100 }, (_, i) => ({ Path: `org${i}${page === 2 ? "b" : ""}`, Name: `model${i}` }))
        : []
      return r8json({ Success: true, Data: { Model: { Models: rows } } })
    }
    if (url.includes("api-inference")) { inferCalls++; return r8json({ data: [{ id: "infer/only" }] }) }
    return r8json({ success: true })
  }
  try {
    T8.resetCatalogCache()
    const ids = await T8.likePoolIds(globalThis.fetch)
    assert.ok(ids.length >= 200, `pool ${ids.length} must span multiple Dolphin pages`)
    assert.ok(ids.includes("org0/model0") && ids.includes("org0b/model0"))
    assert.equal(inferCalls, 0, "a healthy Dolphin catalog must not fall back to inference")
    assert.ok(dolphinCalls >= 2)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("an empty or failed catalog is never cached as a successful like pool", async () => {
  const orig = globalThis.fetch
  T8.resetCatalogCache()
  globalThis.fetch = async () => r8json({ success: true, data: [] })
  try {
    await assert.rejects(() => T8.likePoolIds(globalThis.fetch), /目录/)
    let calls = 0
    globalThis.fetch = async () => { calls++; return r8json({ data: [{ id: "recover/model" }] }) }
    const ids = await T8.likePoolIds(globalThis.fetch)
    assert.ok(ids.includes("recover/model"), "a recovered upstream must be re-read")
    assert.ok(calls >= 1)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("auto_likes=0 does not claim today's likes are exhausted", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 }, { rule_key: "interaction_like", today_remain: 0, today_used: 10, amount: 2 }] })
    return r8json({ success: true })
  }
  try {
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R9_TOKEN), { input: { magpie: { option: () => 0 } } }, globalThis.fetch)
    assert.ok(!/喜欢次数已用完/.test(r.message), r.message)
    assert.ok(!/自动喜欢/.test(r.message), r.message)
  } finally { globalThis.fetch = orig }
})

test("like gain estimate uses the site amount, never a hard-coded fallback", async () => {
  const orig = globalThis.fetch
  let rulesCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) {
      rulesCalls++
      const used = rulesCalls >= 3 ? 2 : 0
      return r8json({ success: true, data: [{ rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 }, { rule_key: "interaction_like", today_remain: 3, today_used: used }] })
    }
    if (url.includes("/stars")) return r8json({ Code: 200, Success: true })
    if (url.includes("/dolphin/models")) return r8json({ Success: true, Data: { Model: { Models: [{ Path: "p", Name: "m" }] } } })
    return r8json({ success: true })
  }
  try {
    T8.resetCatalogCache()
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R9_TOKEN), { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 2 : null) } } }, globalThis.fetch)
    assert.match(r.message, /自动喜欢入账 2 次/)
    assert.ok(!/约/.test(r.message), `must not fabricate an estimate: ${r.message}`)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("unreadable counters still report completed likes honestly", async () => {
  const orig = globalThis.fetch
  let rulesCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) {
      rulesCalls++
      if (rulesCalls === 1) return r8json({ success: true, data: [{ rule_key: "daily_active", today_used: 0, today_remain: 1, today_earned_amount: 0, amount: 200 }, { rule_key: "interaction_like", today_remain: 5, today_used: 0, amount: 2 }] })
      return r8json({ success: false, data: null })
    }
    if (url.includes("/stars")) return r8json({ Code: 200, Success: true })
    if (url.includes("/dolphin/models")) return r8json({ Success: true, Data: { Model: { Models: [{ Path: "p", Name: "m" }] } } })
    return r8json({ success: true })
  }
  try {
    T8.resetCatalogCache()
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R9_TOKEN), { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 2 : null) } } }, globalThis.fetch)
    assert.match(r.message, /自动喜欢成功 2 个/)
    assert.match(r.message, /官网发放记录/)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("overspending is reported as real figures, never a synthetic quota", () => {
  const day = `${r8day()} 10:00:00`
  const balance = { success: true, data: { available_balance: 0 } }
  const ledger = { success: true, data: { records: [
    { id: 1, type: "EARN", total_amount: 10, gmt_created: day },
    { id: 2, type: "SPEND_CONFIRM", total_amount: 110, gmt_created: day },
  ], total: 2, page_size: 50 } }
  const s = T8.summarize(balance, ledger, {}, { success: true, data: [] })
  assert.equal(s.windows[0].used, undefined)
  assert.equal(s.windows[0].limit, undefined)
  assert.match(s.windows[0].display, /今日用 110 \/ 入账 10 · 余额 0/)
  assert.match(s.balance, /^0 魔粒可用$/)
})

test("three consecutive site errors stop likes instead of hammering and misattributing", async () => {
  const orig = globalThis.fetch
  let puts = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 }, { rule_key: "interaction_like", today_remain: 10, today_used: 0, amount: 2 }] })
    if (url.includes("/stars")) { puts++; return r8json({ Message: "internal" }, 500) }
    if (url.includes("/dolphin/models")) return r8json({ Success: true, Data: { Model: { Models: Array.from({ length: 30 }, (_, i) => ({ Path: `o${i}`, Name: `m${i}` })) } } })
    return r8json({ success: true })
  }
  try {
    T8.resetCatalogCache()
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R9_TOKEN), { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 10 : null) } } }, globalThis.fetch)
    assert.ok(puts <= 3, `breaker must stop after 3 consecutive failures, got ${puts}`)
    assert.match(r.message, /站点暂时不可用，已停止喜欢/)
    assert.ok(!/不可用模型/.test(r.message), r.message)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("cancellation during a 403 csrf refresh fires no retry PUT", async () => {
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  let puts = 0, logins = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 5, today_used: 0, amount: 2 }, { rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 200, amount: 200 }] })
    if (url.includes("/stars")) { puts++; return r8json({ Code: 403, Message: "csrf invalid" }, 403) }
    if (url.includes("/login/info")) { logins++; if (logins >= 2) ctrl.abort(); return r8json({ success: true }, 200, { "Set-Cookie": "csrf_token=x; Path=/" }) }
    if (url.includes("/dolphin/models")) return r8json({ Success: true, Data: { Model: { Models: [{ Path: "p", Name: "m" }] } } })
    return r8json({ success: true })
  }
  try {
    T8.resetCatalogCache()
    const r = await T8.runTasks(SITE, T8.cookieJarFrom(R9_TOKEN), { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 3 : null) } }, signal: ctrl.signal }, globalThis.fetch)
    assert.equal(puts, 1, "the retry PUT must not fire after cancellation")
    assert.match(r.message, /已被取消/)
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("ledger pagination continues past an internally-duplicated first page", async () => {
  const mk = (id) => ({ id, type: "EARN", total_amount: 1, gmt_created: `${r8day()} 10:00:00` })
  const page1 = [...Array.from({ length: 48 }, (_, i) => mk(i + 1)), mk(1), mk(2)]
  const page2 = Array.from({ length: 50 }, (_, i) => mk(49 + i))
  const page3 = Array.from({ length: 22 }, (_, i) => mk(99 + i))
  let calls = 0
  const fetchImpl = async (url) => {
    calls++
    const records = url.includes("page=2") ? page2 : url.includes("page=3") ? page3 : page1
    return r8json({ success: true, data: { records, total: 120, page_size: 50 } })
  }
  const jar = T8.cookieJarFrom(R9_TOKEN)
  const first = await T8.requestJson(SITE, jar, "/openapi/v1/magicubes/transactions?page=1&page_size=50", { fetchImpl })
  const led = await T8.readLedger(SITE, jar, first, fetchImpl)
  assert.equal(led.body.data.records.length, 120)
  assert.equal(led.partial, false)
  assert.ok(calls >= 3, "must page beyond the duplicated first page")
})

test("an empty last page at the cap boundary is complete, not partial", async () => {
  const mk = (id) => ({ id, type: "EARN", total_amount: 1, gmt_created: `${r8day()} 10:00:00` })
  const fetchImpl = async (url) => {
    const page = Number((/page=(\d+)/.exec(url) || [])[1] || 1)
    const records = page <= 7 ? Array.from({ length: 50 }, (_, i) => mk((page - 1) * 50 + i + 1)) : []
    return r8json({ success: true, data: { records, total: null, page_size: 50 } })
  }
  const jar = T8.cookieJarFrom(R9_TOKEN)
  const first = await T8.requestJson(SITE, jar, "/openapi/v1/magicubes/transactions?page=1&page_size=50", { fetchImpl })
  const led = await T8.readLedger(SITE, jar, first, fetchImpl)
  assert.equal(led.partial, false)
  assert.equal(led.body.data.records.length, 350)
})

test("hitting the page cap with a full last page is reported partial", async () => {
  const mk = (id) => ({ id, type: "EARN", total_amount: 1, gmt_created: `${r8day()} 10:00:00` })
  const fetchImpl = async (url) => {
    const page = Number((/page=(\d+)/.exec(url) || [])[1] || 1)
    return r8json({ success: true, data: { records: Array.from({ length: 50 }, (_, i) => mk((page - 1) * 50 + i + 1)), total: null, page_size: 50 } })
  }
  const jar = T8.cookieJarFrom(R9_TOKEN)
  const first = await T8.requestJson(SITE, jar, "/openapi/v1/magicubes/transactions?page=1&page_size=50", { fetchImpl })
  const led = await T8.readLedger(SITE, jar, first, fetchImpl)
  assert.equal(led.partial, true)
  assert.equal(led.body.data.records.length, 400)
})

test("numeric rejects hex/octal/binary strings masquerading as amounts", () => {
  assert.equal(T8.numeric("0x10"), false)
  assert.equal(T8.numeric("0b101"), false)
  assert.equal(T8.numeric("0o17"), false)
  assert.equal(T8.numeric("12.5"), true)
  assert.equal(T8.numeric("1e3"), true)
  assert.equal(T8.numeric(16), true)
  assert.throws(() => T8.amountOf({ total_amount: "0x10" }), /total_amount/)
})

test("a continuous non-event stream cannot manufacture SSE progress", async () => {
  let fired = false
  const body = new ReadableStream({
    start(c) { for (let i = 0; i < 50; i++) c.enqueue(r9enc("xdata: 1\n")) },
    pull() { return new Promise(() => {}) },
  })
  const watched = T8.idleWatchSSE(body, 120, () => { fired = true })
  const reader = watched.getReader()
  for (let i = 0; i < 50; i++) await reader.read()
  await sleep(220)
  assert.equal(fired, true, "a non-event stream must let the watchdog fire")
  await reader.cancel().catch(() => {})
})

test("zero-byte chunks do not reset the SSE watchdog", async () => {
  let fired = false
  const body = new ReadableStream({
    start(c) { c.enqueue(r9enc("data: 1\n")); for (let i = 0; i < 20; i++) c.enqueue(new Uint8Array(0)) },
    pull() { return new Promise(() => {}) },
  })
  const watched = T8.idleWatchSSE(body, 120, () => { fired = true })
  const reader = watched.getReader()
  for (let i = 0; i < 21; i++) await reader.read()
  await sleep(220)
  assert.equal(fired, true)
  await reader.cancel().catch(() => {})
})

test("a foreign site's routine 401 plus a home blip must not discard a live rotation", async () => {
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => saved.push(a.key) } }, magpie: { option: () => 0 } })
  const orig = globalThis.fetch
  const NEW = "ms-" + "r9-rotate-live"
  globalThis.fetch = async (url) => {
    if (url.includes("/login/info")) return r8json({ success: true }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    if (url.includes("/balance")) {
      if (url.startsWith("https://modelscope.cn")) return r8json({ success: false }, 401)
      return r8json({ Message: "maintenance" }, 503)
    }
    return r8json({ success: true })
  }
  try {
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: "ms-" + "r9-original" }))
    assert.equal(r.outcome, "claimed")
    assert.deepEqual(saved, [NEW], "an inconclusive issuing-site blip must keep the rotated token")
  } finally { globalThis.fetch = orig }
})

test("a 200 failed envelope advances neither the session nor the csrf", async () => {
  const jar = T8.cookieJarFrom("ms-" + "r9-old-session")
  jar.set({ getSetCookie: () => ["csrf_token=C1"] }, { ok: true })
  const h = new Headers()
  h.append("Set-Cookie", "m_session_id=ms-" + "r9-new-session; Path=/")
  h.append("Set-Cookie", "csrf_token=C2; Path=/")
  const fetchImpl = async () => new Response(JSON.stringify({ success: false, code: "risk_control" }), { status: 200, headers: h })
  const res = await T8.requestJson(SITE, jar, "/openapi/v1/magicubes/balance", { fetchImpl, allowSession: true })
  assert.equal(res.response.status, 200)
  assert.equal(jar.token, "ms-" + "r9-old-session", "session must not advance on a failed envelope")
  assert.equal(jar.csrf(), "C1", "csrf must not advance alone into a new generation")
})

test("a chunked body over the cap is cancelled on the wire, not buffered whole", async () => {
  let cancelled = false, pulled = 0
  const chunk = new Uint8Array(64 * 1024)
  const body = new ReadableStream({
    pull(c) { pulled++; if (pulled > 10) { c.close(); return } c.enqueue(chunk) },
    cancel() { cancelled = true },
  })
  const fetchImpl = async () => new Response(body, { status: 200 })
  const jar = T8.cookieJarFrom(R9_TOKEN)
  await assert.rejects(() => T8.requestJson(SITE, jar, "/openapi/v1/magicubes/balance", { fetchImpl }), /响应过大/)
  assert.equal(cancelled, true, "the reader must be cancelled once the cap is exceeded")
  assert.ok(pulled <= 6, `must stop near the cap, pulled ${pulled}`)
})

// ── Round 10 regressions: rotation history, in-lock writeback, expected-key guard ──
const R10 = __test

test("a rotation carries the whole starred history, not just this run's new ids", async () => {
  R10.resetCatalogCache()
  const OLD = "ms-" + "r10-hist-old", NEW = "ms-" + "r10-hist-new"
  const HISTORY = ["Qwen/Old-One", "Qwen/Old-Two"]
  R10.markStarred(OLD, HISTORY)
  const FRESH = "Qwen/Qwen3.8-27B"
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith("/users/login/info")) return r8json({ success: true }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 5, today_used: 0, amount: 2 }] })
    if (url.includes("/stars") && init?.method === "PUT") return r8json({ Code: 200, Success: true })
    return r8json({ success: true, data: {} })
  }
  try {
    const jar = R10.cookieJarFrom(OLD)
    const opts = { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 1 : k === "like_models" ? FRESH : null) } } }
    const r = await R10.runTasks(SITE, jar, opts, globalThis.fetch)
    assert.equal(r.rotated, NEW)
    const underNew = R10.readStarred(NEW)
    for (const id of HISTORY) assert.ok(underNew.has(id), `history ${id} must survive the rotation`)
    assert.ok(underNew.has(FRESH), "the newly starred id must be recorded too")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("usage writes a failing-read rotation back inside the lock, not after it", async () => {
  const OLD = "ms-" + "r10-lock-old", NEW = "ms-" + "r10-lock-new"
  let current = OLD, ledgerCalls = 0, validated = false
  const store = { type: "api", key: OLD }
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { store.key = a.key } } } })
  const getAuth = async () => ({ ...store })
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
    if (url.includes("/balance")) {
      if (tok !== current) return r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
      if (current === OLD) { current = NEW; return r8json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` }) }
      // The validation hop is slow: a writeback outside the lock would let the
      // queued second call re-read the dead OLD token and report it expired.
      if (!validated) { validated = true; await sleep(40) }
      return r8json({ success: true, data: { available_balance: 100 } })
    }
    if (url.includes("/transactions")) {
      if (++ledgerCalls === 1) throw new Error("ledger bounce")
      return r8json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    }
    return r8json({ success: true })
  }
  try {
    const [a, b] = await Promise.all([plugin.auth.usage(getAuth), plugin.auth.usage(getAuth)])
    assert.ok(a.error, "the first read failed on the ledger")
    assert.equal(store.key, NEW, "the rotation must be persisted")
    assert.ok(!b.error, `the queued call must not see the dead token: ${JSON.stringify(b).slice(0, 160)}`)
    assert.notEqual(b.signIn, "expired")
    assert.equal(b.balance, "100 魔粒可用")
  } finally { globalThis.fetch = orig }
})

test("a re-login during validation is not clobbered by the rotation writeback", async () => {
  const OLD = "ms-" + "r10-guard-old", NEW = "ms-" + "r10-guard-new", USER = "ms-" + "r10-user-relogin"
  const store = { type: "api", key: OLD }
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { saved.push(a.key); store.key = a.key } } } })
  const getAuth = async () => ({ ...store })
  const orig = globalThis.fetch
  let switched = false
  globalThis.fetch = async (url, init = {}) => {
    const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
    if (url.includes("/balance")) {
      if (tok === OLD) return r8json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
      // The user signs in to another account while the rotation is validated.
      if (!switched) { switched = true; store.key = USER }
      return r8json({ success: true, data: { available_balance: 100 } })
    }
    if (url.includes("/transactions")) throw new Error("ledger bounce")
    return r8json({ success: true })
  }
  try {
    const out = await plugin.auth.usage(getAuth)
    assert.ok(out.error)
    assert.deepEqual(saved, [], "the user's new credential must not be overwritten")
    assert.equal(store.key, USER)
  } finally { globalThis.fetch = orig }
})

test("an unanswered login recheck is not a site refusal", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/balance")) return r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
    if (url.includes("/login/info")) throw new Error("recheck timeout")
    return r8json({ success: true })
  }
  try {
    await assert.rejects(() => R10.readSiteData("ms-" + "r10-recheck-old"), (e) => e?.signIn !== "expired")
  } finally { globalThis.fetch = orig }
})

test("a 403 risk answer during validation does not discard a live rotation", async () => {
  const NEW = "ms-" + "r10-403-live"
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => saved.push(a.key) } }, magpie: { option: () => 0 } })
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/login/info")) return r8json({ success: true }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    if (url.includes("/balance")) return r8json({ Message: "csrf token expired" }, 403)
    return r8json({ success: true })
  }
  try {
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: "ms-" + "r10-403-original" }))
    assert.equal(r.outcome, "claimed")
    assert.deepEqual(saved, [NEW], "a CSRF/risk 403 is not a dead credential")
  } finally { globalThis.fetch = orig }
})

test("usage persists a rotation discovered by a failing read", async () => {
  const OLD = "ms-" + "r10-status-old", NEW = "ms-" + "r10-status-new"
  const authFile = nodePath.join(STATE_TMP, "plugin-auth-r10.json")
  writeFileSync(authFile, JSON.stringify({ "msmoli-plus": { type: "api", key: OLD } }), "utf8")
  const prevFile = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = authFile
  const saved = []
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { saved.push(a.key); writeFileSync(authFile, JSON.stringify({ "msmoli-plus": a }), "utf8") } } } })
  const getAuth = async () => JSON.parse(readFileSync(authFile, "utf8"))["msmoli-plus"]
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/balance")) return r8json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    if (url.includes("/transactions")) throw new Error("ledger bounce")
    return r8json({ success: true })
  }
  try {
    const r = await plugin.auth.usage(getAuth, null, {})
    assert.ok(r.error, JSON.stringify(r))
    assert.ok(saved.includes(NEW), JSON.stringify(saved))
  } finally {
    globalThis.fetch = orig
    if (prevFile === undefined) delete process.env.MODELSCOPE_AUTH_FILE
    else process.env.MODELSCOPE_AUTH_FILE = prevFile
  }
})

test("a cancelled usage refresh does not keep validating a rotation", async () => {
  const OLD = "ms-" + "r10-cancel-old", NEW = "ms-" + "r10-cancel-new"
  const authFile = nodePath.join(STATE_TMP, "plugin-auth-r10-cancel.json")
  writeFileSync(authFile, JSON.stringify({ "msmoli-plus": { type: "api", key: OLD } }), "utf8")
  const prevFile = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = authFile
  const ctrl = new AbortController()
  let balances = 0
  const plugin = await pluginFactory({ client: { auth: { set: async () => {} } } })
  const getAuth = async () => JSON.parse(readFileSync(authFile, "utf8"))["msmoli-plus"]
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/balance")) {
      balances++
      ctrl.abort()
      return r8json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    }
    if (url.includes("/transactions")) return r8json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    return r8json({ success: true })
  }
  try {
    const r = await plugin.auth.usage(getAuth, null, { signal: ctrl.signal })
    assert.equal(r.signIn, "kept")
    assert.equal(balances, 1, "validation must not fire site requests after the abort")
  } finally {
    globalThis.fetch = orig
    if (prevFile === undefined) delete process.env.MODELSCOPE_AUTH_FILE
    else process.env.MODELSCOPE_AUTH_FILE = prevFile
  }
})

test("the hop budget cannot write back an unconfirmed final rotation", async () => {
  const chain = ["ms-" + "r10-hop-aaaa", "ms-" + "r10-hop-bbbb", "ms-" + "r10-hop-cccc", "ms-" + "r10-hop-dddd", "ms-" + "r10-hop-eeee"]
  let stored = chain[0]
  const plugin = await pluginFactory({ client: { auth: { set: async (a) => { stored = a.key } } } })
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
    if (url.includes("/balance")) {
      const next = chain[chain.indexOf(tok) + 1] || chain.at(-1)
      return r8json({ success: true, data: { available_balance: 1 } }, 200, { "Set-Cookie": `m_session_id=${next}; Path=/` })
    }
    if (url.includes("/transactions")) return r8json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    return r8json({ success: true })
  }
  try {
    await plugin.auth.usage(async () => ({ type: "api", key: stored }))
    assert.equal(stored, chain[0], "a value no site ever confirmed must not be saved")
  } finally { globalThis.fetch = orig }
})

test("checkin and action answer the contract when the hop cap is hit", async () => {
  const plugin = await pluginFactory({})
  let n = 0
  const getAuth = async () => ({ type: "api", key: `ms-r10-hopcap-${++n}` })
  const c = await plugin.auth.checkin(getAuth)
  assert.equal(c.outcome, "failed")
  assert.ok(typeof c.message === "string" && c.message.length > 0)
  const a = await plugin.auth.action(getAuth, null, { id: "checkin" })
  assert.match(a.message, /连续轮换/, "the hop cap must name its own failure, not just any text")
})

test("an explicit csrf deletion clears the jar; a live empty cookie is kept", () => {
  const jar = R10.cookieJarFrom("ms-" + "r10-csrf-token")
  jar.set({ getSetCookie: () => ["csrf_token=C1; Path=/"] }, { ok: true })
  assert.equal(jar.csrf(), "C1")
  jar.set({ getSetCookie: () => ["csrf_token=; Max-Age=0"] }, { ok: true })
  assert.equal(jar.csrf(), "", "a cleared csrf must not keep sending a dead token")
  assert.equal(R10.parseSetCookie("source=; Max-Age=60").deleted, false)
})

test("settled account locks are dropped instead of accumulating", async () => {
  const key = "r10-lock-cleanup"
  await R10.withAccountLock(key, async () => 1)
  await sleep(5)
  assert.ok(!globalThis.__msmoliAccountLocks.has(key), "the settled tail must be removed")
})

test("a rotation with no new likes still migrates the starred history", async () => {
  R10.resetCatalogCache()
  const OLD = "ms-" + "r10-mig-old", NEW = "ms-" + "r10-mig-new"
  R10.markStarred(OLD, ["Qwen/History-One"])
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.endsWith("/users/login/info")) return r8json({ success: true }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 0, today_used: 10, amount: 2 }] })
    return r8json({ success: true, data: {} })
  }
  try {
    const r = await R10.runTasks(SITE, R10.cookieJarFrom(OLD), { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 5 : null) } } }, globalThis.fetch)
    assert.equal(r.rotated, NEW)
    assert.ok(R10.readStarred(NEW).has("Qwen/History-One"), "history must follow a rotation even with zero new likes")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("an exhausted target pool with quota left does not claim the quota is used up", async () => {
  R10.resetCatalogCache()
  const TOK = "ms-" + "r10-pool-token"
  R10.markStarred(TOK, ["Qwen/Already-Starred"])
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 5, today_used: 0, amount: 2 }] })
    return r8json({ success: true, data: {} })
  }
  try {
    const opts = { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 3 : k === "like_models" ? "Qwen/Already-Starred" : null) } } }
    const r = await R10.runTasks(SITE, R10.cookieJarFrom(TOK), opts, globalThis.fetch)
    assert.match(r.message, /可用喜欢目标已用完/)
    assert.ok(!/今日喜欢次数已用完/.test(r.message), r.message)
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("a streak of model-level 4xx is not a site outage", async () => {
  R10.resetCatalogCache()
  const orig = globalThis.fetch
  let puts = 0
  globalThis.fetch = async (url) => {
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: 0, amount: 2 }] })
    if (url.includes("/dolphin/models")) return r8json({ Success: true, Data: { Model: { Models: Array.from({ length: 30 }, (_, i) => ({ Path: `o${i}`, Name: `m${i}` })) } } })
    if (url.includes("/stars")) { puts++; return r8json({ Message: "model not found" }, 404) }
    return r8json({ success: true })
  }
  try {
    const r = await R10.runTasks(SITE, R10.cookieJarFrom("ms-" + "r10-4xx-token"), { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 3 : null) } } }, globalThis.fetch)
    assert.ok(!/站点暂时不可用/.test(r.message), r.message)
    assert.match(r.message, /跳过 \d+ 个不可用模型/)
    assert.ok(puts > 3, `the attempt cap, not the outage breaker, bounds this: ${puts}`)
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("balance and ledger figures stay authoritative in every spend shape", () => {
  const day = `${r8day()} 10:00:00`
  const mk = (earned, spent, available) => {
    const records = []
    if (earned) records.push({ id: 1, type: "EARN", total_amount: earned, gmt_created: day })
    if (spent) records.push({ id: 2, type: "SPEND_CONFIRM", total_amount: spent, gmt_created: day })
    return R10.summarize(
      { success: true, data: { available_balance: available } },
      { success: true, data: { records, total: records.length, page_size: 50 } },
      {}, { success: true, data: [] },
    ).windows[0]
  }
  for (const [earned, spent, available] of [[100, 40, 5], [10, 30, 0], [0, 30, 70]]) {
    const w = mk(earned, spent, available)
    assert.equal(w.used, undefined)
    assert.equal(w.amount, undefined)
    assert.equal(w.limit, undefined)
    assert.equal(w.resetsAt, undefined)
    assert.match(w.display, new RegExp(`今日用 ${spent} / 入账 ${earned} · 余额 ${available}`))
  }
})

test("a duplicated like_models entry is only attempted once", async () => {
  R10.resetCatalogCache()
  const orig = globalThis.fetch
  let puts = 0
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 5, today_used: puts, amount: 2 }] })
    if (url.includes("/stars") && init?.method === "PUT") { puts++; return r8json({ Code: 200, Success: true }) }
    return r8json({ success: true, data: {} })
  }
  try {
    const opts = { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 2 : k === "like_models" ? "Qwen/Qwen3.8-27B,Qwen/Qwen3.8-27B" : null) } } }
    await R10.runTasks(SITE, R10.cookieJarFrom("ms-" + "r10-dup-token"), opts, globalThis.fetch)
    assert.equal(puts, 1, "a repeated override id must not spend a second PUT")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("two identical id-less grants on one page are both counted", async () => {
  const row = { type: "EARN", total_amount: 2, gmt_created: `${r8day()} 10:00:00` }
  const first = { response: { ok: true }, body: { success: true, data: { records: [row, { ...row }], total: 2, page_size: 50 } } }
  const walked = await R10.readLedger(SITE, R10.cookieJarFrom(R9_TOKEN), first, async () => { throw new Error("no further pages") })
  assert.equal(walked.body.data.records.length, 2)
  assert.equal(walked.partial, false)
})

test("the starred store prunes old rotation keys and keeps the newest", () => {
  for (let i = 0; i < 40; i++) R10.markStarred(`ms-r10-prune-${String(i).padStart(2, "0")}`, [`Qwen/M${i}`])
  const j = JSON.parse(readFileSync(R10.starredFile(), "utf8"))
  assert.ok(Object.keys(j).length <= 32, `keys must be bounded, got ${Object.keys(j).length}`)
  assert.ok(R10.readStarred("ms-" + "r10-prune-39").has("Qwen/M39"))
})

test("a declared-oversized body is cancelled, not left checked out", async () => {
  let cancelled = false
  const body = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(8)) }, cancel() { cancelled = true } })
  const fetchImpl = async () => new Response(body, { status: 200, headers: { "content-length": "1048576" } })
  await assert.rejects(() => R10.requestJson(SITE, R10.cookieJarFrom(R9_TOKEN), "/openapi/v1/magicubes/balance", { fetchImpl }), /响应过大/)
  assert.equal(cancelled, true, "the Content-Length precheck must release the body too")
})

test("catalog requests send a bare Origin, not a path", async () => {
  R10.resetCatalogCache()
  let seen = null
  const fetchImpl = async (url, init = {}) => {
    seen = { url, origin: init.headers?.Origin, referer: init.headers?.Referer }
    return r8json({ data: [{ id: "Qwen/Qwen3.5-35B-A3B" }] })
  }
  try {
    await R10.cachedCatalog(fetchImpl)
    assert.equal(seen.origin, "https://api-inference.modelscope.cn")
    assert.ok(seen.url.endsWith("/v1/models"))
  } finally { R10.resetCatalogCache() }
})

test("a padded catalog id is normalized, not rejected as an outage", async () => {
  R10.resetCatalogCache()
  const fetchImpl = async () => r8json({ data: [{ id: "  Qwen/Qwen3.5-35B-A3B  " }] })
  try {
    const cat = await R10.cachedCatalog(fetchImpl)
    assert.ok(cat["Qwen/Qwen3.5-35B-A3B"], "the validity gate must use the same trimmed id catalogFrom accepts")
  } finally { R10.resetCatalogCache() }
})

test("the default model is in the live set the catalog gates on", () => {
  assert.ok(R10.LIVE_MODEL_SET.has(R10.DEFAULT_MODEL))
  assert.ok(R10.LIVE_MODELS.includes(R10.DEFAULT_MODEL))
})

test("the mergeSignals fallback detaches its listeners once the merged abort fires", () => {
  const any = AbortSignal.any
  try {
    AbortSignal.any = undefined
    const a = new AbortController(), b = new AbortController()
    const merged = R10.mergeSignals([a.signal, b.signal])
    assert.ok(merged && !merged.aborted)
    assert.ok(getEventListeners(b.signal, "abort").length > 0, "the fallback must mirror the other source")
    a.abort()
    assert.equal(merged.aborted, true)
    assert.equal(getEventListeners(b.signal, "abort").length, 0, "our listener must not stay on the caller's signal")
  } finally { AbortSignal.any = any }
})

test("a non-streaming Response is rejected before text() buffers it", async () => {
  let textCalls = 0
  let cancels = 0
  const fake = {
    ok: true,
    status: 200,
    headers: { get: () => null, getSetCookie: () => [] },
    body: { cancel: async () => { cancels++ } },
    text: async () => { textCalls++; return "x".repeat(2 * 1024 * 1024) },
  }
  await assert.rejects(
    () => R10.requestJson(SITE, R10.cookieJarFrom(R9_TOKEN), "/openapi/v1/magicubes/balance", { fetchImpl: async () => fake }),
    /不支持的响应流/,
  )
  assert.equal(textCalls, 0)
  assert.equal(cancels, 1)
})

test("the loader strips a stale Content-Length/Encoding from merged headers", async () => {
  const plugin = await pluginFactory({})
  const loader = await plugin.auth.loader(async () => ({ type: "api", key: "ms-" + "r11-header-token" }))
  const seen = []
  const orig = globalThis.fetch
  globalThis.fetch = async (_url, init = {}) => {
    seen.push(new Headers(init.headers))
    return r8json({ choices: [] })
  }
  try {
    await loader.fetch(`${API_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-length": "999999", "content-encoding": "gzip", "x-keep": "yes" },
      body: "{}",
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].get("content-length"), null)
    assert.equal(seen[0].get("content-encoding"), null)
    assert.equal(seen[0].get("x-keep"), "yes")
  } finally { globalThis.fetch = orig }
})

test("spent-token evidence accepts refusals and rejects outages", async () => {
  const A = "ms-" + "r11-evidence-a", B = "ms-" + "r11-evidence-b"
  const tok = (init) => /m_session_id=([^;]+)/.exec(String(init?.headers?.Cookie || ""))?.[1] || ""
  const refusal = async (url, init = {}) => tok(init) === A ? r8json({ Code: "10010101003" }, 401) : r8json({ success: true })
  assert.equal(await R10.confirmSpentToken(A, B, refusal), true)
  let phase = 0
  const flaky = async (url, init = {}) => {
    if (phase++ === 0) throw new Error("network down")
    return r8json({ success: true })
  }
  assert.equal(await R10.confirmSpentToken(A, B, flaky), false)
})

test("the card action honours the host abort instead of liking in the background", async () => {
  R10.resetCatalogCache()
  const authFile = nodePath.join(STATE_TMP, "plugin-auth-r10-action.json")
  writeFileSync(authFile, JSON.stringify({ "msmoli-plus": { type: "api", key: "ms-" + "r10-action-token" } }), "utf8")
  const prevFile = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = authFile
  const orig = globalThis.fetch
  let puts = 0
  let logins = 0
  let total = 0
  globalThis.fetch = async (url, init = {}) => {
    total++
    if (url.endsWith("/login/info")) logins++
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: 0, amount: 2 }] })
    if (url.includes("/stars") && init?.method === "PUT") { puts++; return r8json({ Code: 200, Success: true }) }
    if (url.includes("/dolphin/models")) return r8json({ Success: true, Data: { Model: { Models: [{ Path: "o", Name: "Qwen/Qwen3.8-27B" }] } } })
    return r8json({ success: true, data: {} })
  }
  try {
    const plugin = await pluginFactory({ magpie: { option: (_p, k) => (k === "auto_likes" ? 3 : k === "like_models" ? "Qwen/Qwen3.8-27B" : null) } })
    const ctrl = new AbortController()
    ctrl.abort()
    await plugin.auth.action(async () => ({ type: "api", key: "ms-" + "r10-action-token" }), null, { id: "checkin", signal: ctrl.signal })
    assert.equal(puts, 0, "a dismissed card must not keep starring models")
    // Counting only PUTs hid the real leak: login/info is a WRITE that records
    // the daily grant, and it used to fire before the first abort check.
    assert.equal(logins, 0, "a dismissed card must not spend the daily login grant")
    assert.equal(total, 0, "an already-cancelled call must not touch the wire at all")
    await plugin.auth.action(async () => ({ type: "api", key: "ms-" + "r10-action-token" }), null, { id: "checkin" })
    assert.ok(puts > 0, "without an abort the action still does its work")
  } finally {
    globalThis.fetch = orig
    R10.resetCatalogCache()
    if (prevFile === undefined) delete process.env.MODELSCOPE_AUTH_FILE
    else process.env.MODELSCOPE_AUTH_FILE = prevFile
  }
})

test("a broken credential store is a failed checkin, not an ineligible account", async () => {
  const plugin = await pluginFactory({})
  const r = await plugin.auth.checkin(async () => { throw new Error("auth store unreadable") })
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /auth store unreadable/)
})

test("the task page describes what the plugin actually does and survives null storage", () => {
  const html = readFileSync(nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "tasks.html"), "utf8")
  assert.ok(!/不会替你点赞/.test(html), "the notice must not deny the auto-like feature the plugin ships")
  assert.match(html, /内置默认/)
  assert.match(html, /面板/)
  assert.ok(!/auto_likes/.test(html), "the page must not advertise an option the plugin no longer declares")
  assert.match(html, /typeof parsed==='object'/, "a stored null/array must not crash the page")
})

test("spent-token evidence is never asserted from missing or identical tokens", async () => {
  const A = "ms-" + "r11-guard-a"
  let calls = 0
  const fetchImpl = async () => { calls++; return json({ success: true }) }
  assert.equal(await R10.confirmSpentToken("", A, fetchImpl), false)
  assert.equal(await R10.confirmSpentToken(A, "", fetchImpl), false)
  assert.equal(await R10.confirmSpentToken(A, A, fetchImpl), false)
  assert.equal(calls, 0, "no probe is sent when there is nothing to prove")
  const ctrl = new AbortController()
  ctrl.abort()
  assert.equal(await R10.confirmSpentToken(A, "ms-" + "r11-guard-b", fetchImpl, ctrl.signal), false)
  assert.equal(calls, 0, "an already-cancelled call must not probe the site")
})
// ── Round 12 regressions: cross-site rotation retention, absent-credential signIn ──
test("a rotation seen on an earlier site survives a later site's clean read", async () => {
  const OLD = "ms-" + "r12-cross-old", NEW = "ms-" + "r12-cross-new"
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    const cn = url.includes("model\u0073cope.cn")
    if (url.includes("/balance")) {
      // The issuing site hands out a new session, then its ledger step fails.
      if (cn) return r8json({ success: true, data: { available_balance: 100 } }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
      return r8json({ success: true, data: { available_balance: 100 } })
    }
    if (url.includes("/transactions")) {
      if (cn) throw new Error("ledger bounce")
      return r8json({ success: true, data: { records: [], total: 0, page_size: 50 } })
    }
    return r8json({ success: true })
  }
  try {
    const data = await __test.readSiteData(OLD)
    assert.equal(data.rotated, NEW, "the earlier site's rotation must not be dropped by a later clean site")
  } finally { globalThis.fetch = orig }
})

test("an absent credential is not reported as an expired account", async () => {
  const plugin = await pluginFactory({})
  const u = await plugin.auth.usage(async () => null)
  assert.ok(u.error, "the card still explains that a token is needed")
  // magpie #6078 is a one-way ratchet: a transient empty read must not latch
  // a healthy account into "signed out".
  assert.equal(u.signIn, "kept")
})

test("write requests carry the decoded X-CSRF-TOKEN; reads do not", async () => {
  R10.resetCatalogCache()
  const seen = []
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url, method: init.method || "GET", csrf: init.headers?.["X-CSRF-TOKEN"] })
    if (url.endsWith("/login/info")) return r8json({ success: true }, 200, { "Set-Cookie": "csrf_token=a%2Fb; Path=/" })
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 1, today_used: 0, amount: 2 }] })
    if (url.includes("/stars")) return r8json({ Code: 200, Success: true })
    return r8json({ success: true, data: {} })
  }
  try {
    await R10.runTasks(SITE, R10.cookieJarFrom("ms-" + "r12-csrf-token"),
      { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 1 : k === "like_models" ? "Qwen/Qwen3.8-27B" : null) } } }, globalThis.fetch)
    const put = seen.find((c) => c.method === "PUT")
    assert.ok(put, "a star PUT must have been issued")
    assert.equal(put.csrf, "a/b", "the write must carry the URL-decoded csrf token")
    assert.ok(seen.filter((c) => c.method === "GET").every((c) => c.csrf === undefined), "reads must not carry a csrf header")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("a 200 failed rules envelope WITH array data is still not a baseline", async () => {
  R10.resetCatalogCache()
  const stale = [{ rule_key: "daily_active", today_used: 1, today_remain: 0, today_earned_amount: 250, amount: 200 }]
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => url.includes("/earn/rules")
    ? r8json({ success: false, code: "risk_control", data: stale })
    : r8json({ success: true })
  try {
    const r = await R10.runTasks(SITE, R10.cookieJarFrom("ms-" + "r12-rules-envelope"), { input: { magpie: { option: () => 0 } } }, globalThis.fetch)
    assert.ok(!/到账 250/.test(r.message), r.message)
    assert.match(r.message, /官网发放记录/, "a failed envelope must report an unknown grant, not a settled one")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("the like pool pages under the wire cap instead of falling back to the chat set", async () => {
  R10.resetCatalogCache()
  const orig = globalThis.fetch
  const sizes = []
  // Live measurement: one dolphin row is ~8.6 KB of JSON, so a 100-row page is
  // ~840 KiB and the 256 KiB wire cap rejects it.
  const row = (i) => ({ Path: `org${i}`, Name: `model${i}`, Description: "x".repeat(8500) })
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes("/dolphin/models")) {
      const req = JSON.parse(init.body)
      sizes.push(req.PageSize)
      return r8json({ Success: true, Data: { Model: { Models: Array.from({ length: req.PageSize }, (_, k) => row((req.PageNumber - 1) * req.PageSize + k)) } } })
    }
    if (url.endsWith("/models")) return r8json({ data: Array.from({ length: 42 }, (_, i) => ({ id: `chat${i}/m${i}` })) })
    return r8json({ success: true })
  }
  try {
    const ids = await R10.likePoolIds(globalThis.fetch)
    assert.ok(sizes.length > 0, "the full catalog must actually be paged")
    assert.ok(sizes.every((n) => n * 8600 < 256 * 1024), `page size ${sizes[0]} must fit the wire cap`)
    assert.ok(ids.length > 42, `pool ${ids.length} must exceed the 42-id inference fallback`)
    assert.ok(ids.some((m) => m.startsWith("org")), "the pool must carry dolphin ids, not chat ids")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("a mid-flight host abort cancels the wire and is not reported as claimed", async () => {
  R10.resetCatalogCache()
  const orig = globalThis.fetch
  const ctrl = new AbortController()
  let puts = 0
  let abortedOnWire = false
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: 0, amount: 2 }] })
    if (url.includes("/stars") && init.method === "PUT") {
      puts++
      // Attach the wire listener first, then cancel: aborting before the
      // listener exists would never fire it.
      setTimeout(() => ctrl.abort(), 10)
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 4000)
        init.signal?.addEventListener("abort", () => { abortedOnWire = true; clearTimeout(t); reject(new DOMException("aborted", "AbortError")) }, { once: true })
      })
    }
    return r8json({ success: true })
  }
  try {
    const r = await R10.runTasks(SITE, R10.cookieJarFrom("ms-" + "r12-midabort"),
      { input: { magpie: { option: (_p, k) => (k === "auto_likes" ? 5 : k === "like_models" ? "Qwen/Qwen3.8-27B" : null) } }, signal: ctrl.signal }, globalThis.fetch)
    assert.equal(abortedOnWire, true, "the host signal must reach the in-flight request")
    assert.equal(puts, 1, "no further PUT may be fired after the abort")
    assert.equal(r.outcome, "failed", "a cancelled run must not claim the day's reward")
    assert.match(r.message, /取消/)
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("action-path rotation is written back under the ambient transport", async () => {
  const OLD = "ms-" + "r12-cross-old", NEW = "ms-" + "r12-cross-new"
  const authFile = nodePath.join(STATE_TMP, "plugin-auth-r12-cross.json")
  writeFileSync(authFile, JSON.stringify({ "msmoli-plus": { type: "api", key: OLD } }), "utf8")
  const prevFile = process.env.MODELSCOPE_AUTH_FILE
  process.env.MODELSCOPE_AUTH_FILE = authFile
  const saved = []
  const orig = globalThis.fetch
  const getAuth = async () => JSON.parse(readFileSync(authFile, "utf8"))["msmoli-plus"]
  const run = async (oldWorks) => {
    saved.length = 0
    writeFileSync(authFile, JSON.stringify({ "msmoli-plus": { type: "api", key: OLD } }), "utf8")
    const plugin = await pluginFactory({ client: { auth: { set: async (a) => saved.push(a.key) } }, magpie: { option: () => 0 } })
    globalThis.fetch = async (url, init = {}) => {
      const tok = (/m_session_id=([^;]+)/.exec(String(init.headers?.Cookie || "")) || [])[1] || ""
      if (url.endsWith("/login/info")) return r8json({ success: true }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
      if (url.includes("/balance")) {
        if (!oldWorks && tok === OLD) return r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
        return r8json({ success: true, data: { available_balance: 1 } })
      }
      return r8json({ success: true, data: [] })
    }
    await plugin.auth.action(getAuth, null, { id: "checkin" })
    return [...saved]
  }
  try {
    // The card/action path uses the ambient fetch, which is deliberately exempt
    // from the cross-account probe (a rewriting proxy answers both tokens alike);
    // the rotation evidence from a signed-in response is kept either way.
    assert.deepEqual(await run(true), [NEW], "ambient transport keeps the signed-in rotation")
    assert.deepEqual(await run(false), [NEW], "a definitively spent old token lets the rotation through")
  } finally {
    globalThis.fetch = orig
    if (prevFile === undefined) delete process.env.MODELSCOPE_AUTH_FILE
    else process.env.MODELSCOPE_AUTH_FILE = prevFile
  }
})

test("cookie deletion and model-id encoding are pinned at the unit level", () => {
  // A bare empty value with no attributes is still a deletion.
  assert.equal(R10.parseSetCookie("csrf_token=").deleted, true)
  // The encoder itself must transform, even though validModelId's whitelist
  // means the integration path can never feed it a character that changes.
  assert.notEqual(R10.modelPath("org/a b"), "org/a b")
  assert.equal(R10.validModelId("org/a b"), false)
})

test("a legal empty body is read as empty, not refused as an unsupported stream", async () => {
  for (const status of [200, 204, 304]) {
    const fetchImpl = async () => new Response(null, { status })
    const r = await R10.requestJson(SITE, R10.cookieJarFrom(R9_TOKEN), "/openapi/v1/magicubes/balance", { fetchImpl })
    assert.deepEqual(r.body, {}, `status ${status} with no payload must parse as an empty envelope`)
    assert.equal(r.response.status, status)
  }
  // A non-WHATWG stub (no body at all) is still refused: it cannot honour the cap.
  await assert.rejects(
    () => R10.requestJson(SITE, R10.cookieJarFrom(R9_TOKEN), "/openapi/v1/magicubes/balance", { fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers() }) }),
    /不支持的响应流/,
  )
})

test("the like pool is dropped after every finished task run", async () => {
  R10.resetCatalogCache()
  const orig = globalThis.fetch
  let dolphin = 0
  let refuse = false
  globalThis.fetch = async (url) => {
    if (url.includes("/dolphin/models")) {
      dolphin++
      return r8json({ Success: true, Data: { Model: { Models: [{ Path: "o", Name: `m${dolphin}` }] } } })
    }
    if (refuse && url.endsWith("/login/info")) return r8json({ Code: "10010101003", Message: "user not logged in" }, 401)
    if (url.includes("/earn/rules")) return r8json({ success: true, data: [{ rule_key: "interaction_like", today_remain: 0, today_used: 0, amount: 2 }] })
    return r8json({ success: true, data: {} })
  }
  const getAuth = async () => ({ type: "api", key: "ms-" + "r13-pool-token" })
  try {
    const plugin = await pluginFactory({ magpie: { option: () => 0 } })
    await R10.likePoolIds(globalThis.fetch)
    const warm = dolphin
    assert.ok(warm > 0, "the pool must have been read from the live catalog")
    await R10.likePoolIds(globalThis.fetch)
    assert.equal(dolphin, warm, "within one invocation the pool stays cached")

    // A successful run drops it, even with auto_likes=0 (the pool was never used).
    await plugin.auth.checkin(getAuth)
    await R10.likePoolIds(globalThis.fetch)
    assert.ok(dolphin > warm, "a finished task must drop the pool so the next run re-reads the catalog")

    // A failed run drops it too: a stale pool must not survive a failed day.
    const beforeFail = dolphin
    refuse = true
    const r = await plugin.auth.checkin(getAuth)
    assert.equal(r.outcome, "failed")
    refuse = false
    await R10.likePoolIds(globalThis.fetch)
    assert.ok(dolphin > beforeFail, "a failed task must drop the pool as well")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

test("a cancelled task also drops the like pool", async () => {
  R10.resetCatalogCache()
  const orig = globalThis.fetch
  let dolphin = 0
  let logins = 0
  globalThis.fetch = async (url) => {
    if (url.endsWith("/login/info")) logins++
    if (url.includes("/dolphin/models")) { dolphin++; return r8json({ Success: true, Data: { Model: { Models: [{ Path: "o", Name: `c${dolphin}` }] } } }) }
    return r8json({ success: true, data: {} })
  }
  try {
    const plugin = await pluginFactory({ magpie: { option: () => 0 } })
    await R10.likePoolIds(globalThis.fetch)
    const warm = dolphin
    const ctrl = new AbortController(); ctrl.abort()
    // auth.checkin takes no signal; the card action is the real cancel path.
    await plugin.auth.action(async () => ({ type: "api", key: "ms-" + "r13-pool-cancel" }), null, { id: "checkin", signal: ctrl.signal })
    assert.equal(logins, 0, "the run really was cancelled before touching the site")
    await R10.likePoolIds(globalThis.fetch)
    assert.ok(dolphin > warm, "cancellation is a finished run too: the pool must not survive it")
  } finally { globalThis.fetch = orig; R10.resetCatalogCache() }
})

// A single-site account is ALWAYS refused by the foreign site. Only when every
// site refuses the old token is the swap proven; anything inconclusive (5xx,
// risk 403, a business envelope) must leave the guard shut.
test("a foreign site's routine 401 alone never proves the old token was spent", async () => {
  const OLD = "ms-" + "x1-old-alive", NEW = "ms-" + "x1-new-other"
  const CN = "https://model\u0073cope.cn", AI = "https://model\u0073cope.ai"
  const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } })
  const probe = (home) => async (url) =>
    String(url).startsWith(AI) ? j({ Code: "10010101003", Message: "user not logged in" }, 401) : home()
  const answers = {
    "home still authenticates OLD": () => j({ success: true, data: { available_balance: 1 } }),
    "home 5xx backend fault": () => j({ Message: "backend error" }, 500),
    "home 403 risk": () => j({ Message: "csrf token expired" }, 403),
    "home business envelope": () => j({ success: false, Message: "busy" }),
  }
  for (const [label, home] of Object.entries(answers)) {
    assert.equal(await __test.confirmSpentToken(OLD, NEW, probe(home)), false,
      `${label}: the foreign 401 alone is routine, so no swap is proven`)
  }
  // The home site's own refusal plus the foreign one is proof, so the guard
  // keeps its real teeth.
  const dead = () => j({ Code: "10010101003", Message: "user not logged in" }, 401)
  assert.equal(await __test.confirmSpentToken(OLD, NEW, probe(dead)), true, "every site refuses: spent")
  // A site that authenticates OLD disproves the swap even when the other refuses.
  const proof = await __test.requestJson(CN, __test.cookieJarFrom(OLD), "/openapi/v1/magicubes/balance", { fetchImpl: probe(answers["home still authenticates OLD"]), allowSession: false })
  assert.equal(proof.response.status, 200)
})

// tokenOf trims, so `expected` is trimmed while the record may carry padding.
test("a padded stored key still persists a rotation, same as a clean one", async () => {
  const OLD = "ms-" + "x2-original-key", NEW = "ms-" + "x2-rotated-key"
  const j = (b, s = 200, h = {}) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", ...h } })
  const run = async (key) => {
    const saved = []
    const p = await pluginFactory({ client: { auth: { set: async (a) => saved.push(a.key) } }, magpie: { option: () => 0 } })
    const orig = globalThis.fetch
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes("/login/info")) return j({ success: true }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
      if (u.includes("/balance")) return j({ Message: "csrf token expired" }, 403)
      return j({ success: true })
    }
    try {
      const r = await p.auth.checkin(async () => ({ type: "api", key }))
      assert.equal(r.outcome, "claimed")
      return saved
    } finally { globalThis.fetch = orig }
  }
  assert.deepEqual(await run(OLD), [NEW], "clean key persists")
  assert.deepEqual(await run(OLD + "\n"), [NEW], "whitespace is not an account switch")
  // Already holding the rotated credential (padded): nothing to persist, so no
  // redundant write of the same token back over the record.
  assert.deepEqual(await run(NEW + "\n"), [], "a key that already is the candidate is not a rotation")
})

// The issuing site answered 200 with a success envelope, so it accepted the
// session; a missing balance field is a shape surprise, not a refusal. Counting
// it as one discarded a live rotation alongside the foreign site's routine 401.
test("a 200 success envelope without a balance still keeps the rotation", async () => {
  const OLD = "ms-" + "x3-original", NEW = "ms-" + "x3-rotated"
  const CN = "https://model\u0073cope.cn", AI = "https://model\u0073cope.ai"
  const j = (b, s = 200, h = {}) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", ...h } })
  const tokOf = (i) => (/m_session_id=([^;]+)/.exec(String(i?.headers?.Cookie ?? "")) || [])[1] || ""
  const run = async (home) => {
    const saved = []
    const p = await pluginFactory({ client: { auth: { set: async (a) => saved.push(a.key) } }, magpie: { option: () => 0 } })
    const orig = globalThis.fetch
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      if (u.startsWith(AI)) return j({ Code: "10010101003", Message: "user not logged in" }, 401)
      if (u.includes("/login/info")) return j({ success: true }, 200, { "Set-Cookie": `m_session_id=${NEW}; Path=/` })
      if (u.includes("/balance")) return tokOf(init) === NEW ? home() : j({ Code: "10010101003" }, 401)
      return j({ success: true, data: {} })
    }
    try { await p.auth.checkin(async () => ({ type: "api", key: OLD })); return saved } finally { globalThis.fetch = orig }
  }
  assert.deepEqual(await run(() => j({ success: true, data: {} })), [NEW], "200 success without available_balance is not a refusal")
  assert.deepEqual(await run(() => j({ success: false, Message: "busy" })), [NEW], "business noise is not a refusal")
  assert.deepEqual(await run(() => j({ Message: "csrf token expired" }, 403)), [NEW], "risk control is not a refusal")
  assert.deepEqual(await run(() => j({ Message: "boom" }, 500)), [NEW], "5xx is not a refusal")
  for (const [label, answer] of [
    ["201 created", () => j({ success: true }, 201)],
    ["204 no content", () => new Response(null, { status: 204 })],
    ["400 bad request", () => j({ Message: "bad request" }, 400)],
    ["404 not found", () => j({ Message: "not found" }, 404)],
  ]) assert.deepEqual(await run(answer), [NEW], `${label} is not a credential refusal`)
  // A real refusal on the issuing site plus the foreign one is still proof.
  assert.deepEqual(await run(() => j({ Code: "10010101003", Message: "user not logged in" })), [], "auth refusal drops it")
  assert.deepEqual(await run(() => j({ Code: "10010101003" }, 401)), [], "401 drops it")
})

// The picker draws its multiplier badge from `rate`; omitting it draws nothing.
test("every live model declares the vendor's per-call magicube cost as its rate", async () => {
  const { LIVE_MODELS, RATE_MAP, modelEntry } = __test
  // Independent oracle: the vendor's own answers, captured when the map was read.
  // Checking "rate is one of 0.5/1/2" alone would let a wrong-but-plausible tier
  // pass, so every value is compared against the recorded response instead.
  const evidence = JSON.parse(readFileSync(new URL("./fixtures/model-rates.json", import.meta.url), "utf8"))
  const TIER_COST = { light: 0.5, standard: 1, ultra: 2 }
  for (const id of LIVE_MODELS) {
    const seen = evidence.models[id]
    assert.ok(seen, `${id} has no recorded vendor answer; re-measure before declaring a rate`)
    const rate = RATE_MAP[id]
    assert.equal(rate, seen.EstimatedMagicGrainCost, `${id} rate drifted from the vendor's published cost`)
    assert.equal(rate, TIER_COST[seen.CostTier], `${id} rate disagrees with its ${seen.CostTier} tier`)
    const m = modelEntry(id)
    assert.equal(m.rate, rate, `${id} entry must carry the map's rate`)
    assert.equal(m.free, false, `${id} spends magicube, so it is not free`)
  }
  // A map entry the vendor never answered for is an invented price.
  for (const id of Object.keys(RATE_MAP)) {
    assert.ok(evidence.models[id], `${id} is priced in RATE_MAP but absent from the vendor evidence`)
  }
})

test("both catalog positions carry the same rate, and an unmeasured id invents none", async () => {
  const { LIVE_MODELS, RATE_MAP, modelEntry, DEFAULT_MODEL } = __test
  const p = await pluginFactory({})
  const cfg = {}
  await p.config(cfg)
  const staticModels = cfg.provider["msmoli-plus"].models
  const dynamic = await p.provider.models(null, { auth: { type: "api", key: "ms-" + "test-token" } })
  for (const id of LIVE_MODELS) {
    assert.equal(staticModels[id]?.rate, RATE_MAP[id], `static config missing rate for ${id}`)
    assert.equal(dynamic[id]?.rate, RATE_MAP[id], `dynamic catalog missing rate for ${id}`)
  }
  // A fabricated 0 reads as "free" to the host, so an unknown id must stay silent.
  const unknown = modelEntry("someone/NotMeasured-999B")
  assert.ok(!("rate" in unknown), "an unmeasured model must not declare rate")
  assert.ok(!("free" in unknown), "an unmeasured model must not declare free")
  assert.ok(Number.isFinite(dynamic[DEFAULT_MODEL].rate))
})

test("provider.models reports the same rate the picker badge shows", async () => {
  const { RATE_MAP, resetCatalogCache } = __test
  resetCatalogCache()
  const p = await pluginFactory({})
  const cat = await p.provider.models(null, { auth: { type: "api", key: "ms-" + "rate-token" } })
  const models = Object.values(cat)
  assert.ok(models.length > 0)
  for (const m of models) {
    if (!Number.isFinite(RATE_MAP[m.id])) continue
    assert.equal(m.rate, RATE_MAP[m.id], `${m.id} provider rate disagrees with the map`)
  }
})

// A real loopback server, not a fetch stub: both defects lived in undici's own
// error shapes ("fetch failed" / an HTML error page), which a stub cannot produce.
test("site outages and login bounces are named, not disguised as parser faults", async () => {
  const { createServer } = await import("node:http")
  const server = createServer((req, res) => {
    if (req.url === "/r302") { res.writeHead(302, { Location: "https://example.com/login" }); res.end(); return }
    if (req.url === "/r502") { res.writeHead(502, { "Content-Type": "text/html" }); res.end("<html><title>502 Bad Gateway</title>nginx</html>"); return }
    if (req.url === "/r200html") { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html>captcha</html>"); return }
    if (req.url === "/r503json") { res.writeHead(503, { "Content-Type": "application/json" }); res.end('{"success":false,"message":"busy"}'); return }
    res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"success":true,"data":{}}')
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}`
  const call = (p) => R10.requestJson(base, R10.cookieJarFrom(R9_TOKEN), p, {})
  try {
    // 302: undici throws TypeError "fetch failed" with cause "unexpected redirect".
    await assert.rejects(call("/r302"), (e) => {
      assert.match(e.message, /重定向/, `a login bounce must name itself, got: ${e.message}`)
      assert.ok(!/fetch failed/.test(e.message), "the bare transport text must not survive")
      return true
    })
    // 502 + HTML: the status is the diagnosis, not "non-JSON".
    await assert.rejects(call("/r502"), (e) => {
      assert.match(e.message, /502/, `the outage status must be named, got: ${e.message}`)
      assert.ok(!/^ModelScope 返回了非 JSON/.test(e.message), "an outage must not be blamed on the parser")
      return true
    })
    // 200 + HTML really is a payload problem (captcha wall): keep that wording, add the status.
    await assert.rejects(call("/r200html"), /非 JSON 响应（HTTP 200）/)
    // A JSON error envelope still comes back as a response, untouched.
    const r = await call("/r503json")
    assert.equal(r.response.status, 503)
    assert.equal(r.body.success, false)
  } finally { await new Promise((r) => server.close(r)) }
})

test("a host abort keeps its own identity through the redirect rewrite", async () => {
  const ctrl = new AbortController(); ctrl.abort()
  await assert.rejects(
    () => R10.requestJson(SITE, R10.cookieJarFrom(R9_TOKEN), "/openapi/v1/magicubes/balance", { signal: ctrl.signal }),
    (e) => {
      assert.ok(!/重定向/.test(e.message), "an abort must never be relabelled as a redirect")
      assert.ok(e.name === "AbortError" || e.name === "TimeoutError" || /abort/i.test(e.message), `abort identity lost: ${e.name} ${e.message}`)
      return true
    },
  )
})

test("transport failures leave loader.fetch as a Response, never a rejection", async () => {
  const orig = globalThis.fetch
  const loader = await (await pluginFactory({})).auth.loader(async () => ({ type: "api", key: "ms-" + "r12-transport-token" }))
  try {
    globalThis.fetch = async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }
    const r = await loader.fetch("https://api-inference.modelscope.cn/v1/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "x", stream: true }),
    })
    assert.equal(r.status, 502, "a transport rejection must not escape as a promise rejection")
    const body = await r.json()
    assert.equal(body.error.type, "upstream_reset")
  } finally { globalThis.fetch = orig }
})

// The other timedOut branch: headers never arrive, the TTFB timer fires and
// aborts the wire. Both 504 returns used to be untested — a mutation turning
// either status into anything else left the whole suite green.
test("a first-byte timeout answers 504, not a generic upstream reset", async () => {
  const orig = globalThis.fetch
  const loader = await (await pluginFactory({})).auth.loader(async () => ({ type: "api", key: "ms-" + "ttfb-timeout-token" }))
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    // Never settles on its own: only the TTFB abort can end it.
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true })
    })
    const pending = loader.fetch("https://api-inference.modelscope.cn/v1/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "x", stream: true }),
    })
    // Let the nested awaits install the timer before advancing it.
    await new Promise((resolve) => setImmediate(resolve))
    mock.timers.tick(TTFB_MS + 1)
    const r = await pending
    assert.equal(r.status, 504, "a first-byte timeout keeps its own status")
    const body = await r.json()
    assert.match(body.error.message, /首字节超时/)
  } finally { mock.timers.reset(); globalThis.fetch = orig }
})

test("a 200 auth envelope is a refusal in every credential guard", async () => {
  const orig = globalThis.fetch
  const got = { response: { status: 200, ok: true }, body: { success: false, Code: "InvalidAuthentication", Message: "invalid authentication" } }
  assert.equal(unauthorizedOf(got), true)
  globalThis.fetch = async () => r8json({ success: false, Code: "InvalidAuthentication", Message: "invalid authentication" }, 200)
  try {
    await assert.rejects(
      () => T8.readSiteData(R9_TOKEN),
      (e) => { assert.equal(e.signIn, "expired"); return true },
      "the main reader must agree with the two rotation guards",
    )
  } finally { globalThis.fetch = orig }
  // Guard against a fourth copy of the auth-code test drifting away again:
  // the predicate from unauthorizedOf onward must contain no second regex.
  const src = readFileSync(new URL("../index.mjs", import.meta.url), "utf8")
  assert.equal(src.slice(src.indexOf("function unauthorizedOf")).includes("InvalidAuthentication"), false)
})

test("provider.models marks a floor answer as fellBack instead of a complete catalogue", async () => {
  const plugin = await pluginFactory({})
  const orig = globalThis.fetch
  globalThis.fetch = async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }
  try {
    T8.resetCatalogCache()
    const r = await plugin.provider.models()
    assert.equal(r[T8.FELL_BACK], true, "a fallback must never pass as the live catalogue")
    assert.ok(Object.keys(r).length > 0, "the measured floor is still useful, just labelled")
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

// The serializable test only checked types, so a hard-coded false in the model
// output was invisible. Pin the values to their single source of truth.
test("provider.models reports each model's real capability flags", async () => {
  const plugin = await pluginFactory({})
  const orig = globalThis.fetch
  T8.resetCatalogCache()
  try {
    globalThis.fetch = siteMock("caps")
    const cat = await plugin.provider.models()
    const rows = Object.values(cat)
    const byId = new Map(rows.map((m) => [m.id, m]))
    const src = T8.LIVE_MODELS
    let checked = 0
    for (const id of src) {
      const row = byId.get(id)
      if (!row) continue
      const entry = T8.liveFallback()[id]
      assert.equal(!!row.capabilities?.reasoning, !!entry.capabilities?.reasoning, `${id} reasoning`)
      assert.equal(!!row.capabilities?.toolcall, !!entry.capabilities?.toolcall, `${id} toolcall`)
      checked++
    }
    assert.ok(checked > 0, "at least one live model must be comparable")
    // At least one model in the set reasons, or the assertion above is vacuous.
    assert.ok(rows.some((m) => m.capabilities?.reasoning === true), "a reasoning model must report true")
    assert.ok(rows.some((m) => m.capabilities?.reasoning === false), "a non-reasoning model must report false")
  } finally { globalThis.fetch = orig; T8.resetCatalogCache() }
})

test("an idle watchdog survives a reader whose cancel throws synchronously", async () => {
  let cancelCalls = 0
  const hostile = {
    getReader: () => ({
      read: () => new Promise(() => {}),
      cancel: () => { cancelCalls++; throw new Error("already released") },
    }),
  }
  let fired = false
  const watched = idleWatchSSE(hostile, 25, () => { fired = true })
  const reader = watched.getReader()
  const pending = reader.read().catch((e) => e)
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(fired, true)
  assert.equal(cancelCalls, 1)
  const err = await pending
  assert.ok(err instanceof Error, "the watched stream must error after the idle timeout")
})

test("every declared model spells out all five capability booleans", async () => {
  const plugin = await pluginFactory({})
  const config = { provider: {} }
  plugin.config(config)
  const models = Object.values(config.provider[PROVIDER_ID].models)
  assert.ok(models.length > 0)
  for (const m of models) {
    assert.deepEqual(Object.keys(m.capabilities.input).sort(), ["audio", "image", "pdf", "text", "video"])
    assert.deepEqual(Object.keys(m.capabilities.output).sort(), ["audio", "image", "pdf", "text", "video"])
    assert.equal(m.capabilities.input.text, true)
    assert.equal(m.capabilities.output.text, true)
    for (const k of ["image", "audio", "video", "pdf"]) {
      // A model silently claiming an unsupported modality breaks routing.
      assert.equal(m.capabilities.input[k], false, `${m.id}: ${k} input must be explicitly off`)
      assert.equal(m.capabilities.output[k], false, `${m.id}: ${k} output must be explicitly off`)
    }
    for (const k of ["reasoning", "temperature", "toolcall", "attachment"]) {
      assert.equal(typeof m.capabilities[k], "boolean", `${m.id}: ${k} must be an explicit boolean`)
    }
  }
})

test("provider.models results are JSON-serializable", async () => {
  const plugin = await pluginFactory({})
  const orig = globalThis.fetch
  globalThis.fetch = siteMock("catnir")
  try {
    const r = await plugin.provider.models()
    const keys = Object.keys(r)
    assert.ok(keys.length > 0)
    assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(r))).sort(), keys.sort())
  } finally { globalThis.fetch = orig }
})

test("a malformed request header becomes a Response, not a rejected promise", async () => {
  const orig = globalThis.fetch
  let upstream = 0
  const loader = await (await pluginFactory({})).auth.loader(async () => ({ type: "api", key: "ms-" + "r12-header-token" }))
  try {
    globalThis.fetch = async () => { upstream++; return new Response("{}", { status: 200 }) }
    // `new Headers` throws on a control character in a value. That happens
    // BEFORE the transport try, so without its own guard it rejected the hook.
    const r = await loader.fetch("https://api-inference.modelscope.cn/v1/chat/completions", {
      method: "POST", headers: { "x-probe": "bad\nvalue" }, body: "{}",
    })
    assert.equal(r.status, 400)
    assert.equal(upstream, 0, "an unusable request must never reach the upstream")
    const body = await r.json()
    assert.equal(body.error.type, "invalid_request")
  } finally { globalThis.fetch = orig }
})

test("runTasks never states a credited amount the site did not report", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  let rulesCalls = 0
  const { fetchImpl } = fakeSite({
    login: () => json({ success: true }),
    rules: () => {
      rulesCalls++
      // The rule is present but today_earned_amount never is: the site is not
      // reporting a grant, so `today_used × amount` must not be promoted into one.
      return json({ success: true, data: [{ rule_key: "daily_active", today_used: rulesCalls === 1 ? 0 : 1, today_remain: rulesCalls === 1 ? 1 : 0, amount: 200 }] })
    },
    stars: () => json({}),
  })
  const result = await runTasks(SITE, jar, { input: { magpie: { option: () => 0 } } }, fetchImpl)
  assert.ok(!/到账 \d/.test(result.message), `must not state a credited number: ${result.message}`)
  assert.match(result.message, /以官网发放记录为准/)
})

// An empty rules table says nothing about today's grant. Treating "zero rules
// matched" as "today's total is 0" reported the historical grant as this run's
// gain and then explained the zero diff as "此前已到账".
test("runTasks does not claim '此前已到账' when no daily rule was observed", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const { fetchImpl } = fakeSite({
    login: () => json({ success: true }),
    rules: () => json({ success: true, data: [] }),
    stars: () => json({}),
  })
  const result = await runTasks(SITE, jar, { input: { magpie: { option: () => 0 } } }, fetchImpl)
  assert.doesNotMatch(result.message, /此前已到账/)
  assert.doesNotMatch(result.message, /到账 \d/)
  assert.match(result.message, /以官网发放记录为准/)
})

// A duplicate PUT is the site refusing an idempotent no-op. Folding it into
// "成功 N 个" reported targets as rewarded that the site never counted.
test("runTasks reports duplicate targets separately from successes", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  let puts = 0
  const { fetchImpl } = fakeSite({
    login: () => json({ success: true }),
    // Counters unreadable: the local counts are what get reported.
    rules: () => json({ success: false, message: "busy" }),
    stars: () => {
      puts++
      return puts === 1
        ? json({ Code: 10010901002, Message: "重复操作，请稍后重试。", Success: false }, 400)
        : json({ Code: 200, Success: true, Data: { Stars: 1 } })
    },
  })
  const result = await runTasks(SITE, jar, { input: { magpie: { option: (p, k) => (k === "auto_likes" ? 2 : null) } } }, fetchImpl)
  assert.match(result.message, /自动喜欢成功 2 个/)
  assert.match(result.message, /其中 1 个已收藏过/)
  assert.doesNotMatch(result.message, /成功 3 个/)
})

// An upstream error whose `message` is a throwing getter used to make
// safeError itself throw — from inside the catch that was building the
// returned error object, turning "never reject" into a rejection.
test("safeError survives an error object whose message getter throws", () => {
  const evil = {}
  Object.defineProperty(evil, "message", { get() { throw new Error("BOOM") } })
  assert.doesNotThrow(() => safeError(evil))
  assert.equal(typeof safeError(evil), "string")
  assert.equal(safeError(evil, "ms-sometoken123456"), "请求失败")
})

test("a credential store that throws a hostile error is a returned failure, not a rejection", async () => {
  const evil = {}
  Object.defineProperty(evil, "message", { get() { throw new Error("BOOM") } })
  const plugin = await pluginFactory({})
  const badAuth = async () => { throw evil }
  for (const hook of ["usage", "checkin"]) {
    const out = await plugin.auth[hook](badAuth)
    assert.equal(typeof out, "object", `${hook} must return an object`)
    assert.ok(out.error || out.outcome === "failed", `${hook} reports the failure`)
  }
  const action = await plugin.auth.action(badAuth, PROVIDER_ID, { id: "checkin" })
  assert.equal(typeof action.message, "string")
})

// The third argument is the host's card-action context. `= {}` as a default
// only covers undefined; a null used to fail the destructuring and reject.
test("auth.action tolerates a null options argument", async () => {
  const plugin = await pluginFactory({})
  const getAuth = async () => ({ type: "api", key: "ms-" + "abcdefghijklmnop" })
  const out = await plugin.auth.action(getAuth, PROVIDER_ID, null)
  assert.equal(typeof out, "object")
  assert.match(out.message, /未知操作/)
})

// A synchronous hook with no catch above it must not throw on its argument.
test("config tolerates a null argument instead of throwing", async () => {
  const plugin = await pluginFactory({})
  assert.doesNotThrow(() => plugin.config(null))
  const cfg = {}
  plugin.config(cfg)
  assert.ok(cfg.provider[PROVIDER_ID].models)
})

test("hooks tolerate a null options bag instead of throwing", async () => {
  const plugin = await pluginFactory({})
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => json({ success: true, data: { available_balance: "1", records: [] } })
  try {
    const getAuth = async () => ({ type: "api", key: "ms-" + "null-opts-token" })
    // usage/action must not throw a TypeError reading properties off null.
    const u = await plugin.auth.usage(getAuth, null, null)
    assert.equal(typeof u, "object")
    const a = await plugin.auth.action(getAuth, null, null)
    assert.match(a.message, /未知操作/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// dailyKeys holds aliyun_bindlogin as well, so an aggregate "before > 0" can be
// the Aliyun grant while today's login grant never landed. Reading that as
// "此前已到账" hid a missing 200-魔粒 reward AND set outcome "claimed", so the
// host stopped retrying and the reward was lost for the day.
test("runTasks does not credit the login reward from another rule's grant", async () => {
  const jar = cookieJarFrom("ms-" + "test-token")
  const { fetchImpl } = fakeSite({
    login: () => json({ success: true }),
    // Aliyun bind-login already paid today; the daily login grant never did.
    rules: () => json({ success: true, data: [
      { rule_key: "daily_active", daily_cap: 1, today_used: 0, today_remain: 1, today_earned_amount: 0, amount: 200 },
      { rule_key: "aliyun_bindlogin", daily_cap: 1, today_used: 1, today_remain: 0, today_earned_amount: 50, amount: 50 },
    ] }),
    stars: () => json({}),
  })
  const result = await runTasks(SITE, jar, { input: { magpie: { option: () => 0 } } }, fetchImpl)
  assert.doesNotMatch(result.message, /此前已到账/)
  assert.match(result.message, /今日无新增入账/)
})

// AbortSignal.any brand-checks its list, so a signal-shaped value (polyfill,
// host wrapper) used to throw TypeError out of mergeSignals — which sits in
// loader.fetch OUTSIDE the outer try, so it left as a rejected promise.
test("mergeSignals merges signal-shaped values instead of throwing", async () => {
  const shaped = (name) => ({
    aborted: false,
    addEventListener(_ev, fn) { this[`fn_${name}`] = fn },
    removeEventListener() { throw new Error("hostile removal") },
  })
  const a = shaped("a")
  const b = shaped("b")
  let merged
  assert.doesNotThrow(() => { merged = T8.mergeSignals([a, b]) })
  assert.equal(merged.aborted, false)
  a.fn_a()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(merged.aborted, true, "a shaped signal must still drive cancellation")

  // A real native pair must keep merging through AbortSignal.any.
  const c1 = new AbortController()
  const c2 = new AbortController()
  const native = T8.mergeSignals([c1.signal, c2.signal])
  c2.abort()
  assert.equal(native.aborted, true)
  assert.equal(typeof AbortSignal.any, "function", "the native branch must be exercised")
})

// A signal whose addEventListener exists but throws is a "transport failure"
// for this hook: it must still answer with a Response, never reject.
test("a hostile signal method leaves loader.fetch as a Response", async () => {
  const orig = globalThis.fetch
  const loader = await (await pluginFactory({})).auth.loader(async () => ({ type: "api", key: "ms-" + "hostile-signal-token" }))
  globalThis.fetch = async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  try {
    const evil = { aborted: false, addEventListener: () => { throw new Error("BOOM") }, removeEventListener: () => {} }
    const r = await loader.fetch("https://api-inference.modelscope.cn/v1/chat/completions", {
      method: "POST", body: "{}", signal: evil,
    })
    assert.ok(r instanceof Response)
    assert.ok(r.status >= 400 && r.status < 600, `degraded to an error Response, got ${r.status}`)
  } finally { globalThis.fetch = orig }
})

// ── Host cancellation (usage third argument) ──────────────────────────
// The host abandons a quota refresh when its card closes, and passes the
// cancellation as usage's third argument. The hook used to ignore it: the
// read swept BOTH sites, walked every ledger page and fired login/info (the
// request that issues the daily grant) for a caller that was already gone.
const CANCELLED = () => Object.assign(new Error("aborted"), { name: "AbortError" })
const abortCtl = () => {
  const c = new AbortController()
  c.abort()
  return c.signal
}

test("usage answers a cancelled refresh without touching the site", async () => {
  const plugin = await pluginFactory({})
  const calls = []
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => { calls.push(String(url)); return json({ success: true }) }
  try {
    const out = await plugin.auth.usage(async () => ({ type: "api", key: "ms-" + "cancel-before-token" }), undefined, { signal: abortCtl() })
    assert.deepEqual(out, { signIn: "kept" })
    assert.equal(calls.length, 0, "a cancelled refresh must not send a request")
    // A null options bag is still legal (the destructuring used to throw).
    const nulled = await plugin.auth.usage(async () => ({ type: "api", key: "" }), undefined, null)
    assert.equal(nulled.signIn, "kept")
  } finally { globalThis.fetch = orig }
})

test("readSiteData stops at the first site once the caller cancels", async () => {
  const ctrl = new AbortController()
  const calls = []
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    // The balance answer is fine; the cancel lands before the ledger walk.
    if (url.includes("/balance")) { ctrl.abort(); return json({ success: true, data: { available_balance: 10 } }) }
    return json({ success: true, data: { records: [], total: 0, page_size: 50 } })
  }
  try {
    await assert.rejects(() => T6.readSiteData("ms-" + "cancel-midread", fetch, ctrl.signal), (e) => e?.cancelled === true)
    const sites = new Set(calls.map((u) => new URL(u).host))
    assert.equal(sites.size, 1, `the sweep must not walk a second site: ${[...sites].join(",")}`)
    assert.ok(!calls.some((u) => u.includes("/transactions")), "no ledger page after the cancel")
    assert.ok(!calls.some((u) => u.includes("/login/info")), "no login/info write after the cancel")
  } finally { globalThis.fetch = orig }
})

test("a cancelled read is reported as cancellation, not as a site failure", async () => {
  const ctrl = new AbortController()
  const orig = globalThis.fetch
  globalThis.fetch = async () => { ctrl.abort(); throw CANCELLED() }
  try {
    await assert.rejects(() => T6.readSiteData("ms-" + "cancel-refused", fetch, ctrl.signal), (e) => e?.cancelled === true && !e?.signIn)
    // Same for a request that is cancelled before it is even sent.
    const calls = []
    globalThis.fetch = async (url) => { calls.push(url); return json({ success: true }) }
    await assert.rejects(
      () => T6.requestJson(SITE, cookieJarFrom("ms-" + "cancel-preflight"), "/openapi/v1/magicubes/balance", { signal: abortCtl() }),
      (e) => e?.name === "AbortError",
    )
    assert.equal(calls.length, 0, "a pre-aborted read must not reach the wire")
  } finally { globalThis.fetch = orig }
})

// A response's body reader ignores the fetch signal once the headers are in
// hand: the abort has to be observed between chunks, or a cancelled read keeps
// buffering and returns a "successful" answer for a caller that is gone.
test("a body read that is cancelled mid-flight rejects and releases the stream", async () => {
  const ctrl = new AbortController()
  const enc = new TextEncoder()
  let released = false
  let pulls = 0
  const body = new ReadableStream({
    pull(c) {
      pulls++
      // First chunk lands while the caller is still there; the abort arrives
      // with the second one, so only a between-chunks check can observe it.
      if (pulls === 1) { c.enqueue(enc.encode('{"success":true,"data":')); return }
      ctrl.abort()
      c.enqueue(enc.encode('{"available_balance":5}}'))
      c.close()
    },
    cancel() { released = true },
  })
  const fetchImpl = async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } })
  await assert.rejects(
    () => T6.requestJson(SITE, cookieJarFrom("ms-" + "cancel-midbody"), "/openapi/v1/magicubes/balance", { fetchImpl, signal: ctrl.signal }),
    (e) => e?.cancelled === true,
  )
  assert.equal(released, true, "the cancelled body must be released, not left checked out")
  assert.ok(pulls >= 2, "the abort must arrive after a chunk was already read")
})

test("usage does not stamp an error on a refresh the host abandoned", async () => {
  const ctrl = new AbortController()
  const plugin = await pluginFactory({})
  const orig = globalThis.fetch
  globalThis.fetch = async () => { ctrl.abort(); throw CANCELLED() }
  try {
    const out = await plugin.auth.usage(async () => ({ type: "api", key: "ms-" + "cancel-usage" }), undefined, { signal: ctrl.signal })
    assert.equal(out.error, undefined, `a cancelled refresh must not report an upstream error: ${out.error}`)
    assert.equal(out.signIn, "kept")
  } finally { globalThis.fetch = orig }
})

test("cleanup temp state dir", () => {
  rmSync(STATE_TMP, { recursive: true, force: true })
  assert.ok(true)
})







