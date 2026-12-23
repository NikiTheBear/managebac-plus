# ManageBac+ 介绍与文档站

> 作者：**SCP7097 && NikiTheBear**

**在线访问：<https://scp7097.github.io/SCP7097-NikiTheBear/>**（文档：<https://scp7097.github.io/SCP7097-NikiTheBear/docs.html>）

已发布在 `SCP7097/SCP7097-NikiTheBear` 的 `gh-pages` 分支（仅包含 `site/` 目录内容与 `.nojekyll`，由 GitHub Pages 自动构建，强制 HTTPS）。上游仓库 `NikiTheBear/managebac-plus` 的 `main` 分支未改动。

零构建的静态站点（纯 HTML / CSS / JS，无外部字体、无 CDN、无第三方脚本），可直接双击 `index.html` 打开，也可以把整个 `site/` 目录丢到任意静态托管（GitHub Pages、Vercel、Netlify、Cloudflare Pages 等）。

## 页面

- `index.html` — 介绍首页：交互式工作台预览、功能 Bento、可拖动 BNDS GPA 计算器、桌面提醒 / 精准校时演示、纯扩展单包架构、下载安装。
- `docs.html` — 文档中心：快速开始、纯扩展单包安装与旧版迁移、首次同步与双配色导览、全部功能指南、GPA 规则与 CNCC 2026–2027 独立表、提醒校时、浏览器支持、隐私、FAQ、开发架构、更新日志。
- `assets/` — `styles.css`、`app.js`、`favicon.svg` 与校园插画 `campus.svg`。
- `downloads/` — 与仓库 `dist/` 同步的 v0.6.2 纯扩展单包（`managebac-plus-extension-0.6.2.zip`）。

## 本地预览

```bash
# 任选其一
python -m http.server 8000 --directory site
npx serve site
```

打开 `http://localhost:8000/`。直接双击 `site/index.html` 也可以正常使用（搜索、主题切换、计算器等全部可用）。

## 发布前同步下载文件

`npm run pack` 会自动打包并同步纯扩展 ZIP 到 `site/downloads/`；如需手动同步，可执行：

```bash
npm run pack
cp dist/managebac-plus-extension-0.6.2.zip site/downloads/
```

如果版本号变化，同时更新两处 HTML 中的 ZIP 文件名、`v0.6.2` 文案、`docs.html` 的更新日志与 `app.js` 的 `SEARCH_INDEX`。

## 设计说明

- 配色取自十一学校校园印象：红砖 `#8B2F25` / `#9A3D30`、校门朱红 `#D94836` / `#EB4E3D`、晴空蓝 `#4D8EE8` / `#67A7FD`、暖石白 `#F6F0E6` 与墨色 `#1F1819`。
- `assets/campus.svg` 是风格化校园插画（红砖教学楼、竖排校名与三座菱形校门），不是官方标识或实景照片。页脚已注明本项目为独立开源项目，与学校及 ManageBac 官方无关。
- 默认跟随系统深浅色，也可用页头按钮切换；主题保存在 `localStorage` 的 `mbp-site-theme`。
- 动效遵循 `prefers-reduced-motion`；搜索支持 `Ctrl / ⌘ + K`、`/` 与方向键；文档支持侧栏高亮、右侧目录、阅读进度、代码复制与移动端目录抽屉。
