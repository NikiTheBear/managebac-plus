# ManageBac+ v0.6.0 — macOS 安装与使用说明

> 适用于 **macOS** 上的 **Chrome 或 Edge**。  
> 支持 **AP / A-Level / IB DP** 课程模板；当前仅完成 **BNDS 新界面** 实测，其他 ManageBac 学校请按学校规则核对。  
> 当前不提供 Safari、Firefox 版本。

## 1. 准备工作

1. 安装 **Node.js 20 或更高版本**  
   从 [https://nodejs.org/](https://nodejs.org/) 下载并安装 LTS 版本，安装时保持默认选项。
2. 准备 **Chrome 或 Edge** 浏览器，用来登录 ManageBac 和加载扩展。

> 本压缩包是完整包，已经包含本地 Web 工作台。  
> 只安装 `extension` 文件夹是不够的：必须同时运行本地服务，`http://127.0.0.1:4321` 才能打开。

## 2. 解压

1. 将 `managebac-plus-0.6.0-macos.zip` 解压到一个固定文件夹，例如：
   ```text
   ~/Documents/ManageBacPlus
   ```
2. 不要在压缩包预览窗口里直接运行文件。
3. 解压后的目录应包含：

```text
managebac-plus-0.6.0-macos/
├─ INSTALL.md              ← 本说明
├─ README.md
├─ package.json
├─ start-macos.command     ← macOS 启动脚本
├─ extension/              ← Chrome/Edge 扩展
├─ server/                 ← 本地服务
├─ web/                    ← 网页工作台
├─ shared/                 ← 共享计算模块
├─ profiles/               ← 学校适配配置
├─ scripts/                ← 启动脚本
└─ tests/                  ← 自动化测试
```

## 3. 启动本地工作台

### 方法 A：双击启动

1. 双击 `start-macos.command`。
2. 如果 macOS 提示“无法验证开发者”或“无法打开”，请右键 `start-macos.command`，选择 **打开**，再确认。
3. 保持终端窗口打开；关闭窗口后本地工作台会停止。
4. 窗口中出现以下地址后，说明服务已启动：
   ```text
   Web App:   http://127.0.0.1:4321
   ```

### 方法 B：终端启动

1. 打开“终端”。
2. 进入解压后的文件夹，例如：
   ```bash
   cd ~/Documents/ManageBacPlus/managebac-plus-0.6.0-macos
   ```
3. 执行：
   ```bash
   sh start-macos.command
   ```
4. 保持终端窗口打开。

> 如果使用 nvm 管理 Node.js，双击脚本时可能找不到 `node`。这种情况下请打开终端，确保 `node -v` 可以执行，再用 `sh start-macos.command` 启动。  
> 也可以在解压目录直接执行 `npm start`。

可以在浏览器打开下面地址确认服务状态：

```text
http://127.0.0.1:4321/api/health
```

能返回 JSON（包含 `"version":"0.6.0"`）说明服务正常。

## 4. 安装浏览器扩展

1. 打开扩展管理页：
   - Chrome：`chrome://extensions`
   - Edge：`edge://extensions`
2. 打开右上角的 **开发者模式**。
3. 点击 **加载已解压的扩展程序**。
4. 选择解压目录中的 `extension` 文件夹；不要选择整个压缩包或整个项目目录。
5. 加载成功后，浏览器工具栏会出现 **ManageBac+ Collector** 图标。
6. 如果之前加载过旧版扩展，请在扩展卡片上点击 **重新加载**。

## 5. 第一次同步

1. 打开你所在学校的 ManageBac 学生工作区（例如 `https://bnds.managebac.cn`；国际版可能使用 `*.managebac.com`）。
2. 进入学生工作区或任意课程页面，等待页面加载完成。
3. 点击浏览器右上角的 ManageBac+ 图标。
4. 点击 **同步全部课程和课表**。
5. 打开 `http://127.0.0.1:4321` 查看工作台。

如果扩展弹窗显示“网页未启动”，说明本地服务没有运行，请回到第 3 步。

### 选择课程体系（AP / A-Level / IB DP）

1. 打开侧栏 **课程体系与规则**。
2. 在 **课程体系与换算模板** 中选择 `BNDS AP`、`A-Level` 或 `IB DP`。
3. 核对分界线和绩点后，点击 **保存并完成配置**（或 **保存并返回**）。
4. 已有课程会按课程名和编号重新识别；逐科设置会保留。

## 6. 日常使用

- 每次使用前先启动 `start-macos.command`，并保持终端窗口打开。
- 首页会显示总 GPA、各科 GPA 柱状图、最近时间窗口的消息与 DDL 动态，以及常用快捷入口。
- 扩展会按设置的周期自动同步；也可以在弹窗里手动点击同步。
- 本地数据保存在解压目录的 `data/db.json` 中。
- 数据只保存在本机，本地服务只监听 `127.0.0.1:4321`，不会上传到云端。
- 不要在加载扩展后移动或删除 `extension` 文件夹；移动后需要在扩展管理页重新加载。
- 不要把 `data/` 文件夹发给别人，其中可能包含你的成绩、任务和消息摘要。

## 7. 更新版本

1. 先关闭正在运行的本地工作台窗口。
2. 将新版本 ZIP 解压并覆盖到原来的文件夹。
3. **保留原来的 `data/` 文件夹**，否则会丢失本地成绩、任务和设置。
4. 在 `chrome://extensions` 或 `edge://extensions` 中点击 ManageBac+ 扩展卡片上的 **重新加载**。
5. 重新启动 `start-macos.command`，并刷新 `http://127.0.0.1:4321`。

## 8. 常见问题

### 浏览器显示“无法访问此网站” / `ERR_CONNECTION_REFUSED`

说明这台 Mac 上的本地服务没有运行：

1. 确认已经运行 `start-macos.command`，并且终端窗口仍然打开。
2. 确认访问 `http://127.0.0.1:4321/api/health` 能返回 JSON。
3. 在终端执行 `node -v`，确认 Node.js 20+ 已安装并且在当前终端可执行。
4. 如果终端提示端口 `4321` 被占用，通常是旧版 ManageBac+ 服务还在运行，请关闭旧窗口后再启动。
5. 如果使用 nvm，请确保终端里的 `node` 可用，再执行 `sh start-macos.command`。

### 双击 `start-macos.command` 没有反应或提示没有权限

在终端中进入解压目录后执行：

```bash
sh start-macos.command
```

如果系统提示无法验证开发者，请右键脚本选择 **打开**。

### 终端提示 `command not found: node`

Node.js 没有安装，或者当前终端找不到 nvm 安装的 Node.js。请安装 Node.js 20+，或先打开加载了 nvm 的终端，再执行启动脚本。

### 扩展显示“网页未启动”

本地工作台服务没有运行。先启动 `start-macos.command`，再刷新扩展弹窗。

### 加载扩展后没有图标

确认在扩展管理页开启了开发者模式，并重新加载了 `extension` 文件夹。  
如果仍然没有图标，可以打开扩展管理页的“详情”查看是否有错误信息。

### 别人电脑上的 `127.0.0.1:4321` 打不开

`127.0.0.1` 指向每台电脑自己的 localhost。  
每个人都需要在自己的电脑上解压完整包、安装 Node.js、运行 `start-macos.command`，不能只安装扩展浏览器插件。

### 同步不到某门课或某条消息

当前版本只验证了 BNDS 新界面。请先刷新 ManageBac 页面并重新同步；  
如果问题持续，请检查扩展弹窗中的同步提醒和工作台内的诊断信息。

## 9. 卸载

1. 在扩展管理页移除 ManageBac+ Collector。
2. 关闭本地工作台窗口。
3. 如果不再需要本地数据，可以删除整个解压目录。  
   如果以后还要保留成绩历史，请先备份 `data/` 文件夹。
