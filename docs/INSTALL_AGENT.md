# AI Agent 安装与卸载指南

适用于 Antigravity、Claude Code、Codex、Cursor 等可运行本地命令的 AI Agent。

## 环境检查与安装契约

1. **确认环境**：本机已安装 `Node.js >= 22.0.0`（支持 `nvm` / `fnm` / `volta` 路径下的 Node）。
2. **获取项目**：若尚未在当前目录，克隆本仓库至临时工作目录（不要写入 Antigravity 安装目录）。
3. **执行安装**：在仓库根目录运行：
   ```bash
   node install.mjs install --json
   ```
   - 安装器仅将 `plugin/` 复制到 `~/.gemini/config/plugins/sidebar-quota-card/`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\sidebar-quota-card\`）。
   - **严禁**强杀或重启当前正在对话的 Antigravity 客户端，**不要**手动编辑 `~/.gemini/config/config.json`。
4. **验收**：
   - 运行 `node install.mjs status --json` 检查 `installed: true` 与 `cdpReady`。
   - 如果 Antigravity 已开启调试端口（如同时使用 `agy-powertools` 或船板主题补丁）且插件已启用，Sidecar 会在数秒内自动挂载卡片并可在 `status --json` 的 `live.mounted` 中看到 `true`。
   - 若用户尚未启用该插件，向用户提供链接 `[Sidebar Quota Card](customization://sidebar-quota-card)`，引导其在自定义页面开启开关即可生效（无需重启）。
   - 若 `cdpReady` 为 `false`，提醒用户确保 Antigravity 启用了 `DevToolsActivePort`（例如配合 `agy-powertools` 或船板补丁使用，或带 `--remote-debugging-port=0` 启动）。
5. **清理临时目录**：若使用临时目录克隆，安装完成后删除临时目录。

## 更新

重新拉取最新仓库后再次执行：

```bash
node install.mjs install --json
```

运行中的 Sidecar 会自动检测 `inject.js` 哈希变更并在约 4 秒内热重载新代码。

## 卸载

```bash
node install.mjs uninstall --json
```

卸载会自动清理页面内已挂载的卡片并删除 `~/.gemini/config/plugins/sidebar-quota-card/`，不影响原有会话历史及其他插件。
