# ManageBac+

> **纯扩展单包架构（零服务器 · 无需 Node.js · 解压即用）**。支持 **AP、A-Level、IB DP** 课程体系，适配 `*.managebac.cn` 与 `*.managebac.com` 学生工作区（优先适配 BNDS 新界面）。
>
> 内置离线工作台、**桌面提醒**（下节课前 / 刚下课、老师新消息、成绩与评语更新）、**精准校时**（优先读取 ManageBac 学校服务器时间，公开授时接口回退）与**一键双配色切换**（**十一配色 ↔ 炫彩极光**，各含浅色 / 深色两套主题）。
>
> 浏览器：**Google Chrome / Microsoft Edge**（推荐），**Brave / Opera / Vivaldi** 等 Chromium 浏览器也可用相同方式加载；暂不支持 Firefox、Safari。

当前版本 **v0.6.2**

## v0.6.2 新亮点

- **一键双配色切换（十一配色 ↔ 炫彩极光）**：两套配色各自包含浅色 / 深色主题，共 4 种视觉风格；工作台侧边栏一键切换，扩展弹窗与页内 `MB+` 菜单同步换肤。
- **纯扩展单包架构**：彻底移除本地服务依赖，统一分发 **`managebac-plus-extension-0.6.2.zip`**，Chrome / Edge 解压加载即用，完全无需 Node.js、无需启动本地服务器、无需命令行。
- **CNCC 2026–2027 独立换算表**：BNDS 模板内置独立 CNCC GPA 表（A* 94.5=4.3 / A 89.5=4.15 / A- 84.5=4.0 / B 69.5=3.0 / C 59.5=2.0 / F 0），与 AP / PreAP / DD 通用等级表分开编辑。
- **桌面提醒与精准校时**：上课、老师新消息、成绩与评语更新三类系统通知，优先读取 ManageBac 学校服务器 HTTP `Date` 响应头校时。
- **历史趋势反推与 Majors / Minors**：按自然日去重记录快照，自动识别 Major / Minor 分类曲线，并用已出分作业日期回填估算早期历史。
- **JSON 备份导出 / 迁移**：所有数据保存在本机 `chrome.storage.local`，支持一键导出与导入 JSON 备份（含从旧版 `data/db.json` 迁移）。

## 浏览器支持

| 浏览器 | 支持情况 | 扩展管理页 |
| --- | --- | --- |
| Google Chrome | ✅ 推荐，主要验证 | `chrome://extensions` |
| Microsoft Edge | ✅ 支持（Chromium 内核） | `edge://extensions` |
| Brave | ✅ Chromium 内核，可加载（未逐一完整测试） | `brave://extensions` |
| Opera | ✅ Chromium 内核，可加载（未逐一完整测试） | `opera://extensions` |
| Vivaldi | ✅ Chromium 内核，可加载（未逐一完整测试） | `vivaldi://extensions` |
| Firefox | ❌ 暂不支持 | — |
| Safari | ❌ 暂不支持 | — |

> 这些浏览器都使用 Chrome 扩展的 **加载已解压的扩展程序 / Load unpacked** 流程。其他 Chromium 内核浏览器通常也可参照操作；Firefox、Safari 的扩展运行时不同，当前不支持。

## 安装与使用（纯扩展单包版）

ManageBac+ v0.6.2 仅提供 **`dist/managebac-plus-extension-0.6.2.zip`** 纯扩展单包，**完全无需安装 Node.js、无需启动本地服务器、无需命令行**：

