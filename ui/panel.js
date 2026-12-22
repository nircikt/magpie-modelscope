// Provider-panel bridge shell (host-loaded). The host page CSP allows same-origin
// scripts only, so this logic stays in an external file (omniai/keyruo pattern).
// The bridge carries no service address and no RPC into plugin code: a user click
// navigates THIS iframe to the plugin's loopback service, which owns the real
// buttons, the live status and the result. Wails blocks 127.0.0.1 navigation, so
// the target host is localhost. No auto-navigation and no auto-run from here:
// the ?run= hint only replays the click the user just made, once, on the service.
(async () => {
  const status = document.getElementById("status")
  // panel.html carries a script-free rescue: if this file or the host bridge
  // never runs, a meta refresh takes the frame to the loopback page, which
  // says hello itself. Once the bridge has answered, the rescue must not fire
  // under the reader: drop it. If the bridge is missing (its subresource
  // failed), leave it to save the panel from the host's 10 s watchdog.
  const rescue = document.getElementById("bridge-fallback")
  const post = (height) => {
    try { parent.postMessage({ magpie: 1, method: "size", params: { height } }, "*") } catch {}
  }
  const fit = () => {
    const h = Math.ceil(document.body.getBoundingClientRect().height)
    const clamped = Math.max(34, Math.min(160, h))
    post(clamped)
    requestAnimationFrame(() => post(clamped))
    setTimeout(() => post(clamped), 250)
  }
  try {
    await magpie.ready
    rescue?.remove()
    // GUI provider IDs are namespaced by the host; auth storage uses msmoli-plus.
    const id = String(magpie.context?.provider?.id || "")
    if (!id.startsWith("msmoli")) throw new Error("请在 ModelScope 魔粒 设置中打开喜欢入口")
    const base = "http://localhost:3510/"
    const go = (action) => {
      document.getElementById("entry-likes").disabled = true
      // Compact pre-navigation height; the service page reports its real height
      // after mount. Never leave the iframe parked at the old hard-coded 620px.
      post(160)
      location.replace(base + "?run=" + action)
    }
    document.getElementById("entry-likes").disabled = false
    document.getElementById("entry-likes").onclick = () => go("likes")
    fit()
  } catch (error) {
    // A bridge that loaded has already said hello (the host's watchdog is
    // satisfied), so the rescue would only take a working entry page away.
    if (typeof magpie !== "undefined") rescue?.remove()
    status.textContent = String(error?.message || error)
    fit()
  }
})()
