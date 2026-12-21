# ManageBac+

> 模块化 **「轻量采集扩展 + 独立本地 Web 工作台」** 套件，零外部依赖（Node.js >= 20），优先深度适配 **BNDS · New UI (`bnds.managebac.cn`)**，并预留可扩展的多课程体系 Profiles。

当前版本 **v0.6.0**

## 学生常用入口

- 在 **GPA 与算分** 点击任意科目卡片进入独立的 `#course/<课程编号>` 页面。可直接切换科目，查看本课作业、消息、班级动态和讨论，或调整本课的成绩模拟。浏览器后退和“全部科目”可以回到原卡片位置。
- 从扩展弹窗、页内 MB+ 菜单或工作台侧栏打开 **消息中心**（`#messages`）。搜索标题、摘要或科目，按类型、科目、未读和收藏筛选。批量已读只作用于当前筛选出的未读项。已读和收藏只保存在本机，不会修改原站状态。
- 消息中心汇总 ManageBac 通知、班级动态、讨论和私信列表中可见的摘要，以及本地识别出的成绩、作业改期、提交状态和老师评语。历史评语也可检索，没有发布时间的评语显示为“历史评语”。需要附件、完整内容或回复时，从消息打开原站。
- 采集器只访问同校学生端的列表页，不自动打开单条消息。自动同步会轮换检查课程动态，手动全量同步会检查已发现的课程列表。若学校通过动态加载提供通知，请打开顶部铃铛或班级动态并等待列表显示。学校没有提供的独立私信入口、未加载的记录或被隐藏的内容无法补全。工作台未读数包含本地动态，和原站铃铛可能不同。

## 从旧版更新

1. 在原安装目录更新代码，保留本机 `data/`，运行 `npm run check` 并重启本地工作台。旧版在成绩加载前误标的课程会自动恢复，逐科 GPA 设置保留。
2. 在 `chrome://extensions` 或 `edge://extensions` 重新加载 **ManageBac+ Collector**，刷新已登录的 ManageBac 学生工作区和本地网页。
3. 在插件弹窗点击 **同步全部课程和课表**。在“GPA 与算分”查看所有课程和实际计分门数。未出分课程会保留，体育和自习课仍按已有规则处理。
4. 在“智能课表”核对周次和节数。BNDS 使用 `/student/timetables` 的周视图，并沿页面提供的链接读取相邻周。其他周会显示“尚未同步”，点击 **在 ManageBac 打开这一周** 即可补充。手动排课仍优先保留。

## 核心亮点

### 1. Vibrant Prism Daylight & Aurora Dark 双主题 + 学科专属色卡
- 全新 **Prism Daylight** 亮色玻璃质感与 **Aurora Dark** 暗色极光主题无缝切换，视觉层次清晰、长时间阅读护眼。
- **Subject Color Identity**：每门课程自动分配辨识度高的学科色彩体系，贯穿 GPA 卡片、DDL 时间轴、月历、智能课表与趋势对比图，扫一眼就能区分科目。

### 2. 一体化期末冲刺 GPA 模拟器 + 可视化 GPA 规则配置器（零改代码）
- 直接读取 ManageBac New UI **`Task Category Averages`** 分类均分表，遇到单个权重被 CSS 省略号截断时自动按剩余权重推算，并核验与 MB 官方总评的一致性。
- 支持**多未考分类联动反推**（例如同时有期末考、测验与课堂参与未出分），拖动目标分数滑块即可实时重算单科总评与全学期加权 / 未加权 GPA，并支持添加**假设新增测验 / 作业**沙盒试算。
- 独立 **`GPA 规则配置` 页面**（`#gpa-rules`）：无需修改任何源代码！支持累加加分制（`additive`）与独立加权表制（`table`）、**`.5` 四舍五入取整**与截断控制、不及格不加权、排除关键词、单科覆盖表与底部实时试算条，并支持 **JSON 导入 / 导出**分享给同校同学；配置完成后可通过顶部入口与快捷键等隐藏触发方式随时重新打开。

### 3. 自解释 DDL 雷达（`#tasks`）
- 跨科汇总全部作业与评估任务，清晰区分 **Summative** 与 **Formative** 类型并展示对应 **Category Weight 分类权重**。
- 自带**口语化中文倒计时**（如今日 / 明日 / 剩余天数 / 逾期提示）与**未来 14 天 DDL 压力分布条**，避免关键大考扎堆。
- 支持 **时间轴 / 月历 / 归档** 多视图切换、多维筛选与本地完成勾选，自动清理超期往期未评估任务，并支持一键导出 **`.ics`** 日历文件。

### 4. 轮转智能课表（`#schedule`）
- 内置 **`今天` / `明天`** 快捷视角与 **周一至周五轮转周视图**，适配多日轮转课表与常规周课表两种模式。
- 提供 **`.ics` 订阅 / 上传 / 粘贴导入**（自动匹配课程并解析上课时间、教室与教师信息）以及**手动课表编辑器**（`PUT /api/timetable`），手动编辑后的课表会被标记为 `source: "manual"`，不会被后续自动同步覆盖。

### 5. 每日 GPA 趋势与学科基准尺图（`#history`）
- 本地服务按**本地自然日去重**保存 GPA 与单科分数快照，告别高频同步噪音。
- 配备 **Subject Benchmark Ruler Chart 学科基准尺图**，直观对比各科当前百分比与目标等第线差距。
- 仅高亮展示高信号成绩变动事件（总评变化、分类均分更新、新出分、改分与老师评语），减少无意义的批量作业通知干扰。

