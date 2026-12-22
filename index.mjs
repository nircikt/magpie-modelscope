// ModelScope Magicube companion for magpie.
// Model calls (official OpenAI-compatible API), usage card, daily sign-in and
// like tasks. All write actions are the account-holder's own: the plugin only
// performs what a logged-in user does on the site (daily login, starring
// models), bounded by the site's own daily caps and rewards reported from the
// site's own counters.

import { homedir } from "node:os"
import { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from "node:fs"
import { createHash } from "node:crypto"
import path from "node:path"
import { startPanelServer, PANEL_PORT, PANEL_SERVICE } from "./src/panel-server.mjs"

const PROVIDER_ID = "msmoli-plus"
// Single source of truth: package.json. UA, /health, the panel footer and the
// follower handshake all read this; scripts/check.mjs asserts they agree.
const VERSION = String(JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version)
const PROVIDER_NAME = "ModelScope 魔粒"
const API_BASE = "https://api-inference.model\u0073cope.cn/v1"
const API_ORIGIN = new URL(API_BASE).origin
const SITES = ["https://model\u0073cope.cn", "https://model\u0073cope.ai"]
const UA = `modelscope/${VERSION} (+https://model\u0073cope.cn)`
const MAX_BODY = 256 * 1024
const REQUEST_TIMEOUT_MS = 10_000
// Test seam: the default stays 10s in production; unit tests may shorten it to
// prove the body-read deadline without sleeping ten seconds.
let requestTimeoutMs = REQUEST_TIMEOUT_MS
// Measured live 2026-12-23 (standard tier, 262144 context). The previous default
// (Qwen3.5-35B-A3B) had been retired upstream and answered 400 for every call.
const DEFAULT_MODEL = "Qwen/Qwen3.8-27B"
const PAGE_SIZE = 50
const MAX_PAGES = 8
const MAX_LIKE_ATTEMPTS = 24
const LIKE_PACING_MS = 1_200
// Test seam for the like pacing delay (default 1.2s between site writes).
let likePacingMs = LIKE_PACING_MS
// One press of the card button sweeps the whole day's like quota (the site caps
// interaction_like at 10/day); the site's own today_remain still bounds it.
const CARD_LIKE_TARGET = 10
const TTFB_MS = 50_000 // < host ctx.abort 55s so the clean 504 fires first
const SSE_IDLE_MS = 45_000
// Non-streaming JSON bodies also get a hard total budget: a byte-drip upstream
// must not hold the single concurrency slot forever just by resetting the idle timer.
const NON_STREAM_TOTAL_MS = 60_000
const AUTH_PATH = "/api/v1/users/login/info"
const BALANCE_PATH = "/openapi/v1/magicubes/balance"
const LEDGER_PATH = "/openapi/v1/magicubes/transactions"
const RULES_PATH = "/openapi/v1/magicubes/earn/rules"
const RATE_PATH = "/api/v1/inference/rate-limit"
const STARS_PATH = "/api/v1/models/{model}/stars"
// Measured 2026-12-06: the site's business code for "not signed in".
const NOT_SIGNED_IN_CODE = "10010101003"
// The upstream also refuses a token inside a 200 envelope with this auth code.
// Defined once and read by unauthorizedOf so every credential guard agrees.
const INVALID_AUTH_CODE = /InvalidAuthentication/i
// Measured 2026-12-11: starring an already-starred model returns this code with
// "重复操作，请稍后重试。" — it is a permanent per-entity dedupe, not a throttle.
const DUPLICATE_CODE = "10010901002"
const FELL_BACK = Symbol.for("magpie.fellBack")

// Models measured usable for this account by `node scripts/measure-models.mjs`
// (last full sweep 2026-12-23, minimal chat call 200 — evidence committed in
// test/fixtures/model-availability.json). The vendor's /v1/models catalog lists
// far more ids than this account can actually reach ("has no provider
// supported", no-permission 401/403, retired ids); the catalog is still fetched
// live and intersected with this set, and this set is the outage fallback.
// Re-run the script when models stop working or new ones appear — do not edit
// this list by hand without a fresh measurement.
const LIVE_MODELS = [
  "deepseek-ai/DeepSeek-V4.1-Flash-1017",
  "MiniMax/MiniMax-M1-80k",
  "mistralai/Mistral-Large-Instruct-2407",
  "opencompass/CompassJudger-1-32B-Instruct",
  "Qwen/Qwen3.8-27B",
  "Qwen/Qwen3.8-Flash-Next",
  "Qwen/Qwen4-35B-A3B",
  "Shanghai_AI_Laboratory/Intern-S2-Preview",
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2412",
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2504",
  "XingChen-AGI/Xing4.0-29B-A4B",
  "XingChen-AGI/Xing4.0-29B-Intent",
  "XingChen-AGI/Xing4.1-Preview",
]
const LIVE_MODEL_SET = new Set(LIVE_MODELS)
if (!LIVE_MODEL_SET.has(DEFAULT_MODEL)) { LIVE_MODELS.push(DEFAULT_MODEL); LIVE_MODEL_SET.add(DEFAULT_MODEL) }

// Models measured emitting reasoning tokens (usage.jsonl, 2026-12-06..11):
// declaring reasoning:false on these hid the thinking capability from the host.
const REASONING_MODELS = new Set([
  "deepseek-ai/DeepSeek-V4.1-Flash-1017",
  "Qwen/Qwen3.8-27B",
  "Qwen/Qwen3.8-Flash-Next",
  "Qwen/Qwen4-35B-A3B",
])

// Context windows measured 2026-12-23 from each model's authoritative config.json
// (modelscope.cn/api/v1/models/<id>/repo?FilePath=config.json → max_position_embeddings,
// or text_config.max_position_embeddings for multimodal). MiniMax-M1-80k is capped to
// the 80k window its served id encodes (config advertises the 10M architectural max).
// Models absent here keep limit.context 0 (unknown) rather than a guessed number.
const CONTEXT_MAP = {
  "deepseek-ai/DeepSeek-V4.1-Flash-1017": 1048576,
  "MiniMax/MiniMax-M1-80k": 80000,
  "mistralai/Mistral-Large-Instruct-2407": 131072,
  "opencompass/CompassJudger-1-32B-Instruct": 32768,
  "Qwen/Qwen3.8-27B": 262144,
  "Qwen/Qwen3.8-Flash-Next": 262144,
  "Qwen/Qwen4-35B-A3B": 1048576,
  "Shanghai_AI_Laboratory/Intern-S2-Preview": 262144,
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2412": 32768,
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2504": 32768,
  "XingChen-AGI/Xing4.0-29B-A4B": 262144,
  "XingChen-AGI/Xing4.0-29B-Intent": 262144,
  "XingChen-AGI/Xing4.1-Preview": 1048576,
}

// Per-call 魔粒 cost, read 2026-12-23 from the vendor's own provider list:
//   GET /api/v1/inference/list_model_providers?ModelId=<id>
//     → Data.Providers[Name=="ModelScope"].{CostTier, EstimatedMagicGrainCost}
// That is the number the model page renders as 「调用消耗 N魔粒/次」. The official
// docs define three tiers (轻量 0.5 / 主流 1 / 旗舰 2 魔粒/次) and this account's
// ledger confirms them: model_tier "standard" 98魔粒/98次 = 1, "ultra" 48/24 = 2.
// Used as `rate`: 1 魔粒 (主流) is the 1× baseline, so the raw cost IS the multiplier.
// Ids absent here keep `rate` undeclared — never 0, which the host reads as free.
const RATE_MAP = {
  "deepseek-ai/DeepSeek-V4.1-Flash-1017": 2, // ultra
  "MiniMax/MiniMax-M1-80k": 1, // standard
  "mistralai/Mistral-Large-Instruct-2407": 1, // standard
  "opencompass/CompassJudger-1-32B-Instruct": 1, // standard
  "Qwen/Qwen3.8-27B": 1, // standard
  "Qwen/Qwen3.8-Flash-Next": 2, // ultra (vendor list 2026-12-23; was standard on 2026-12-12)
  "Qwen/Qwen4-35B-A3B": 1, // standard
  "Shanghai_AI_Laboratory/Intern-S2-Preview": 1, // standard
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2412": 1, // standard
  "XGenerationLab/XiYanSQL-QwenCoder-32B-2504": 1, // standard
  "XingChen-AGI/Xing4.0-29B-A4B": 1, // standard
  "XingChen-AGI/Xing4.0-29B-Intent": 1, // standard
  "XingChen-AGI/Xing4.1-Preview": 1, // standard
}

// Default like targets: models confirmed live on ModelScope API-Inference
// (measured 2026-12-23). Starring accepts any published model, but seeding with
// live ones keeps the defaults useful; unknown or delisted ids are skipped.
const DEFAULT_LIKE_MODELS = [
  "Qwen/Qwen3.8-27B",
  "Qwen/Qwen3.8-Flash-Next",
  "deepseek-ai/DeepSeek-V4.1-Flash-1017",
  "MiniMax/MiniMax-M1-80k",
  "Qwen/Qwen4-35B-A3B",
  "Shanghai_AI_Laboratory/Intern-S2-Preview",
  "XingChen-AGI/Xing4.1-Preview",
  "mistralai/Mistral-Large-Instruct-2407",
]

const isRecord = (x) => x !== null && typeof x === "object" && !Array.isArray(x)
// Only finite numbers and DECIMAL strings. Number("0x10")===16 would let a hex
// balance masquerade as 16 魔粒; restrict the string form to decimal/scientific.
const numeric = (x) => {
  if (typeof x === "number") return Number.isFinite(x)
  if (typeof x !== "string") return false
  const s = x.trim()
  return /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s) && Number.isFinite(Number(s))
}
const money = (x) => Number(Number(x).toFixed(2))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Pacing must be interruptible: a cancelled checkin/action run cannot sit inside the
// per-account lock for another 12s of like pacing.
function sleepUnlessAborted(ms, signal) {
  if (!signal) return sleep(ms)
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

// ── Per-account mutex ────────────────────────────────────────────────────
// usage and checkin both touch the rotating m_session_id; running them at once
// can answer 401 with different session values and look like a refused sign-in.
// Serialize site reads/writes per account (keyed by token hash, not provider id).
const accountLocks = (globalThis.__msmoliAccountLocks ??= new Map())
function withAccountLock(key, fn) {
  const prev = accountLocks.get(key) || Promise.resolve()
  // Call fn with no arguments regardless of whether the previous holder
  // resolved or rejected — a rejection reason must never leak into the next task.
  const run = prev.then(() => fn(), () => fn())
  const tail = run.then(() => {}, () => {})
  accountLocks.set(key, tail)
  // Every rotation mints a new key; drop the entry once it is the settled tail
  // so a long-lived process does not accumulate dead locks.
  tail.then(() => { if (accountLocks.get(key) === tail) accountLocks.delete(key) })
  return run
}

// ── SSE idle watchdog ────────────────────────────────────────────────────
// A stream that stops sending real events must not hold the single concurrency
// slot forever. Reset the idle timer only on chunks carrying a real `data:`
// event; pure keepalive/comment frames do not count as progress.
function idleWatchBody(body, idleMs, onIdle, countsProgress = () => true, totalMs = 0) {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let timer = null
  let totalTimer = null
  let ctrl = null
  let dead = false
  // Carry only the CURRENT incomplete line (text after the last newline), capped
  // to the 5-char "data:" marker prefix. A fixed 8-char tail could slice a leading
  // char off "xdata:" and manufacture a fake line-start marker, or reuse a stale
  // one, keeping a dead stream alive. Carry never holds a complete old line.
  let carry = ""
  const fire = () => {
    if (dead) return
    dead = true
    clearTimeout(timer); clearTimeout(totalTimer)
    try { onIdle() } catch {}
    // This runs from a timer callback, so a synchronous throw here would be an
    // uncaught exception that takes the plugin host down — the same failure
    // class as an escaping transport rejection. Guard both the call and its
    // promise.
    try { reader.cancel(new Error("响应空闲超时"))?.catch?.(() => {}) } catch {}
    try { ctrl?.error(new Error("响应空闲超时")) } catch {}
  }
  const arm = () => { clearTimeout(timer); timer = setTimeout(fire, idleMs) }
  return new ReadableStream({
    start(controller) {
      ctrl = controller
      arm()
      // Optional hard ceiling independent of progress: a byte-drip body keeps
      // resetting the idle timer, so non-streaming JSON needs a total budget.
      if (totalMs > 0) totalTimer = setTimeout(fire, totalMs)
    },
    async pull(controller) {
      if (dead) return
      try {
        const { done, value } = await reader.read()
        if (dead) return
        if (done) { clearTimeout(timer); clearTimeout(totalTimer); controller.close(); return }
        const combined = carry + dec.decode(value, { stream: true })
        const lastNl = Math.max(combined.lastIndexOf("\n"), combined.lastIndexOf("\r"))
        carry = (lastNl >= 0 ? combined.slice(lastNl + 1) : combined).slice(0, 5)
        // A zero-byte chunk is not progress; only real bytes can reset the timer.
        if (value.byteLength && countsProgress(combined)) arm()
        controller.enqueue(value)
      } catch (error) {
        clearTimeout(timer)
        clearTimeout(totalTimer)
        controller.error(error)
      }
    },
    cancel(reason) {
      clearTimeout(timer)
      clearTimeout(totalTimer)
      dead = true
      reader.cancel(reason).catch(() => {})
    },
  })
}

function idleWatchSSE(body, idleMs, onIdle) {
  // Only a line that actually starts with `data:` is a real event. A comment
  // frame (`: ...`) must not keep a dead stream alive — even when its payload
  // happens to contain the text `data:`. idleWatchBody's line-start carry also
  // makes a marker split across two chunks count correctly.
  return idleWatchBody(body, idleMs, onIdle, (text) => /(^|[\r\n])data:/.test(text))
}

// AbortSignal.any only exists on newer runtimes; fall back to a controller that
// mirrors the first abort so a host on node 18 still honours cancellation.
function mergeSignals(signals) {
  const live = signals.filter((s) => s && typeof s.addEventListener === "function")
  if (live.length <= 1) return live[0] ?? null
  // AbortSignal.any brand-checks its argument list (WebIDL), so any value that
  // is merely signal-shaped — a polyfill, a host wrapper, a cross-realm signal —
  // makes it throw TypeError. This call sits in loader.fetch OUTSIDE the outer
  // try, so a throw there leaves as a rejected promise and takes the host down.
  // Fall back to the hand-rolled merge instead: it only needs the three members
  // the filter above already verified.
  if (typeof AbortSignal.any === "function") {
    try { return AbortSignal.any(live) } catch {}
  }
  const ctrl = new AbortController()
  const attached = []
  const onAbort = () => ctrl.abort()
  // Register the cleanup BEFORE the loop: a signal that is already aborted
  // aborts ctrl inside the loop, and the listener must already be in place to
  // detach whatever was attached before it.
  ctrl.signal.addEventListener("abort", () => {
    for (const s of attached) { try { s.removeEventListener("abort", onAbort) } catch {} }
  }, { once: true })
  for (const s of live) {
    if (s.aborted) { ctrl.abort(); break }
    try { s.addEventListener("abort", onAbort, { once: true }); attached.push(s) } catch {}
  }
  return ctrl.signal
}

// Keep cancellation attached until the response body ends, not only until
// headers arrive. Reader cancellation also handles fetch implementations that
// stop observing their AbortSignal after resolving the Response.
function cancellableBody(body, signal, detach) {
  const reader = body.getReader()
  let controller, dead = false
  const cleanup = () => { signal.removeEventListener("abort", abort); detach() }
  const abort = () => {
    if (dead) return
    dead = true
    const error = Object.assign(new Error("请求已取消"), { name: "AbortError" })
    cleanup()
    reader.cancel(error).catch(() => {})
    controller.error(error)
  }
  return new ReadableStream({
    start(c) { controller = c; signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort() },
    async pull(c) {
      if (dead) return
      try {
        const { done, value } = await reader.read()
        if (dead) return
        if (done) { dead = true; cleanup(); c.close() } else c.enqueue(value)
      } catch (error) { if (!dead) { dead = true; cleanup(); c.error(error) } }
    },
    cancel(reason) { dead = true; cleanup(); return reader.cancel(reason) },
  })
}

// One validity shape for every entry point (chat loader, stored-auth reader,
// rotation writeback): a key chat accepts must not make the tools say "未登录".
const TOKEN_SHAPE = /^ms-[\x21-\x7e]{8,}$/
function tokenOf(auth) {
  if (auth?.type !== "api" || typeof auth.key !== "string") return ""
  const key = auth.key.trim()
  return TOKEN_SHAPE.test(key) ? key : ""
}

function okEnvelope(body) {
  if (!isRecord(body)) return false
  if (typeof body.success === "boolean") return body.success
  if (typeof body.Success === "boolean") return body.Success
  const code = body.Code ?? body.code
  return code !== undefined && String(code) === "200"
}

function duplicateOf(body) {
  if (!isRecord(body)) return false
  if (String(body.Code ?? body.code ?? "") === DUPLICATE_CODE) return true
  return /重复操作/.test(String(body.Message ?? body.message ?? ""))
}

// No stable identity field is available on login/info, so the safe rule is:
// write back only when the candidate is confirmed live AND one site has
// definitively refused the token the host still holds. A site that answers
// both tokens identically is unknown, not proof of an account swap.
async function confirmSpentToken(expected, candidate, fetchImpl, signal = null) {
  if (!expected || !candidate || expected === candidate) return false
  // One routine 401 from the foreign site is not evidence: for a single-site
  // account that site refuses every token as a matter of course (see
  // readSiteData). Only when EVERY site definitively refuses the token the host
  // still holds is the swap proven — the same standard rejectedAll applies
  // before calling a token dead. An inconclusive answer (5xx, risk 403, a
  // business envelope, a transport blip) is not a refusal and never counts,
  // and a site that authenticates the token disproves the swap outright.
  let refusals = 0
  for (const site of SITES) {
    if (signal?.aborted) return false
    const jar = cookieJarFrom(expected)
    try {
      const current = await requestJson(site, jar, BALANCE_PATH, { fetchImpl, allowSession: false, signal })
      if (signal?.aborted) return false
      const body = current.body
      const refusal = unauthorizedOf(current)
      if (refusal) { refusals++; continue }
      if (current.response.ok && okEnvelope(body)) {
        // A fetch stub that answers every token identically (or a proxy that
        // silently rewrites the session) cannot prove the candidate belongs to
        // another account: one live site is enough to keep the guard shut.
        return false
      }
    } catch (error) {
      if (signal?.aborted || isAbort(error)) return false
      continue
    }
  }
  return refusals === SITES.length
}

// ── Persisted starred set ────────────────────────────────────────────────
// The site dedupes stars per entity forever (400 DUPLICATE_CODE on re-star), so
// a static target list exhausts after a day or two and every later run gains
// nothing. Remember which models this account already starred and draw fresh
// targets from the live catalog instead. Keyed by a token hash — never the token.
const stateDir = () => String(process.env.MODELSCOPE_STATE_DIR ?? "").trim() || path.join(homedir(), ".config", "magpie")
const starredFile = () => path.join(stateDir(), "modelscope-starred.json")
const stateKey = (token) => createHash("sha256").update(String(token)).digest("hex").slice(0, 16)

function readStarred(token) {
  try {
    const j = JSON.parse(readFileSync(starredFile(), "utf8"))
    const arr = j?.[stateKey(token)]
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [])
  } catch {
    return new Set()
  }
}

