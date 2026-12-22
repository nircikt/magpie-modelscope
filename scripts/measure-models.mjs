#!/usr/bin/env node
// Model availability measurement for the ModelScope provider plugin.
//
// The plugin exposes a measured set (LIVE_MODELS in index.mjs) because the
// vendor's public /v1/models catalog lists many ids this account cannot call
// ("has no provider supported"). That set decays as the vendor retires and
// adds models, so this script re-measures it on demand and prints (or writes)
// a JSON evidence file:
//
//   node scripts/measure-models.mjs                    # measure the whole catalog, print JSON
//   node scripts/measure-models.mjs --out measured.json
//   node scripts/measure-models.mjs --only Qwen/Qwen3.8-27B,deepseek-ai/DeepSeek-V4.1-Flash-1017
//   node scripts/measure-models.mjs --no-vendor        # skip rate/context lookups
//
// What it does (bounded, sequential, read-only apart from the minimal chat call):
//   1. GET  /v1/models                                (public catalog)
//   2. POST /v1/chat/completions  max_tokens 4        (one tiny call per id, spaced)
//   3. for live ids: vendor list_model_providers      (rate evidence)
//                    vendor repo config.json          (context window evidence)
//
// It never edits index.mjs. Review the output, then update LIVE_MODELS /
// CONTEXT_MAP / RATE_MAP and test/fixtures/model-rates.json accordingly.
import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

const API = "https://api-inference.modelscope.cn/v1"
const SITE = "https://modelscope.cn"
const rawArgs = process.argv.slice(2)
const args = {}
for (let i = 0; i < rawArgs.length; i++) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(rawArgs[i])
  if (!m) continue
  if (m[2] !== undefined) args[m[1]] = m[2]
  else if (rawArgs[i + 1] !== undefined && !rawArgs[i + 1].startsWith("--")) args[m[1]] = rawArgs[++i]
  else args[m[1]] = true
}
const spacingMs = Math.max(0, Number(args.spacing ?? 7000) || 0)
const retryWaitMs = Math.max(0, Number(args["retry-wait"] ?? 30000) || 0)
const timeoutMs = Math.max(1000, Number(args.timeout ?? 30000) || 30000)
const token = (() => {
  if (process.env.MODELSCOPE_TOKEN) return String(process.env.MODELSCOPE_TOKEN).trim()
  const file = String(process.env.MODELSCOPE_AUTH_FILE ?? "").trim() || path.join(homedir(), ".config", "magpie", "plugin-auth.json")
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"))
    for (const [k, v] of Object.entries(raw)) {
      if ((k === "msmoli-plus" || k.startsWith("msmoli-plus#")) && typeof v?.key === "string" && v.key.trim()) return v.key.trim()
    }
  } catch { /* fall through */ }
  return ""
})()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const stamp = () => new Date().toISOString()
const log = (...a) => { if (!args.quiet) console.error(...a) }

async function getCatalog() {
  const res = await fetch(`${API}/models`, { signal: AbortSignal.timeout(timeoutMs) })
  const body = await res.json().catch(() => null)
  if (!res.ok || !Array.isArray(body?.data)) throw new Error(`catalog HTTP ${res.status}`)
  return body.data.map((r) => (typeof r?.id === "string" ? r.id.trim() : "")).filter(Boolean)
}

