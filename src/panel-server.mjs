// Loopback panel service for the ModelScope provider slot (magpie.panels).
// The host-served shell (ui/panel.html) only carries entry buttons: a user click
// navigates THIS iframe to this loopback page, which owns the real click buttons
// (自动签到 / 立即喜欢10次), the live status and the last result. The host bridge
// exposes no RPC into plugin code, so the work happens here, same-origin.
// Bound to 127.0.0.1 only; writes require the per-boot nonce the page carries.
import { createServer } from "node:http"
import { randomBytes } from "node:crypto"

export const PANEL_PORT = 3510
const RUN_TIMEOUT_MS = 90_000
const MAX_BODY = 4 * 1024

const page = (nonce, version) => `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>ModelScope 签到与喜欢</title>
<style>
:root{color-scheme:light dark;--ink:#18181b;--muted:#71717a;--line:#e4e4e7;--soft:#fafafa;--bg:#fff;--primary:#27272a;--on:#fafafa}
@media (prefers-color-scheme: dark){:root{--ink:#fafafa;--muted:#a1a1aa;--line:#3f3f46;--soft:#27272a;--bg:#18181b;--primary:#fafafa;--on:#18181b}}
*{box-sizing:border-box}body{margin:0;padding:18px 20px 22px;background:var(--bg);color:var(--ink);font:14px/1.6 "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif}
h1{margin:0 0 4px;font-size:16px;font-weight:650}p.sub{margin:0 0 14px;color:var(--muted);font-size:12.5px}
.bar{display:flex;gap:10px;flex-wrap:wrap}
button{appearance:none;border:1px solid var(--primary);background:var(--primary);color:var(--on);border-radius:9px;padding:8px 16px;font:inherit;font-weight:600;cursor:pointer}
button.ghost{background:transparent;color:var(--ink);border-color:var(--line)}
button:disabled{opacity:.45;cursor:default}
#status{margin:14px 0 0;min-height:22px;color:var(--muted);font-size:13px}
#result{margin:10px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--soft);font-size:13px;white-space:pre-wrap;word-break:break-word}
#result:empty{display:none}
.meta{margin:10px 0 0;color:var(--muted);font-size:12px}
</style></head>
<body data-nonce="${nonce}" data-version="${version}">
<h1>ModelScope 魔粒 · 签到与喜欢</h1>
<p class="sub">点击即执行本人账号的站点任务：每日登录奖励、给公开模型点喜欢（站点当日剩余次数封顶）。</p>
<div class="bar">
<button id="run-checkin" type="button">自动签到</button>
<button id="run-likes" type="button">立即喜欢10次</button>
<button id="refresh" type="button" class="ghost">刷新状态</button>
</div>
<p id="status" role="status" aria-live="polite"></p>
<div id="result"></div>
<p class="meta" id="meta"></p>
<script>
(() => {
  const nonce = document.body.dataset.nonce
  const version = document.body.dataset.version
  const $ = (id) => document.getElementById(id)
  const buttons = [$("run-checkin"), $("run-likes"), $("refresh")]
  const setBusy = (busy) => { for (const b of buttons) b.disabled = busy }
  const show = (s) => {
    $("result").textContent = s && s.message ? s.message : ""
    $("meta").textContent = s && s.at ? "最近一次：" + new Date(s.at).toLocaleString() + "（插件 v" + version + "）" : "插件 v" + version
  }
  const refresh = async () => {
    try { show(await (await fetch("/api/state", { cache: "no-store" })).json()) } catch { $("meta").textContent = "状态读取失败" }
  }
  const run = async (action) => {
    setBusy(true)
    $("status").textContent = action === "likes" ? "正在喜欢（按站点剩余次数逐次执行）…" : "正在签到…"
    try {
      const res = await fetch("/api/run", { method: "POST", headers: { "content-type": "application/json", "x-panel-nonce": nonce }, body: JSON.stringify({ action }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { $("status").textContent = j.message || ("执行失败 HTTP " + res.status); return }
      $("status").textContent = j.outcome === "failed" ? "执行未成功" : "执行完成"
      show(j)
    } catch (error) {
      $("status").textContent = "执行失败：" + String(error && error.message || error)
    } finally { setBusy(false) }
  }
  $("run-checkin").onclick = () => run("checkin")
  $("run-likes").onclick = () => run("likes")
  $("refresh").onclick = refresh
  const want = new URLSearchParams(location.search).get("run")
  history.replaceState(null, "", "/")
  refresh().then(() => { if (want === "checkin" || want === "likes") run(want) })
})()
</script></body></html>`

export async function startPanelServer({ port = PANEL_PORT, run, state, version = "" } = {}) {
  if (typeof run !== "function") throw new TypeError("panel server needs a run(action, signal) function")
  const nonce = randomBytes(16).toString("hex")
  let busy = false
  const send = (res, status, body, type) => {
    res.writeHead(status, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
    })
    res.end(body)
  }
  const json = (res, status, value) => send(res, status, JSON.stringify(value), "application/json; charset=utf-8")
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://localhost")
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return send(res, 200, page(nonce, String(version).replace(/[^0-9A-Za-z.\-]/g, "")), "text/html; charset=utf-8")
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      let value = {}
      try { value = typeof state === "function" ? state() : {} } catch { value = {} }
      return json(res, 200, value && typeof value === "object" ? value : {})
    }
    if (req.method === "POST" && url.pathname === "/api/run") {
      if (req.headers["x-panel-nonce"] !== nonce) return json(res, 403, { outcome: "failed", message: "面板校验失败，请刷新页面重试" })
      if (busy) return json(res, 409, { outcome: "failed", message: "已有一次任务在执行，请等它完成" })
      let raw = ""
      req.on("data", (chunk) => {
        raw += chunk
        if (raw.length > MAX_BODY) { req.destroy() }
      })
      req.on("end", async () => {
        let action = ""
        try { action = String(JSON.parse(raw || "{}").action || "") } catch { action = "" }
        if (action !== "checkin" && action !== "likes") return json(res, 400, { outcome: "failed", message: "未知任务" })
        busy = true
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), RUN_TIMEOUT_MS)
        try {
          const result = await run(action, ctrl.signal)
          json(res, 200, result && typeof result === "object" ? result : { outcome: "failed", message: "任务无返回" })
        } catch (error) {
          json(res, 200, { outcome: "failed", message: String(error?.message || error).slice(0, 220) })
        } finally {
          clearTimeout(timer)
          busy = false
        }
      })
      return
    }
    json(res, 404, { outcome: "failed", message: "无此路径" })
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => resolve())
  })
  return {
    port: server.address().port,
    nonce,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}