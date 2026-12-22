// Delivery self-check: dynamic-import truth assertions + manifest/icon validity
// + no local paths / real tokens in shipped source. Run: node scripts/check.mjs
import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync, rmSync } from "node:fs"
import path from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

// Checks must never read or write the user's real starred memory / auth store:
// a stateful check passes once and then fails on every later run (the sweep
// probe's targets would already be marked starred).
const checkState = mkdtempSync(path.join(tmpdir(), "msmoli-check-"))
process.env.MODELSCOPE_STATE_DIR = checkState
process.env.MODELSCOPE_AUTH_FILE = path.join(checkState, "plugin-auth.json")
writeFileSync(process.env.MODELSCOPE_AUTH_FILE, "{}", "utf8")

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
let pass = 0, fail = 0
const ok = (name, cond) => { if (cond) { pass++; console.log("  ✓", name) } else { fail++; console.log("  ✗", name) } }

const mod = await import("../index.mjs")
const factory = mod.default
const T = mod.__test
const plugin = await factory({})
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"))

console.log("version:")
ok("runtime VERSION equals package.json version", T.VERSION === pkg.version)
ok("runtime VERSION is semver", /^\d+\.\d+\.\d+$/.test(T.VERSION))
ok("package version is semver", /^\d+\.\d+\.\d+$/.test(pkg.version))

console.log("contract:")
ok("single default factory export", typeof factory === "function")
// Exactly one function export: a second named function export is read by magpie
// as another plugin entry point.
const fnExports = Object.entries(mod).filter(([, v]) => typeof v === "function").map(([k]) => k)
ok("no extra function export besides default", fnExports.length === 0 || (fnExports.length === 1 && fnExports[0] === "default"))
ok("fell-back marker is the shared global Symbol", T.FELL_BACK === Symbol.for("magpie.fellBack"))
ok("config is function", typeof plugin.config === "function")
ok("auth.loader is function", typeof plugin.auth?.loader === "function")
ok("auth.usage is function", typeof plugin.auth?.usage === "function")
ok("auth.checkin is function", typeof plugin.auth?.checkin === "function")
ok("provider.models is function", typeof plugin.provider?.models === "function")
ok("provider id stable", plugin.provider.id === "msmoli-plus" && plugin.auth.provider === "msmoli-plus")
ok("maxConcurrency 1", plugin.auth.maxConcurrency === 1)
ok("api method present", plugin.auth.methods?.[0]?.type === "api")

console.log("config static model (unlogged):")
const cfg = { provider: {} }
plugin.config(cfg)
const entry = cfg.provider["msmoli-plus"]
ok("static model present without login", !!entry.models[T.DEFAULT_MODEL])
ok("static fallback covers every measured live model", T.LIVE_MODELS.every((id) => !!entry.models[id]))
ok("TTFB watchdog precedes tool host timeout", T.TTFB_MS < 55000)
ok("api base official origin", new URL(entry.api).origin === "https://api-inference.modelscope.cn")
ok("modalities + capabilities both shaped", !!entry.models[T.DEFAULT_MODEL].modalities && !!entry.models[T.DEFAULT_MODEL].capabilities)
ok("reasoning declared for measured model", T.modelEntry("Qwen/Qwen4-35B-A3B").capabilities.reasoning === true)
ok("no legacy apiId field", T.modelEntry(T.DEFAULT_MODEL).apiId === undefined)
// Without `rate` the picker draws no multiplier badge; the host's rateOf keeps
// only finite numbers > 0. Checking "is it one of 0.5/1/2" alone would let a
// wrong-but-plausible tier pass, so compare against the recorded vendor answer.
const rateEvidence = JSON.parse(readFileSync(path.join(root, "test/fixtures/model-rates.json"), "utf8")).models
ok("every live model declares the vendor's recorded magicube rate", T.LIVE_MODELS.every((id) =>
  entry.models[id]?.rate === rateEvidence[id]?.EstimatedMagicGrainCost && entry.models[id]?.rate > 0))
ok("an unmeasured model declares no rate at all", T.modelEntry("someone/NotMeasured-999B").rate === undefined)
// The exposed set is a measured claim. The committed evidence file is refreshed
// only by scripts/measure-models.mjs; a retired/throttled id in LIVE_MODELS
// fails here instead of failing in a user's chat.
const avail = JSON.parse(readFileSync(path.join(root, "test/fixtures/model-availability.json"), "utf8"))
ok("every exposed model is measured live", T.LIVE_MODELS.every((id) => avail.results[id]?.class === "live"))
ok("measured live set equals the exposed set", [...avail.live].sort().join() === [...T.LIVE_MODELS].sort().join())
ok("default model is measured live", avail.live.includes(T.DEFAULT_MODEL))
ok("retired models are not exposed", !T.LIVE_MODELS.some((id) => ["unavailable", "throttled", "no_access"].includes(avail.results[id]?.class)))
ok("every exposed model carries a measured context window", T.LIVE_MODELS.every((id) => T.CONTEXT_MAP[id] > 0))

