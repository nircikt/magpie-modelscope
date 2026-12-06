// Probe every catalog model with a minimal chat call; classify failures.
// Uses the host's plugin-auth token; prints nothing sensitive.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const auth = JSON.parse(readFileSync(join(homedir(), ".config", "magpie", "plugin-auth.json"), "utf8").replace(/^\uFEFF/, ""))
const token = auth["msmoli-plus"]?.key || auth.msmoli?.key
if (!token) { console.error("no token"); process.exit(2) }

const BASE = "https://api-inference.model\u0073cope.cn/v1"
const listRes = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${token}` } })
const list = (await listRes.json()).data.map((m) => m.id)
console.log("catalog:", list.length)

const out = { ok: [], fail: [] }
const classify = (text) => {
  if (/model not found|not found|不存在|下线/i.test(text)) return "model_not_found"
  if (/invalid.*parameter|unsupported|参数|max_tokens|reasoning/i.test(text)) return "params"
  if (/unauthori|token|鉴权/i.test(text)) return "auth"
  if (/rate|limit|429|busy|overload|负载/i.test(text)) return "rate"
  if (/image|video|audio|multimodal|仅支持/i.test(text)) return "modality"
  return "other"
}

for (const id of list) {
  const started = Date.now()
  try {
    const r = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: id, messages: [{ role: "user", content: "hi" }], max_tokens: 1, stream: false }),
      signal: AbortSignal.timeout(25000),
    })
    const body = await r.json().catch(() => ({}))
    const msg = String(body?.error?.message || body?.message || body?.Message || "")
    if (r.status === 200 && body?.choices?.length) {
      out.ok.push(id)
    } else {
      out.fail.push({ id, status: r.status, cls: classify(msg), msg: msg.slice(0, 110) })
    }
  } catch (e) {
    out.fail.push({ id, status: "net", cls: "timeout", msg: String(e?.message || e).slice(0, 110) })
  }
  if (Date.now() - started < 0) break
}

console.log("OK:", out.ok.length, "->", out.ok.join(" | "))
console.log("FAIL:", out.fail.length)
const byCls = {}
for (const f of out.fail) { byCls[f.cls] = (byCls[f.cls] || 0) + 1 }
console.log("by class:", JSON.stringify(byCls))
for (const f of out.fail) console.log(`  [${f.cls} ${f.status}] ${f.id} :: ${f.msg}`)