async function chat(id) {
  const started = Date.now()
  let res
  try {
    res = await fetch(`${API}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: id, messages: [{ role: "user", content: "ok" }], max_tokens: 4, stream: false }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    return { status: 0, ms: Date.now() - started, class: "network", error: String(error?.message || error).slice(0, 160) }
  }
  const text = await res.text()
  let body = null
  try { body = JSON.parse(text) } catch { /* non-JSON */ }
  const err = String(body?.error?.message ?? (res.ok ? "" : text.slice(0, 200)))
  let klass
  if (res.ok) klass = "live"
  else if (res.status === 429) klass = "throttled"
  else if (/has no provider supported|not found|does not exist|not exist|unsupported model|invalid model/i.test(err)) klass = "unavailable"
  else if (res.status === 401 || res.status === 403) klass = "no_access"
  else klass = "error"
  return {
    status: res.status, ms: Date.now() - started, class: klass,
    ...(err ? { error: err.slice(0, 160) } : {}),
    ...(body?.choices ? { answered: body.choices.length > 0 } : {}),
  }
}

async function vendorRate(id) {
  try {
    const res = await fetch(`${SITE}/api/v1/inference/list_model_providers?ModelId=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    const body = await res.json().catch(() => null)
    const list = body?.Data?.Providers ?? body?.data?.Providers ?? null
    const p = Array.isArray(list) ? list.find((x) => String(x?.Name || "").toLowerCase() === "modelscope") : null
    if (!p || !Number.isFinite(Number(p.EstimatedMagicGrainCost))) return null
    return { CostTier: String(p.CostTier ?? ""), EstimatedMagicGrainCost: Number(p.EstimatedMagicGrainCost) }
  } catch { return null }
}

async function vendorContext(id) {
  try {
    const url = `${SITE}/api/v1/models/${id.split("/").map(encodeURIComponent).join("/")}/repo?FilePath=config.json`
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    const text = await res.text()
    let cfg = null
    try { cfg = JSON.parse(text) } catch { return null }
    const n = cfg?.max_position_embeddings ?? cfg?.text_config?.max_position_embeddings ?? null
    return Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null
  } catch { return null }
}

if (!args["no-chat"] && !token) {
  console.error("No ModelScope token: set MODELSCOPE_TOKEN or sign in with magpie first (plugin-auth.json msmoli-plus entry).")
  process.exit(2)
}

const catalog = await getCatalog()
const only = typeof args.only === "string" ? args.only.split(",").map((s) => s.trim()).filter(Boolean) : null
const ids = only ?? catalog
log(`catalog ${catalog.length} ids; measuring ${ids.length}; spacing ${spacingMs}ms`)

const results = {}
let calls = 0
for (const id of ids) {
  if (calls > 0 && spacingMs) await sleep(spacingMs)
  let r
  if (args["no-chat"]) r = { status: 0, ms: 0, class: "skipped" }
  else {
    r = await chat(id)
    calls++
    if (r.class === "throttled" && retryWaitMs) {
      log(`  ${id}: throttled, waiting ${retryWaitMs}ms for one retry`)
      await sleep(retryWaitMs)
      r = await chat(id)
      calls++
      if (r.class === "throttled") r = { ...r, note: "still throttled after one retry" }
    }
  }
  results[id] = { ...r, inCatalog: catalog.includes(id), checkedAt: stamp() }
  log(`${String(r.status).padEnd(4)} ${r.class.padEnd(11)} ${id}${r.error ? " — " + r.error : ""}`)
}

const vendor = {}
if (!args["no-vendor"]) {
  for (const [id, r] of Object.entries(results)) {
    if (r.class !== "live") continue
    vendor[id] = { rate: await vendorRate(id), context: await vendorContext(id) }
    log(`  vendor ${id}: rate=${JSON.stringify(vendor[id].rate)} context=${vendor[id].context}`)
  }
}

const out = {
  measuredAt: stamp(),
  source: { catalog: `${API}/models`, chat: `${API}/chat/completions (max_tokens 4, no tools)`, rate: `${SITE}/api/v1/inference/list_model_providers`, context: `${SITE}/api/v1/models/<id>/repo?FilePath=config.json` },
  catalogCount: catalog.length,
  summary: {
    live: Object.values(results).filter((r) => r.class === "live").length,
    unavailable: Object.values(results).filter((r) => r.class === "unavailable").length,
    throttled: Object.values(results).filter((r) => r.class === "throttled").length,
    other: Object.values(results).filter((r) => !["live", "unavailable", "throttled"].includes(r.class)).length,
  },
  live: Object.keys(results).filter((id) => results[id].class === "live"),
  results,
  vendor,
}
const text = JSON.stringify(out, null, 2)
if (typeof args.out === "string" && args.out) { writeFileSync(args.out, text + "\n", "utf8"); log(`wrote ${args.out}`) }
else process.stdout.write(text + "\n")
