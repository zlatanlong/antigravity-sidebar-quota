# Sidebar Quota Card (`sidebar-quota-card`)

一个面向 **Google Antigravity (`2.37.0+`)** 的轻量级独立插件：在主界面左侧边栏底部「设置」按钮正上方，常驻展示 **Gemini** 与 **Claude/GPT** 双模型池的 **5h / 周限额** 剩余额度。

## 界面预览

<table>
  <tr>
    <td width="60%" valign="top" align="center">
      <img src="assets/preview-bar-popover.png" alt="双进度条模式与悬停详情浮窗" />
      <p><b>双进度条模式与悬停详情浮窗</b><br/>显示 5h / 周限额余量、包含模型与精确重置倒计时</p>
    </td>
    <td width="40%" valign="top" align="center">
      <img src="assets/preview-ring.png" alt="一键切换双圆环模式" />
      <p><b>一键切换双圆环模式</b><br/>紧凑双环视图，自动跟随当前主题配色</p>
    </td>
  </tr>
</table>

## 核心特性

- **双模型池常驻看板**：直观显示 `Gemini` 与 `Claude/GPT` 两个配额池的 `5h` 与 `周限额` 百分比，绿 / 黄 / 红三级状态色。
- **双视图一键切换**：支持**双进度条**与**双圆环**两种样式切换（状态本地持久化），旁置手动刷新按钮；切换视图只重绘展示层，不回跳覆盖最新刷新的额度。
- **悬停详情浮窗**：鼠标悬停卡片即可查看各池包含的模型列表、`5h / 周限额` 详细进度以及精确重置倒计时与具体时间点。
- **窄侧栏自适应 & 自动随主题变色**：侧栏拉窄至 `< 136px` 自动切换紧凑双环模式；全程复用宿主 `--card`、`--sidebar`、`--border`、`--success` / `--warning` / `--error` 等 CSS 变量，自动跟随浅色/深色及第三方主题色板。
- **与 `agy-powertools` 零冲突共存**：标记了独立扩展隔离属性（`data-agy-ext-root` / `data-agy-powertools-root`），不被汉化词典误伤，不使用全局 `MutationObserver`。
- **原生 Sidecar 托管 & 4 秒热更新**：通过 Antigravity 官方 `sidecars` 机制随客户端自动启停；修改 `inject.js` 约 4 秒热重载生效，在自定义页面关闭插件时自动清理 DOM，无需重启。

---

## 前置条件

1. **Google Antigravity `>= 2.37.0`**
2. **Node.js `>= 22.0.0`**
3. **已开启调试端口 (`DevToolsActivePort`)**：如果你已经安装了 `agy-powertools` 或船板主题补丁，调试端口已默认就绪；纯原版启动需附带 `--remote-debugging-port=0`。

---

## 安装方式

### 方式一：复制提示词发给 AI Agent 一键安装（推荐）

```text
请帮我安装 Antigravity 左下角额度插件：https://github.com/zlatanlong/antigravity-sidebar-quota.git 。先克隆到临时目录并阅读其中的 docs/INSTALL_AGENT.md，再使用 node install.mjs install --json 完成安装，不要强制退出当前客户端，最后运行 node install.mjs status --json 验收并清理临时目录。
```

### 方式二：手动命令行安装

```bash
git clone https://github.com/zlatanlong/antigravity-sidebar-quota.git
cd antigravity-sidebar-quota

# 安装或更新
node install.mjs install --json

# 查看安装与实时挂载状态
node install.mjs status --json

# 无损卸载
node install.mjs uninstall --json
```

Windows PowerShell 用法完全相同（执行 `node install.mjs install --json`）。

---

## 目录结构

```text
antigravity-sidebar-quota/
├── install.mjs                        # 跨平台安装 / 状态检查 / 卸载脚本（零第三方依赖）
├── docs/
│   └── INSTALL_AGENT.md               # AI Agent 自动安装契约
└── plugin/                            # 实际部署至 ~/.gemini/config/plugins/sidebar-quota-card/
    ├── plugin.json
    ├── assets/logo.svg
    └── sidecars/quota_injector/
        ├── package.json
        ├── sidecar.json
        ├── main.mjs                   # 轻量 CDP 轮询注入守护进程
        └── inject.js                  # 侧栏额度卡片与悬停浮窗前端逻辑
```

---

## 原理与隐私说明

- **零外部网络请求**：所有代码均在本地运行，不上传任何数据，不读取系统钥匙串或 OAuth 凭据。
- **纯本地只读读取**：通过本地回环 CDP 读取已打开 Antigravity 页面内存中的 `retrieveUserQuotaSummary` 配额摘要，不修改 `app.asar` 安装包，也不干扰其他插件配置。

## License

[MIT](LICENSE)