// Rotations mint a new key every time; without pruning the file grows without
// bound (the per-key cap only bounds one account's list). Keep the most recent
// keys — insertion order is recency order because each write re-appends its key.
const STARRED_MAX_KEYS = 32
function markStarred(token, ids) {
  if (!ids?.length) return
  const key = stateKey(token)
  let j = {}
  try { j = JSON.parse(readFileSync(starredFile(), "utf8")) } catch { j = {} }
  if (!isRecord(j)) j = {}
  const prev = Array.isArray(j[key]) ? j[key] : []
  delete j[key]
  j[key] = [...new Set([...prev, ...ids])].slice(-2000)
  const keys = Object.keys(j)
  if (keys.length > STARRED_MAX_KEYS) for (const old of keys.slice(0, keys.length - STARRED_MAX_KEYS)) delete j[old]
  const file = starredFile()
  const tmp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(stateDir(), { recursive: true })
    writeFileSync(tmp, JSON.stringify(j), "utf8")
    renameSync(tmp, file)
  } catch {
    // best effort: a failed write only means some targets are retried next run
    try { unlinkSync(tmp) } catch {}
  }
}

// Read this plugin's own stored auth record (used by readStoredToken).
// Prefers the msmoli-plus account entry; falls back to any ms- key in the file.
// Returning the whole record (not just the key) lets a rotated token be merged
// back without dropping the other fields the host stored on the account.
function readStoredAuth() {
  try {
    const file = String(process.env.MODELSCOPE_AUTH_FILE ?? "").trim() || path.join(homedir(), ".config", "magpie", "plugin-auth.json")
    const raw = JSON.parse(readFileSync(file, "utf8"))
    // Same normalization as tokenOf: a pasted key with a trailing newline must
    // not make the readers report "未登录" while chat and usage work.
    // Same shape gate as tokenOf/persistRotation: a record without type "api"
    // must not be usable, or the panel could sign in with it yet never follow
    // or write back a rotation (both of those paths require type === "api").
    const valid = (rec) => isRecord(rec) && rec.type === "api" && typeof rec.key === "string" && TOKEN_SHAPE.test(rec.key.trim())
    const normalized = (rec) => ({ ...rec, key: rec.key.trim() })
    if (!isRecord(raw)) return null
    // Only this provider's own entries: the primary account first, then any
    // additional accounts (id#xxxxxx). No whole-file walk for "any ms- key" —
    // that could pick up an unrelated provider's record that happens to share
    // the prefix. Deeply nested junk elsewhere in the file is simply ignored.
    if (valid(raw[PROVIDER_ID])) return normalized(raw[PROVIDER_ID])
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith(`${PROVIDER_ID}#`) && valid(v)) return normalized(v)
    }
    return null
  } catch {
    return null
  }
}
function readStoredToken() {
  return readStoredAuth()?.key ?? ""
}

// ── Set-Cookie ─────────────────────────────────────────────────────────
function parseSetCookie(header) {
  if (typeof header !== "string") return null
  const parts = header.split(";")
  const eq = (parts[0] ?? "").indexOf("=")
  if (eq <= 0) return null
  const name = parts[0].slice(0, eq).trim()
  const value = parts[0].slice(eq + 1).trim()
  if (!name) return null
  let maxAge = null
  let expired = false
  for (const part of parts.slice(1)) {
    const [rawKey, ...rest] = part.split("=")
    const key = rawKey.trim().toLowerCase()
    const val = rest.join("=").trim()
    if (key === "max-age" && val !== "" && Number.isFinite(Number(val))) maxAge = Number(val) > 0
    if (key === "expires") {
      const at = Date.parse(val)
      if (Number.isFinite(at) && at <= Date.now()) expired = true
    }
  }
  // RFC 6265 §5.2.2: Max-Age takes precedence; a stale Expires must not
  // invalidate a cookie that explicitly says it is still alive.
  let deleted = maxAge === null ? expired : !maxAge
  // RFC 6265 allows an empty cookie value; only a non-positive lifetime (or no
  // Max-Age at all) makes an empty value a deletion.
  if (value === "" && maxAge !== true) deleted = true
  return { name, value, deleted }
}