### 6. 自动同步采集器与实时推送（`extension/`）
- 支持 **`30s / 60s / 5m / 15m`** 后台自动同步频率切换，一键开启或调整，无需频繁手动刷新。
- **双通道采集引擎**：兼容 `<table>` 与 flex/grid `Task Category Averages` 布局、Turbo-frame 与内嵌 JSON 提取；快速 `fetch()` 未取到分类表时，自动回退至**单一可复用后台隐藏标签页渲染抓取**。
- 本地服务器通过 **SSE `/api/stream`** 实时推送状态更新（含同步、GPA 规则、课表导入与手动编辑），网页工作台无需手动 F5 即可自动刷新。

## 支持的 Profiles

| Profile | 适用类型 | 状态 |
| --- | --- | --- |
| [`bnds-ap-newui`](profiles/bnds-ap-newui.js) | 北京十一学校（`bnds.managebac.cn`）New UI · AP / PreAP / DD / CNCC | **已可用（主力维护）** |
| [`ibdp-newui`](profiles/ibdp-newui.js) | IBDP 1–7 分制 + CAS / EE / TOK | 规划中 |
| [`myp-criteria`](profiles/myp-criteria.js) | IBMYP Criteria A–D（1–8） | 规划中 |
| [`alevel-classic`](profiles/alevel-classic.js) | A-Level / IGCSE (A*–U) | 规划中 |

## 快速开始（零依赖，无需 `npm install`）

环境要求：**Node.js `>= 20`**（全程零第三方 npm 依赖）。

ZIP 分发包的完整安装、更新与常见问题见 [INSTALL.md](INSTALL.md)。

```bash
# 1. 构建采集扩展并运行测试
npm run check

# 2. 启动本地 Web 工作台（仅监听本机 127.0.0.1:4321）
npm start
```

3. 打开 `chrome://extensions`（或 `edge://extensions`），开启 **开发者模式** → **加载已解压的扩展程序**，选择本仓库下的 **`extension/`** 目录。
4. 登录 `https://bnds.managebac.cn`，可在扩展弹窗设置 **`30s / 60s / 5m / 15m`** 自动同步，或点击 **同步全部课程和课表**。
5. 访问 `http://127.0.0.1:4321`：
   - 首次使用可在 **`GPA 规则配置`** 中填入或导入同校 JSON 规则，启用 `.5` 取整、加权模式与课程排除项；之后也可随时通过隐藏触发入口重新打开调整。
   - 在 **智能课表** 查看自动同步的周课表，也可导入 `.ics` 课表日历或使用手动编辑器。
   - 若某门课同步异常，可在健康诊断面板查看每科 `syncReport` 或发送脱敏 DOM 诊断报告。

## 本地 API 概览

- `GET /api/health` — 服务版本与同步状态
- `GET /api/state` / `GET /api/stream` — 全量工作台状态与 SSE 实时推送
- `GET / PUT /api/gpa-rules` — 读取与保存可视化 GPA 规则
- `POST /api/sync` — 接收浏览器扩展课程 / 任务 / 课表 / 考勤同步
- `PATCH /api/inbox` — 按消息 ID 列表设置本机已读状态和收藏（`{ ids, read?, starred? }`）
- `POST /api/timetable/import-ics` — 导入并解析 `.ics` 课表文件（`{ icsText }`）
- `PUT /api/timetable` — 保存手动编辑的课表（`{ slots, datedEvents, mode }`）
- `GET /api/export.ics` — 导出任务 DDL 为 `.ics` 日历

## 目录结构

```text
managebac-plus/
├── profiles/     # 各课程体系 Profiles（bnds-ap-newui 等）与 GPA 规则模板
├── shared/       # 共享纯逻辑引擎（grading / diff / ical / schedule / sample-data）
├── server/       # 零依赖 Node.js HTTP REST API + SSE + 本地 data/db.json 存储与自愈
├── web/          # 独立 Web 工作台（Prism Daylight / Aurora Dark、GPA、DDL、课表、趋势）
├── extension/    # Chrome/Edge MV3 轻量采集扩展（自动同步 + 双通道抓取兜底）
├── scripts/      # build.mjs / start.mjs / generate-icons.mjs
└── tests/        # node --test 单元、解析回归与端到端 HTTP/SSE 测试
```

## 隐私说明

- **零个人数据入库**：本仓库源码、示例数据、文档与测试中不包含任何真实学生 ID、课程编号、作业标题或成绩数值。
- **纯本机存储**：所有同步数据仅保存在你自己的电脑 `data/db.json` 中，且 **`data/` 已被 `.gitignore` 严格忽略**，不会上传到任何第三方服务器。
- **最小权限监听**：本地服务默认仅绑定 `127.0.0.1:4321`（仅本机可访问），不读取、不存储账号密码，仅在你已登录的同源浏览器会话中采集你本人可见的页面信息。
- **脱敏诊断**：诊断报告仅保留容器标签、类名与路由模板，自动替换数字并剥离个人信息。
- **消息隐私**：原站消息的标题、纯文本摘要、时间和原文链接存储于本机 `data/db.json`，最多保留 300 条原站记录，另有最近 120 条本地变动和已有作业评语。只在自己的设备和浏览器账号中使用。不要公开数据库或本地备份。
