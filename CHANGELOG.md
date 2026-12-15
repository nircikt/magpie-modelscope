# CHANGELOG

## 0.4.3

- README 改为 WorkBuddy 风格的简洁介绍：一段能力说明、权威安装 spec、备份/验证命令、开发命令与面板行为。
- 运行时代码与 0.4.2 完全相同；本次只改文档与版本号。

## 0.4.2

- 修复 provider 面板 iframe 高度过大与点击/刷新 `Failed to fetch`：外壳不再上报固定 620px，服务页按真实高度回报；补 `Origin: null` 与预检 CORS 应答、`::1` 双栈、版本 health 接管、Host/Origin 闸与「重新载入」。
- 201 项单元测试 + 48 项交付自检全绿。

更早的变更记录见 Git 历史：`git log --oneline`。
