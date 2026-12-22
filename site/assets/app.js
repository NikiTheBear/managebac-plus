/* ManageBac+ site interactions — zero dependencies, works on file:// and static hosts. */
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  var body = doc.body;
  var isDocs = body.classList.contains('page-docs');
  var isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function $(sel, ctx) { return (ctx || doc).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); }
  function on(el, evt, fn, opts) { if (el) el.addEventListener(evt, fn, opts); }

  /* ---------- 1. Header: scroll state, theme, shortcuts ---------- */
  $$('[data-shortcut-hint]').forEach(function (el) { el.textContent = isMac ? '⌘K' : 'Ctrl K'; });

  var header = $('#site-header');
  function syncHeader() {
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 6);
  }
  on(window, 'scroll', syncHeader, { passive: true });
  syncHeader();

  var themeToggle = $('#theme-toggle');
  var metaTheme = $('meta[name="theme-color"]');
  function syncThemeMeta() {
    if (metaTheme) metaTheme.setAttribute('content', root.dataset.theme === 'dark' ? '#141011' : '#f6f0e6');
  }
  syncThemeMeta();
  on(themeToggle, 'click', function () {
    var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('mbp-site-theme', next); } catch (e) {}
    syncThemeMeta();
  });

  /* ---------- 2. Mobile drawer ---------- */
  var menuToggle = $('#menu-toggle');
  var mobileDrawer = $('#mobile-drawer');
  function setDrawer(open) {
    if (!mobileDrawer || !menuToggle) return;
    mobileDrawer.hidden = !open;
    menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    body.classList.toggle('no-scroll', open);
    if (open) {
      var first = $('a, button', mobileDrawer);
      if (first) first.focus({ preventScroll: true });
    }
  }
  on(menuToggle, 'click', function () {
    setDrawer(mobileDrawer ? mobileDrawer.hidden : false);
  });
  if (mobileDrawer) {
    $$('a', mobileDrawer).forEach(function (a) { on(a, 'click', function () { setDrawer(false); }); });
  }
  on(window, 'resize', function () { if (window.innerWidth > 960 && mobileDrawer && !mobileDrawer.hidden) setDrawer(false); });

  /* ---------- 3. Workbench preview tabs (home page) ---------- */
  var wbMeta = {
    home: { title: '首页', sub: '总 GPA、各科统计与未来 DDL' },
    trends: { title: '成绩趋势', sub: '自然日快照 · 历史回填 · Major / Minor 曲线' },
    schedule: { title: '智能课表', sub: '周视图 · 轮转课表 · 课前提醒' },
    inbox: { title: '消息中心', sub: '通知、动态与本地识别的学习变化' }
  };
  var wbButtons = $$('.wb-nav-btn[data-wb-tab]');
  var wbPanels = $$('.wb-panel[data-wb-panel]');
  var wbTitle = $('#wb-title');
  var wbSub = $('#wb-sub');
  function switchWbTab(name) {
    if (!wbMeta[name]) return;
    wbButtons.forEach(function (btn) {
      var active = btn.dataset.wbTab === name;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    wbPanels.forEach(function (panel) {
      var active = panel.dataset.wbPanel === name;
      panel.classList.toggle('is-active', active);
      if (active) panel.removeAttribute('hidden'); else panel.setAttribute('hidden', '');
    });
    if (wbTitle) wbTitle.textContent = wbMeta[name].title;
    if (wbSub) wbSub.textContent = wbMeta[name].sub;
  }
  wbButtons.forEach(function (btn) {
    on(btn, 'click', function () { switchWbTab(btn.dataset.wbTab); });
  });

  /* ---------- 4. Reveal on scroll ---------- */
  var revealEls = $$('[data-reveal]');
  if ('IntersectionObserver' in window && !reduceMotion) {
    var revealIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          revealIO.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    revealEls.forEach(function (el) { revealIO.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add('is-visible'); });
  }

  /* ---------- 5. GPA calculator (home page) ---------- */
  var calc = $('#gpa-calculator');
  if (calc) {
    var GENERAL_BANDS = [
      { label: 'A+', min: 95, gpa: 4.3 },
      { label: 'A', min: 90, gpa: 4.0 },
      { label: 'A-', min: 85, gpa: 3.75 },
      { label: 'B', min: 80, gpa: 3.5 },
      { label: 'C', min: 70, gpa: 3.0 },
      { label: 'D', min: 60, gpa: 2.0 },
      { label: 'F', min: 0, gpa: 0 }
    ];
    var CNCC_BANDS = [
      { label: 'A*', min: 94.5, gpa: 4.3 },
      { label: 'A', min: 89.5, gpa: 4.15 },
      { label: 'A-', min: 84.5, gpa: 4.0 },
      { label: 'B', min: 69.5, gpa: 3.0 },
      { label: 'C', min: 59.5, gpa: 2.0 },
      { label: 'F', min: 0, gpa: 0 }
    ];
    var DEFAULTS = { chem: 94, physics: 92, csa: 97, english: 89, chinese: 91.5 };
    var calcRows = $$('.calc-row', calc);
    var calcTotal = $('#calc-total');
    var calcVerdict = $('#calc-verdict');
    var calcDetail = $('#calc-detail');
    var calcRing = $('#calc-ring-value');
    var RING_C = 2 * Math.PI * 40;

    function bandFor(percent, scale) {
      var bands = scale === 'cncc' ? CNCC_BANDS : GENERAL_BANDS;
      for (var i = 0; i < bands.length; i++) {
        if (percent >= bands[i].min - 1e-9) return bands[i];
      }
      return bands[bands.length - 1];
    }

    function updateCalc() {
      if (!calcRows.length) return;
      var sum = 0;
      calcRows.forEach(function (row) {
        var input = $('input[type="range"]', row);
        if (!input) return;
        var val = parseFloat(input.value) || 0;
        var band = bandFor(val, row.dataset.scale);
        var bandEl = $('[data-band]', row);
        var gpaEl = $('[data-gpa]', row);
        var pctEl = $('[data-pct]', row);
        if (bandEl) bandEl.textContent = band.label;
        if (gpaEl) gpaEl.textContent = band.gpa.toFixed(2);
        if (pctEl) pctEl.textContent = val.toFixed(1) + '%';
        input.style.setProperty('--fill', Math.max(0, Math.min(100, val)) + '%');
        input.setAttribute('aria-valuetext', val.toFixed(1) + '%，' + band.label + '，GPA ' + band.gpa.toFixed(2));
        sum += band.gpa;
      });
      var avg = sum / calcRows.length;
      var shown = avg.toFixed(2);
      if (calcTotal) calcTotal.textContent = shown;
      if (calcRing) calcRing.style.strokeDashoffset = String(RING_C * (1 - Math.max(0, Math.min(1, avg / 4.3))));
      var verdict = '需要重点补强';
      if (avg >= 4.15) verdict = '稳居 A 档，正向 A+ 区间靠近';
      else if (avg >= 3.85) verdict = '稳稳落在 A 档';
      else if (avg >= 3.75) verdict = '已到 A-，再提一点就是 A';
      else if (avg >= 3.0) verdict = '目前处于 B 区间';
      else if (avg >= 2.0) verdict = '目前处于 C 区间';
      if (calcVerdict) calcVerdict.textContent = verdict;
      if (calcDetail) calcDetail.textContent = calcRows.length + ' 门计入课程 · PE 已按规则排除 · 四舍五入保留 2 位小数';
    }

    calcRows.forEach(function (row) {
      var input = $('input[type="range"]', row);
      on(input, 'input', updateCalc);
      on(input, 'change', updateCalc);
    });
    on($('#calc-reset'), 'click', function () {
      calcRows.forEach(function (row) {
        var input = $('input[type="range"]', row);
        if (!input) return;
        var key = row.dataset.course;
        input.value = key in DEFAULTS ? DEFAULTS[key] : 90;
      });
      updateCalc();
    });
    updateCalc();
  }

  /* ---------- 6. Notification & clock demo (home page) ---------- */
  var notifDemo = $('#notif-demo');
  if (notifDemo) {
    var notifTitle = $('#notif-title');
    var notifBody = $('#notif-body');
    var notifRoute = $('#notif-route');
    var notifExtra = $('#notif-extra');
    var notifToast = $('#notif-toast');
    var notifOptions = $('[data-notif-options="class"]', notifDemo);
    var classModeNote = $('#class-mode-note');
    var notifTabs = $$('[data-notif-tab]', notifDemo);
    var modeBtns = $$('[data-class-mode]', notifDemo);
    var state = { type: 'class', mode: 'break' };

    var NOTIF_COPY = {
      class: {
        break: {
          title: '上课提醒 · 刚下课',
          body: 'AP Physics I · S401 · 10:05 上课（还有 10 分钟）',
          route: '点击跳转 → 智能课表 #schedule',
          note: '当天上一节课结束时提醒，适合换教室、准备下一节课。第一节或超过 30 分钟的长课间，会自动回退为提前 N 分钟。',
          extra: '提前分钟数支持 1–60，默认 5；同一节课不会重复提醒，开启提醒后的第一次同步只建立基线，不补弹历史变化。'
        },
        before: {
          title: '上课提醒 · 课前 5 分钟',
          body: 'AP Physics I · S401 · 10:05 上课（还有 5 分钟）',
          route: '点击跳转 → 智能课表 #schedule',
          note: '在下节课开始前 5 分钟提醒；可在「智能课表 → 🔔 提醒设置」中调整提前量（1–60 分钟）。',
          extra: '超过 30 分钟的长课间会回退为提前 N 分钟；同一节课不会重复提醒，开启提醒后的第一次同步只建立基线。'
        }
      },
      message: {
        title: '新消息 · AP Physics I',
        body: '本周实验课调至物理实验室 — 周三的实验课改在物理实验室进行，请带好实验记录本和计算器。',
        route: '点击跳转 → 消息中心 #messages/10000102',
        extra: '自动同步发现新的未读通知、班级动态、讨论或私信摘要时提醒；同一次同步的多条消息合并为一条通知。'
      },
      grade: {
        title: '成绩更新 · AP Chemistry 10',
        body: 'Stoichiometry Practice 已出分 — 24 / 25（A）',
        route: '点击跳转 → 科目详情 #course/10000101',
        extra: '新成绩、改分、总评变化、分类出分与新评语都会触发提醒；开启提醒后的第一次同步只建立基线，不补弹历史变化。'
      }
    };

    function pulseToast() {
      if (!notifToast || reduceMotion) return;
      notifToast.style.animation = 'none';
      void notifToast.offsetWidth;
      notifToast.style.animation = '';
    }

    function renderNotif() {
      var copy;
      if (state.type === 'class') copy = NOTIF_COPY.class[state.mode];
      else copy = NOTIF_COPY[state.type];
      if (notifTitle) notifTitle.textContent = copy.title;
      if (notifBody) notifBody.textContent = copy.body;
      if (notifRoute) notifRoute.textContent = copy.route;
      if (notifExtra) notifExtra.textContent = copy.extra;
      if (notifOptions) notifOptions.hidden = state.type !== 'class';
      if (classModeNote && copy.note) classModeNote.textContent = copy.note;
      notifTabs.forEach(function (btn) {
        btn.setAttribute('aria-selected', btn.dataset.notifTab === state.type ? 'true' : 'false');
      });
      modeBtns.forEach(function (btn) {
        btn.classList.toggle('is-active', btn.dataset.classMode === state.mode);
        btn.setAttribute('aria-pressed', btn.dataset.classMode === state.mode ? 'true' : 'false');
      });
      pulseToast();
    }

    notifTabs.forEach(function (btn) {
      on(btn, 'click', function () {
        state.type = btn.dataset.notifTab;
        renderNotif();
      });
    });
    modeBtns.forEach(function (btn) {
      on(btn, 'click', function () {
        state.mode = btn.dataset.classMode;
        state.type = 'class';
        renderNotif();
      });
    });
    renderNotif();
  }

  var localTz = $('#local-tz');
  if (localTz) {
    try { localTz.textContent = Intl.DateTimeFormat().resolvedOptions().timeZone || '本机时区'; }
    catch (e) { localTz.textContent = '本机时区'; }
  }

  var liveClock = $('#live-clock');
  if (liveClock) {
    var tickClock = function () {
      var now = new Date();
      liveClock.textContent = now.toLocaleTimeString('zh-CN', { hour12: false });
      liveClock.setAttribute('datetime', now.toISOString());
    };
    tickClock();
    window.setInterval(tickClock, 1000);
  }

  /* ---------- 7. Docs: TOC, scrollspy, reading progress, drawer ---------- */
  var docsSidebar = $('#docs-sidebar');
  var docsBackdrop = $('#docs-sidebar-backdrop');
  var docsMenuToggle = $('#docs-menu-toggle');
  var docsSidebarClose = $('#docs-sidebar-close');
  var toTop = $('#to-top');
  var tocNav = $('#doc-toc-nav');
  var dmbCurrent = $('#dmb-current');
  var readingBar = $('#read-progress-bar');

  function setDocsSidebar(open) {
    if (!docsSidebar) return;
    docsSidebar.classList.toggle('is-open', open);
    if (docsBackdrop) docsBackdrop.hidden = !open;
    if (docsMenuToggle) docsMenuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    body.classList.toggle('no-scroll', open);
    if (open && docsSidebarClose) docsSidebarClose.focus({ preventScroll: true });
  }
  on(docsMenuToggle, 'click', function () { setDocsSidebar(!docsSidebar.classList.contains('is-open')); });
  on(docsSidebarClose, 'click', function () { setDocsSidebar(false); });
  on(docsBackdrop, 'click', function () { setDocsSidebar(false); });
  if (docsSidebar) {
    $$('a[href^="#"]', docsSidebar).forEach(function (a) { on(a, 'click', function () { setDocsSidebar(false); }); });
  }
  on(toTop, 'click', function () { window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }); });

  var headings = [];
  var refreshDocsScroll = null;
  if (isDocs) {
    var sections = $$('.doc-section[id]');
    sections.forEach(function (sec) {
      var h2 = $('h2', sec);
      var secTitle = '';
      if (h2) {
        secTitle = h2.textContent.replace(/#\s*$/, '').trim();
        headings.push({ id: sec.id, text: secTitle, level: 2, sectionTitle: secTitle, sectionId: sec.id });
      }
      $$('h3[id]', sec).forEach(function (h3) {
        headings.push({ id: h3.id, text: h3.textContent.trim(), level: 3, sectionTitle: secTitle, sectionId: sec.id });
      });
    });

    if (tocNav) {
      tocNav.innerHTML = '';
      headings.forEach(function (h) {
        var a = doc.createElement('a');
        a.href = '#' + h.id;
        a.textContent = h.text;
        if (h.level === 3) a.className = 'sub';
        tocNav.appendChild(a);
      });
    }

    var sideLinks = $$('.docs-nav a[href^="#"]');
    var tocLinks = tocNav ? $$('a[href^="#"]', tocNav) : [];
    var lastActiveId = '';
    var ticking = false;

    function updateDocsScroll() {
      ticking = false;
      var y = window.scrollY || window.pageYOffset;
      var vh = window.innerHeight || doc.documentElement.clientHeight;
      var docH = Math.max(1, root.scrollHeight - vh);
      if (readingBar) readingBar.style.width = Math.max(0, Math.min(100, (y / docH) * 100)) + '%';
      if (toTop) toTop.classList.toggle('is-visible', y > 640);

      var active = headings[0];
      for (var i = 0; i < headings.length; i++) {
        var el = doc.getElementById(headings[i].id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= 132) active = headings[i];
        else break;
      }
      if (!active) return;
      if (active.id !== lastActiveId) {
        lastActiveId = active.id;
        var sideHref = '#' + (active.sectionId || active.id);
        sideLinks.forEach(function (a) { a.classList.toggle('is-active', a.getAttribute('href') === sideHref); });
        tocLinks.forEach(function (a) { a.classList.toggle('is-active', a.getAttribute('href') === '#' + active.id); });
        if (dmbCurrent) dmbCurrent.textContent = active.sectionTitle || active.text;
        var activeToc = tocNav && $('a.is-active', tocNav);
        if (activeToc) {
          var navRect = tocNav.getBoundingClientRect();
          var linkRect = activeToc.getBoundingClientRect();
          if (linkRect.top < navRect.top || linkRect.bottom > navRect.bottom) activeToc.scrollIntoView({ block: 'nearest' });
        }
      }
    }
    function requestDocsScroll() {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(updateDocsScroll);
      }
    }
    on(window, 'scroll', requestDocsScroll, { passive: true });
    on(window, 'resize', requestDocsScroll);
    updateDocsScroll();
    refreshDocsScroll = updateDocsScroll;
    on(window, 'resize', function () { if (window.innerWidth > 960 && docsSidebar && docsSidebar.classList.contains('is-open')) setDocsSidebar(false); });
  }

  /* ---------- 7b. Reliable landing on cross-page hash targets ---------- */
  function alignHashTarget() {
    if (!location.hash || location.hash === '#') return;
    var id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch (e) {}
    var target = doc.getElementById(id);
    if (!target) return;
    var prevBehavior = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    target.scrollIntoView({ block: 'start' });
    root.style.scrollBehavior = prevBehavior;
    if (refreshDocsScroll) refreshDocsScroll();
    else syncHeader();
  }
  on(window, 'load', function () {
    if (!location.hash) return;
    alignHashTarget();
    window.setTimeout(alignHashTarget, 120);
  });
  if (doc.readyState === 'complete' && location.hash) window.requestAnimationFrame(alignHashTarget);

  /* ---------- 8. Copy buttons ---------- */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    var ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    doc.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  $$('[data-copy]').forEach(function (btn) {
    on(btn, 'click', function () {
      var wrap = btn.closest('.code-wrap');
      var codeEl = wrap ? $('code', wrap) : null;
      if (!codeEl) return;
      copyText(codeEl.textContent.replace(/\s+$/, '')).then(function (ok) {
        btn.textContent = ok ? '已复制 ✓' : '复制失败';
        btn.classList.toggle('is-copied', ok);
        window.setTimeout(function () {
          btn.textContent = '复制';
          btn.classList.remove('is-copied');
        }, 1800);
      });
    });
  });

  /* ---------- 9. Search modal ---------- */
  var SEARCH_INDEX = [
    { href: 'docs.html#quickstart', icon: '启', group: '开始', title: '快速开始', desc: '3 分钟上手：下载、解压、加载扩展、登录同步。', keywords: 'quickstart start 上手 安装 快速' },
    { href: 'docs.html#install', icon: '装', group: '开始', title: '安装扩展', desc: '纯扩展版与完整包两种安装方式的总览。', keywords: 'install 安装 下载 zip chrome edge 扩展' },
    { href: 'docs.html#install-extension', icon: '装', group: '开始', title: '纯扩展版安装（推荐）', desc: '无需 Node.js，加载已解压的扩展程序。', keywords: 'zerver pure extension 纯扩展 node 无需 manifest 开发者模式' },
    { href: 'docs.html#install-full', icon: '装', group: '开始', title: '完整包 / 本地服务器版', desc: 'Node.js 20+、127.0.0.1:4321、data/db.json、SSE 与开机自启动。', keywords: 'full local server 完整包 本地服务 node 4321 autostart 自启动' },
    { href: 'docs.html#first-sync', icon: '览', group: '开始', title: '首次同步与界面导览', desc: '弹窗控制、自动同步间隔与工作台路由一览。', keywords: 'sync first 同步 弹窗 popup 路由 自动同步' },
    { href: 'docs.html#home', icon: '首', group: '功能指南', title: '首页与总 GPA', desc: '总 GPA、单科柱状图、近期动态、提分机会与单科详情。', keywords: 'home gpa 首页 总gpa 单科 柱状图 提分 ddl' },
    { href: 'docs.html#trends', icon: '趋', group: '功能指南', title: '成绩趋势', desc: '自然日快照、Major / Minor 曲线与历史回填估算。', keywords: 'trends history 趋势 曲线 major minor 快照 回填' },
    { href: 'docs.html#gpa-rules', icon: '规', group: '功能指南', title: 'GPA 与课程体系', desc: 'BNDS AP、A-Level、IB DP 与 MYP 规则模板。', keywords: 'gpa rules profile 规则 课程体系 加权 additive table 排除' },
    { href: 'docs.html#gpa-bnds', icon: '规', group: '功能指南', title: 'BNDS AP 通用等级表', desc: 'A+ 95 / 4.30 到 F 的 4.3 制换算与 .5 四舍五入。', keywords: 'bnds ap 4.3 等级表 分界线 a+ 95 90 85 四舍五入' },
    { href: 'docs.html#gpa-cncc', icon: '规', group: '功能指南', title: 'CNCC 2026–2027 专属 GPA 表', desc: 'A* 94.5 / 4.3、A 89.5 / 4.15 等独立换算。', keywords: 'cncc 2026 2027 专属 地理 历史 政治 4.15 4.3 94.5 89.5' },
    { href: 'docs.html#gpa-other', icon: '规', group: '功能指南', title: 'A-Level 与 IB DP 默认模板', desc: 'A*–U 四档制与 IB 1–7 分制默认换算。', keywords: 'alevel a-level ib ibdp 1-7 hl sl core tok cas ee 模板' },
    { href: 'docs.html#gpa-simulator', icon: '算', group: '功能指南', title: 'GPA 模拟器', desc: '分类权重解析、多未考分类联动反推与新增作业沙盒。', keywords: 'simulator 模拟器 算分 task category averages 分类 权重 沙盒 反推' },
    { href: 'docs.html#tasks', icon: '务', group: '功能指南', title: '作业与 DDL', desc: '待办筛选、14 天日期条、月历、手动任务与 .ics 导出。', keywords: 'tasks ddl 作业 待办 summative formative ical ics 日历' },
    { href: 'docs.html#schedule', icon: '课', group: '功能指南', title: '轮转智能课表', desc: '今天 / 明天 / 周视图、轮转课表、.ics 导入与手动编辑。', keywords: 'schedule 课表 轮转 周视图 ics 手动 今天 明天' },
    { href: 'docs.html#inbox', icon: '信', group: '功能指南', title: '消息中心', desc: '通知、班级动态、私信摘要与本地识别的成绩 / 改期 / 评语。', keywords: 'inbox messages 消息 通知 私信 班级 评语 改期 收藏 已读' },
    { href: 'docs.html#alerts', icon: '铃', group: '功能指南', title: '桌面提醒与精准校时', desc: '三类系统通知、提醒时机、去重基线、校时回退顺序与运行前提。', keywords: 'alerts notifications clock 提醒 通知 校时 date 服务器 课前 刚下课 授时' },
    { href: 'docs.html#browsers', icon: '览', group: '参考', title: '浏览器支持', desc: 'Chrome、Edge、Brave、Opera、Vivaldi；Firefox / Safari 暂不支持。', keywords: 'browser chrome edge brave opera vivaldi firefox safari 浏览器' },
    { href: 'docs.html#privacy', icon: '私', group: '参考', title: '隐私与安全', desc: '数据存放位置、权限、local-first 与导出备份注意事项。', keywords: 'privacy security 隐私 安全 数据 本机 storage local 权限' },
    { href: 'docs.html#faq', icon: '问', group: '参考', title: '常见问题 FAQ', desc: 'Edge 安装、成绩为 0、收不到提醒、校时失败、端口占用等。', keywords: 'faq 常见问题 为什么 怎么办 收不到 提醒 成绩 0 端口 4321' },
    { href: 'docs.html#architecture', icon: '构', group: '参考', title: '开发与架构', desc: '目录结构、模块职责、开发打包命令与双模式数据流。', keywords: 'architecture dev 架构 开发 目录 模块 npm run check pack start 数据流' },
    { href: 'docs.html#changelog', icon: '志', group: '参考', title: '更新日志', desc: 'v0.6.1 / v0.6.0 / v0.5.x / v0.4.0 / v0.3.0 / v0.2.0 变更记录。', keywords: 'changelog 更新日志 版本 0.6.1 0.6.0 历史' },
    { href: 'index.html#features', icon: '首', group: '介绍首页', title: '核心功能总览', desc: '成绩驾驶舱、轮转课表、消息中心、模拟器、提醒与架构。', keywords: 'features 功能 首页 介绍 bento' },
    { href: 'index.html#gpa-lab', icon: '算', group: '介绍首页', title: 'GPA 交互计算器', desc: '拖动总评百分比，实时体验 BNDS 4.3 制内置规则。', keywords: 'calculator 计算器 交互 demo gpa 实验室' },
    { href: 'index.html#alerts', icon: '铃', group: '介绍首页', title: '提醒与校时演示', desc: '切换三类系统通知与提醒时机，查看校时回退链。', keywords: 'alerts demo 演示 提醒 校时 通知' },
    { href: 'index.html#install', icon: '载', group: '介绍首页', title: '下载与安装', desc: '下载纯扩展版 / 完整包 ZIP 与 PDF 安装说明。', keywords: 'download install 下载 安装 zip pdf 扩展' }
  ];
  var POPULAR_HREFS = ['docs.html#quickstart', 'docs.html#install', 'docs.html#gpa-rules', 'docs.html#alerts', 'docs.html#faq', 'docs.html#architecture'];
  var searchModal = $('#search-modal');
  var searchInput = $('#search-input');
  var searchResults = $('#search-results');
  var searchOpeners = $$('[data-search-open]');
  var searchClosers = $$('[data-search-close]');
  var searchSelected = 0;
  var searchCurrent = [];
  var lastFocused = null;

  function pageBase() {
    var p = location.pathname.split('/').pop() || 'index.html';
    return p === '' ? 'index.html' : p;
  }
  function resolveHref(href) {
    var cur = pageBase();
    if (href.indexOf('docs.html#') === 0 && cur === 'docs.html') return href.slice('docs.html'.length);
    if (href.indexOf('index.html#') === 0 && cur === 'index.html') return href.slice('index.html'.length);
    return href;
  }
  function navigateTo(href) {
    closeSearch(false);
    var target = resolveHref(href);
    if (target.charAt(0) === '#') {
      var el = doc.getElementById(target.slice(1));
      if (el) {
        try { history.pushState(null, '', target); } catch (err) { /* file:// can reject pushState */ }
        el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
        if (isDocs) window.setTimeout(function () { window.dispatchEvent(new Event('scroll')); }, 60);
      } else {
        location.hash = target;
      }
    } else {
      location.href = href;
    }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function renderSearch(query) {
    if (!searchResults) return;
    var q = String(query || '').trim().toLowerCase();
    var tokens = q.split(/\s+/).filter(Boolean);
    var items;
    if (!tokens.length) {
      items = POPULAR_HREFS.map(function (href) {
        return SEARCH_INDEX.filter(function (item) { return item.href === href; })[0];
      }).filter(Boolean);
    } else {
      items = SEARCH_INDEX.map(function (item) {
        var hay = (item.title + ' ' + item.desc + ' ' + item.group + ' ' + item.keywords).toLowerCase();
        var titleLower = item.title.toLowerCase();
        var matched = tokens.every(function (t) { return hay.indexOf(t) !== -1; });
        if (!matched) return null;
        var score = 0;
        tokens.forEach(function (t) {
          if (titleLower.indexOf(t) !== -1) score += 10;
          if (item.keywords.toLowerCase().indexOf(t) !== -1) score += 4;
          if (item.desc.toLowerCase().indexOf(t) !== -1) score += 2;
        });
        return { item: item, score: score };
      }).filter(Boolean).sort(function (a, b) { return b.score - a.score; }).map(function (x) { return x.item; });
    }
    searchCurrent = items;
    searchSelected = 0;
    if (!items.length) {
      searchResults.innerHTML = '<div class="search-empty"><b>没有找到相关内容</b>换个更短的关键词试试，例如「GPA」「安装」「提醒」或「校时」。</div>';
      return;
    }
    var html = '<div class="search-group-label">' + (tokens.length ? '搜索结果 · ' + items.length + ' 条' : '常用页面') + '</div>';
    items.forEach(function (item, idx) {
      html += '<button type="button" class="search-result' + (idx === 0 ? ' is-selected' : '') + '" role="option" data-search-idx="' + idx + '" data-search-href="' + escapeHtml(item.href) + '">'
        + '<span class="sr-icon">' + escapeHtml(item.icon) + '</span>'
        + '<span class="sr-copy"><b>' + escapeHtml(item.title) + '</b><small>' + escapeHtml(item.group + ' · ' + item.desc) + '</small></span>'
        + '<span class="sr-arrow">↵</span></button>';
    });
    searchResults.innerHTML = html;
    $$('.search-result', searchResults).forEach(function (btn) {
      on(btn, 'click', function () { navigateTo(btn.dataset.searchHref); });
      on(btn, 'mouseenter', function () { setSearchSelected(parseInt(btn.dataset.searchIdx, 10)); });
    });
  }

  function setSearchSelected(idx) {
    if (!searchCurrent.length) return;
    searchSelected = (idx + searchCurrent.length) % searchCurrent.length;
    $$('.search-result', searchResults).forEach(function (btn) {
      var active = parseInt(btn.dataset.searchIdx, 10) === searchSelected;
      btn.classList.toggle('is-selected', active);
      if (active) {
        btn.scrollIntoView({ block: 'nearest' });
        btn.setAttribute('aria-selected', 'true');
      } else {
        btn.removeAttribute('aria-selected');
      }
    });
  }

  function openSearch() {
    if (!searchModal || !searchInput) return;
    lastFocused = doc.activeElement;
    searchModal.hidden = false;
    body.classList.add('no-scroll');
    searchInput.value = '';
    renderSearch('');
    window.requestAnimationFrame(function () { searchInput.focus(); });
  }
  function closeSearch(restoreFocus) {
    if (!searchModal || searchModal.hidden) return;
    searchModal.hidden = true;
    body.classList.remove('no-scroll');
    if (restoreFocus !== false && lastFocused && typeof lastFocused.focus === 'function') {
      lastFocused.focus({ preventScroll: true });
    }
  }
  searchOpeners.forEach(function (btn) { on(btn, 'click', openSearch); });
  searchClosers.forEach(function (el) { on(el, 'click', function () { closeSearch(); }); });
  on(searchInput, 'input', function () { renderSearch(searchInput.value); });
  on(searchModal, 'keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSearchSelected(searchSelected + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSearchSelected(searchSelected - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (searchCurrent[searchSelected]) navigateTo(searchCurrent[searchSelected].href);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearch();
    }
  });
  on(doc, 'keydown', function (e) {
    var key = (e.key || '').toLowerCase();
    if ((e.metaKey || e.ctrlKey) && key === 'k') {
      e.preventDefault();
      if (searchModal && searchModal.hidden) openSearch(); else closeSearch();
      return;
    }
    if (e.key === 'Escape') {
      if (searchModal && !searchModal.hidden) closeSearch();
      if (mobileDrawer && !mobileDrawer.hidden) setDrawer(false);
      if (docsSidebar && docsSidebar.classList.contains('is-open')) setDocsSidebar(false);
      return;
    }
    if (e.key === '/' && searchModal && searchModal.hidden) {
      var t = e.target;
      var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
      e.preventDefault();
      openSearch();
    }
  });
})();
