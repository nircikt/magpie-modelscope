// Live usage-hook check: reads the account card data without changing anything.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import pluginFactory from "../index.mjs"

const auth = JSON.parse(readFileSync(join(homedir(), ".config", "magpie", "plugin-auth.json"), "utf8").replace(/^\uFEFF/, ""))
const token = auth.msmoli.key.trim()
const plugin = await pluginFactory({})
const result = await plugin.auth.usage(async () => ({ type: "api", key: token }))
const masked = JSON.parse(JSON.stringify(result).split(token).join("[令牌已隐藏]"))
console.log(JSON.stringify(masked, null, 2))