1. 下载 **`managebac-plus-extension-0.6.2.zip`** 并解压到固定目录（解压根目录下应直接看到 `manifest.json`）。
2. 打开上表对应浏览器的扩展管理页，开启 **开发者模式** → **加载已解压的扩展程序**（Load unpacked），选择解压后的目录。
3. 登录学校 ManageBac 学生端（如 `https://bnds.managebac.cn` 或 `*.managebac.com`），在工具栏或扩展菜单中打开 **ManageBac+ Collector** → **同步全部课程和课表**。
4. 点击 **打开工作台** / **消息中心** / **课程体系与规则**，直接在浏览器内置离线工作台中查看和配置；数据保存在本机 `chrome.storage.local`。
5. 在工作台侧边栏底部可一键切换 **十一配色 ↔ 炫彩极光** 以及 **浅色 / 深色** 主题，弹窗与页内菜单会同步更新。
6. 配置桌面提醒：在 **打开工作台 → 智能课表 → 🔔 提醒设置** 中确认「开启桌面提醒」，按需选择「刚下课」或「上课前自定义提前 N 分钟」，并开关「老师新消息」「成绩 / 评语更新」；点击「立即校时」可查看授时来源与时钟偏差。
7. 如果只读到课程、成绩一直为 0：请确认 ManageBac 课程页已显示成绩，并把扩展详情中的 **网站访问权限 / 站点访问权限 / Site access** 设为 **在所有网站上 / On all sites**；工作台右上角 **同步 ManageBac** 可重新触发完整采集。

> **旧版数据迁移**：如果你此前使用过旧版 v0.5 / v0.6.0 / v0.6.1 本地服务安装，可在新扩展内置工作台的 **数据管理** 中直接导入原有的 `data/db.json` 文件，课程、成绩、规则与历史记录会无缝迁移至本机浏览器存储。

详细步骤与常见问题见 [INSTALL.md](INSTALL.md)、[INSTALL-MACOS.md](INSTALL-MACOS.md) 和 [INSTALL-WINDOWS.md](INSTALL-WINDOWS.md)。

## 桌面提醒与精准校时

在扩展内置工作台的 **智能课表（`#schedule`）→ 🔔 提醒设置** 中配置：

| 提醒类型 | 默认触发条件 | 点击通知跳转到 |
| --- | --- | --- |
| 上课提醒 | 当天上一节课结束（「刚下课」） | 工作台 `#schedule` 智能课表 |
| 老师新消息 | 自动同步发现新的未读通知 / 班级动态 / 私信摘要 | 工作台 `#messages/<课程ID>` 或 `#messages` |
| 成绩 / 评语更新 | 新成绩、改分、总评变化、分类出分、新评语 | 工作台 `#course/<课程ID>` 科目详情 |

- **提醒时机**：可选「刚下课」或「上课前自定义提前 1–60 分钟」；当天第一节或午休等超过 30 分钟的长课间会自动回退为提前 N 分钟（默认 5 分钟，可修改）。
- **合并与去重**：同一次同步的多条成绩/消息合并为一条通知；同一节课不会重复提醒；开启提醒后的第一次同步只建立基线，不会补弹历史变化。
- **精准校时**：扩展每 6 小时自动校时，也可点击「立即校时」。顺序为 **ManageBac 学校服务器 HTTP `Date` 响应头 → 公开授时接口（timeapi.io / worldtimeapi.org / 淘宝授时）→ 本机时钟**；界面会显示授时来源、相对本机的时钟偏差、校准时间与本机时区。课表时间按设备本地时区解析，请确保电脑时区与学校所在地一致。
- **运行前提**：浏览器（Chrome / Edge 等）必须保持运行；系统通知样式与位置由操作系统决定（Windows 11 默认右下角，macOS 默认右上角），若开启系统「勿扰 / 专注助手」或关闭浏览器通知权限则可能看不到。新消息与成绩提醒依赖自动同步，需要至少一个已登录的 ManageBac 标签页保持打开；通知延迟取决于弹窗中的同步周期（30s / 60s / 5m / 15m）。浏览器完全关闭时不会提醒。

## 核心功能

