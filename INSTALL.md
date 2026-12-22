# ManageBac+ v0.6.1 安装与使用说明

> 适用于 **Windows 10/11** 和 **macOS** 上的 **Chrome 或 Edge** 浏览器（暂不支持 Safari、Firefox）。  
> 支持 **AP / A-Level / IB DP** 课程模板，适配 `*.managebac.cn` 与 `*.managebac.com`（当前优先完成 BNDS 新界面实测）。

---

## 方式一（推荐）：零服务器纯扩展版

**完全无需安装 Node.js**，下载后解压即可使用完整工作台、消息中心、AP / A-Level / IB DP 规则与 JSON 备份迁移。

### 1. 解压扩展包

1. 下载 **`managebac-plus-extension-0.6.1.zip`**。
2. 解压到一个固定目录（不要放在临时下载目录中随意删除），解压后目录根层应直接看到 `manifest.json`：

```text
managebac-plus-extension-0.6.1/
├─ manifest.json
├─ background.js
├─ content.js
├─ popup.html / popup.js
├─ workbench/      ← 内置离线工作台
├─ shared/
├─ profiles/
└─ icons/
```

### 2. 在浏览器加载扩展

1. 打开扩展管理页：
   - Chrome：`chrome://extensions`
   - Edge：`edge://extensions`
2. 开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择包含 `manifest.json` 的解压目录。
4. 工具栏会出现 **ManageBac+ Collector** 图标。

### 3. 首次同步与使用

1. 打开并登录学校 ManageBac 学生工作区（例如 `https://bnds.managebac.cn` 或 `*.managebac.com`）。
2. 点击扩展图标，可看到 **零服务器 · 就绪** 状态，点击 **同步全部课程和课表**。
3. 通过弹窗或页内 `MB+` 菜单打开 **打开工作台**、**消息中心** 或 **课程体系与规则**。
4. 全部数据保存在本机浏览器 `chrome.storage.local` 中，可在工作台使用 JSON 导出/导入进行备份与迁移。

---

## 方式二（可选）：完整包 / 本地服务器版

如果你需要本地文件存储（`data/db.json`）、本地服务地址 `http://127.0.0.1:4321`、SSE 实时推送或开机自启动，可以使用完整包。

### 1. 准备环境与解压

1. 安装 **Node.js 20 或更高版本**（[https://nodejs.org/](https://nodejs.org/) LTS 版本）。
2. 下载 **`managebac-plus-0.6.1.zip`**，解压到固定目录：
   - Windows：`D:\ManageBacPlus`
   - macOS：**建议放在 `~/Projects/managebac-plus`**（放在 `~/Desktop`、`~/Documents` 或 `~/Downloads` 可能触发系统 TCC 权限拦截，导致开机自启动 LaunchAgent 无法启动；如不想配置目录权限，推荐直接使用方式一）。
3. 解压后的结构如下：

```text
managebac-plus-0.6.1/
├─ INSTALL.md / INSTALL-MACOS.md / INSTALL-WINDOWS.md
├─ README.md
├─ package.json
├─ start-macos.command     ← macOS 启动脚本
├─ start-windows.bat       ← Windows 启动脚本
├─ extension/              ← 内置 Chrome/Edge 扩展
├─ server/                 ← 可选本地服务 (127.0.0.1:4321)
├─ web/                    ← 工作台源码
├─ shared/ / profiles/
├─ scripts/ / tests/
```

### 2. 启动可选本地服务

- **Windows**：双击 `start-windows.bat`，保持命令行窗口打开。
- **macOS**：双击 `start-macos.command`，或在终端进入目录后执行 `sh start-macos.command`。
- 也可在项目目录执行 `npm start`。
- 浏览器访问 `http://127.0.0.1:4321/api/health` 返回含 `"version":"0.6.1"` 的 JSON 即表示本地服务正常。

### 3. 加载扩展与双模式同步

1. 按方式一的步骤加载 **`extension/`** 子目录。
2. 当本地服务运行时，扩展弹窗状态变为 **扩展 + 本地服务**，并在底部显示 `本地服务 4321 ↗`。
3. 每次同步都会优先写入浏览器 `chrome.storage.local`，同时静默镜像至本地服务 `data/db.json`；关闭本地服务后仍可继续使用纯扩展工作台。

### 4. 可选：开机自启动

在项目目录终端执行：

```bash
npm run autostart:install    # 安装开机自启动
npm run autostart:status     # 查看运行状态
npm run autostart:uninstall  # 移除开机自启动
```

> **macOS 提示**：若 LaunchAgent 无法读取项目目录或启动失败，请确认目录不在 `~/Desktop`、`~/Documents` 或 `~/Downloads` 等受 TCC 保护的文件夹内，建议移至 `~/Projects/managebac-plus` 后重新执行 `npm run autostart:install`，或直接切换为方式一的零服务器纯扩展版。

---

## 选择课程体系（AP / A-Level / IB DP）

1. 打开 **课程体系与规则**（`#gpa-rules`）。
2. 选择 `BNDS AP`、`A-Level` 或 `IB DP` 模板。
3. 核对百分比分界线、绩点表、排除规则与逐科设置后保存。

## 更新版本

1. **纯扩展版**：先在工作台导出 JSON 备份；解压新版覆盖（或加载新目录），在 `chrome://extensions` / `edge://extensions` 点击 **重新加载**，刷新 ManageBac 页面。
2. **完整包**：先关闭本地服务（若开启了自启动请先 `npm run autostart:uninstall`），覆盖文件时**保留 `data/` 目录**，重新加载 `extension/` 并重启服务。

## 常见问题

- **为什么弹窗不再提示“网页未启动”？**  
  v0.6.1 默认是零服务器纯扩展模式，无需本地服务即可完整使用；只有检测到 `127.0.0.1:4321` 在线时才会切换为 **扩展 + 本地服务**。
- **同步不到课程或提示刷新页面？**  
  请确保已在当前浏览器登录 ManageBac 学生工作区（`*.managebac.cn` 或 `*.managebac.com`），更新扩展后刷新一次 ManageBac 标签页。
- **本地服务提示端口 `4321` 被占用？**  
  关闭旧版服务进程后重试；或直接使用零服务器纯扩展版。
- **macOS `autostart:install` 后无法访问 `4321`？**  
  常见原因是项目位于 `~/Desktop`、`~/Documents` 或 `~/Downloads`，被系统 TCC 拦截。请移至 `~/Projects/managebac-plus` 并重新安装自启动，或直接使用纯扩展版。

## 隐私与卸载

- 纯扩展数据仅存于本机 `chrome.storage.local`；可选本地服务仅监听 `127.0.0.1:4321` 并存于 `data/db.json`。请勿对外分享导出备份或 `data/`。
- 卸载：在扩展管理页移除 **ManageBac+ Collector**；若曾开启完整包自启动，先运行 `npm run autostart:uninstall` 再删除目录。
