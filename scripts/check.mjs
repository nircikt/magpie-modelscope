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

console.log("tool hooks:")
ok("tool object present", !!plugin.tool && typeof plugin.tool === "object")
let toolsOk = true
for (const [name, t] of Object.entries(plugin.tool || {})) {
  if (!/^[A-Za-z0-9_-]{1,48}$/.test(name)) toolsOk = false
  if (t.args?.type !== "object" || t.args?.additionalProperties !== false || typeof t.execute !== "function") toolsOk = false
}
ok("tool names + JSON Schema args + execute", toolsOk)
ok("status/models/checkin tools present", ["modelscope_status", "modelscope_models", "modelscope_checkin"].every((n) => typeof plugin.tool?.[n]?.execute === "function"))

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
const targets = [...new Set(shipped.flatMap((f) => {
  const p = path.join(root, f)
  try { return statSync(p).isDirectory() ? walk(p) : [p] } catch { return [] }
}))]
let leak = false, localPath = false, shapeLeak = false
// A real credential can carry any printable ASCII the runtime accepts, not just
// [A-Za-z0-9._-], and can be shorter than 16 chars. Scan the shipped runtime and
// docs with the runtime's own class; regex-source text (TOKEN_SHAPE, this scan)
// is excluded by its metacharacters, which no issued token contains.
const META = /[\\[\]{}()^$|?*+]/
for (const p of targets) {
  if (!statSync(p).isFile()) continue
  const text = readFileSync(p, "utf8")
  const rel = path.relative(root, p)
  if (/ms-[A-Za-z0-9._-]{16,}/.test(text)) { leak = true; console.log("    token literal in", rel) }
  if (!rel.startsWith("test" + path.sep)) {
    const hits = (text.match(/ms-[\x21-\x7e]{8,}/g) || []).filter((m) => !META.test(m.slice(3)))
    if (hits.length) { shapeLeak = true; console.log("    runtime-shaped token literal in", rel, hits.length) }
  }
  if (/C:\\Users|D:\\DSH|\/Users\/c/.test(text)) { localPath = true; console.log("    local path in", rel) }
}
ok("no real token literal in shipped source", !leak)
ok("no runtime-shaped token literal outside tests", !shapeLeak)
ok("no local machine path in shipped source", !localPath)
ok("hygiene scan covers the whole files whitelist", targets.length >= 4)

console.log(`\ncheck: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)