console.log("loader truth:")
const CHECK_TOKEN = "ms-" + "check-token"
const hook = await plugin.auth.loader(async () => ({ type: "api", key: CHECK_TOKEN }))
ok("loader baseURL", hook.baseURL === T.API_BASE)
const orig = globalThis.fetch
let seenAuth = ""
globalThis.fetch = async (_i, init) => { seenAuth = new Headers(init.headers).get("authorization"); return new Response("ok", { status: 200 }) }
try {
  await hook.fetch(`${T.API_BASE}/chat/completions`, { method: "POST", body: "{}" })
  ok("loader injects bearer", seenAuth === `Bearer ${CHECK_TOKEN}`)
  const blocked = await hook.fetch("https://evil.invalid/x", {})
  ok("loader blocks foreign host", blocked.status === 403)
} finally { globalThis.fetch = orig }
const bare = await factory({})
const bareHook = await bare.auth.loader(async () => null)
const unauth = await bareHook.fetch(`${T.API_BASE}/chat/completions`, { method: "POST", body: "{}" })
const unauthBody = await unauth.json().catch(() => null)
ok("unauthenticated loader: 401 + X-Magpie-Sign-In: expired + sign_in_required", unauth.status === 401 && unauth.headers.get("x-magpie-sign-in") === "expired" && unauthBody?.error?.code === "sign_in_required")

console.log("model capabilities:")
ok("measured context filled", T.modelEntry("Qwen/Qwen3.8-27B").limit.context === 262144)
ok("unknown context stays 0 (no guess)", T.modelEntry("unknown/Model").limit.context === 0)
ok("five-class capability booleans", typeof T.modelEntry(T.DEFAULT_MODEL).capabilities.input.image === "boolean")
ok("both top-level tool spellings (dynamic toolcall / static tool_call)", T.modelEntry(T.DEFAULT_MODEL).toolcall === true && T.modelEntry(T.DEFAULT_MODEL).tool_call === true)

console.log("agent surface:")
ok("no agent tool hooks exposed", plugin.tool === undefined && !("tool" in plugin))
ok("no MCP declarations in the plugin object", !Object.keys(plugin).some((k) => /mcp/i.test(k)))

console.log("card sweep:")
const optKeys = (plugin.auth.options ?? []).map((o) => o.key)
ok("no option toggles: actions live in the provider panel", optKeys.length === 0)
const manifest0 = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"))
ok("provider-slot panel declared", (manifest0.magpie?.panels ?? []).some((p) => p.slot === "provider" && p.file === "./ui/panel.html"))
const shellHtml = readFileSync(path.join(root, "ui/panel.html"), "utf8")
ok("shell loads the host bridge and external logic", shellHtml.includes("_magpie/bridge.js") && shellHtml.includes("panel.js"))
ok("shell carries the truthful sign-in + like entry button", shellHtml.includes("立即签到 + 喜欢10次") && !shellHtml.includes("自动签到"))
const shellJs = readFileSync(path.join(root, "ui/panel.js"), "utf8")
ok("shell rescues itself with a script-free redirect when the bridge never runs",
  /id="bridge-fallback"[^>]*http-equiv="refresh"[^>]*localhost:3510/.test(shellHtml) &&
  shellJs.includes("bridge-fallback") && shellJs.includes("rescue?.remove()"))
