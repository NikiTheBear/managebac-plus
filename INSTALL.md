# ManageBac+ v0.6.1 安装与使用说明

> 适用于 **Windows 10/11** 和 **macOS** 上的 **Google Chrome、Microsoft Edge**（推荐），以及 **Brave、Opera、Vivaldi** 等 Chromium 内核浏览器；暂不支持 Firefox、Safari。
>
> 支持 **AP / A-Level / IB DP** 课程模板，适配 `*.managebac.cn` 与 `*.managebac.com`（当前优先完成 BNDS 新界面实测）。

---

## 支持的浏览器

| 浏览器 | 支持情况 | 扩展管理页 |
| --- | --- | --- |
| Google Chrome | ✅ 推荐，主要验证 | `chrome://extensions` |
| Microsoft Edge | ✅ 支持（Chromium 内核） | `edge://extensions` |
| Brave | ✅ Chromium 内核，可加载（未逐一完整测试） | `brave://extensions` |
| Opera | ✅ Chromium 内核，可加载（未逐一完整测试） | `opera://extensions` |
| Vivaldi | ✅ Chromium 内核，可加载（未逐一完整测试） | `vivaldi://extensions` |
| Firefox | ❌ 暂不支持 | — |
| Safari | ❌ 暂不支持 | — |

> Microsoft Edge 与 Chrome 的加载步骤完全相同。其他 Chromium 内核浏览器通常也可按相同方式加载；Firefox、Safari 的扩展运行时不同，当前不支持。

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

1. 打开对应浏览器的扩展管理页（见上方“支持的浏览器”表格）。
2. 开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**（英文界面为 **Load unpacked**），选择包含 `manifest.json` 的解压目录。
4. 如果工具栏没有图标，打开浏览器的扩展菜单，将 **ManageBac+ Collector** 固定到工具栏。

### 3. 首次同步与使用

1. 打开并登录学校 ManageBac 学生工作区（例如 `https://bnds.managebac.cn` 或 `*.managebac.com`）。
2. 点击扩展图标，可看到 **零服务器 · 就绪** 状态，点击 **同步全部课程和课表**。
3. 通过弹窗或页内 `MB+` 菜单打开 **打开工作台**、**消息中心** 或 **课程体系与规则**。
4. 全部数据保存在本机浏览器 `chrome.storage.local` 中，可在工作台使用 JSON 导出/导入进行备份与迁移。
5. 如果工作台能读取课程、但成绩一直为 0：请确认 ManageBac 课程页本身已经显示成绩，并在扩展详情把 **网站访问权限 / 站点访问权限 / Site access** 设为 **在所有网站上 / On all sites**（或在点击同步时允许访问 ManageBac）。扩展需要在后台打开课程页读取分类均分；该权限与 Node.js 无关。工作台右上角的 **同步 ManageBac** 可重新触发完整采集并等待结果。
   - Chrome：扩展详情 → **网站访问权限**
   - Microsoft Edge：扩展详情 → **站点访问权限**
   - Brave / Opera / Vivaldi：扩展详情 → **Site access**（界面语言不同，名称可能略有差异）

### 4. 开启并配置桌面提醒（可选）

1. 在扩展弹窗点击 **打开工作台**（必须使用扩展内置工作台，`http://127.0.0.1:4321` 网页版无法发送系统通知）。
2. 进入 **智能课表 → 🔔 提醒设置**（在页面右上角周课表工具条，或展开底部的「考勤、作息表、同步诊断与系统设置」）。
3. 确认已勾选 **开启桌面提醒**，并按需配置：
   - **上课提醒**：选择「刚下课（当天上一节结束时提醒）」或「上课前自定义提前分钟数」；提前分钟数支持 1–60，默认 5。当天第一节或午休等超过 30 分钟的长课间会回退为提前 N 分钟提醒。
   - **老师新消息**：自动同步发现新的通知、班级动态、讨论或私信摘要时提醒（同批多条合并为一条）。
   - **成绩 / 评语更新**：新成绩、改分、总评变化、分类出分、新评语时提醒。
4. **精准校时**：点击 **立即校时**，面板会显示授时来源、相对本机的时钟偏差、校准时间和本机时区。校时顺序为 ManageBac 学校服务器 `Date` 头 → 公开授时接口（timeapi.io / worldtimeapi.org / 淘宝授时）→ 本机时钟；之后每 6 小时自动校准一次。
5. **点击通知跳转**：上课提醒 → 工作台智能课表；成绩/评语更新 → 对应科目详情；新消息 → 消息中心对应课程筛选（无法确定课程时打开全部消息）。
6. **运行前提**：
   - 浏览器必须保持运行；浏览器完全关闭时不会提醒。
   - Windows 11 系统通知默认显示在屏幕右下角，macOS 默认在右上角；请确保系统「勿扰 / 专注助手」未拦截 Chrome/Edge 通知，且系统通知权限已开启。
   - 新消息与成绩提醒依赖自动同步，需要至少一个已登录的 ManageBac 标签页保持打开，延迟取决于弹窗中的同步周期（30s / 60s / 5m / 15m）。
   - 开启提醒后的第一次同步只建立基线，不会把历史成绩或消息全部弹出。
   - 课表按设备本地时区解析，请确保电脑时区与学校所在地一致。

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
├─ extension/              ← 内置 Chromium 扩展（Chrome / Edge / Brave / Opera / Vivaldi）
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
4. 桌面提醒与精准校时仍由扩展后台提供：请从扩展弹窗进入 **打开工作台 → 智能课表 → 🔔 提醒设置** 配置；本地服务器网页 `http://127.0.0.1:4321` 仅用于查看数据，不能发送系统通知。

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

