# ManageBac+

> 模块化 **「轻量采集插件 + 独立本地 Web 工作台」** 套件，先 100% 打穿 **BNDS · New UI (`bnds.managebac.cn`)**，并预留可扩展的多课程体系 Profiles。

当前版本：**v0.3.0**

## 核心亮点（按使用优先级打磨）

1. **GPA 实时监控 + 期末反推 + 网页可视化规则配置（零改代码！）**
   - 直接读取 ManageBac New UI 右侧 **`Task Category Averages`** 表（遇到 CSS 省略号截断单个权重时自动按 `100% - 其余权重` 推算，并显示 **`✓ 与 MB 官方总评一致`**）。
   - 支持 **多未考分类联动反推**（例如同时有 `Final Exam`、`Quizzes`、`Participation` 未出分），可拖动期末滑块实时联动**全学期加权 / 未加权 GPA**，还可添加**假设新增测验/作业**实时试算。
   - 独立 **`GPA 规则配置` 网页**（`#gpa-rules`）：不用碰任何源代码！支持 **空白填空模板**、**累加加分制 (`additive`)** 与 **独立加权表制 (`table`)** 双模式、四舍五入/截断、不及格不加权、排除关键词、单科覆盖表、底部实时试算沙盒条，以及 **JSON 导入/导出分享给同校同学**。
2. **跨科统一作业与 DDL 中心（`#tasks`）**
   - 汇总全部课程任务，自带未来 14 天 DDL 压力分布条、关键词/科目/类型/状态（含 `Not Assessed Yet`）筛选，支持 **看板 / 列表 / 月历** 三视图切换与 `.ics` 日历导出。
3. **动态变动监控与历史快照（`#history`）**
   - 本地服务（`127.0.0.1:4321`）持久化 `data/db.json` 与历史快照，自动记录新作业、DDL 变动、新出分、改分、分类均分变动、老师评语与状态变化，并支持 **SSE `/api/stream` 实时推送刷新网页**。
4. **双通道 BNDS New UI 采集器（`extension/`）**
   - 同时兼容 `<table>` 与非表格 flex/grid `Task Category Averages` 布局、独立横杠 `-` 未出分项、tooltip 全称还原、Turbo-frame 与内嵌 JSON 提取。
   - 快速 `fetch()` 未抓到分类表时，自动回退到**单一可复用后台隐藏标签页渲染抓取**，并输出详细的 `syncReport` 同步健康面板与脱敏 DOM 诊断报告。

## 支持的 Profiles

| Profile | 适用类型 | 状态 |
| --- | --- | --- |
| [`bnds-ap-newui`](profiles/bnds-ap-newui.js) | 北京十一学校（`bnds.managebac.cn`）New UI · AP / PreAP / DD / CNCC | **已可用（主力维护）** |
| [`ibdp-newui`](profiles/ibdp-newui.js) | IBDP 1–7 分制 + CAS / EE / TOK | 规划中 |
| [`myp-criteria`](profiles/myp-criteria.js) | IBMYP Criteria A–D（1–8） | 规划中 |
| [`alevel-classic`](profiles/alevel-classic.js) | A-Level / IGCSE (A*–U) | 规划中 |

## 快速开始（零依赖，无需 `npm install`）

需要 Node.js `>= 20`。

```bash
# 1. 构建采集扩展并运行测试
npm run check

# 2. 启动本地 Web 工作台（仅监听本机 127.0.0.1:4321）
npm start
```

3. 打开 `chrome://extensions`（或 `edge://extensions`），开启 **开发者模式** → **加载已解压的扩展程序**，选择本仓库下的 **`extension/`** 文件夹。
4. 打开并登录 `https://bnds.managebac.cn`，点击右下角 **`MB+` → 同步全部课程到网页**（或点扩展图标一键同步）。
5. 打开 `http://127.0.0.1:4321`（扩展同步完成时网页会自动通过 SSE 刷新！）：
   - 先到 **`GPA 规则配置`** 页填入或微调你们项目的 GPA 边界与加权规则，点 **「导出分享 JSON」** 还能直接发给同学导入。
   - 若某门课同步异常，打开 **`课表与诊断`** 页查看每科 `syncReport` 详情，或点 `MB+ → 发送脱敏 DOM 诊断`。

## 目录结构

```text
managebac-plus/
├── profiles/     # 各 MB 类型的配置文件 + 4 份 GPA 规则模板
├── shared/       # 共享引擎（双模式 GPA、多未考反推、假设测验、Diff 快照、课表、iCal）
├── server/       # 零依赖本地 REST API + SSE /api/stream + data/db.json 存储
├── web/          # 独立 Web 工作台（GPA 与反推 / DDL / 趋势 / GPA 规则配置 / 课表与诊断）
├── extension/    # 轻量 Chrome/Edge MV3 采集扩展（含后台隐藏标签页渲染兜底）
├── scripts/      # build.mjs / start.mjs / generate-icons.mjs
└── tests/        # node --test 单元、解析器回归与端到端 HTTP/SSE 测试
```

## 隐私说明

- 所有同步数据仅存储在你自己的电脑 `data/db.json` 中，且 **`data/` 已被 `.gitignore` 严格忽略**，永远不会被提交到 Git。
- 扩展不读取或保存账号密码，仅在你已登录的同源浏览器会话中读取你自己可见的页面。
- 脱敏 DOM 诊断仅保留容器标签/类名/路由模板，自动将数字替换为 `#` 并剥离个人信息。