ok("shell clicks navigate to the loopback service", shellJs.includes("localhost:3510") && shellJs.includes("?run="))
ok("shell port matches PANEL_PORT", shellJs.includes(`localhost:${T.PANEL_PORT}/`))
const svcSrc = readFileSync(path.join(root, "src/panel-server.mjs"), "utf8")
ok("panel service binds loopback only", svcSrc.includes('"127.0.0.1"') && svcSrc.includes('"::1"') && !svcSrc.includes("0.0.0.0"))
ok("loopback service exposes only the like action", svcSrc.includes('action !== "likes"') && !svcSrc.includes('action === "checkin"'))
ok("panel answers opaque-origin CORS and preflight before the nonce gate", svcSrc.includes('"access-control-allow-origin": origin || "null"') && svcSrc.includes("OPTIONS") && svcSrc.includes('"access-control-allow-headers"'))
ok("panel gates reads and writes behind the same nonce", (svcSrc.match(/x-panel-nonce"\] !== nonce/g) || []).length >= 2)
ok("panel page copy discloses the sign-in side effect", svcSrc.includes("一次点击 = 签到 + 喜欢"))
ok("panel scripts use a per-response nonce, never unsafe-inline", svcSrc.includes("cspFor(scriptNonce)") && !/script-src 'unsafe-inline'/.test(svcSrc))
ok("panel hands off across versions by service marker, not exact version", svcSrc.includes("sameService(current)") && !svcSrc.includes("h?.version === version"))
ok("panel page negotiates a compact height and never parks at 620", svcSrc.includes("ResizeObserver") && svcSrc.includes("lastSize") && !shellJs.includes("post(620)"))
ok("panel page says hello itself (host marks a silent panel broken after 10 s)",
  /method: "hello"/.test(svcSrc) && svcSrc.includes('parent.postMessage({ magpie: 1, id: 1, method: "hello" }'))
// One press of the card button must sweep the day's quota, not one like per
// press. The mock site caps remaining at 3, so a correct sweep fires 3 PUTs
// even though auto_likes is 1.
const sweepFetch = globalThis.fetch
let sweepPuts = 0
const sweepJson = (v) => new Response(JSON.stringify(v), { status: 200 })
globalThis.fetch = async (url, init = {}) => {
  if (url.endsWith("/login/info")) return sweepJson({ success: true })
  if (url.endsWith("/earn/rules")) return sweepJson({ success: true, data: [{ rule_key: "interaction_like", today_remain: 3, today_used: sweepPuts, amount: 2 }] })
  if (url.includes("/transactions")) return sweepJson({ success: true, data: { records: [], total: 0, page_size: 50 } })
  if (url.endsWith("/balance")) return sweepJson({ success: true, data: { available_balance: 5 } })
  if (url.includes("/stars") && init.method === "PUT") { sweepPuts++; return sweepJson({ Code: 200, Success: true }) }
  return sweepJson({ success: true, data: {} })
}
try {
  const cp = await factory({ magpie: { cardActions: true, option: (_p, k) => (k === "auto_likes" ? 1 : k === "like_models" ? "Qwen/Card-A,Qwen/Card-B,Qwen/Card-C,Qwen/Card-D" : null) } })
  const u = await cp.auth.usage(async () => ({ type: "api", key: "ms-" + "check-card" }), null, {})
  ok("card action label announces the ten-like sweep", /10次/.test(u.actions?.[0]?.label || ""))
  await cp.auth.action(async () => ({ type: "api", key: "ms-" + "check-card" }), null, { id: "checkin" })
  ok("one card press sweeps the site's remaining quota", sweepPuts === 3)
} finally { globalThis.fetch = sweepFetch }

console.log("panel behavior (real HTTP on an ephemeral loopback port):")
const ps = await T.startPanelServer({ port: 0, version: "check", run: async () => ({ outcome: "claimed", message: "ok" }), state: () => ({ message: "private-last-run" }) })
try {
  const base = `http://127.0.0.1:${ps.port}`
  const noNonce = await fetch(base + "/api/state", { headers: { origin: "null" } })
  ok("opaque-origin state read without nonce is refused", noNonce.status === 403 && !(await noNonce.text()).includes("private-last-run"))
  const withNonce = await fetch(base + "/api/state", { headers: { origin: "null", "x-panel-nonce": ps.nonce } })
  ok("opaque-origin state read with nonce passes", withNonce.status === 200 && (await withNonce.json()).message === "private-last-run")
  const pre = await fetch(base + "/api/run", { method: "OPTIONS", headers: { origin: "null", "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-panel-nonce" } })
  ok("preflight from the opaque host iframe passes", pre.status === 204 && pre.headers.get("access-control-allow-origin") === "null")
  const pageRes = await fetch(base + "/")
  const csp = pageRes.headers.get("content-security-policy") || ""
  ok("page CSP uses a script nonce", /script-src 'nonce-[A-Za-z0-9+/=]+'/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp))
} finally { await ps.close() }

console.log("panel parity + rotation record:")
const ORIG_KEY = "ms-" + "check-panel-orig"
const ROT_KEY = "ms-" + "check-panel-rotated"
writeFileSync(process.env.MODELSCOPE_AUTH_FILE, JSON.stringify({ "msmoli-plus": { type: "api", key: ORIG_KEY, email: "acct@example.test", metadata: { plan: "free" } } }), "utf8")
let offPuts = 0, loginHits = 0, savedRec = null
const panelFetch = async (url, init = {}) => {
  const u = String(url)
  const okJson = (v, extra = {}) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json", ...extra } })
  if (u.endsWith("/login/info")) { loginHits++; return okJson({ success: true, data: { Name: "checker" } }, { "set-cookie": `m_session_id=${ROT_KEY}; Path=/; HttpOnly` }) }
  if (u.endsWith("/earn/rules")) return okJson({ success: true, data: [{ rule_key: "interaction_like", today_remain: 10, today_used: 0, amount: 2 }] })
  if (u.includes("/balance")) return okJson({ success: true, data: { available_balance: 5 } })
  if (u.includes("/transactions")) return okJson({ success: true, data: { records: [], total: 0, page_size: 50 } })
  if (u.includes("/stars") && init.method === "PUT") { offPuts++; return okJson({ Code: 200, Success: true }) }
  return okJson({ success: true, data: {} })
}
const panelFetchOrig = globalThis.fetch
globalThis.fetch = panelFetch
try {
  await factory({ magpie: { option: () => 0 } })
  const off = await T.panelRun(null)
  ok("panel respects auto_likes=0 like the card button", off.outcome === "claimed" && offPuts === 0 && loginHits >= 1)
  offPuts = 0
  await factory({ client: { auth: { set: async (a) => { savedRec = a } } }, magpie: { option: (_p, k) => (k === "auto_likes" ? 1 : k === "like_models" ? "Qwen/Check-Target" : null) } })
  const rotated = await T.panelRun(null)
  ok("panel run rotates the session and reports claimed", rotated.outcome === "claimed" && offPuts >= 1)
  ok("panel rotation writes back the full record (no field loss)", savedRec?.key === ROT_KEY && savedRec?.email === "acct@example.test" && savedRec?.metadata?.plan === "free" && savedRec?.type === "api")
} finally { globalThis.fetch = panelFetchOrig }

console.log("manifest:")
ok("type module", pkg.type === "module")
ok("main == exports", pkg.main === pkg.exports)
ok("icon present", typeof pkg.magpie?.icon === "string" && pkg.magpie.icon.length > 0)
ok("version semver", /^\d+\.\d+\.\d+$/.test(pkg.version))

console.log("source hygiene:")
// Scan every file the manifest actually ships, not just the four headlines:
// test/ and scripts/ go out too, and a token pasted there leaks just as well.
const shipped = [...new Set(["index.mjs", "package.json", "README.md", "tasks.html", ...(pkg.files || [])])]
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  if (e.isDirectory()) return e.name === "node_modules" || e.name === ".git" ? [] : walk(p)
  return /\.(mjs|js|json|md|html|css|svg|txt)$/.test(e.name) ? [p] : []
})
// A whitelisted path that does not resolve must FAIL, not be silently skipped:
// shipping less than the manifest claims is itself a delivery defect.
const coverage = []
const targets = [...new Set(shipped.flatMap((f) => {
  const p = path.join(root, f)
  let st
  try { st = statSync(p) } catch { coverage.push([f, 0]); return [] }
  const list = st.isDirectory() ? walk(p) : [p]
  coverage.push([f, list.length])
  return list
}))]
let leak = false, localPath = false, shapeLeak = false
// A real credential can carry any printable ASCII the runtime accepts, not just
// [A-Za-z0-9._-], and can be shorter than 16 chars. Scan EVERY shipped file with
// the runtime's own class — test/ ships too (pkg.files), so exempting it let a
// short or punctuation-bearing pasted token pass the gate. Fixtures stay clean
// by splitting the prefix ("ms-" + "…"): the space breaks the printable run.
// Regex-source text (TOKEN_SHAPE, this scan) is excluded by its metacharacters.
const META = /[\\[\]{}()^$|?*+]/
for (const p of targets) {
  if (!statSync(p).isFile()) continue
  const text = readFileSync(p, "utf8")
  const rel = path.relative(root, p)
  if (/ms-[A-Za-z0-9._-]{16,}/.test(text)) { leak = true; console.log("    token literal in", rel) }
  const hits = (text.match(/ms-[\x21-\x7e]{8,}/g) || []).filter((m) => !META.test(m.slice(3)))
  if (hits.length) { shapeLeak = true; console.log("    runtime-shaped token literal in", rel, hits.length) }
  if (/C:\\Users|D:\\DSH|\/Users\/c/.test(text)) { localPath = true; console.log("    local path in", rel) }
}
ok("no real token literal in shipped source", !leak)
ok("no runtime-shaped token literal in any shipped file", !shapeLeak)
ok("no local machine path in shipped source", !localPath)
// Per-entry coverage, not a headcount: a missing whitelisted path must fail.
const uncovered = coverage.filter(([, n]) => n === 0).map(([f]) => f)
if (uncovered.length) console.log("    whitelisted paths not scanned:", uncovered.join(", "))
ok("every whitelisted path exists and is scanned", uncovered.length === 0)

console.log(`\ncheck: ${pass} passed, ${fail} failed`)
try { rmSync(checkState, { recursive: true, force: true }) } catch { /* temp cleanup is best-effort */ }
process.exit(fail ? 1 : 0)