- **一键双配色切换**：工作台侧边栏一键在 **十一配色**（红砖、校门朱红、晴空蓝与暖石白）与 **炫彩极光** 之间切换，两套方案均内置浅色 / 深色模式，弹窗与页内 `MB+` 菜单同步换肤。
- **首页与单科页（`#home` / `#course/<课程编号>`）**：展示总 GPA、单科 GPA 柱状图、近期动态与 DDL、提分机会，点击科目卡片可查看该课作业、消息与独立模拟器。
- **消息中心（`#messages`）**：汇总通知、班级动态、讨论和私信列表可见摘要，以及本地识别的成绩、改期、提交状态与历史评语；支持搜索、筛选、批量已读和收藏（仅保存于本机，不修改原站状态）。仅采集同校学生端列表页，不自动打开单条消息。
- **课程体系与规则（`#gpa-rules`）**：内置 **BNDS AP**、**A-Level** 和 **IB DP** 可编辑模板，支持 `additive` / `table` 加权、四舍五入与截断、排除规则、逐科覆写与 JSON 导入/导出。BNDS 模板内置 **CNCC 2026–2027 独立换算表**（A* 94.5=4.3 / A 89.5=4.15 / A- 84.5=4.0 / B 69.5=3.0 / C 59.5=2.0 / F 0），与 AP / PreAP / DD 的通用等级表分开编辑。
- **GPA 模拟器**：解析 `Task Category Averages` 分类均分与权重（兼容 `<table>`、flex/grid、turbo-frame、内嵌 JSON 及后台单标签页补全），支持多未考分类联动反推与假设新增作业沙盒。
- **作业与 DDL（`#tasks`）**：按全部待办、紧急/逾期、Summative/Formative/普通任务与已完成筛选；支持未来 14 天日期条、月历、手动任务和 `.ics` 导出。
- **轮转智能课表（`#schedule`）**：支持今天/明天、周视图、`.ics` 导入及手动编辑（手动课表不会被自动同步覆盖）。
- **成绩趋势与 Majors / Minors（`#history`）**：按本地自然日去重记录 GPA 快照，以折线图追踪总 GPA、每门学科的总评曲线，以及按 ManageBac 分类标签自动识别的 Major / Minor 曲线；仅有 1 条快照时会用已出分作业的日期回填估算历史（未登分、缺交或尚未批改的任务不计入），并可悬停查看任意数据日期的各曲线 GPA；AP、A-Level 与 IB 共用同一套趋势视图。
- **自动同步与备份迁移**：扩展弹窗支持 `30s / 60s / 5m / 15m` 后台静默同步与角标未读数；工作台内置 JSON 备份导出 / 导入，支持迁移旧版 `data/db.json`。

## 支持的 Profiles

| Profile | 适用体系 | 状态 |
| --- | --- | --- |
| [`bnds-ap-newui`](profiles/bnds-ap-newui.js) | BNDS 新界面 · AP / PreAP / DD / CNCC | 主力维护 |
| [`alevel-classic`](profiles/alevel-classic.js) | A-Level / AS / IGCSE（A*–U） | 可编辑模板 |
| [`ibdp-newui`](profiles/ibdp-newui.js) | IB DP 1–7 分制（HL / SL / Core） | 可编辑模板 |
| [`myp-criteria`](profiles/myp-criteria.js) | IBMYP Criteria A–D（1–8） | 规划中 |

## 开发者构建与打包（零依赖，无需 `npm install`）

普通用户**不需要**以下命令，直接下载解压扩展 ZIP 即可；以下仅面向修改源码的开发者：

```bash
# 构建扩展（content.js / background.js / workbench）并运行全部测试
npm run check

# 生成发布包（dist/managebac-plus-extension-0.6.2.zip）并自动同步至 site/downloads/
npm run pack
```

## 目录结构

```text
managebac-plus/
├── extension/    # MV3 纯扩展单包（内置离线工作台 + 采集器 + 双通道补全）
├── shared/       # 共享引擎（StoreCore / grading / diff / inbox / timetable / ical / schedule / clock / trends）
├── profiles/     # 课程体系配置（BNDS AP / A-Level / IB DP / MYP）
├── web/          # 工作台前端源码（构建时同步至 extension/workbench/）
├── scripts/      # build.mjs / pack.mjs / generate-icons.mjs
├── tests/        # node --test 单元、回归与集成测试
└── site/         # 介绍与文档静态站
```

## 隐私说明

- 仓库源码、示例数据、文档与测试不包含任何真实学生 ID、课程编号、教师信息、作业标题或成绩数值。
- 所有课程、成绩、任务、课表、消息摘要、主题设置与历史评语仅保存在本机浏览器 `chrome.storage.local`，不连接任何本地或第三方业务服务器，请勿公开导出的 JSON 备份。
- 桌面提醒校时仅向学校 ManageBac 服务器或公开授时接口发送不带 Cookie 的时间请求，不上传任何本地数据。
- DOM 诊断报告自动脱敏，仅保留结构标签、类名与路由模板。