1. **纯扩展版**：先在工作台导出 JSON 备份；解压新版覆盖（或加载新目录），在对应浏览器的扩展管理页点击 **重新加载**，刷新 ManageBac 页面。
2. **完整包**：先关闭本地服务（若开启了自启动请先 `npm run autostart:uninstall`），覆盖文件时**保留 `data/` 目录**，重新加载 `extension/` 并重启服务。

## 常见问题

- **Microsoft Edge 能安装吗？** 可以。打开 `edge://extensions`，开启开发者模式，点击 **加载解压缩的扩展**（或“加载已解压的扩展程序”）选择扩展目录即可。Edge 与 Chrome 使用同一套 Chromium 扩展运行时；站点权限在扩展详情中叫 **站点访问权限**。
- **Brave、Opera、Vivaldi 能安装吗？** 可以按相同方式加载未打包扩展，扩展管理页分别是 `brave://extensions`、`opera://extensions`、`vivaldi://extensions`。这些浏览器未逐一完整测试；如果遇到站点权限或后台补全差异，优先使用 Chrome 或 Microsoft Edge。
- **Firefox、Safari 能安装吗？** 当前不支持。它们使用的扩展运行时与 Chromium 不同，直接加载本扩展会失败，需要单独适配。
- **为什么弹窗不再提示“网页未启动”？**  
  v0.6.1 默认是零服务器纯扩展模式，无需本地服务即可完整使用；只有检测到 `127.0.0.1:4321` 在线时才会切换为 **扩展 + 本地服务**。
- **同步不到课程或提示刷新页面？**  
  请确保已在当前浏览器登录 ManageBac 学生工作区（`*.managebac.cn` 或 `*.managebac.com`），更新扩展后刷新一次 ManageBac 标签页。
- **本地服务提示端口 `4321` 被占用？**  
  关闭旧版服务进程后重试；或直接使用零服务器纯扩展版。
- **macOS `autostart:install` 后无法访问 `4321`？**  
  常见原因是项目位于 `~/Desktop`、`~/Documents` 或 `~/Downloads`，被系统 TCC 拦截。请移至 `~/Projects/managebac-plus` 并重新安装自启动，或直接使用纯扩展版。
- **收不到桌面提醒怎么办？**  
  依次检查：① 从扩展弹窗打开内置工作台（不是 `127.0.0.1:4321`），在 **智能课表 → 🔔 提醒设置** 确认总开关和对应类型已开启；② 浏览器保持运行，且系统通知权限允许 Chrome/Edge 发送通知，关闭「勿扰 / 专注助手」；③ 上课提醒需要先同步到完整课表（轮换课表模式需包含对应日期）；④ 新消息/成绩提醒需要至少一个已登录的 ManageBac 标签页保持打开并开启自动同步，通知会在下一次同步完成后出现；⑤ 开启提醒后的第一次同步只是建立基线，不会补弹旧变化。
- **通知点击后会跳到哪里？**  
  上课提醒跳到工作台智能课表（`#schedule`）；成绩/评语更新跳到对应科目详情（`#course/<课程ID>`）；新消息跳到消息中心对应课程筛选（`#messages/<课程ID>`）或全部消息（`#messages`）。
- **校时显示失败或偏差仍然很大？**  
  扩展会先读取 ManageBac 学校服务器响应头，再尝试公开授时接口，全部失败时继续使用本机或上次校准的时钟。若显示使用本机时钟，请检查网络或代理是否拦住了学校站点与授时接口，然后点击「立即校时」重试；同时确认电脑系统时区与学校所在地一致。

## 隐私与卸载

- 纯扩展数据仅存于本机 `chrome.storage.local`；可选本地服务仅监听 `127.0.0.1:4321` 并存于 `data/db.json`。请勿对外分享导出备份或 `data/`。
- 桌面提醒校时仅向学校 ManageBac 服务器或公开授时接口发送不带 Cookie 的时间请求，不上传任何本地数据；提醒设置、校时结果与已提醒记录同样仅保存在本机浏览器。
- 卸载：在扩展管理页移除 **ManageBac+ Collector**；若曾开启完整包自启动，先运行 `npm run autostart:uninstall` 再删除目录。
