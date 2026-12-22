# ManageBac+

> **零服务器纯扩展优先 + 可选本地服务双模式**。支持 **AP、A-Level、IB DP** 课程体系，适配 `*.managebac.cn` 与 `*.managebac.com` 学生工作区（优先适配 BNDS 新界面）。

当前版本 **v0.6.1**

## 安装与使用（两种方式）

### 方式一（推荐）：零服务器纯扩展版

直接下载 **`dist/managebac-plus-extension-0.6.1.zip`**，**完全无需安装 Node.js**：

1. 将 ZIP 解压到固定目录（解压根目录下应直接看到 `manifest.json`）。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启 **开发者模式** → **加载已解压的扩展程序**，选择解压后的目录。
3. 登录学校 ManageBac 学生端（如 `https://bnds.managebac.cn` 或 `*.managebac.com`），点击工具栏 **ManageBac+ Collector** → **同步全部课程和课表**。
4. 点击 **打开工作台** / **消息中心** / **课程体系与规则**，直接在浏览器内置离线工作台中查看和配置；数据保存在本机 `chrome.storage.local`，支持 JSON 备份导出与迁移。

### 方式二（可选）：完整包 / 本地服务器版

下载 **`dist/managebac-plus-0.6.1.zip`**（需要 **Node.js >= 20**，全程零第三方 npm 依赖）：

- 解压后得到 `managebac-plus-0.6.1/`，包含内置扩展、可选本地服务（仅监听 `127.0.0.1:4321`）、`start-macos.command` 和 `start-windows.bat` 启动脚本。
- 运行本地服务后，扩展会自动将同步数据与诊断报告静默镜像至本机 `data/db.json`；离线时不影响纯扩展工作台使用。
- 可通过以下命令管理开机自启动：
  - `npm run autostart:install`
  - `npm run autostart:uninstall`
  - `npm run autostart:status`
- **macOS 注意**：若将目录放在 `~/Desktop`、`~/Documents` 或 `~/Downloads`，可能触发系统 TCC 权限拦截导致 LaunchAgent 无法启动。建议放在 `~/Projects/managebac-plus`，或直接使用方式一的零服务器纯扩展版。

详细步骤与常见问题见 [INSTALL.md](INSTALL.md)、[INSTALL-MACOS.md](INSTALL-MACOS.md) 和 [INSTALL-WINDOWS.md](INSTALL-WINDOWS.md)。

## 核心功能

- **首页与单科页（`#home` / `#course/<课程编号>`）**：展示总 GPA、单科 GPA 柱状图、近期动态与 DDL、提分机会，点击科目卡片可查看该课作业、消息与独立模拟器。
- **消息中心（`#messages`）**：汇总通知、班级动态、讨论和私信列表可见摘要，以及本地识别的成绩、改期、提交状态与历史评语；支持搜索、筛选、批量已读和收藏（仅保存于本机，不修改原站状态）。仅采集同校学生端列表页，不自动打开单条消息。
- **课程体系与规则（`#gpa-rules`）**：内置 **BNDS AP**、**A-Level** 和 **IB DP** 可编辑模板，支持 `additive` / `table` 加权、四舍五入与截断、排除规则、逐科覆写与 JSON 导入/导出。
- **GPA 模拟器**：解析 `Task Category Averages` 分类均分与权重（兼容 `<table>`、flex/grid、turbo-frame、内嵌 JSON 及后台单标签页补全），支持多未考分类联动反推与假设新增作业沙盒。
- **作业与 DDL（`#tasks`）**：按全部待办、紧急/逾期、Summative/Formative/普通任务与已完成筛选；支持未来 14 天日期条、月历、手动任务和 `.ics` 导出。
- **轮转智能课表（`#schedule`）**：支持今天/明天、周视图、`.ics` 导入及手动编辑（手动课表不会被自动同步覆盖）。
- **每日趋势与诊断（`#history`）**：按本地自然日去重记录 GPA 快照，提供学科基准尺图和脱敏 DOM 诊断。
- **自动同步**：扩展弹窗支持 `30s / 60s / 5m / 15m` 后台静默同步、角标未读数与桌面变动提醒。

## 支持的 Profiles

| Profile | 适用体系 | 状态 |
| --- | --- | --- |
| [`bnds-ap-newui`](profiles/bnds-ap-newui.js) | BNDS 新界面 · AP / PreAP / DD / CNCC | 主力维护 |
| [`alevel-classic`](profiles/alevel-classic.js) | A-Level / AS / IGCSE（A*–U） | 可编辑模板 |
| [`ibdp-newui`](profiles/ibdp-newui.js) | IB DP 1–7 分制（HL / SL / Core） | 可编辑模板 |
| [`myp-criteria`](profiles/myp-criteria.js) | IBMYP Criteria A–D（1–8） | 规划中 |

## 开发与打包（零依赖，无需 `npm install`）

```bash
# 构建扩展（content.js / background.js / workbench）并运行全部测试
npm run check

# 生成发布包（dist/managebac-plus-extension-0.6.1.zip 和 dist/managebac-plus-0.6.1.zip）
npm run pack

# 可选：启动本地 Web 工作台（127.0.0.1:4321）
npm start
```

## 目录结构

```text
managebac-plus/
├── extension/    # MV3 扩展（零服务器内置工作台 + 采集器 + 双通道补全）
├── shared/       # 共享引擎（StoreCore / grading / diff / inbox / timetable / ical / schedule）
├── profiles/     # 课程体系配置（BNDS AP / A-Level / IB DP / MYP）
├── web/          # 工作台前端源码（构建时同步至 extension/workbench/）
├── server/       # 可选零依赖 Node.js 本地服务（127.0.0.1:4321 + SSE + data/db.json）
├── scripts/      # build.mjs / pack.mjs / start.mjs / autostart.mjs / generate-icons.mjs
└── tests/        # node --test 单元、回归与端到端测试
```

## 隐私说明

- 仓库源码、示例数据、文档与测试不包含任何真实学生 ID、课程编号、教师信息、作业标题或成绩数值。
- 纯扩展模式数据仅保存在本机浏览器 `chrome.storage.local`；可选本地服务模式仅监听 `127.0.0.1:4321` 并写入 `data/db.json`（已被 `.gitignore` 忽略），不上传至任何第三方服务器。
- 消息摘要与历史评语仅保存在本机设备中，请勿公开导出备份或 `data/` 目录。
- DOM 诊断报告自动脱敏，仅保留结构标签、类名与路由模板。
