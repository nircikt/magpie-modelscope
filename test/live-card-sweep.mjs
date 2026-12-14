// Live card-button check: one press of the card action must sweep the whole
// day's like quota (site remaining caps it). Reads the stored login like the
// host does; prints the card label and the sweep result with PUT counts.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import pluginFactory from "../index.mjs"

const auth = JSON.parse(readFileSync(join(homedir(), ".config", "magpie", "plugin-auth.json"), "utf8").replace(/^/, ""))
const account = auth["msmoli-plus"] ?? auth.msmoli
if (!account || account.type !== "api" || typeof account.key !== "string") {
  console.error("no msmoli-plus api account found")
  process.exit(2)
}
const token = account.key.trim()
const getAuth = async () => ({ type: "api", key: token })

let puts = 0
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  if (String(url).includes("/stars") && init.method === "PUT") puts++
  return realFetch(url, init)
}

const plugin = await pluginFactory({ magpie: { cardActions: true } })
const usage = await plugin.auth.usage(getAuth, null, {})
console.log("CARD_LABEL:", usage.actions?.[0]?.label ?? "(none)")
console.log("BEFORE:", usage.windows?.[0]?.display ?? usage.error ?? "")
const started = Date.now()
const result = await plugin.auth.action(getAuth, null, { id: "checkin" })
console.log("PUTS:", puts, "ELAPSED_MS:", Date.now() - started)
console.log("RESULT:", String(result.message).split(token).join("[令牌已隐藏]"))
const after = await plugin.auth.usage(getAuth, null, {})
console.log("AFTER:", after.windows?.[0]?.display ?? after.error ?? "")