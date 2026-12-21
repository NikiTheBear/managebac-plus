# ManageBac+ v0.6.0 安装与使用说明

> 本说明适用于通过 ZIP 压缩包分发的 **Windows 10/11** 和 **macOS** 用户。  
> 需要 **Chrome 或 Edge** 浏览器；当前不提供 Safari、Firefox 版本。  
> 支持 **AP / A-Level / IB DP** 课程模板；当前仅完成 **BNDS 新界面** 实测，其他 ManageBac 学校请按学校规则核对。

> Windows 用户请使用 `managebac-plus-0.6.0-windows.zip`；macOS 用户请使用 `managebac-plus-0.6.0-macos.zip`。每个平台包内都附带对应平台的 `INSTALL.md`。

## 1. 先准备这两样东西

1. **Node.js 20 或更高版本**  
   从 [https://nodejs.org/](https://nodejs.org/) 下载并安装 LTS 版本。安装时保持默认选项即可。
2. **Chrome 或 Edge 浏览器**  
   浏览器用来登录 ManageBac 和加载 ManageBac+ 扩展。

> 仅下载扩展压缩包（`managebac-plus-extension-0.6.0.zip`）不能单独使用。  
> 扩展只是采集器，还必须运行本地工作台服务。普通用户请直接下载对应平台的完整包。

## 2. 解压完整包

1. 下载对应平台的完整包：`managebac-plus-0.6.0-windows.zip` 或 `managebac-plus-0.6.0-macos.zip`。
2. 将整个压缩包解压到一个**固定文件夹**，例如：
   - Windows：`D:\ManageBacPlus`
   - macOS：`~/Documents/ManageBacPlus`
3. 不要直接在压缩包里双击运行文件，也不要在加载扩展后移动或删除这个文件夹。
4. 解压后的目录应包含：

```text
managebac-plus-0.6.0/
├─ INSTALL.md              ← 本说明
├─ README.md
├─ package.json
├─ start-windows.bat       ← Windows 启动脚本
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

### Windows

1. 双击 `start-windows.bat`。
2. 保持出现的命令行窗口打开。关闭窗口后本地工作台会停止。
3. 窗口会显示本地地址：`http://127.0.0.1:4321`。

如果提示找不到 Node.js，请先完成第 1 步并重新打开脚本。  
如果 Windows 弹出安全提示，请确认文件来源后允许运行。

### macOS

1. 打开“终端”。
2. 进入解压后的文件夹，例如：

```bash
cd ~/Documents/managebac-plus-0.6.0
```

3. 执行启动脚本：

```bash
sh start-macos.command
```

4. 保持终端窗口打开；关闭窗口后本地工作台会停止。

> 如果双击 `start-macos.command` 没有反应或提示没有权限，请使用上面的 `sh` 命令。  
> 也可以在文件夹内直接执行 `npm start` 启动本地工作台。

## 4. 安装浏览器扩展

1. 打开扩展管理页：
   - Chrome：`chrome://extensions`
   - Edge：`edge://extensions`
2. 打开右上角的 **开发者模式**。
3. 点击 **加载已解压的扩展程序**。
4. 选择解压目录中的 `extension` 文件夹，不要选择整个压缩包或整个项目目录。
5. 加载成功后，浏览器工具栏会出现 **ManageBac+ Collector**。

### 如果只下载了“仅扩展包”

`managebac-plus-extension-0.6.0.zip` 只包含 `extension/` 扩展文件，不包含本地服务。  
请先确保你已经安装并启动了 ManageBac+ 本地工作台，再按本节步骤加载扩展。  
推荐直接使用完整包，避免版本不一致。

## 5. 第一次同步

1. 打开你所在学校的 ManageBac 学生工作区并登录（例如 `https://bnds.managebac.cn`；国际版可能使用 `*.managebac.com`）。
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

- 工作台首页会显示总 GPA、各科 GPA 柱状图、最近时间窗口的消息与 DDL 动态，以及常用快捷入口。
- 每次使用前先启动本地服务，并保持对应窗口打开。
- 扩展会按设置的周期自动同步；也可以在弹窗里手动点击同步。
- 本地数据保存在解压目录的 `data/db.json` 中。
- 数据只保存在本机，本地服务只监听 `127.0.0.1:4321`，不会上传到云端。
- 不要删除或随意移动 `extension` 文件夹；移动后需要在扩展管理页重新加载。
- 不要把 `data/` 文件夹发给别人，其中可能包含你的成绩、任务和消息摘要。

## 7. 更新版本

1. 先关闭正在运行的本地工作台窗口。
2. 将新版本 ZIP 解压并覆盖到原来的文件夹。
3. **保留原来的 `data/` 文件夹**，否则会丢失本地成绩、任务和设置。
4. 在 `chrome://extensions` 或 `edge://extensions` 中点击 ManageBac+ 扩展卡片上的 **重新加载**。
5. 重新启动本地工作台，并刷新 `http://127.0.0.1:4321`。

## 8. 常见问题

### 页面打不开

确认本地服务窗口仍在运行，然后访问 `http://127.0.0.1:4321`。  
如果提示端口 `4321` 被占用，通常是有旧版 ManageBac+ 服务在运行，请先关闭旧服务再启动。

### macOS 上打不开 / 提示 ERR_CONNECTION_REFUSED

1. 确认解压的是完整包，不是仅扩展包。
2. 确认已安装 Node.js 20+（可在终端执行 `node -v` 检查）。
3. 在终端进入解压目录执行 `sh start-macos.command`，并保持窗口打开。
4. 如果 macOS 提示“无法验证开发者”，右键 `start-macos.command` 选择“打开”，或继续使用 `sh` 命令。
5. 浏览器访问 `http://127.0.0.1:4321/api/health`，能返回 JSON 才说明服务已启动。

### 扩展显示“网页未启动”

本地工作台服务没有运行。先启动 `start-windows.bat` / `sh start-macos.command` / `npm start`，再刷新扩展弹窗。

### 网页显示旧版本

确认当前运行的是新解压目录里的服务，并关闭占用 `4321` 的旧服务。  
启动脚本会在端口被旧版占用时给出提示。

### 加载扩展后没有图标

确认在扩展管理页开启了开发者模式，并重新加载了 `extension` 文件夹。  
如果仍然没有图标，可以打开扩展管理页的“详情”查看是否有错误信息。

### 同步不到某门课或某条消息

当前版本只验证了 BNDS 新界面。请先刷新 ManageBac 页面并重新同步；  
如果问题持续，请检查扩展弹窗中的同步提醒和工作台内的诊断信息。

## 9. 卸载

1. 在扩展管理页移除 ManageBac+ Collector。
2. 关闭本地工作台窗口。
3. 如果不再需要本地数据，可以删除整个解压目录。  
   如果以后还要保留成绩历史，请先备份 `data/` 文件夹。
