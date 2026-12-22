// Panel-slot service tests: the provider dialog's shell navigates its iframe to
// the loopback panel service; these drive it over real HTTP on ephemeral ports.
// Split out of plugin.test.mjs in 0.4.4 (runner: `node --test test/`).
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import nodePath from "node:path"
import pluginFactory, { __test } from "../index.mjs"

const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), { status, headers })
const STATE_TMP = mkdtempSync(nodePath.join(tmpdir(), "msmoli-panel-test-"))
// Keep the plugin's starred/state cache inside the test's own directory: the
// panel tests drive the real task engine, and the default state dir is the
// reader's ~/.config/magpie — a suite that wrote there would exhaust its fake
// 12-model pool after a few runs and then fail on the reader's real machine.
process.env.MODELSCOPE_STATE_DIR = STATE_TMP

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

test("the provider panel button is labelled truthfully as sign-in + like", async () => {
  const srv = await __test.startPanelServer({ port: 0, run: async () => ({ outcome: "claimed", message: "ok" }), state: () => ({ at: "2026-01-01T00:00:00Z", outcome: "claimed", message: "ok" }), version: "0.4.1" })
  try {
    const base = `http://127.0.0.1:${srv.port}`
    const pageRes = await realFetch(base + "/")
    const page = await pageRes.text()
    assert.ok(page.includes("立即签到 + 喜欢10次"), "the click button names both side effects")
    assert.ok(!page.includes("自动签到"), "the duplicate sign-in button is gone")
    assert.ok(page.includes("高级"), "the page points sign-in to the host's 高级 entry")
    assert.match(page, /一次点击 = 签到 \+ 喜欢/, "the copy discloses that a press also collects the daily login reward")
    assert.ok(page.includes(`data-nonce="${srv.nonce}"`), "the page carries the boot nonce")
    const csp = pageRes.headers.get("content-security-policy") || ""
    assert.match(csp, /script-src 'nonce-[A-Za-z0-9+/=]+'/, "the CSP allows only the nonce-tagged script")
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), "no unsafe-inline scripts")
    assert.match(page, /<script nonce="[A-Za-z0-9+/=]+">/, "the inline script carries the per-response nonce")
    const state = await (await realFetch(base + "/api/state", { headers: { "x-panel-nonce": srv.nonce } })).json()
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
// Origin:"null" alone is NOT authentication (any site's sandboxed iframe has it),
// so reads AND writes additionally require the per-boot nonce header.
test("panel CORS: opaque iframe passes only WITH the nonce; foreign origin and Host are refused", async () => {
  const srv = await __test.startPanelServer({ port: 0, version: "0.4.2-cors", run: async () => ({ outcome: "claimed", message: "ok" }), state: () => ({ at: "2026-01-01T00:00:00Z", outcome: "claimed", message: "ok" }) })
  try {
    const base = `http://127.0.0.1:${srv.port}`
    const pre = await realFetch(base + "/api/run", { method: "OPTIONS", headers: { origin: "null", "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-panel-nonce" } })
    assert.equal(pre.status, 204, "preflight must answer before the nonce gate")
    assert.equal(pre.headers.get("access-control-allow-origin"), "null", "opaque origin is echoed, never dropped")
    assert.match(pre.headers.get("access-control-allow-headers") || "", /x-panel-nonce/)
    assert.match(pre.headers.get("access-control-allow-methods") || "", /POST/)
    assert.equal(pre.headers.get("access-control-allow-origin"), "null")

    const opaqueNoNonce = await realFetch(base + "/api/state", { headers: { origin: "null" } })
    assert.equal(opaqueNoNonce.status, 403, "an opaque iframe without the nonce must not read state")
    assert.ok(!(await opaqueNoNonce.text()).includes("ok"))
    const opaqueWrongNonce = await realFetch(base + "/api/state", { headers: { origin: "null", "x-panel-nonce": "0".repeat(32) } })
    assert.equal(opaqueWrongNonce.status, 403)

    const opaque = await realFetch(base + "/api/state", { headers: { origin: "null", "x-panel-nonce": srv.nonce } })
    assert.equal(opaque.status, 200)
    assert.equal(opaque.headers.get("access-control-allow-origin"), "null")
    assert.match(opaque.headers.get("vary") || "", /Origin/i)
    assert.equal((await opaque.json()).message, "ok")

    const sameOrigin = await realFetch(base + "/api/state", { headers: { "x-panel-nonce": srv.nonce } })
    assert.equal(sameOrigin.status, 200, "top-document GET carries no Origin and must pass with the nonce")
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
    assert.ok(health.startedAt && health.pid, "health identifies the serving instance")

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
    assert.ok(page.includes('method: "hello"'), "the loopback page says hello itself, so a frame that lost the bridge is not judged dead")
    assert.ok(page.includes("setTimeout(hello, 1500)"), "a second hello covers a host that arms the watchdog again on navigation")
    const shell = readFileSync(new URL("../ui/panel.js", import.meta.url), "utf8")
    assert.ok(!shell.includes("post(620)"), "the entry shell no longer asks the host for a 620px frame")
    assert.ok(shell.includes("post(160)"), "pre-navigation size is compact")
    assert.ok(shell.includes("rescue?.remove()"), "a bridge that answered takes the rescue redirect away")
  } finally { await srv.close() }
})

test("entry shell keeps a script-free rescue when the host bridge never loads", async () => {
  const html = readFileSync(new URL("../ui/panel.html", import.meta.url), "utf8")
  assert.match(html, /id="bridge-fallback"[^>]*http-equiv="refresh"[^>]*localhost:3510/, "meta refresh reaches the service without any script")
  assert.ok(html.includes("_magpie/bridge.js"), "the bridge is still the normal path")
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
    assert.equal((await (await realFetch(`http://127.0.0.1:${first.port}/api/state`, { headers: { "x-panel-nonce": first.nonce } })).json()).message, "one")
    await first.close()
    let owned = false
    for (let i = 0; i < 60 && !owned; i++) { await new Promise((r) => setTimeout(r, 50)); owned = second.owned }
    assert.equal(owned, true, "follower binds once the old owner releases the port")
    const after = await (await realFetch(`http://127.0.0.1:${first.port}/api/state`, { headers: { "x-panel-nonce": second.nonce } })).json()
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
    assert.equal(__test.likeButtonFile, undefined, "the dead like-button note file is gone")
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

test("the panel button sweeps likes when the host answers \"\" for auto_likes", async () => {
  // The host answers "" for an option that isn't set; treating that as an
  // explicit 0 made the button sign in and like nothing (2026-12-23, v0.4.5).
  const site = triggerSite()
  const orig = globalThis.fetch
  globalThis.fetch = site.fetchImpl
  const restoreAuth = triggerAuthFile("panel-empty-option")
  await pluginFactory({ magpie: { option: (_p, k) => (k === "like_models" ? site.targets.join(",") : "") } })
  const srv = await __test.startPanelServer({ port: 0, run: __test.panelRun, state: __test.panelState })
  try {
    const res = await panelPost(srv, "likes")
    assert.equal(res.status, 200)
    const j = await res.json()
    assert.equal(site.count(), 3, `one click sweeps the remaining quota: ${site.count()} (${j.message})`)
  } finally { await srv.close(); globalThis.fetch = orig; restoreAuth() }
})

test("panel cleanup temp state dir", () => {
  rmSync(STATE_TMP, { recursive: true, force: true })
  assert.ok(true)
})
