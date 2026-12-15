# magpie-modelscope

ModelScope 魔粒 provider plugin for magpie：模型调用、魔粒用量卡片、每日登录与自动喜欢。Provider id 保持 `msmoli-plus` 不变；不暴露 MCP/agent 工具。

Install (authoritative spec):

```powershell
magpie plugin rm github:nircikt/magpie-modelscope#bb9fca10b7b09024b45475d023f47929ce78620b
magpie plugin add github:nircikt/magpie-modelscope#v0.4.3
magpie plugin login msmoli-plus api
magpie provider on msmoli-plus
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json`, `limit-notices.json` before switching. Verify with: `magpie plugin list`, `magpie providers`, `magpie provider test msmoli-plus`, `magpie models`. Expected models: 18.

Development: `node scripts/check.mjs && node --test test/plugin.test.mjs`

Provider 对话框只有一个真点击按钮「立即喜欢10次」，一次做完站点当日剩余喜欢（上限 10 次）；每日签到继续用宿主「高级」区的「立即签到」。插件不声明选项开关，会话轮换自动回写账号，重启后仍可用。
