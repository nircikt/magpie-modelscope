// Loopback panel service for the ModelScope provider slot (magpie.panels).
// The host-served shell (ui/panel.html) only carries one entry button: a user
// click navigates THIS iframe to this loopback page, which owns the real like
// button, the live status and the last result. The host bridge exposes no RPC
// into plugin code, so the work happens here, same-origin from the page's view.
//
// Browser reality (skill panel-service.md AQ1-AQ8 / AR2 / AR6):
//  - the host iframe keeps its sandbox flags after navigation -> its fetch has
//    Origin:"null" (opaque), a real top-document GET sends NO Origin at all;
//    both must pass the gate, and CORS must echo "null" when Origin is missing;
//  - x-panel-nonce is a custom header -> OPTIONS preflight must be answered
//    BEFORE the nonce gate, otherwise every click dies as "Failed to fetch";
//  - localhost can resolve to ::1 first -> bind both loopback families;
//  - a host reload can leave the port held by the old instance -> a matching
//    follower retries the bind instead of failing the panel (version + marker);
//  - the iframe height is negotiated by postMessage size; report the real body
//    height once mounted (rAF, same-value dedupe), never leave the host at 620.
// Bound to loopback only; writes require the per-boot nonce the page carries.
import { createServer } from "node:http"
import { randomBytes } from "node:crypto"

export const PANEL_PORT = 3510
export const PANEL_SERVICE = "magpie-modelscope-panel"
const RUN_TIMEOUT_MS = 90_000
const MAX_BODY = 4 * 1024
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "connect-src http://127.0.0.1:* http://localhost:* http://[::1]:*; " +
  "frame-ancestors wails: http://wails.localhost http://127.0.0.1:* http://localhost:* http://[::1]:*; " +
  "base-uri 'none'; form-action 'none'"

