// Live verification: run the plugin's checkin against the real ModelScope site.
// Uses the rotated token from the host's plugin-auth.json; prints masked results.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import pluginFactory from "../index.mjs"

const authPath = join(homedir(), ".config", "magpie", "plugin-auth.json")
const auth = JSON.parse(readFileSync(authPath, "utf8").replace(/^\uFEFF/, ""))
const account = auth["msmoli-plus"] ?? auth.msmoli
if (!account || account.type !== "api" || typeof account.key !== "string") {
  console.error("no msmoli-plus api account found")
  process.exit(2)
}
const token = account.key.trim()

const mask = (s) => String(s).replace(/ms-[\x21-\x7e]{8,}/g, "ms-…[已隐藏]")

const option = (provider, key) => {
  if (key === "auto_likes") return Number(process.env.LIVE_LIKES || 5)
  if (key === "like_models") return process.env.LIVE_MODELS || ""
  return null
}

const plugin = await pluginFactory({
  client: { auth: { set: async () => {} } },
  magpie: { option },
})

const getAuth = async () => ({ type: "api", key: token })

// Before counters
const rulesBefore = await (async () => {
  const r = await fetch("https://model\u0073cope.cn/openapi/v1/magicubes/earn/rules", {
    headers: { Cookie: "m_session_id=" + token, Accept: "application/json", "User-Agent": "msmoli-plus-live/0.2" },
    redirect: "error",
  })
  const body = await r.json()
  const pick = (key) => body?.data?.find((x) => x?.rule_key === key)
  return {
    like: { used: pick("interaction_like")?.today_used, remain: pick("interaction_like")?.today_remain },
    daily: pick("daily_active")?.today_used,
  }
})()

console.log("before:", JSON.stringify(rulesBefore))

const result = await plugin.auth.checkin(getAuth)
console.log("checkin outcome:", result.outcome)
console.log("checkin message:", mask(result.message || ""))

const rulesAfter = await (async () => {
  const r = await fetch("https://model\u0073cope.cn/openapi/v1/magicubes/earn/rules", {
    headers: { Cookie: "m_session_id=" + token, Accept: "application/json", "User-Agent": "msmoli-plus-live/0.2" },
    redirect: "error",
  })
  const body = await r.json()
  const pick = (key) => body?.data?.find((x) => x?.rule_key === key)
  return {
    like: { used: pick("interaction_like")?.today_used, remain: pick("interaction_like")?.today_remain },
    daily: pick("daily_active")?.today_used,
  }
})()

console.log("after:", JSON.stringify(rulesAfter))
const gained = (rulesAfter.like.used ?? 0) - (rulesBefore.like.used ?? 0)
console.log("interaction_like gained this run:", gained)
