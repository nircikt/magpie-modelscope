// Delivery self-check: dynamic-import truth assertions + manifest/icon validity
// + no local paths / real tokens in shipped source. Run: node scripts/check.mjs
import { readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
let pass = 0, fail = 0
const ok = (name, cond) => { if (cond) { pass++; console.log("  ✓", name) } else { fail++; console.log("  ✗", name) } }

const mod = await import("../index.mjs")
const factory = mod.default
const T = mod.__test
const plugin = await factory({})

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

console.log("model capabilities:")
ok("measured context filled", T.modelEntry("Qwen/Qwen3.8-27B").limit.context === 262144)
ok("unknown context stays 0 (no guess)", T.modelEntry("unknown/Model").limit.context === 0)
ok("five-class capability booleans", typeof T.modelEntry(T.DEFAULT_MODEL).capabilities.input.image === "boolean")
ok("both top-level tool spellings (dynamic toolcall / static tool_call)", T.modelEntry(T.DEFAULT_MODEL).toolcall === true && T.modelEntry(T.DEFAULT_MODEL).tool_call === true)

console.log("agent surface:")
ok("no agent tool hooks exposed", plugin.tool === undefined && !("tool" in plugin))
ok("no MCP declarations in the plugin object", !Object.keys(plugin).some((k) => /mcp/i.test(k)))

console.log("manifest:")
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"))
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
  return /\.(mjs|js|json|md|html|svg|txt)$/.test(e.name) ? [p] : []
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
process.exit(fail ? 1 : 0)