const page = (nonce, version) => `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>ModelScope 立即喜欢</title>
<style>
:root{color-scheme:light dark;--ink:#18181b;--muted:#71717a;--line:#e4e4e7;--soft:#fafafa;--bg:#fff;--primary:#27272a;--on:#fafafa}
@media (prefers-color-scheme: dark){:root{--ink:#fafafa;--muted:#a1a1aa;--line:#3f3f46;--soft:#27272a;--bg:#18181b;--primary:#fafafa;--on:#18181b}}
*{box-sizing:border-box}html,body{margin:0;padding:0}
body{padding:6px 8px 7px;background:var(--bg);color:var(--ink);font:13px/1.45 "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif}
h1{margin:0 0 2px;font-size:14px;font-weight:650}p.sub{margin:0 0 7px;color:var(--muted);font-size:12px}
.bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
button{appearance:none;border:1px solid var(--primary);background:var(--primary);color:var(--on);border-radius:8px;padding:5px 12px;font:inherit;font-weight:600;cursor:pointer}
button.ghost{background:transparent;color:var(--ink);border-color:var(--line)}
button:disabled{opacity:.45;cursor:default}
#status{margin:7px 0 0;min-height:18px;color:var(--muted);font-size:12px}
#result{margin:6px 0 0;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--soft);font-size:12px;white-space:pre-wrap;word-break:break-word}
#result:empty{display:none}
.meta{margin:6px 0 0;color:var(--muted);font-size:11px}
</style></head>
<body data-nonce="${nonce}" data-version="${version}">
<h1>ModelScope 魔粒 · 立即喜欢</h1>
<p class="sub">点击即给公开模型点喜欢（站点当日剩余次数封顶，最多 10 次）。每日签到请用设置对话框「高级」里的宿主「立即签到」，本面板不重复提供。</p>
<div class="bar">
<button id="run-likes" type="button">立即喜欢10次</button>
<button id="refresh" type="button" class="ghost">刷新状态</button>
<button id="reload" type="button" class="ghost" title="宿主热重载后旧页面失效时点这里">重新载入</button>
</div>
<p id="status" role="status" aria-live="polite"></p>
<div id="result"></div>
<p class="meta" id="meta"></p>
<script>
(() => {
  var nonce = document.body.dataset.nonce
  var version = document.body.dataset.version
  var $ = function(id){ return document.getElementById(id) }
  var buttons = [$("run-likes"), $("refresh")]
  var setBusy = function(busy){ for (var i=0;i<buttons.length;i++) buttons[i].disabled = busy }
  // Height negotiation: report the REAL content height after mount, coalesced
  // into one frame and deduped, so the host does not keep the hard-coded 620px
  // (AR2). A repeated size with the same value would make the host rewrite the
  // iframe height -> ResizeObserver -> another report -> visible jitter.
  var lastSize = 0, sizeQueued = false
  var postSize = function(h){
    h = Math.max(200, Math.min(620, Math.ceil(h)))
    if (h === lastSize) return
    lastSize = h
    try { parent.postMessage({ magpie: 1, method: "size", params: { height: h } }, "*") } catch (e) {}
  }
  var fit = function(){
    if (sizeQueued) return
    sizeQueued = true
    requestAnimationFrame(function(){ sizeQueued = false; postSize(document.body.getBoundingClientRect().height) })
  }
  if (typeof ResizeObserver === "function") new ResizeObserver(fit).observe(document.body)
  window.addEventListener("resize", fit)
  var show = function(s){
    $("result").textContent = s && s.message ? s.message : ""
    $("meta").textContent = s && s.at ? "最近一次：" + new Date(s.at).toLocaleString() + "（插件 v" + version + "）" : "插件 v" + version
    fit()
  }
  var refresh = async function(){
    try {
      var res = await fetch("/api/state", { cache: "no-store" })
      if (!res.ok) throw new Error("HTTP " + res.status)
      show(await res.json())
    } catch (error) {
      $("meta").textContent = "状态读取失败：" + String(error && error.message || error) + "（若刚更新过插件，请点「重新载入」）"
      fit()
    }
  }
  var run = async function(action){
    setBusy(true)
    $("status").textContent = "正在喜欢（按站点剩余次数逐次执行）…"
    fit()
    try {
      var res = await fetch("/api/run", { method: "POST", headers: { "content-type": "application/json", "x-panel-nonce": nonce }, body: JSON.stringify({ action: action }) })
      var j = await res.json().catch(function(){ return {} })
      if (!res.ok) { $("status").textContent = j.message || ("执行失败 HTTP " + res.status); fit(); return }
      $("status").textContent = j.outcome === "failed" ? "执行未成功" : "执行完成"
      show(j)
    } catch (error) {
      $("status").textContent = "执行失败：" + String(error && error.message || error) + "（网络或宿主重载，请点「重新载入」）"
    } finally { setBusy(false); fit() }
  }
  $("run-likes").onclick = function(){ run("likes") }
  $("refresh").onclick = refresh
  $("reload").onclick = function(){ location.reload() }
  var want = new URLSearchParams(location.search).get("run")
  history.replaceState(null, "", "/")
  refresh().then(function(){ if (want === "likes") run("likes") })
  fit()
})()
</script></body></html>`

const baseHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
}

