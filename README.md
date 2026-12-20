# ManageBac+

> 模块化 **「轻量采集插件 + 独立本地 Web 工作台」** 套件，让不同学校、不同课程体系的同学按自己的 ManageBac 类型选用最贴合的优化方案。

当前版本 **v0.2.0** — 首个完整打磨的 Profile：**`BNDS · AP / PreAP / CNCC (New UI)`**。

## 为什么做插件 + 网页，而不是把所有东西塞进弹窗？

1. **采集与展示彻底解耦**：Chrome 扩展极其克制（只挂载一个 `MB+` 胶囊），负责复用你的登录态静默抓取课程、`Task Category Averages` 与任务，不破坏 ManageBac 原生交互。
2. **数据真正本地持久化**：网页自带零依赖本地服务（`http://127.0.0.1:4321`），把每次同步存成 `data/db.json` 与历史快照，能画真实 **GPA 走势曲线**、精准捕捉 **分类均分 / 新成绩 / 改分变动**。
3. **多 Profile 可扩展**：不同学校/课程体系差异巨大，我们把每种 MB 类型拆成独立的 `profiles/*.js` 配置包，同学可以直接选用对应自己的包，也可以提交 PR 补充你的学校！

## 支持的 Profiles

| Profile | 适用类型 | 状态 |
| --- | --- | --- |
| [`bnds-ap-newui`](profiles/bnds-ap-newui.js) | 北京十一学校（`bnds.managebac.cn`）New UI · AP / PreAP / DD / CNCC | **已可用（主力维护）** |
| [`ibdp-newui`](profiles/ibdp-newui.js) | IBDP 1–7 分制 + CAS / EE / TOK | 规划中（欢迎贡献样本） |
| [`myp-criteria`](profiles/myp-criteria.js) | IBMYP Criteria A–D（1–8） | 规划中（欢迎贡献样本） |
| [`alevel-classic`](profiles/alevel-classic.js) | A-Level / IGCSE (A*–U) | 规划中（欢迎贡献样本） |

## 核心功能（BNDS AP · New UI）

- **直接对齐右侧 `Task Category Averages` 表**：自动读取每门课的 `Overall` 和各分类权重/均分（遇到省略号截断导致单个权重缺失时自动按 `100% - 其余权重` 推算），并与 ManageBac 官方总评实时核对（显示 `✓ 与 MB 官方一致`）。
- **多未考分类联动反推器**：比如化学里同时存在 `Final Exam (20%)`、`Quizzes (5%)`、`Participation (5%)` 未出分，可分别设定未考平时项假设分，直接算出 `A+ / A / A-` 对应的 **Final Exam 最低分数**，拖动滑块实时联动**全学期加权 / 未加权 GPA**。
- **自动识别 BNDS 课程轨道**：按课程代码自动归类 `AP` / `PreAP` / `DD` / `CNCC`，体育（`PE`）默认不计入 GPA（每门课均可在网页一键修改学分、加权分和是否计入 GPA）。
- **作业与 DDL 看板 + 历史快照**：看板 / 列表 / 月历三视图、`.ics` 日历导出、真实本地 GPA 走势曲线与变动日志。
- **下节课倒计时与可编辑作息表**：自由修改上下课时间以对齐学校真实铃声表。

## 快速开始（零依赖，无需 `npm install`）

需要 Node.js `>= 20`。

```bash
# 1. 构建采集扩展并运行测试
npm run check

# 2. 启动本地 Web 工作台（仅监听本机 127.0.0.1:4321）
npm start
```

3. 打开浏览器 `chrome://extensions`（或 `edge://extensions`），开启 **开发者模式** → **加载已解压的扩展程序**，选择本仓库下的 **`extension/`** 文件夹。
4. 登录 `https://bnds.managebac.cn`，点击页面右下角 **`MB+` → 同步全部课程到网页**（或点扩展图标一键同步）。
5. 打开 `http://127.0.0.1:4321` 即可使用完整工作台！

> 第一次打开仓库想先看界面？在网页空状态页面点 **「先载入 BNDS 结构样例预览」** 即可体验全部交互与多分类反推滑块。

## 目录结构

```text
managebac-plus/
├── profiles/     # 各 MB 类型的配置文件（BNDS AP 已实现 + IBDP / MYP / A-Level 蓝图）
├── shared/       # 共享引擎（精确分类总评、多未考反推、Diff 快照、课表、iCal）
├── server/       # 零依赖本地 REST API 与 data/db.json 快照存储（仅监听 127.0.0.1）
├── web/          # 独立高颜值本地 Web 工作台
├── extension/    # 极简 Chrome/Edge MV3 采集扩展
├── scripts/      # build.mjs / start.mjs / generate-icons.mjs
└── tests/        # node --test 单元与端到端 API 测试
```

## 隐私说明

- 所有同步数据仅存储在你自己的电脑 `data/db.json` 中，且 **`data/` 已被 `.gitignore` 严格忽略**，永远不会被提交到 Git。
- 扩展不读取或保存你的密码，仅在你已登录的浏览器会话中同源读取你自己可见的页面。
- 如需反馈某页面解析差异，可使用 `MB+ → 发送脱敏 DOM 诊断`（仅包含标题、脱敏路由与分类名，不含姓名或真实分数）。

## 贡献新的 ManageBac Profile

想为你自己的学校/课程体系添加一套专属优化包？复制 `profiles/ibdp-newui.js` 新建一份配置，并附上脱敏的页面结构说明提 PR 即可。
