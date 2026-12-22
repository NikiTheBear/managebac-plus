# ManageBac+ v0.6.1 — macOS 安装与使用说明

> 适用于 **macOS** 上的 **Chrome 或 Edge** 浏览器（暂不支持 Safari、Firefox）。  
> 支持 **AP / A-Level / IB DP** 课程模板，适配 `*.managebac.cn` 与 `*.managebac.com`（优先适配 BNDS 新界面）。

---

## 方式一（推荐）：零服务器纯扩展版

**完全无需安装 Node.js**，也不用保持终端窗口打开：

1. 下载 **`managebac-plus-extension-0.6.1.zip`** 并解压到固定目录（例如 `~/Projects/managebac-plus-extension-0.6.1`），确认解压根目录下直接有 `manifest.json`。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择包含 `manifest.json` 的目录。
4. 登录学校 ManageBac 学生工作区（例如 `https://bnds.managebac.cn` 或 `*.managebac.com`）。
5. 点击浏览器工具栏 **ManageBac+ Collector** → **同步全部课程和课表**，然后点击 **打开工作台**、**消息中心** 或 **课程体系与规则**。
6. 所有数据保存在本机浏览器 `chrome.storage.local` 中，支持在工作台通过 JSON 备份与迁移。

---

## 方式二（可选）：完整包 / 本地服务器版

需要本地 `data/db.json` 文件存储、SSE 实时推送或开机自启动时，可使用完整包。

### 1. 准备环境与解压

1. 安装 **Node.js 20 或更高版本**（[https://nodejs.org/](https://nodejs.org/) LTS 版本）。
2. 将 **`managebac-plus-0.6.1.zip`** 解压到固定目录，**推荐放在 `~/Projects/managebac-plus`**：

> **重要提示（macOS TCC 权限）**：如果将项目放在 `~/Desktop`、`~/Documents` 或 `~/Downloads`，macOS 的 TCC 隐私保护可能会拦截 LaunchAgent 读取文件，导致开机自启动无法启动。建议放在 `~/Projects/managebac-plus`，或直接使用上面的零服务器纯扩展版。

### 2. 启动可选本地服务

**方法 A：双击启动**
1. 双击 `start-macos.command`。
2. 若系统提示“无法验证开发者”，右键该文件选择 **打开** 并确认。
3. 保持终端窗口打开即可访问 `http://127.0.0.1:4321`。

**方法 B：终端启动**
```bash
cd ~/Projects/managebac-plus
sh start-macos.command
# 或：npm start
```

访问 `http://127.0.0.1:4321/api/health`，返回包含 `"version":"0.6.1"` 的 JSON 表示服务正常。

### 3. 安装扩展与双模式使用

1. 在 `chrome://extensions` 或 `edge://extensions` 开启 **开发者模式**，点击 **加载已解压的扩展程序**，选择解压目录中的 **`extension/`** 子文件夹。
2. 本地服务运行时，弹窗状态会显示 **扩展 + 本地服务**，底部出现 `本地服务 4321 ↗`。
3. 同步数据会先写入浏览器 `chrome.storage.local`，并静默镜像到本地服务 `data/db.json`。关闭终端窗口后，纯扩展工作台仍可正常使用。

### 4. 可选：开机自启动（LaunchAgent）

```bash
npm run autostart:install    # 注册 LaunchAgent 开机自启动
npm run autostart:status     # 查看状态与日志路径
npm run autostart:uninstall  # 卸载 LaunchAgent
```

如使用 nvm 管理 Node.js，请先在已加载 `node` 的终端中确认 `node -v` >= 20，再运行上述命令或 `sh start-macos.command`。

---

## 选择课程体系（AP / A-Level / IB DP）

1. 打开 **课程体系与规则**（`#gpa-rules`）。
2. 选择 `BNDS AP`、`A-Level` 或 `IB DP`。
3. 核对分界线、绩点、排除项和逐科设置后保存。

## 更新与卸载

- **更新纯扩展版**：先导出 JSON 备份；覆盖更新后在扩展管理页点击 **重新加载** 并刷新 ManageBac 页面。
- **更新完整包**：先关闭本地服务（或先 `npm run autostart:uninstall`），覆盖时**保留 `data/` 文件夹**，再重新加载 `extension/` 并启动服务。
- **卸载**：移除扩展；若安装了自启动，先执行 `npm run autostart:uninstall`，再删除目录（如需保留历史请先备份 JSON 或 `data/`）。

## 常见问题

- **LaunchAgent 无法启动 / 报权限错误**：确认目录不在 `~/Desktop`、`~/Documents` 或 `~/Downloads`，移至 `~/Projects/managebac-plus` 后重新执行 `npm run autostart:install`；或直接改用零服务器纯扩展版。
- **终端提示 `command not found: node`**：安装 Node.js 20+ 或先打开已加载 nvm 的终端。
- **端口 `4321` 被占用**：关闭旧版服务进程后重试。
- **同步不到某门课或某条消息**：请先刷新 ManageBac 页面并重试同步，可在工作台查看诊断信息。