export async function startPanelServer({ port = PANEL_PORT, run, state, version = "", followerIntervalMs = 1000 } = {}) {
  if (typeof run !== "function") throw new TypeError("panel server needs a run(action, signal) function")
  const nonce = randomBytes(16).toString("hex")
  let busy = false
  let closed = false
  let owned = false
  let watcher, inflight, closing
  const sockets = new Set()
  const active = new Set()
  const waitingBody = new Set()

  const onRequest = (req, res) => {
    handle(req, res).catch(() => {
      try {
        if (!res.destroyed && !res.headersSent) {
          res.writeHead(500, { ...baseHeaders, "content-type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ outcome: "failed", message: "面板服务异常，请重新打开面板" }))
        } else if (!res.destroyed) res.end()
      } catch { /* socket already gone */ }
    })
  }
  const server = createServer(onRequest)
  const v6 = createServer(onRequest)
  let v6Timer = null
  for (const s of [server, v6]) {
    s.on("connection", (socket) => {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
    })
  }
  const actualPort = () => server.address()?.port || port

  const reply = (res, status, body, extra = {}) => {
    if (!res.destroyed) {
      res.writeHead(status, { ...baseHeaders, "content-type": "application/json; charset=utf-8", ...extra })
      res.end(JSON.stringify(body))
    }
  }

  async function handle(req, res) {
    const portNow = actualPort()
    const allowedHosts = new Set([`127.0.0.1:${portNow}`, `localhost:${portNow}`, `[::1]:${portNow}`])
    if (!allowedHosts.has(req.headers.host)) return reply(res, 403, { outcome: "failed", message: "Host 不匹配" })
    // Origin-form only; absolute/protocol-relative targets are rejected before parsing.
    if (typeof req.url !== "string" || !req.url.startsWith("/") || req.url.startsWith("//")) return reply(res, 400, { outcome: "failed", message: "请求路径不合法" })
    let path
    try { path = new URL(req.url, `http://127.0.0.1:${portNow}`).pathname } catch { return reply(res, 400, { outcome: "failed", message: "请求路径不合法" }) }

    if (req.method === "GET" && path === "/health") {
      return reply(res, 200, { service: PANEL_SERVICE, version })
    }
    if (req.method === "GET" && (path === "/" || path === "/index.html")) {
      res.writeHead(200, { ...baseHeaders, "content-type": "text/html; charset=utf-8", "content-security-policy": CSP })
      return res.end(page(nonce, String(version).replace(/[^0-9A-Za-z.\-]/g, "")))
    }
    if (!path.startsWith("/api/")) return reply(res, 404, { outcome: "failed", message: "无此路径" })

    // A top-document same-origin GET sends NO Origin; a sandboxed iframe fetch
    // sends the STRING "null"; an explicit loopback origin is also legitimate.
    // The write gate is the page's nonce + loopback Host, never Origin alone.
    const origin = req.headers.origin
    const loopback = new Set(["null", `http://127.0.0.1:${portNow}`, `http://localhost:${portNow}`, `http://[::1]:${portNow}`])
    if (origin !== undefined && !loopback.has(origin)) return reply(res, 403, { outcome: "failed", message: "页面来源不匹配" })
    const cors = { "access-control-allow-origin": origin || "null", vary: "Origin" }
    // x-panel-nonce triggers a browser preflight; answer it before the nonce gate.
    if (req.method === "OPTIONS") {
      return reply(res, 204, null, { ...cors, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type, x-panel-nonce" })
    }

    if (req.method === "GET" && path === "/api/state") {
      let value = {}
      try { value = typeof state === "function" ? state() : {} } catch { value = {} }
      return reply(res, 200, value && typeof value === "object" ? value : {}, cors)
    }
    if (req.method !== "POST" || path !== "/api/run") return reply(res, 404, { outcome: "failed", message: "无此路径" }, cors)
    if (req.headers["x-panel-nonce"] !== nonce) return reply(res, 403, { outcome: "failed", message: "面板校验失败，请点「重新载入」后重试" }, cors)
    if (busy) return reply(res, 409, { outcome: "failed", message: "已有一次任务在执行，请等它完成" }, cors)
    let raw = ""
    waitingBody.add(req)
    req.on("data", (chunk) => {
      raw += chunk
      if (raw.length > MAX_BODY) req.destroy()
    })
    req.on("end", async () => {
      waitingBody.delete(req)
      let action = ""
      try { action = String(JSON.parse(raw || "{}").action || "") } catch { action = "" }
      if (action !== "likes") return reply(res, 400, { outcome: "failed", message: "未知任务（签到请用高级区的宿主按钮）" }, cors)
      busy = true
      const ctrl = new AbortController()
      active.add(ctrl)
      const timer = setTimeout(() => ctrl.abort(), RUN_TIMEOUT_MS)
      res.once("close", () => { if (!res.writableEnded) ctrl.abort() })
      try {
        const result = await run(ctrl.signal)
        reply(res, 200, result && typeof result === "object" ? result : { outcome: "failed", message: "任务无返回" }, cors)
      } catch (error) {
        reply(res, 200, { outcome: "failed", message: String(error?.message || error).slice(0, 220) }, cors)
      } finally {
        clearTimeout(timer)
        active.delete(ctrl)
        busy = false
      }
    })
  }

  const listen = () => new Promise((resolve, reject) => {
    const cleanup = () => { server.off("error", failed); server.off("listening", listening) }
    const failed = (error) => { cleanup(); reject(error) }
    const listening = () => { cleanup(); owned = true; server.unref(); resolve() }
    server.once("error", failed)
    server.once("listening", listening)
    try { server.listen(port, "127.0.0.1", listening) } catch (error) { failed(error) }
  })
  const listenV6 = (p) => new Promise((resolve) => {
    const done = (ok) => { v6.off("error", failed); v6.off("listening", listening); resolve(ok) }
    const failed = () => done(false)
    const listening = () => { v6.unref(); done(true) }
    v6.once("error", failed)
    v6.once("listening", listening)
    try { v6.listen(p, "::1", listening) } catch { done(false) }
  })
  // IPv6 is best-effort: an unavailable ::1 or a still-held v6 socket must never
  // fail the IPv4 bind. Retry briefly while we own the port (host reload handoff).
  const ensureV6 = async (p) => {
    if (!owned || closed || v6.listening) return
    const ok = await listenV6(p)
    if (!ok && owned && !closed) {
      v6Timer = setTimeout(() => { ensureV6(p) }, 300)
      v6Timer.unref?.()
    }
  }
  const probe = () => fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => null)
  const matches = (h) => h?.service === PANEL_SERVICE && h?.version === version
  // Only a successful bind grants ownership; a matching health response does not.
  const watch = () => {
    if (closed || owned) return
    watcher = setTimeout(() => {
      if (closed || owned) return
      inflight = (async () => {
        try { await listen(); await ensureV6(actualPort()) }
        catch (error) {
          if (error.code !== "EADDRINUSE" || closed) return
          const current = await probe()
          if (!closed && (current === null || matches(current))) watch()
        }
      })()
    }, Number.isFinite(followerIntervalMs) && followerIntervalMs > 0 ? Math.min(60_000, Math.max(50, followerIntervalMs)) : 1000)
    watcher.unref?.()
  }

  let reused = false
  try { await listen() }
  catch (error) {
    if (error.code !== "EADDRINUSE") throw error
    const current = await probe()
    if (!matches(current)) throw new Error(`面板端口 ${port} 已被其他服务或版本占用，请重新打开面板`)
    reused = true
    watch()
  }
  if (owned) await ensureV6(actualPort())

  const closeSocket = (s) => new Promise((resolve) => {
    if (!s.listening) return resolve()
    try { s.close(() => resolve()) } catch { resolve() }
  })
  const close = () => {
    if (closing) return closing
    closed = true
    clearTimeout(watcher)
    clearTimeout(v6Timer)
    closing = (async () => {
      await inflight
      for (const ctrl of active) ctrl.abort()
      active.clear()
      for (const req of waitingBody) req.destroy()
      waitingBody.clear()
      if (owned) {
        const grace = setTimeout(() => { for (const s of sockets) s.destroy() }, 200)
        grace.unref?.()
        await Promise.all([closeSocket(server), closeSocket(v6)])
        clearTimeout(grace)
      }
      owned = false
    })()
    return closing
  }
  return { port: actualPort(), nonce, reused, get owned() { return owned }, close }
}
