# ManageBac+ v0.6.1 — Windows 安装与使用说明

> 适用于 **Windows 10/11** 上的 **Chrome 或 Edge** 浏览器（暂不支持 Safari、Firefox）。  
> 支持 **AP / A-Level / IB DP** 课程模板，适配 `*.managebac.cn` 与 `*.managebac.com`（优先适配 BNDS 新界面）。

---

## 方式一（推荐）：零服务器纯扩展版

**完全无需安装 Node.js**，也不用保持命令行窗口打开：

1. 下载 **`managebac-plus-extension-0.6.1.zip`** 并解压到一个固定文件夹（例如 `D:\ManageBacPlus-Extension`），确认目录根层直接有 `manifest.json`。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择包含 `manifest.json` 的文件夹。
4. 打开并登录学校 ManageBac 学生工作区（例如 `https://bnds.managebac.cn` 或 `*.managebac.com`）。
5. 点击浏览器右上角 **ManageBac+ Collector** → **同步全部课程和课表**，然后打开 **工作台**、**消息中心** 或 **课程体系与规则**。
6. 所有数据保存在本机浏览器 `chrome.storage.local` 中，可在工作台导出/导入 JSON 备份。

---

## 方式二（可选）：完整包 / 本地服务器版

需要本地 `data/db.json` 文件存储、SSE 实时推送或开机自启动时，可使用完整包。

### 1. 准备环境与解压

1. 安装 **Node.js 20 或更高版本**（[https://nodejs.org/](https://nodejs.org/) LTS 版本）。
2. 将 **`managebac-plus-0.6.1.zip`** 解压到固定文件夹，例如 `D:\ManageBacPlus`。

### 2. 启动可选本地服务

1. 双击 `start-windows.bat`。
2. 若 Windows 弹出安全提示，确认来源可信后选择“更多信息” → “仍要运行”。
3. 保持黑色命令行窗口打开，浏览器访问 `http://127.0.0.1:4321/api/health` 返回含 `"version":"0.6.1"` 的 JSON 表示服务正常。
4. 也可在解压目录终端执行 `npm start`。

### 3. 安装扩展与双模式使用

1. 在 `chrome://extensions` 或 `edge://extensions` 开启 **开发者模式**，点击 **加载已解压的扩展程序**，选择解压目录中的 **`extension/`** 子文件夹。
2. 本地服务运行时，弹窗状态会显示 **扩展 + 本地服务**，底部出现 `本地服务 4321 ↗`。
3. 每次同步都会优先写入浏览器 `chrome.storage.local`，并静默镜像至本地服务 `data/db.json`。关闭命令行窗口后，纯扩展工作台仍可正常使用。

### 4. 可选：开机自启动

在解压目录打开终端执行：

```powershell
npm run autostart:install    # 配置开机自启动
npm run autostart:status     # 查看运行状态
npm run autostart:uninstall  # 取消开机自启动
```

---

## 选择课程体系（AP / A-Level / IB DP）

1. 打开 **课程体系与规则**（`#gpa-rules`）。
2. 选择 `BNDS AP`、`A-Level` 或 `IB DP`。
3. 核对分界线、绩点、排除项和逐科设置后保存。

## 更新与卸载

- **更新纯扩展版**：先导出 JSON 备份；覆盖更新后在扩展管理页点击 **重新加载** 并刷新 ManageBac 页面。
- **更新完整包**：先关闭命令行窗口（若启用了自启动请先 `npm run autostart:uninstall`），覆盖时**保留 `data/` 文件夹**，再重新加载 `extension/` 并重启服务。
- **卸载**：移除扩展；若安装了自启动，先执行 `npm run autostart:uninstall`，再删除目录（如需保留历史请先备份 JSON 或 `data/`）。

## 常见问题

- **命令行提示找不到 `node` 或版本过低**：请安装 Node.js 20+ 后重新双击 `start-windows.bat`，或直接使用方式一的零服务器纯扩展版。
- **端口 `4321` 被占用**：关闭旧版 ManageBac+ 服务窗口后再启动。
- **加载扩展后没有图标**：确认选择了包含 `manifest.json` 的目录并已开启开发者模式，在扩展“详情”查看是否有报错。
- **同步不到某门课或某条消息**：请先刷新 ManageBac 页面并重试同步，可在工作台查看诊断信息。