function cookieJarFrom(token) {
  const jar = new Map()
  jar.set("m_session_id", token)
  const setCookieNames = new Set(["csrf_token", "csrf_session", "source"])
  const set = (headers, { allowSession = false, ok = true } = {}) => {
    let rotated = false
    const values = typeof headers?.getSetCookie === "function" ? headers.getSetCookie()
      : typeof headers?.get === "function" && headers.get("set-cookie") ? [headers.get("set-cookie")]
        : []
    for (const raw of values) {
      const parsed = parseSetCookie(raw)
      if (!parsed || parsed.deleted) continue
      if (parsed.name === "m_session_id") {
        if (!allowSession) continue
        // Defense in depth: the run gate is the SAME shape the writeback gate
        // accepts, so a malformed value can neither poison this run's requests
        // nor survive as a "rotation" the writeback would then refuse.
        if (!/^ms-[\x21-\x7e]{8,}$/.test(parsed.value)) continue
        if (jar.get("m_session_id") !== parsed.value) rotated = true
        jar.set("m_session_id", parsed.value)
      } else if (setCookieNames.has(parsed.name) && ok) {
        jar.set(parsed.name, parsed.value)
      }
    }
    // An explicit deletion of a non-session cookie must clear it: keeping a
    // stale csrf_token sends a dead X-CSRF-TOKEN on every later write.
    for (const raw of values) {
      const parsed = parseSetCookie(raw)
      if (parsed?.deleted && parsed.name !== "m_session_id" && setCookieNames.has(parsed.name)) jar.delete(parsed.name)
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

// A cancelled read must stop the call, not start it. The merged signal below
// covers the fetch itself, but the body loop and the parse after it run with no
// signal at all — and this reader is called in sequence (balance → login/info →
// ledger pages → rules), so a dead caller signal used to pay for every one of
// those requests before the first abort could be observed.
function cancelledError() {
  return Object.assign(new Error("请求已取消"), { name: "AbortError", cancelled: true })
}
// Callers that sweep several sites (readSiteData) answer from whichever site
// worked, so a cancelled one must not be retried as if it were an outage.
const isCancelled = (error) => error?.cancelled === true || isAbort(error)

async function requestJson(site, jar, path, { method = "GET", body, fetchImpl = fetch, allowSession = false, signal = null } = {}) {
  if (signal?.aborted) throw cancelledError()
  const url = `${site}${path}`
  const headers = {
    Accept: "application/json",
    "User-Agent": UA,
    Referer: `${site}/`,
    // RFC 6454: an origin is scheme://host[:port] — never a path. `site` is
    // API_BASE (…/v1) for catalog reads, which would emit an invalid Origin.
    Origin: new URL(site).origin,
  }
  const cookie = jar.header()
  if (cookie) headers.Cookie = cookie
  if (body !== undefined) headers["Content-Type"] = "application/json"
  const write = method === "POST" || method === "PUT" || method === "DELETE"
  if (write && jar.csrf()) headers["X-CSRF-TOKEN"] = jar.csrf()
  let response
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: mergeSignals([signal, AbortSignal.timeout(requestTimeoutMs)]) ?? AbortSignal.timeout(requestTimeoutMs),
    })
  } catch (error) {
    // undici surfaces a refused redirect as `TypeError: fetch failed` with
    // cause "unexpected redirect". The bare text sent the reader hunting a
    // network fault when the site actually bounced us to a login page.
    // Only this one shape is rewritten — aborts and real network faults keep
    // their original identity so cancellation logic upstream still recognises them.
    if (/unexpected redirect/i.test(String(error?.cause?.message || ""))) {
      throw new Error("站点重定向到别处（通常是登录跳转），已拒绝跟随")
    }
    // Name the cancellation. An abort reaches the caller as whatever the fetch
    // implementation produced (DOMException, a bare Error, a wrapper), and a
    // sweeper that only recognises the DOM name would keep walking sites.
    if (signal?.aborted) throw cancelledError()
    throw error
  }
  if (signal?.aborted) {
    // The headers may already be in hand: release the socket instead of holding
    // a checked-out connection for a caller that is gone.
    await response.body?.cancel?.().catch(() => {})
    throw cancelledError()
  }
  const length = Number(response.headers?.get?.("content-length") ?? NaN)
  // Same wire discipline as the chunked path: a declared-oversized body must be
  // cancelled, not left checked out until GC.
  if (Number.isFinite(length) && length > MAX_BODY) {
    await response.body?.cancel?.().catch(() => {})
    throw new Error("响应过大")
  }
  // Cap on the WIRE, not after buffering: a chunked body with no Content-Length
  // must be cancelled the moment it exceeds MAX_BODY, not fully read into heap.
  let text
  if (response.body === null) {
    // A legal WHATWG Response with no payload (204/304/HEAD, or an explicit
    // `new Response(null)`). Null is the spec's "no body", not a non-WHATWG
    // stub: there is nothing to read and nothing to cap.
    text = ""
  } else if (typeof response.body?.getReader === "function") {
    const reader = response.body.getReader()
    const dec = new TextDecoder()
    let bytes = 0
    text = ""
    // The fetch signal covers the handshake; the body stream may not honour it
    // once headers exist. Race every read against the SAME total budget, so a
    // stalled body cannot pin the account lock past requestTimeoutMs.
    const deadline = Date.now() + requestTimeoutMs
    const readChunk = async () => {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error("站点响应超时")
      let timer
      try {
        return await Promise.race([
          reader.read(),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("站点响应超时")), remaining) }),
        ])
      } finally { clearTimeout(timer) }
    }
    for (;;) {
      let chunk
      try { chunk = await readChunk() } catch (error) {
        await reader.cancel(error).catch(() => {})
        if (signal?.aborted) throw cancelledError()
        throw error
      }
      const { done, value } = chunk
      if (done) break
      // res.body's reader ignores the fetch signal once the response exists.
      if (signal?.aborted) { await reader.cancel().catch(() => {}); throw cancelledError() }
      bytes += value?.byteLength ?? 0
      if (bytes > MAX_BODY) { await reader.cancel().catch(() => {}); throw new Error("响应过大") }
      text += dec.decode(value, { stream: true })
    }
    text += dec.decode()
  } else {
    // A fetch implementation that returns a non-WHATWG Response cannot honour
    // the wire cap. Refuse it instead of buffering the whole payload via text()
    // and only then discovering it was too big.
    await response.body?.cancel?.().catch(() => {})
    throw new Error("不支持的响应流")
  }
  let parsed = null
  try { parsed = text ? JSON.parse(text) : {} } catch {
    // A 5xx HTML error page is a SITE outage, not a parser problem: naming the
    // status first stops the reader from debugging JSON that was never sent.
    throw new Error(response.ok
      ? `ModelScope 返回了非 JSON 响应（HTTP ${response.status}）`
      : `站点 HTTP ${response.status}，返回了非 JSON 内容`)
  }
  const signedIn = response.ok && okEnvelope(parsed)
  // Session and CSRF use the SAME gate: a 200 failed envelope must advance
  // neither, or the jar mixes an old session with a new-generation CSRF.
  const rotated = jar.set(response.headers, { allowSession: allowSession && signedIn, ok: signedIn })
  return { response, body: parsed, rotated }
}

// ── Model catalog ──────────────────────────────────────────────────────
function modelEntry(id, name = id) {
  const reasoning = REASONING_MODELS.has(id)
  const rate = RATE_MAP[id]
  // Without `rate` the picker draws no multiplier badge at all. Declare it only
  // when the vendor published a cost: a fabricated 0 would read as free.
  const billing = Number.isFinite(rate) ? { rate, free: false } : {}
  return {
    id,
    name,
    ...billing,
    api: { id, url: "", npm: "@ai-sdk/openai-compatible" },
    status: "active",
    variants: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: CONTEXT_MAP[id] ?? 0, output: 0 },
    modalities: { input: ["text"], output: ["text"] },
    // Both spellings at top level: the dynamic catalog reads `toolcall`, the
    // static config reads `tool_call`; omitting either silently disables tools.
    toolcall: true,
    tool_call: true,
    attachment: false,
    capabilities: {
      temperature: true,
      reasoning,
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
    if (!liveSet.has(id)) continue
    catalog[id] = modelEntry(id, typeof row.name === "string" && row.name.trim() ? row.name.trim() : id)
  }
  if (!Object.keys(catalog).length) {
    for (const id of liveSet) catalog[id] = modelEntry(id)
  }
  if (!catalog[DEFAULT_MODEL]) catalog[DEFAULT_MODEL] = modelEntry(DEFAULT_MODEL)
  return catalog
}

// Only a real AbortError is caller cancellation. Node's AbortSignal.timeout
// rejects with TimeoutError ("The operation was aborted due to timeout"); that
// is an outage and must still hit the negative cache / fallback path.
const isAbort = (error) => error?.name === "AbortError"

async function fetchCatalog(fetchImpl = fetch) {
  const { response, body } = await requestJson(API_BASE, cookieJarFrom(""), "/models", { fetchImpl })
  if (!response.ok) throw new Error(`ModelScope 模型目录 HTTP ${response.status}`)
  // A 200 carrying a failed envelope is an outage too: without this the empty
  // body normalized to the fallback set was cached as a live success for 10min.
  // Gate on the same normalized id catalogFrom accepts, or a padded-but-usable
  // catalog is discarded as an outage and cycles the negative cache forever.
  if (!Array.isArray(body?.data) || !body.data.some((row) => LIVE_MODEL_SET.has(typeof row?.id === "string" ? row.id.trim() : ""))) throw new Error("ModelScope 模型目录响应格式不符合预期")
  return catalogFrom(body)
}

// Catalog cache: success 10min, failure 30s, inflight dedupe. The public
// /models endpoint is account-independent, so one shared entry is enough.
const CATALOG_OK_TTL = 10 * 60 * 1000
const CATALOG_FAIL_TTL = 30 * 1000
let catalogCache = { at: 0, ok: false, data: null }
let catalogInflight = null
// Generation counter (see cachedCatalog): a pre-reset request must not revive
// its result or clear a successor's in-flight slot.
let catalogEpoch = 0
function resetCatalogCache() { catalogEpoch++; catalogCache = { at: 0, ok: false, data: null }; catalogInflight = null; likePoolCache = { at: 0, ids: null } }

async function cachedCatalog(fetchImpl = fetch) {
  const now = Date.now()
  if (catalogCache.ok && catalogCache.data && now - catalogCache.at < CATALOG_OK_TTL) return catalogCache.data
  // Within the failure TTL, keep reporting the fallback AS a failure so the host
  // marks fellBack every time and never caches the floor as a live success.
  if (!catalogCache.ok && catalogCache.data && now - catalogCache.at < CATALOG_FAIL_TTL) {
    throw Object.assign(new Error("ModelScope 模型目录暂不可用（短缓存回退）"), { fallback: catalogCache.data })
  }
  if (catalogInflight) {
    try {
      return await catalogInflight
    } catch (error) {
      // The shared request may have been aborted by ANOTHER caller's signal.
      // This caller is still live, so it retries on its own rather than
      // reporting an outage it never experienced.
      if (!isAbort(error)) throw error
      return cachedCatalog(fetchImpl)
    }
  }
  // Generation guard: a request started before a reset must neither write into
  // the fresh cache afterwards nor clear the inflight slot its successor owns.
  const epoch = catalogEpoch
  const own = (async () => {
    try {
      const data = await fetchCatalog(fetchImpl)
      if (epoch === catalogEpoch) catalogCache = { at: Date.now(), ok: true, data }
      return data
    } catch (error) {
      if (isAbort(error)) throw error
      const data = liveFallback()
      if (epoch === catalogEpoch) catalogCache = { at: Date.now(), ok: false, data }
      // Normalize to an Error so the fallback property survives the rejection
      // even if the underlying throw was a non-Error value.
      const err = error instanceof Error ? error : new Error(String(error))
      throw Object.assign(err, { fallback: data })
    } finally {
      if (epoch === catalogEpoch) catalogInflight = null
    }
  })()
  catalogInflight = own
  return own
}

function liveFallback() {
  const catalog = {}
  for (const id of LIVE_MODEL_SET) catalog[id] = modelEntry(id)
  if (!catalog[DEFAULT_MODEL]) catalog[DEFAULT_MODEL] = modelEntry(DEFAULT_MODEL)
  return catalog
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
  let badRows = 0
  let earliest = ""
  let earliestLabel = ""
  for (const row of ledgerBody.data.records) {
    if (!isRecord(row)) continue
    if (datePart(row.gmt_created) === day && (row.type === "EARN" || row.type === "SPEND_CONFIRM")) {
      // One malformed row must not take the whole usage card down: skip it,
      // keep the balance readable, and say how many rows were left out.
      let amount
      try { amount = amountOf(row) } catch { badRows++; continue }
      if (row.type === "EARN") earned += amount
      else spent += amount
    }
    if (row.type === "EARN" && typeof row.expire_at === "string") {
      const expires = parseBeijingTime(row.expire_at)
      if (expires && Date.parse(expires) > now && (!earliest || expires < earliest)) {
        earliest = expires
        earliestLabel = row.expire_at
      }
    }
  }
  // The site's available_balance is a reported fact, not a derived quantity:
  // clamping a negative to 0 hid a real account state from the host and tools.
  // Report it verbatim (with a note so a negative is not read as a display bug).
  const availableRaw = Number(balanceBody.data.available_balance)
  const available = money(numeric(balanceBody.data.available_balance) ? availableRaw : 0)
  earned = money(Math.max(0, earned))
  spent = money(Math.max(0, spent))
  const rateData = rateBody?.Data ?? rateBody?.data ?? {}
  const calls = numeric(rateData?.currentUsagePerDay) ? Number(rateData.currentUsagePerDay) : null
  const rules = ruleMapOf(rulesBody)
  const remainOf = (key) => {
    const row = rules.get(key)
    return row && numeric(row.today_remain) ? Number(row.today_remain) : null
  }
  const remainLike = remainOf("interaction_like")
  const remainDaily = remainOf("daily_active")
  // "已领" is a factual claim. `today_remain === 0` alone also occurs when the
  // rule has no daily quota at all (daily_cap=0, today_used=0, earned=0) — that
  // is "no allowance", not "already claimed". Require positive evidence from
  // the SAME payload: a used/earned figure, and a real daily cap of 1.
  const dailyRule = rules.get("daily_active")
  const dailyCap = dailyRule && numeric(dailyRule.daily_cap) ? Number(dailyRule.daily_cap) : null
  const dailyUsed = dailyRule && numeric(dailyRule.today_used) ? Number(dailyRule.today_used) : null
  const dailyEarned = dailyRule && numeric(dailyRule.today_earned_amount) ? Number(dailyRule.today_earned_amount) : null
  const dailyClaimed = dailyCap === 1 && (dailyUsed >= 1 || dailyEarned > 0)
  const dailyUnclaimed = dailyCap === 1 && remainDaily !== null && remainDaily > 0 && !(dailyUsed >= 1 || dailyEarned > 0)
  const dailyLabel = dailyClaimed ? "已领" : dailyUnclaimed ? "未领" : null
  const notes = [
    `今日用 ${spent} / 入账 ${earned} · 余额 ${available}`,
    ...(availableRaw < 0 ? ["余额为负，请核对官网"] : []),
    ...(calls === null ? [] : [`今日 API 调用 ${calls} 次`]),
    ...(remainLike === null ? [] : [`今日还可喜欢 ${remainLike} 次`]),
    ...(dailyLabel ? [`今日登录奖励 ${dailyLabel}`] : []),
    // A single grant's expiry, stated as such. It is NOT a pool reset.
    ...(earliest ? [`最近一笔魔粒 ${earliestLabel} 到期`] : []),
    ...(partial ? ["流水只读到最近部分记录"] : []),
    ...(badRows > 0 ? [`${badRows} 条流水金额异常，未计入今日统计`] : []),
  ]
  return {
    plan: "ModelScope 魔粒账户",
    balance: `${available} 魔粒可用`,
    // No used/amount/limit/resetsAt/span here. The site reports a balance and a
    // ledger, never an allowance ceiling and never a period boundary. Deriving
    // a denominator from today's earnings (or spent+available) invented a quota
    // the vendor never declared, and a single grant's expire_at is not a reset:
    // the host would render it as one and let used>=98 evict an account that
    // still has plenty of balance. Real figures travel in balance/display.
    windows: [{
      name: "魔粒",
      unit: "魔粒",
      display: notes.join(" · "),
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

// A new transaction inserted between two page reads shifts the window and can
// repeat a row; counting it twice inflates 今日入账/用额 and the used% the host
// routes on. Dedupe by transaction id, falling back to the whole row.
const rowKeyOf = (row) => {
  const id = row?.id ?? row?.transaction_id ?? row?.serial_no
  return id !== undefined && id !== null && String(id) !== "" ? `id:${id}` : `row:${JSON.stringify(row)}`
}
// The whole-row fallback key exists for the page-window shift, not for merging
// two legitimately identical rows on the SAME page (same second, same amount,
// no id): those are two real grants and must both be counted.
const isFallbackKey = (key) => key.startsWith("row:")

async function readLedger(site, jar, first, fetchImpl, signal = null) {
  const firstData = pageData(first)
  const seen = new Map()
  const records = []
  const take = (rows, page) => {
    for (const row of rows) {
      const key = rowKeyOf(row)
      const firstPage = seen.get(key)
      if (firstPage !== undefined && (!isFallbackKey(key) || firstPage < page)) continue
      if (firstPage === undefined) seen.set(key, page)
      records.push(row)
    }
  }
  take(firstData.records, 1)
  const total = numeric(firstData.total) ? Number(firstData.total) : null
  const advertisedPageSize = numeric(firstData.page_size) ? Number(firstData.page_size) : PAGE_SIZE
  const pageSize = Math.max(1, Math.min(PAGE_SIZE, advertisedPageSize))
  let page = 1
  let partial = false
  // Continue while the last page was FULL by RAW row count — not the deduped
  // count, or an internal duplicate on page 1 would stop pagination early.
  let lastRaw = firstData.records.length
  while (lastRaw >= pageSize && (total === null || records.length < total)) {
    if (page >= MAX_PAGES) { partial = true; break }
    page++
    const next = await requestJson(site, jar, `${LEDGER_PATH}?page=${page}&page_size=${pageSize}`, { fetchImpl, signal })
    const nextData = pageData(next)
    lastRaw = nextData.records.length
    if (lastRaw === 0) break
    take(nextData.records, page)
    if (lastRaw < pageSize) break
  }
  // Only a known total short of the rows read, or the page cap, means partial.
  // An empty/short last page proves completion even at the cap boundary.
  if (total !== null && records.length < total) partial = true
  return { body: { ...first.body, data: { ...firstData, records } }, partial }
}

function unauthorizedOf(got) {
  if (!got?.response) return false
  if (got.response.status === 401) return true
  const body = got.body
  if (!isRecord(body)) return false
  const code = String(body.Code ?? body.code ?? "")
  if (code === NOT_SIGNED_IN_CODE) return true
  // One predicate for all three credential guards. The two rotation guards
  // used to carry their own copy of this auth-code test while this reader did
  // not, so the same 200 envelope was "余额接口返回失败" here and "token dead"
  // there: the refused account never signed out and a live rotation was dropped.
  if (INVALID_AUTH_CODE.test(code)) return true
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

// The host answers "" for an option that isn't set (battle-tested #253), and
// `Number("") || 0` reads that as an explicit "0". This plugin declares no
// options any more (options: []), so an empty answer is the normal case — and
// reading it as 0 silently turned the card button, the panel button and the
// daily task into sign-in-only runs. Only a real 0 switches likes off.
function likeCountOption(input, fallback = 5) {
  const raw = optionOf(input, "auto_likes", null)
  if (raw === null || raw === undefined) return fallback
  const text = String(raw).trim()
  if (!text) return fallback
  const value = Number(text)
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback
}

function listOf(value, fallback) {
  if (Array.isArray(value) && value.length) return value.map(String).filter(Boolean)
  if (typeof value === "string" && value.trim()) return value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
  return fallback
}

const earnedOf = (rule) => {
  if (!rule) return null
  // ONLY the figure the site actually reported. `today_used × amount` is a
  // synthesis, and reporting it as "今日登录奖励到账 N 魔粒" states a grant the
  // site never confirmed — the like path already refuses the same shortcut and
  // reports an estimate instead. Missing means unknown, not a guess.
  return numeric(rule.today_earned_amount) ? Number(rule.today_earned_amount) : null
}

async function readRules(site, jar, fetchImpl, signal) {
  const result = await requestJson(site, jar, RULES_PATH, { fetchImpl, allowSession: true, signal })
  // A 200 carrying a failed envelope (or a non-array data) is NOT a valid empty
  // baseline: returning an empty Map here would make runTasks report the whole
  // historical grant as this run's gain. Treat it as a failed read (null).
  if (!result.response.ok || !okEnvelope(result.body) || !Array.isArray(result.body?.data)) return null
  return ruleMapOf(result.body)
}

// A model id is `org/name`. Single-character orgs are legal; pure-dot segments
// are not — `Qwen/..` would normalise the PUT path to a different endpoint.
const validModelId = (m) => typeof m === "string"
  && /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(m)
  && m.split("/").every((s) => s && !/^\.+$/.test(s))
const modelPath = (m) => m.split("/").map(encodeURIComponent).join("/")

// Like targets must come from the FULL site catalog, not the chat-usable
// intersection: starring accepts any published model, and a pool of 18 chat
// ids exhausts after two days and then reports "目标已用完" forever.
const LIKE_POOL_TTL = 10 * 60 * 1000
const LIKE_POOL_MAX = 400
// Measured on the live site: a PageSize=100 dolphin page is ~840 KiB, which the
// MAX_BODY wire cap (256 KiB) rejects — the throw was swallowed below and the
// pool silently fell back to the ~42-id inference list, exhausting in ~4 days.
// 20 rows measure ~161 KiB, leaving headroom for fatter model records.
const LIKE_POOL_PAGE = 20
const LIKE_POOL_PAGES = Math.ceil(LIKE_POOL_MAX / LIKE_POOL_PAGE)
let likePoolCache = { at: 0, ids: null }
// The pool is a snapshot taken at run start. Every finished task drops it so the
// next run re-reads the live catalog instead of drawing from a list this run
// just partly starred. The TTL only bounds reuse WITHIN one task invocation
// (checkinCore walks both sites); it is not a cross-run cache.
function resetLikePool() { likePoolCache = { at: 0, ids: null } }
async function likePoolIds(fetchImpl = fetch, target = LIKE_POOL_MAX) {
  // One task needs at most `budget` fresh targets. Fetching all 400 ids (20
  // pages) for a 5–10 like run wasted ~20 requests every time the pool had
  // been cleared; stop once the caller's goal is covered.
  const goal = Math.max(1, Math.min(LIKE_POOL_MAX, Math.floor(Number(target) || LIKE_POOL_MAX)))
  if (likePoolCache.ids && likePoolCache.ids.length && Date.now() - likePoolCache.at < LIKE_POOL_TTL) return likePoolCache.ids
  const ids = []
  const push = (id) => { if (validModelId(id) && !ids.includes(id)) ids.push(id) }
  // A pool cut short by an error or by shrinking an oversized page is usable
  // for THIS run, but it is not a complete success and must not be cached.
  let degraded = false
  let pageSize = LIKE_POOL_PAGE
  // The FULL public site catalog (Dolphin search, no login needed). The inference
  // /v1/models list is only the chat-capable subset (~42 ids) and exhausts in
  // ~4 days at 10 likes/day; the site accepts a star on any published model.
  try {
    for (let page = 1; page <= LIKE_POOL_PAGES && ids.length < goal; page++) {
      let result = null
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          result = await requestJson(SITES[0], cookieJarFrom(""), "/api/v1/dolphin/models", {
            method: "PUT",
            body: { Criterion: [], Name: "", PageSize: pageSize, PageNumber: page, SortBy: "GmtModified", Target: "", SingleCriterion: [] },
            fetchImpl,
          })
          break
        } catch (error) {
          // A page that exceeds the wire cap is a sizing problem, not an outage:
          // halve the page size and retry the same page before giving up on it.
          if (/响应过大/.test(String(error?.message || "")) && pageSize > 5) {
            pageSize = Math.max(5, Math.floor(pageSize / 2))
            degraded = true
            continue
          }
          throw error
        }
      }
      if (!result) { degraded = true; break }
      const { response, body } = result
      const rows = body?.Data?.Model?.Models ?? body?.Data?.Models ?? []
      if (!response.ok || !okEnvelope(body) || !Array.isArray(rows) || !rows.length) { degraded = true; break }
      for (const row of rows) {
        const p = typeof row?.Path === "string" ? row.Path.trim() : ""
        const n = typeof row?.Name === "string" ? row.Name.trim() : ""
        if (p && n) push(`${p}/${n}`)
        if (ids.length >= goal) break
      }
      if (rows.length < pageSize) break
    }
  } catch { degraded = true /* fall back to the inference list below */ }
  if (!ids.length) {
    // Fallback: the inference catalog (OpenAI-shaped, no success envelope).
    const { response, body } = await requestJson(API_BASE, cookieJarFrom(""), "/models", { fetchImpl })
    if (!response.ok || !Array.isArray(body?.data)) throw new Error("ModelScope 模型目录不可用")
    for (const row of body.data) {
      push(typeof row?.id === "string" ? row.id.trim() : "")
      if (ids.length >= LIKE_POOL_MAX) break
    }
  }
  // Never cache an empty pool as a success: a recovered upstream must be re-read.
  if (!ids.length) throw new Error("ModelScope 喜欢目标目录为空")
  if (!degraded) likePoolCache = { at: Date.now(), ids }
  return ids
}

// likeCandidates builds a fresh-target pool: explicit user override first,
// otherwise the seeded defaults plus the full live catalog, minus everything
// this account already starred.
async function likeCandidates(opts, starred, fetchImpl) {
  const override = listOf(optionOf(opts.input, "like_models", null), null)
  // The card button asks for a whole-day sweep (opts.likes). A short explicit
  // like_models list must not cap that press at its own length: top it up with
  // fresh catalog targets the account has not starred yet.
  const need = opts.likes == null ? 0 : Math.max(0, Math.floor(Number(opts.likes) || 0))
  // How many ids this task actually wants, so the catalog fetch can stop early
  // instead of always walking 20 pages.
  const want = opts.likes == null ? likeCountOption(opts.input, 5) : need
  const poolTarget = Math.min(LIKE_POOL_MAX, starred.size + Math.max(want, need) + 16)
  if (override) {
    const picked = [...new Set(override)].filter((m) => validModelId(m) && !starred.has(m))
    if (need === 0 || picked.length >= need) return picked
    let extra = []
    try { extra = await likePoolIds(fetchImpl, poolTarget) } catch {
      try { extra = Object.keys(await cachedCatalog(fetchImpl)) } catch { extra = [] }
    }
    const seen = new Set(picked)
    for (const id of [...LIVE_MODELS, ...DEFAULT_LIKE_MODELS, ...extra]) {
      if (picked.length >= need) break
      if (!validModelId(id) || starred.has(id) || seen.has(id)) continue
      seen.add(id)
      picked.push(id)
    }
    return picked
  }
  let catalogIds = []
  try { catalogIds = await likePoolIds(fetchImpl, poolTarget) } catch {
    try { catalogIds = Object.keys(await cachedCatalog(fetchImpl)) } catch { catalogIds = [] }
  }
  const pool = [...new Set([...LIVE_MODELS, ...DEFAULT_LIKE_MODELS, ...catalogIds])]
  return pool.filter((m) => validModelId(m) && !starred.has(m))
}

async function runTasks(site, jar, opts, fetchImpl) {
  // An already-cancelled call must not touch the wire at all. login/info is a
  // WRITE that records the daily grant, so firing it after the host dismissed
  // the card spends the reward on a run whose result nobody will ever read.
  if (opts.signal?.aborted) return { outcome: "failed", message: "每日任务已被取消" }
  const parts = []
  const startToken = jar.token
  const newly = []
  // Baseline BEFORE the login call: login/info itself triggers the daily grant,
  // so a snapshot taken after it can never show this run's gain. A failed read
  // stays null — substituting an empty Map would report the account's whole
  // historical grant as this run's gain.
  const baseline = await readRules(site, jar, fetchImpl, opts.signal).catch(() => null)
  // ① sign-in: login/info both records the daily login and issues csrf cookies.
  let login
  try {
    login = await requestJson(site, jar, AUTH_PATH, { fetchImpl, allowSession: true, signal: opts.signal })
  } catch (error) {
    // A host cancellation is not a site failure, but it is not a collected
    // reward either: report failed so the host retries later today.
    if (opts.signal?.aborted) return { outcome: "failed", message: "每日登录已被取消" }
    return { outcome: "failed", message: `每日登录失败：${String(error?.message || error).slice(0, 120)}` }
  }
  if (unauthorizedOf(login)) {
    return { outcome: "failed", message: "登录态失效：令牌被站点拒绝或已被轮换", signIn: "expired" }
  }
  if (!login.response.ok || !okEnvelope(login.body)) {
    return { outcome: "failed", message: `每日登录失败：HTTP ${login.response.status}` }
  }

  const before = (await readRules(site, jar, fetchImpl, opts.signal).catch(() => null)) || baseline || new Map()

  // ② auto likes: bounded by the site's remaining count and the option, counted
  //    from the site's own reward counter, paced, and drawing fresh targets so a
  //    static list does not exhaust into permanent 400 "重复操作".
  //    opts.likes is the card button's explicit sweep (one press = the day's
  //    quota); the scheduled daily run keeps the configured auto_likes option.
  const configuredLikes = likeCountOption(opts.input, 5)
  const want = opts.likes == null ? configuredLikes : Math.max(0, Math.floor(Number(opts.likes) || 0))
  let likeGain = null
  let attempts = 0
  let skipped = 0
  let already = 0
  let done = 0
  let siteErrors = 0
  let consecutiveFail = 0
  let breakerTripped = false
  let cancelled = false
  let remainToday = null
  if (want > 0) {
    const likeRule = before.get("interaction_like")
    const remain = likeRule && numeric(likeRule.today_remain) ? Number(likeRule.today_remain) : null
    remainToday = remain
    const budget = remain === null ? want : Math.min(want, remain)
    if (budget <= 0) {
      parts.push(remain === 0 ? "今日喜欢次数已用完" : "今日无可用喜欢次数")
    } else {
      const starred = readStarred(startToken)
      const candidates = await likeCandidates(opts, starred, fetchImpl)
      const limit = Math.min(MAX_LIKE_ATTEMPTS, budget + 8)
      let csrfRetried = false
      for (const model of candidates) {
        // A duplicate consumes no site quota (the site refuses it), so it must
        // not spend `budget`. It DOES mean the dedupe memory missed a target,
        // and letting those repeats run to the attempt cap sent `budget + 8`
        // PUTs for a request of N. Stop once repeats alone reach the budget.
        if (done >= budget || already >= budget || attempts >= limit) break
        if (opts.signal?.aborted) { cancelled = true; break }
        if (attempts > 0) await sleepUnlessAborted(likePacingMs, opts.signal)
        // Pacing may have been cut short by cancellation: firing one more PUT
        // would both spend a site call and be counted as an "unusable model".
        if (opts.signal?.aborted) { cancelled = true; break }
        attempts++
        try {
          let res = await requestJson(site, jar, STARS_PATH.replace("{model}", modelPath(model)), {
            method: "PUT", body: {}, fetchImpl, allowSession: true, signal: opts.signal,
          })
          // A 403 here is CSRF/risk control, not a dead model: refresh the csrf
          // cookie via login/info once and retry this same target a single time.
          if (res.response.status === 403 && !csrfRetried) {
            csrfRetried = true
            if (opts.signal?.aborted) { cancelled = true; break }
            await requestJson(site, jar, AUTH_PATH, { fetchImpl, allowSession: true, signal: opts.signal }).catch(() => null)
            if (opts.signal?.aborted) { cancelled = true; break }
            res = await requestJson(site, jar, STARS_PATH.replace("{model}", modelPath(model)), {
              method: "PUT", body: {}, fetchImpl, allowSession: true, signal: opts.signal,
            })
          }
          if (unauthorizedOf(res)) {
            parts.push("喜欢接口返回未登录，已停止")
            break
          }
          if (res.response.ok && okEnvelope(res.body)) { done++; newly.push(model); consecutiveFail = 0 }
          else if (duplicateOf(res.body)) { already++; newly.push(model); consecutiveFail = 0 }
          else if (res.response.status >= 500) { siteErrors++; consecutiveFail++ }
          // A model-level 4xx (delisted, no permission) is NOT a site outage:
          // counting it tripped the breaker on a healthy site and misreported
          // "站点暂时不可用". The attempt cap already bounds the waste.
          else { skipped++ }
        } catch {
          // An aborted wire is the host cancelling, not a site outage: it must
          // not trip the breaker nor be counted as a site error.
          if (opts.signal?.aborted) { cancelled = true; break }
          // Transport failure: the SITE is unreachable, the model is fine.
          siteErrors++; consecutiveFail++
        }
        // Three consecutive failures mean an outage, not unusable models:
        // stop instead of hammering a broken site for the full attempt budget.
        if (consecutiveFail >= 3) { breakerTripped = true; break }
      }
      if (!candidates.length) parts.push("可用喜欢目标已用完（可在选项里补充 like_models）")
    }
  }

  // A cancelled run must not fire one more site read just for reporting.
  const after = opts.signal?.aborted ? null : ((await readRules(site, jar, fetchImpl, opts.signal).catch(() => null)) || null)
  // ③ Report only what the site's counters show, against the pre-login baseline.
  const dailyKeys = ["daily_active", "aliyun_bindlogin"]
  // An absent rule contributes nothing; a present rule whose earned figure the
  // site did not report makes the whole total unknown. Coalescing that null to 0
  // (the old `?? 0`) turned "the site never said" into "already credited".
  // Zero matched rules is the same unknown — an empty rules table is no evidence
  // that today's login grant was paid.
  const sumEarned = (map) => {
    if (!map) return null
    let total = 0
    let matched = 0
    for (const key of dailyKeys) {
      const rule = map.get(key)
      if (!rule) continue
      const value = earnedOf(rule)
      if (value === null) return null
      matched++
      total += value
    }
    return matched === 0 ? null : total
  }
  const dailyBefore = sumEarned(baseline)
  const dailyAfter = sumEarned(after)
  const likeAfter = after?.get("interaction_like")
  const likeBeforeUsed = before.get("interaction_like")
  const likeUsed = (rule) => (rule && numeric(rule.today_used) ? Number(rule.today_used) : null)
  const likeEarned = (rule) => (rule && numeric(rule.today_earned_amount) ? Number(rule.today_earned_amount) : null)
  if (likeAfter) {
    const a = likeUsed(likeAfter)
    const b = likeUsed(likeBeforeUsed)
    likeGain = a !== null && b !== null ? Math.max(0, a - b) : null
  }

  if (dailyAfter !== null && dailyBefore !== null) {
    const gain = Math.max(0, dailyAfter - dailyBefore)
    // "此前已到账" must rest on the LOGIN rule itself, not on the aggregate.
    // dailyKeys also holds aliyun_bindlogin, so a run where the Aliyun grant was
    // paid but today's login grant never landed gives before>0 and gain===0 —
    // and "此前已到账" told the user the login reward was there while outcome
    // "claimed" stopped the host from retrying. Zero gain proves only "nothing
    // new today"; name the login rule when claiming it was already paid.
    const activeEarned = earnedOf(after?.get("daily_active"))
    if (gain > 0) parts.push(`今日登录奖励到账 ${money(gain)} 魔粒`)
    else if (activeEarned !== null && activeEarned > 0) parts.push("今日登录奖励此前已到账")
    else parts.push("登录已触达，今日无新增入账（以官网发放记录为准）")
  } else {
    parts.push("登录已触达，奖励以官网发放记录为准")
  }
  // Like reporting only applies when likes were requested: with auto_likes=0
  // a zero counter diff must not claim "今日喜欢次数已用完".
  if (want > 0) {
    if (likeGain !== null) {
      // The site's own reported earned delta is authoritative; `used × amount`
      // is a synthesis that can directly contradict it (site says 3, we say 4).
      // Use the reported figure first, and only fall back to a labelled estimate
      // when the site did not report an earned amount for this rule.
      const reportedDelta = (() => {
        const ea = likeEarned(likeAfter)
        const eb = likeEarned(likeBeforeUsed)
        return ea !== null && eb !== null ? Math.max(0, ea - eb) : null
      })()
      if (likeGain > 0) {
        if (reportedDelta > 0) parts.push(`自动喜欢入账 ${likeGain} 次（${money(reportedDelta)} 魔粒）`)
        else {
          const amt = numeric(likeAfter?.amount) ? Number(likeAfter.amount) : null
          parts.push(`自动喜欢入账 ${likeGain} 次${amt !== null && amt > 0 ? `（约 ${money(likeGain * amt)} 魔粒）` : ""}`)
        }
      }
      else if (already > 0) parts.push(`自动喜欢 ${already} 个目标已收藏过，已跳过并记住`)
      else if (attempts > 0) parts.push(`自动喜欢 ${attempts} 次未增加入账`)
      // Only the site's own zero quota means "exhausted". An empty target pool
      // with quota left is already explained above; claiming exhaustion here
      // contradicted the site's remaining count.
      else if (remainToday === 0) parts.push("今日喜欢次数已用完")
    } else if (done > 0 || already > 0) {
      // Counters unreadable (rules outage): report the honest local counts. A
      // duplicate is an idempotent no-op, never folded into "成功".
      const bits = []
      if (done > 0) bits.push(`自动喜欢成功 ${done} 个（入账以官网发放记录为准）`)
      if (already > 0) bits.push(`其中 ${already} 个已收藏过`)
      parts.push(bits.join("，"))
    }
    if (breakerTripped) parts.push("站点暂时不可用，已停止喜欢")
    else if (siteErrors > 0) parts.push(`站点错误 ${siteErrors} 次`)
    if (skipped > 0) parts.push(`跳过 ${skipped} 个不可用模型`)
    if (cancelled) parts.push("喜欢任务已被取消")
  }

  // Persist the dedupe memory under BOTH the starting token and the final
  // (possibly rotated) token: the host keeps whichever token survives, and the
  // next run must find these targets regardless of whether rotation was kept.
  if (newly.length) markStarred(startToken, newly)
  // The migration must NOT be gated on this run having new ids: a run with
  // auto_likes=0 or an exhausted daily quota still rotates the session, and the
  // whole history has to follow the token the host keeps.
  if (jar.token !== startToken) markStarred(jar.token, [...new Set([...readStarred(startToken), ...newly])])

  // A cancelled run only collected part of the day. Reporting "claimed" would
  // stop the host retrying and silently drop the rest of the reward; a retry
  // hits the site's idempotent already-claimed branch, so failed is safe.
  const cut = cancelled || opts.signal?.aborted === true
  if (cut && !parts.includes("喜欢任务已被取消")) parts.push("任务已被取消")
  return { outcome: cut ? "failed" : "claimed", message: [...new Set(parts)].join("；"), rotated: jar.token !== startToken ? jar.token : "" }
}

// Account display name from login/info (Data.Name), cached per token so the
// quota card shows the real name instead of "API key …xxxx". Best-effort.
const userNameCache = new Map()
function nameFromInfo(body) {
  const d = body?.Data || body?.data || {}
  const n = d.Name || d.NickName || d.FullName
  return typeof n === "string" && n.trim() ? n.trim() : ""
}
// The last parameter is an options bag, not a bare signal: readSiteData passes
// `{ signal }` so this stays compatible with the existing positional
// (site, jar, token, fetchImpl, infoBody) callers in tests.
async function readUserName(site, jar, token, fetchImpl, infoBody, { signal = null } = {}) {
  const k = stateKey(token)
  const liveKey = jar?.token ? stateKey(jar.token) : k
  if (userNameCache.has(liveKey)) return userNameCache.get(liveKey)
  if (userNameCache.has(k)) return userNameCache.get(k)
  let name = infoBody ? nameFromInfo(infoBody) : ""
  if (!name) {
    // login/info is a WRITE (it is what issues the daily grant), so a cancelled
    // card read must not fire it: the quota sweep would earn nothing for a
    // caller that is gone and still spend the account's request budget.
    const r = await requestJson(site, jar, AUTH_PATH, { fetchImpl, allowSession: true, signal }).catch((error) => {
      if (isCancelled(error)) throw error
      return null
    })
    if (r && !unauthorizedOf(r)) name = nameFromInfo(r.body)
  }
  if (name) {
    // Key by both the token this run started with and the (possibly rotated)
    // one the jar ended on, so the next run does not re-query the name.
    userNameCache.set(k, name)
    userNameCache.set(liveKey, name)
    while (userNameCache.size > 64) userNameCache.delete(userNameCache.keys().next().value)
  }
  return name
}

async function readSiteData(token, fetchImpl = fetch, signal = null) {
  if (!token) throw Object.assign(new Error("缺少 ModelScope 访问令牌"), { signIn: "expired" })
  if (signal?.aborted) throw cancelledError()
  const failures = []
  let unauthorizedSites = 0
  // A session rotation can land before a later step fails. Keep it on the
  // thrown error so the caller can persist it instead of falling back to the
  // (possibly invalidated) starting token on the next run.
  let rotated = ""
  // Optional reads (rate/rules) answer null on an outage, but a cancellation is
  // not an outage: swallowing it here would keep the sweep walking sites and
  // reading ledger pages for a caller that already left.
  const optional = (p) => p.catch((error) => { if (isCancelled(error)) throw error; return null })
  for (const site of SITES) {
    const jar = cookieJarFrom(token)
    try {
      const balance = await requestJson(site, jar, BALANCE_PATH, { fetchImpl, allowSession: true, signal })
      if (jar.token !== token) rotated = jar.token
      if (unauthorizedOf(balance)) {
        const retry = await optional(requestJson(site, jar, AUTH_PATH, { fetchImpl, allowSession: true, signal }))
        if (jar.token !== token) rotated = jar.token
        // login/info succeeding proves the session is still valid. A later
        // balance failure (5xx/network/empty envelope) is an outage, not a
        // rejected credential — counting it as one falsely signs the account out.
        // A recheck that never answered (timeout/network/non-JSON) is likewise
        // inconclusive: only an explicit refusal counts toward signing out.
        if (retry && unauthorizedOf(retry)) {
          unauthorizedSites++
          failures.push(new Error("站点拒绝了访问令牌"))
          continue
        }
        if (!retry) {
          failures.push(new Error("登录态复核请求失败"))
          continue
        }
        const again = await requestJson(site, jar, BALANCE_PATH, { fetchImpl, allowSession: true, signal })
        if (jar.token !== token) rotated = jar.token
        if (unauthorizedOf(again)) {
          unauthorizedSites++
          failures.push(new Error("站点拒绝了访问令牌"))
          continue
        }
        if (!again.response.ok) throw new Error(`余额接口 HTTP ${again.response.status}`)
        if (!okEnvelope(again.body)) throw new Error("余额接口返回失败")
        const ledger = await requestJson(site, jar, `${LEDGER_PATH}?page=1&page_size=${PAGE_SIZE}`, { fetchImpl, signal })
        const rate = await optional(requestJson(site, jar, RATE_PATH, { fetchImpl, signal }))
        const rules = await optional(requestJson(site, jar, RULES_PATH, { fetchImpl, signal }))
        const walked = await readLedger(site, jar, ledger, fetchImpl, signal)
        const user = await readUserName(site, jar, token, fetchImpl, retry.body, { signal })
        return { ...summarize(again.body, walked.body, rate?.body, rules?.body, Date.now(), walked.partial), ...(user ? { user } : {}), rotated: rotated || (jar.token !== token ? jar.token : "") }
      }
      if (!balance.response.ok) throw new Error(`余额接口 HTTP ${balance.response.status}`)
      if (!okEnvelope(balance.body)) throw new Error("余额接口返回失败")
      const ledger = await requestJson(site, jar, `${LEDGER_PATH}?page=1&page_size=${PAGE_SIZE}`, { fetchImpl, signal })
      if (!ledger.response.ok) throw new Error(`流水接口 HTTP ${ledger.response.status}`)
      const rate = await optional(requestJson(site, jar, RATE_PATH, { fetchImpl, signal }))
      const rules = await optional(requestJson(site, jar, RULES_PATH, { fetchImpl, signal }))
      const walked = await readLedger(site, jar, ledger, fetchImpl, signal)
      const user = await readUserName(site, jar, token, fetchImpl, undefined, { signal })
      return { ...summarize(balance.body, walked.body, rate?.body, rules?.body, Date.now(), walked.partial), ...(user ? { user } : {}), rotated: rotated || (jar.token !== token ? jar.token : "") }
    } catch (error) {
      if (jar.token !== token) rotated = jar.token
      // Cancellation ends the sweep: the other site is not a retry, it is more
      // work for a caller that is gone. Keep the rotation evidence for the
      // caller's persist step, exactly like the failure path does.
      if (isCancelled(error)) {
        if (rotated) error.rotated = rotated
        throw error
      }
      failures.push(error)
    }
  }
  if (unauthorizedSites === SITES.length) {
    throw Object.assign(new Error("访问令牌失效，或不属于已支持的 ModelScope 站点"), { signIn: "expired", ...(rotated ? { rotated } : {}) })
  }
  const err = failures.filter((e) => !/站点拒绝了访问令牌/.test(String(e?.message))).at(-1)
    || failures.at(-1)
    || new Error("读取魔粒信息失败")
  if (rotated) err.rotated = rotated
  throw err
}

// Every catch in this file funnels through here to build the message of an
// error OBJECT it then returns instead of rejecting. That makes this function
// load-bearing: an upstream error whose `message` is a throwing getter (or a
// value with a hostile toString) would throw HERE, inside a catch, and the
// hook's "never reject" promise would fail with it. It must never throw.
function safeError(error, token = "") {
  let message
  try {
    message = String(error?.message || error || "请求失败")
  } catch {
    return "请求失败"
  }
  try {
    if (token) message = message.split(token).join("[令牌已隐藏]")
    return message.replace(/ms-[\x21-\x7e]{8,}/g, "ms-…[已隐藏]").slice(0, 220)
  } catch {
    return "请求失败"
  }
}

function errorResponse(message) {
  // Contract (battle-tested V4): an unauthenticated loader answers 401 with an
  // explicit sign-in state and a fixed error code, so the host routes the user
  // to sign-in instead of guessing from the message text.
  return Response.json(
    { error: { message, type: "authentication_error", code: "sign_in_required" } },
    { status: 401, headers: { "X-Magpie-Sign-In": "expired" } },
  )
}

// ── Plugin ─────────────────────────────────────────────────────────────
async function MsmoliPlusPlugin(input = {}) {
  const client = input?.client
  const persistRotation = async (getAuth, token, expected, fetchImpl = fetch, signal = null) => {
    if (!client?.auth?.set || !token || !TOKEN_SHAPE.test(token)) return false
    try {
      // Validate on whichever supported site accepts it (a .ai account's rotated
      // token is not valid on .cn, and vice versa). The validation call can itself
      // rotate the session again, so follow the jar to its final value instead of
      // writing back a token the site already replaced.
      let candidate = token
      let rejectedAll = false
      for (let hop = 0; hop < 3; hop++) {
        // A cancelled call must not keep the account lock while validating:
        // 3 hops × 2 sites × 10s would outlive the host's 55s abort window.
        if (signal?.aborted) return false
        const jar = cookieJarFrom(candidate)
        let ok = false
        let definitive = 0
        for (const site of SITES) {
          try {
            const { response, body } = await requestJson(site, jar, BALANCE_PATH, { fetchImpl, allowSession: true, signal })
            if (signal?.aborted) return false
            if (response.ok && okEnvelope(body) && isRecord(body.data) && numeric(body.data.available_balance)) { ok = true; break }
            // A definitive answer that is neither OK nor transient rejects the
            // token; 5xx/429/408 and transport failures are inconclusive. A 403
            // is CSRF/risk control (runTasks refreshes and retries it), and a
            // 200 failed envelope that is not an auth refusal is risk/business
            // noise — neither is a dead credential, and counting them discarded
            // live rotations the main reader would have kept.
            const authRefusal = unauthorizedOf({ response, body })
            const transient = response.status >= 500 || response.status === 429 || response.status === 408 || response.status === 403
            // Only an actual refusal rejects the token. Success statuses
            // (including an empty 204), shape surprises (400/404) and business
            // noise are answers about the endpoint, not about the credential.
            // Anything non-auth is inconclusive here, exactly as in the two
            // sibling guards: a single foreign-site routine 401 plus a
            // shape surprise on the issuing site must not discard a live
            // rotation and sign the account out on the next read.
            const refused = authRefusal
            if (!transient && refused) definitive++
          } catch (error) {
            if (signal?.aborted || isAbort(error)) return false
            // Transport failure: inconclusive. The Set-Cookie that produced this
            // candidate came from a signed-in response, so it stays the best
            // evidence of the live session.
          }
        }
        if (ok) {
          if (jar.token && jar.token !== candidate) {
            // The hop budget is spent: this final value was never confirmed by
            // any site, so it must not be written back as if it had been.
            if (hop === 2) return false
            candidate = jar.token
            continue
          }
          break
        }
        // Mirror readSiteData: a token is dead only when EVERY site definitively
        // refuses it. A foreign site's routine 401 (.cn for a .ai account) plus a
        // transient blip on the issuing site must NOT discard a live rotation.
        rejectedAll = definitive === SITES.length
        break
      }
      if (signal?.aborted) return false
      if (rejectedAll) return false
      // Cross-account defence applies only to an injected transport (a
      // test-injected fetch that can distinguish tokens). The ambient fetch used
      // by every shipped hook is deliberately exempt: behind a rewriting proxy it
      // answers both tokens identically, which must not sign out a healthy
      // account. Cancellation and expected guards still apply to every path.
      if (expected && fetchImpl !== fetch && !await confirmSpentToken(expected, candidate, fetchImpl, signal)) return false
      if (signal?.aborted) return false
      const auth = await getAuth()
      if (signal?.aborted) return false
      // `expected` came through tokenOf, which trims. Comparing it against the
      // raw record made a stored key with trailing whitespace unequal forever,
      // so every rotation was dropped and the next read signed the account out.
      // Whitespace is not an account switch; compare the credentials themselves.
      const storedKey = typeof auth?.key === "string" ? auth.key.trim() : ""
      if (!auth || auth.type !== "api" || storedKey === candidate) return false
      if (expected && storedKey !== expected) return false
      if (signal?.aborted) return false
      await client.auth.set({ ...auth, key: candidate })
      return true
    } catch {
      return false
    }
  }

  const cardActions = input?.magpie?.cardActions === true
  // A rotation performed while this call waited for the lock makes the captured
  // token stale. Re-read the credential *inside* the innermost lock and hop to
  // the new key; a single re-read before queueing still races a holder that
  // rotates again while we wait for that second lock.
  const lockAndRefresh = async (getAuth, token, fn) => {
    let current = token
    for (let hop = 0; hop < 4; hop++) {
      const step = await withAccountLock(stateKey(current), async () => {
        let fresh = current
        try { fresh = tokenOf(await getAuth()) || current } catch {}
        if (fresh !== current) return { hop: fresh }
        return { value: await fn(fresh) }
      })
      if (!step.hop) return step.value
      current = step.hop
    }
    throw new Error("账号会话连续轮换，请稍后重试")
  }
  // Shared sign-in + like core, used by both the daily checkin hook and the
  // card action so they behave identically and share the per-account lock.
  const checkinRun = async (getAuth, token, fetchImpl = fetch, signal = null, likes = null) => {
    const failures = []
    for (const site of SITES) {
      const jar = cookieJarFrom(token)
      try {
        const result = await runTasks(site, jar, { input, signal, likes }, fetchImpl)
        // A rotation that landed before a later step failed is still the best
        // evidence of the live session; keep it even on a failed answer.
        if (jar.token && jar.token !== token) await persistRotation(getAuth, jar.token, token, fetchImpl, signal)
        // Only the last site's refusal ends the loop: .cn rejects a .ai
        // account's token, so stopping at the first refusal would kill a
        // working account.
        if (result.outcome === "failed" && site !== SITES.at(-1)) {
          failures.push(new Error(result.message))
          continue
        }
        // auth.checkin's contract carries no signIn field — expiry is reported
        // by auth.usage, which requires BOTH sites to refuse. Forwarding it here
        // would sign out a healthy account whose other site merely had an outage.
        const { rotated: _r, signIn: _s, ...answer } = result
        return answer
      } catch (error) {
        if (jar.token && jar.token !== token) await persistRotation(getAuth, jar.token, token, fetchImpl, signal).catch(() => {})
        failures.push(error)
      }
    }
    return { outcome: "failed", message: [...new Set(failures.map((e) => safeError(e, token)))].join("；").slice(0, 220) }
  }
  // One task invocation = both sites, all exits. Drop the pool once at the end
  // (not per site: that would re-fetch 20 pages mid-invocation and risk the
  // host's 55s abort window). Success, failure and cancellation all clear it.
  const checkinCore = async (getAuth, token, fetchImpl = fetch, signal = null, likes = null) => {
    try {
      return await checkinRun(getAuth, token, fetchImpl, signal, likes)
    } finally {
      resetLikePool()
    }
  }

  // ── Provider-slot panel: one real click button in the settings dialog ───
  // magpie.panels (slot "provider") embeds ui/panel.html in the provider dialog.
  // The host bridge has no RPC into plugin code, so the shell's button navigates
  // the iframe to this loopback service, whose 立即签到 + 喜欢10次 button calls panelRun
  // below — the same checkinCore the card button and daily checkin use. That
  // core calls login/info first (it is both the daily sign-in and the CSRF
  // bootstrap for starring), so a press also collects today's login reward; the
  // panel copy states this instead of pretending sign-in is a separate button.
  let lastPanelState = { at: "", outcome: "", message: "" }
  const panelRun = async (signal) => {
    // Read the FULL stored record: rotation writeback replaces the whole account
    // record (client.auth.set), so a fabricated {type,key} would drop every other
    // field the host keeps on it — the same rule as the host-provided getAuth paths.
    const stored = readStoredAuth()
    const token = TOKEN_SHAPE.test(String(stored?.key ?? "").trim()) ? String(stored.key).trim() : ""
    if (!token) {
      lastPanelState = { at: new Date().toISOString(), outcome: "failed", message: "请先配置 ModelScope ms- 访问令牌" }
      return lastPanelState
    }
    // A click can race the host's usage refresh / daily checkin on the same
    // rotating m_session_id; take the same per-account lock as those paths do.
    // Re-read on every hop so a rotation another holder just persisted is followed.
    const getAuth = async () => readStoredAuth() || stored
    const configured = likeCountOption(input, 5)
    // Same rule as the card action: an explicit auto_likes=0 keeps the button off.
    const likes = configured === 0 ? 0 : Math.max(CARD_LIKE_TARGET, configured)
    let result
    try {
      result = await lockAndRefresh(getAuth, token, (fresh) => checkinCore(getAuth, fresh, fetch, signal ?? null, likes))
    } catch (error) {
      result = { outcome: "failed", message: safeError(error, token) }
    }
    lastPanelState = { at: new Date().toISOString(), outcome: result.outcome, message: result.message }
    return lastPanelState
  }
  __test.panelRun = panelRun
  __test.panelState = () => lastPanelState
  // Only the real host passes a state directory; unit tests construct the plugin
  // without one and must not bind loopback ports.
  let panel = null
  if (typeof input?.directory === "string" && input.directory) {
    try {
      panel = await startPanelServer({ port: PANEL_PORT, run: panelRun, state: () => lastPanelState, version: VERSION })
    } catch (error) {
      // Never fail the provider over a busy panel port — but leave a trace in the
      // host log so a dead entry button is diagnosable instead of silent.
      try { console.warn(`[modelscope] 面板服务未启动（端口 ${PANEL_PORT}）：${String(error?.message || error).slice(0, 160)}`) } catch {}
      panel = null
    }
  }
  __test.panel = () => panel

  return {
    config(config) {
      // A synchronous hook has no catch above it: a null argument would throw
      // straight out of the plugin. The host always passes an object; tolerate
      // anything else rather than escape.
      if (!isRecord(config)) config = {}
      if (!isRecord(config.provider)) config.provider = {}
      const previous = isRecord(config.provider[PROVIDER_ID]) ? config.provider[PROVIDER_ID] : {}
      const previousModels = isRecord(previous.models) ? previous.models : {}
      config.provider[PROVIDER_ID] = {
        ...previous,
        name: previous.name || PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: API_BASE,
        // Static fallback set: the full measured live catalog, so a dynamic
        // catalog outage still leaves every reachable model available. User
        // customizations (previousModels) win over the plugin-provided entries.
        models: {
          ...Object.fromEntries(LIVE_MODELS.map((id) => [id, modelEntry(id)])),
          ...previousModels,
        },
      }
    },
    auth: {
      provider: PROVIDER_ID,
      maxConcurrency: 1,
      // No option toggles: the provider dialog's actions live in the panel
      // (magpie.panels, slot provider) as real click buttons. Daily automation
      // keeps its built-in defaults (5 likes/day, automatic target pool).
      options: [],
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
            // A broken auth store is a runtime failure, not a rejected key:
            // reporting 401 would make the gateway sign the account out.
            try { token = tokenOf(await getAuth()) } catch (error) {
              return Response.json({ error: { message: safeError(error), type: "api_error" } }, { status: 503 })
            }
            if (!token) return errorResponse("ModelScope Access Token 缺失或格式无效")
            // Header construction happens BEFORE the transport try below, and
            // `new Headers`/`set` throw a TypeError on a malformed name or value
            // (a caller passing "x-probe: bad\nvalue"). Uncaught, that rejects
            // loader.fetch and takes the host down — the same failure class as
            // an escaping transport rejection, so it must leave as a Response.
            // 400 is right: the request itself is unusable, not the upstream.
            let headers
            try {
              headers = new Headers(reqInput instanceof Request ? reqInput.headers : undefined)
              new Headers(init.headers).forEach((value, key) => headers.set(key, value))
              headers.set("Authorization", `Bearer ${token}`)
              // The body is rebuilt by fetch from init/Request. A stale length or
              // encoding from the caller would make the upstream read a wrong
              // number of bytes (400/411/hang); let the runtime compute it.
              headers.delete("content-length")
              headers.delete("content-encoding")
            } catch (error) {
              return Response.json({ error: { message: safeError(error), type: "invalid_request" } }, { status: 400 })
            }
            // TTFB guard: abort the underlying fetch if headers never arrive, so
            // a dead connection cannot hold the single concurrency slot.
            const ctrl = new AbortController()
            const linkAbort = () => ctrl.abort()
            // The caller's signal may live on init or on the Request itself
            // (the SDK passes a Request); ignoring either leaks a cancelled
            // call straight through to the upstream account.
            // Only addEventListener is required here. Requiring removeEventListener
            // too would SILENTLY drop a signal that lacks it: the call would then
            // ignore cancellation entirely and run to the TTFB cap. Removal is
            // best-effort instead — the listener is registered `once`, so a failed
            // removal leaves at most one inert listener, never a leak worth losing
            // cancellation over.
            const callerSignals = [init.signal, reqInput instanceof Request ? reqInput.signal : null].filter((s) => s && typeof s.addEventListener === "function")
            const alreadyAborted = () => callerSignals.some((s) => s.aborted)
            const callerSignal = mergeSignals(callerSignals)
            if (alreadyAborted()) return Response.json({ error: { message: "请求已取消" } }, { status: 499 })
            // This is still outside the outer try. A signal whose addEventListener
            // exists but throws must not turn the hook into a rejected promise;
            // the TTFB timer and alreadyAborted() keep the call bounded regardless.
            try { callerSignal?.addEventListener("abort", linkAbort, { once: true }) } catch {}
            let timedOut = false
            const ttfbTimer = setTimeout(() => { timedOut = true; ctrl.abort() }, TTFB_MS)
            // Called from normal returns AND from inside the catch below, so it
            // must never throw: a throw here has no outer handler left.
            const settleGuards = () => {
              clearTimeout(ttfbTimer)
              try { callerSignal?.removeEventListener?.("abort", linkAbort) } catch {}
            }
            // Everything past the URL/auth guards runs inside one outer catch.
            // A transport rejection (DNS/TLS/ECONNRESET/dead proxy) escaping as
            // a rejected promise takes the whole plugin host down with it, so
            // every failure below must leave as a Response instead.
            try {
              let response
              try {
                response = await fetch(reqInput, { ...init, headers, signal: ctrl.signal })
              } catch (error) {
                // Cancellation and first-byte timeout keep their own codes;
                // anything else falls through to the outer catch and is
                // normalised to 502 upstream_reset.
                if (alreadyAborted()) {
                  settleGuards()
                  return Response.json({ error: { message: "请求已取消" } }, { status: 499 })
                }
                if (timedOut) {
                  settleGuards()
                  return Response.json({ error: { message: "ModelScope 首字节超时" } }, { status: 504 })
                }
                throw error
              }
              settleGuards()
              const ct = response.headers.get("content-type") || ""
              const isSSE = ct.includes("text/event-stream") && response.body
              let body = response.body
              if (isSSE) body = idleWatchSSE(body, SSE_IDLE_MS, () => ctrl.abort())
              // A JSON body that stalls after its headers would hold the single
              // concurrency slot with no timer at all; any byte counts as progress.
              else if (body) body = idleWatchBody(body, TTFB_MS, () => ctrl.abort(), () => true, NON_STREAM_TOTAL_MS)
              // After headers the fetch promise has settled, so only the plugin can
              // still tear the body down when the caller walks away (V2).
              if (body && callerSignal) {
                const detach = () => callerSignal.removeEventListener("abort", linkAbort)
                body = cancellableBody(body, callerSignal, detach)
              }
              // Upstream 429 carries no Retry-After (measured 2026-12-11); the
              // gateway needs one to back off. Injected AFTER the body guards so a
              // stalling 429 body is still watched and still cancellable.
              if (response.status === 429 && !response.headers.get("retry-after")) {
                const h = new Headers(response.headers)
                h.set("retry-after", "30")
                return new Response(body, { status: response.status, statusText: response.statusText, headers: h })
              }
              if (isSSE) return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
              if (body !== response.body) return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
              return response
            } catch (error) {
              settleGuards()
              if (alreadyAborted() || isAbort(error)) return Response.json({ error: { message: "请求已取消" } }, { status: 499 })
              if (timedOut) return Response.json({ error: { message: "ModelScope 首字节超时" } }, { status: 504 })
              return Response.json({ error: { message: safeError(error), type: "upstream_reset" } }, { status: 502 })
            }
          },
        }
      },
      // Contract third argument is {signal, printOnly, asked}; `= {}` alone
      // would still throw on an explicit null. The signal is the host's
      // cancellation — ignoring it let a dismissed card keep sweeping both
      // sites, walking ledger pages and firing the login/info write.
      async usage(getAuth, _provider, opts = {}) {
        const signal = opts?.signal ?? null
        // The host abandons this refresh when it aborts; answering with an
        // object (never rejecting) keeps the quota card's promise safe. No
        // fields: there is nothing truthful to report about a read that never
        // happened, and the host discards it.
        if (signal?.aborted) return { signIn: "kept" }
        let token = ""
        try { token = tokenOf(await getAuth()) } catch (error) { return { error: safeError(error) } }
        if (!token) return { error: "请登录并填写 ModelScope ms- 访问令牌", signIn: "kept" }
        try {
          const data = await lockAndRefresh(getAuth, token, async (fresh) => {
            try {
              const d = await readSiteData(fresh, fetch, signal)
              if (d.rotated) await persistRotation(getAuth, d.rotated, fresh, fetch, signal)
              return d
            } catch (e) {
              if (e?.rotated) await persistRotation(getAuth, e.rotated, fresh, fetch, signal).catch(() => {})
              throw e
            }
          })
          const { rotated, ...usage } = data
          if (cardActions) usage.actions = [{ id: "checkin", label: `立即签到+喜欢${CARD_LIKE_TARGET}次` }]
          return usage
        } catch (error) {
          // A cancelled refresh is not an account failure: report the neutral
          // cancel state so the card is not stamped with an upstream error.
          if (isCancelled(error)) return { signIn: "kept" }
          return { error: safeError(error, token), ...(error?.signIn ? { signIn: error.signIn } : {}) }
        }
      },
      async checkin(getAuth) {
        let token = ""
        // A broken credential store is a failure to act, not an ineligible
        // account: "ineligible" would tell the host to stop offering sign-in.
        try { token = tokenOf(await getAuth()) } catch (error) { return { outcome: "failed", message: safeError(error) } }
        if (!token) return { outcome: "ineligible", message: "请先配置 ModelScope ms- 访问令牌" }
        try {
          return await lockAndRefresh(getAuth, token, (fresh) => checkinCore(getAuth, fresh))
        } catch (error) {
          // The contract wants an answer object, not a bare rejection (the hop
          // cap and any unexpected throw both land here).
          return { outcome: "failed", message: safeError(error, token) }
        }
      },
      async action(getAuth, _provider, opts = {}) {
        // `= {}` only catches undefined; a null third argument would fail the
        // destructuring before any try. Every other hook returns an object on
        // failure, so this one must not reject over its own arguments.
        const { id, signal } = opts ?? {}
        if (id !== "checkin") return { message: "未知操作" }
        let token = ""
        try { token = tokenOf(await getAuth()) } catch (error) { return { message: safeError(error) } }
        if (!token) return { message: "请先配置 ModelScope ms- 访问令牌" }
        try {
          // The host's abort must reach the task run, or a dismissed card keeps
          // liking models in the background.
          // One press does the whole day: at least CARD_LIKE_TARGET likes, or the
          // user's larger auto_likes setting; the site's today_remain still caps it.
          // An explicit auto_likes=0 stays off — the button must not like behind a
          // switched-off option.
          const configured = likeCountOption(input, 5)
          const likes = configured === 0 ? 0 : Math.max(CARD_LIKE_TARGET, configured)
          const result = await lockAndRefresh(getAuth, token, (fresh) => checkinCore(getAuth, fresh, fetch, signal ?? null, likes))
          return { message: result.message || result.outcome }
        } catch (error) {
          return { message: safeError(error, token) }
        }
      },
    },
    provider: {
      id: PROVIDER_ID,
      async models(_provider, { auth } = {}) {
        // The public catalog is public, so an invalid stored key must
        // not shrink the answer to one model — and a fallback always carries the
        // fell-back marker, or the host caches the floor as a live success.
        if (auth && !tokenOf(auth)) return Object.assign(liveFallback(), { [FELL_BACK]: true })
        try {
          return await cachedCatalog()
        } catch (error) {
          // Full measured live set as fallback, marked so the host knows the
          // vendor was not reached (and does not cache it as a success).
          const fallback = error?.fallback || liveFallback()
          return Object.assign(fallback, { [FELL_BACK]: true })
        }
      },
    },
  }
}

// Object export only: magpie treats exported functions as plugin entry points.
export const __test = {
  tokenOf, okEnvelope, duplicateOf, catalogFrom, todayCN, datePart, parseBeijingTime, likeCountOption,
  amountOf, summarize, safeError, modelEntry, cookieJarFrom, parseSetCookie,
  listOf, optionOf, runTasks, unauthorizedOf, ruleMapOf, earnedOf, likeCandidates,
  numeric, readRules, readLedger, requestJson,
  readStarred, markStarred, liveFallback, cachedCatalog, resetCatalogCache, resetLikePool, validModelId, modelPath, likePoolIds,
  confirmSpentToken,
  idleWatchSSE, idleWatchBody, withAccountLock, readStoredToken, readStoredAuth, nameFromInfo, readUserName, readSiteData, mergeSignals,
  startPanelServer, PANEL_PORT, PANEL_SERVICE,
  PROVIDER_ID, API_BASE, DEFAULT_MODEL, DEFAULT_LIKE_MODELS, LIVE_MODELS, LIVE_MODEL_SET,
  REASONING_MODELS, CONTEXT_MAP, RATE_MAP, DUPLICATE_CODE, FELL_BACK, starredFile, TTFB_MS, SSE_IDLE_MS,
  NON_STREAM_TOTAL_MS, VERSION, PROVIDER_NAME,
  setRequestTimeout: (ms) => { requestTimeoutMs = Math.max(1, Number(ms) || REQUEST_TIMEOUT_MS) },
  resetRequestTimeout: () => { requestTimeoutMs = REQUEST_TIMEOUT_MS },
  setLikePacing: (ms) => { likePacingMs = Math.max(0, Number(ms) || 0) },
  resetLikePacing: () => { likePacingMs = LIKE_PACING_MS },
  errorResponse,
}
export default MsmoliPlusPlugin
