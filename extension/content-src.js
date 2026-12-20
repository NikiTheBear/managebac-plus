/**
 * ManageBac+ New UI 精准采集脚本（由 scripts/build.mjs 打包为 extension/content.js）
 * 专门针对 bnds.managebac.cn My Workspace 新版布局与右侧 Task Category Averages 表。
 */

const WEB_APP_URL = 'http://127.0.0.1:4321';

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function hashId(prefix, text) {
  let h = 5381;
  const str = String(text || '');
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return `${prefix}_${(h >>> 0).toString(36)}`;
}

function extractClassId(href) {
  const m = /\/student\/classes\/(\d+)/i.exec(String(href || ''));
  return m ? m[1] : '';
}

function extractTaskId(href) {
  const m = /\/(?:core_tasks|tasks|assessments)\/(\d+)/i.exec(String(href || ''));
  return m ? m[1] : '';
}

function parseMarkAndPercent(raw) {
  const s = clean(raw);
  if (!s || s === '-' || s === '—' || /^n\/a$/i.test(s)) {
    return { letter: '', percent: null };
  }
  const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(s);
  const letterMatch = /\b([A-F][+-]?|A\*|U)\b/.exec(s);
  return {
    letter: letterMatch ? letterMatch[1].toUpperCase() : '',
    percent: pctMatch ? Number(pctMatch[1]) : null,
  };
}

function parseFractionScore(raw) {
  const s = clean(raw);
  const frac = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/.exec(s);
  if (frac && Number(frac[2]) > 0) {
    return { score: Number(frac[1]), maxScore: Number(frac[2]) };
  }
  const pct = /(\d+(?:\.\d+)?)\s*%/.exec(s);
  if (pct) {
    return { score: Number(pct[1]), maxScore: 100 };
  }
  return { score: null, maxScore: 100 };
}

function parseMonthDayBadge(text, fallbackYear = new Date().getFullYear()) {
  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const s = clean(text);
  // e.g. "DEC 9" or "9 DEC"
  let m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i.exec(s);
  if (m) {
    const mon = months[m[1].slice(0, 3).toLowerCase()];
    const day = Number(m[2]);
    const now = new Date();
    let yr = fallbackYear;
    // 若当前在 12 月而看到 Jan，推到下一年；若在 1 月看到 Dec，推到上一年
    if (now.getMonth() >= 10 && mon <= 1) yr += 1;
    else if (now.getMonth() <= 1 && mon >= 10) yr -= 1;
    return new Date(yr, mon, day, 23, 59, 0).toISOString();
  }
  m = /\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 0).toISOString();
  return null;
}

/** 读取学校名称 */
function parseSchoolName(doc) {
  const el = doc.querySelector('header a, header .school-name, .navbar-brand, [class*="school"]');
  const t = clean(el?.textContent);
  return t && t.length < 80 ? t : '';
}

/** 精准读取左侧栏 Classes 中的全部课程 */
function parseSidebarClasses(doc, origin) {
  const map = new Map();
  const anchors = doc.querySelectorAll('a[href*="/student/classes/"]');
  anchors.forEach((a) => {
    const href = a.getAttribute('href') || '';
    const id = extractClassId(href);
    if (!id) return;
    // 跳过子标签链接 (units / calendar / core_tasks/123)
    const stripped = href.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (/\/student\/classes\/\d+\/(?:core_tasks\/\d+|units|calendar|stream|members|files|discussions)/i.test(stripped)) return;

    const rawName = clean(a.getAttribute('title') || a.textContent);
    if (!rawName || rawName.length < 3 || rawName.length > 140) return;
    if (/^(classes|overview|tasks|units|calendar|more|view all|class stream)$/i.test(rawName)) return;

    // 如果已抓到更完整带课程代码的名称，保留更长的
    const existing = map.get(id);
    if (existing && existing.rawName.length >= rawName.length) return;

    const meta = BNDS_AP_NEWUI_PROFILE.classifyCourse(rawName);
    map.set(id, {
      id,
      rawName,
      name: meta.displayName,
      code: meta.code,
      gradeLevel: meta.gradeLevel,
      track: meta.track,
      defaultBonus: meta.defaultBonus,
      includeInGpa: meta.includeInGpa,
      url: new URL(`/student/classes/${id}/core_tasks`, origin).toString(),
      overallLetter: '',
      overallPercent: null,
      categories: [],
    });
  });
  return Array.from(map.values());
}

/**
 * 精准解析 BNDS New UI 右侧 Details 面板中的「Task Category Averages」表！
 */
function parseTaskCategoryAverages(doc) {
  const categories = [];
  let overallLetter = '';
  let overallPercent = null;

  // 策略 1：查找标题文字为 Task Category Averages 的节点，向上找包含 table/行的容器
  const candidates = Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, div, span, p, th, strong'));
  const heading = candidates.find((el) => {
    const txt = clean(el.textContent);
    return /^task\s+category\s+averages$/i.test(txt) && el.children.length === 0;
  });

  const rows = [];
  if (heading) {
    let container = heading.parentElement;
    for (let depth = 0; depth < 4 && container; depth++) {
      const trs = Array.from(container.querySelectorAll('tr'));
      if (trs.length >= 2) {
        rows.push(...trs);
        break;
      }
      // 部分新版 React/Tailwind 用 flex/grid 行而非 <table>
      const flexRows = Array.from(container.querySelectorAll('[class*="row"], li'))
        .filter((r) => /\d+(?:\.\d+)?%/.test(r.textContent || '') || /\b-\b/.test(r.textContent || ''));
      if (flexRows.length >= 2) {
        rows.push(...flexRows);
        break;
      }
      container = container.parentElement;
    }
  }

  // 策略 2：兜底搜全页包含 "Category (Weight)" 表头的 table
  if (rows.length === 0) {
    const tables = Array.from(doc.querySelectorAll('table'));
    const matchTable = tables.find((t) => /category.*weight/i.test(t.textContent || '') && /mark.*score|overall/i.test(t.textContent || ''));
    if (matchTable) rows.push(...Array.from(matchTable.querySelectorAll('tr')));
  }

  for (const row of rows) {
    const cells = row.querySelectorAll('td, th');
    let leftText = '';
    let rightText = '';
    if (cells.length >= 2) {
      leftText = clean(cells[0].getAttribute?.('title') || cells[0].textContent);
      rightText = clean(cells[cells.length - 1].textContent);
    } else if (row.children.length >= 2) {
      leftText = clean(row.children[0].textContent);
      rightText = clean(row.children[row.children.length - 1].textContent);
    } else {
      continue;
    }

    if (!leftText || /^category\s*\(weight\)$/i.test(leftText)) continue;

    const mark = parseMarkAndPercent(rightText);
    if (/^overall\b/i.test(leftText)) {
      overallLetter = mark.letter;
      overallPercent = mark.percent;
      continue;
    }

    // 解析 "Tests (Majors) (30%)" 或被截断的 "Labs or Assessments (Major..."
    const weightMatch = /\((\d+(?:\.\d+)?)\s*%\)\s*$/.exec(leftText);
    const weight = weightMatch ? Number(weightMatch[1]) : null;
    const name = clean(leftText.replace(/\(\d+(?:\.\d+)?\s*%\)\s*$/, '')) || leftText;
    if (name.length < 2 || name.length > 80) continue;

    categories.push({
      id: hashId('cat', name),
      name,
      weight,
      average: mark.percent,
      letter: mark.letter,
    });
  }

  return { overallLetter, overallPercent, categories };
}

/** 读取 Overall Task Completion 汇总数字 */
function parseCompletionStats(doc) {
  const txt = clean(doc.body?.textContent || '');
  const pick = (re) => {
    const m = re.exec(txt);
    return m ? Number(m[1]) : null;
  };
  const total = pick(/tasks\s*&\s*deadlines\s*[-–—:]\s*(\d+)/i);
  const submitted = pick(/submitted\s*[-–—:]\s*(\d+)/i);
  const late = pick(/late\s*[-–—:]\s*(\d+)/i);
  const pending = pick(/pending\s*[-–—:]\s*(\d+)/i);
  if (total === null && submitted === null && pending === null) return null;
  return { total: total ?? 0, submitted: submitted ?? 0, late: late ?? 0, pending: pending ?? 0 };
}

/** 解析学期名（如 First Semester (current)） */
function parseSemesterLabel(doc) {
  const el = Array.from(doc.querySelectorAll('select option[selected], button, span'))
    .find((n) => /(first|second|fall|spring|semester|term).*\(current\)/i.test(clean(n.textContent)));
  return el ? clean(el.textContent) : '';
}

/** 精准解析课程 Tasks 卡片与全校任务页 */
function parseCoreTasks(doc, origin, courseId = '', courseName = '') {
  const map = new Map();
  const taskLinks = Array.from(doc.querySelectorAll('a[href*="/core_tasks/"], a[href*="/tasks/"]'));
  for (const link of taskLinks) {
    const href = link.getAttribute('href') || '';
    const title = clean(link.textContent);
    if (!title || title.length < 2 || /^(tasks|all tasks|view all|new task|export)$/i.test(title)) continue;

    // 向上找单个任务卡片容器
    let card = link.parentElement;
    for (let i = 0; i < 4 && card; i++) {
      if (card.querySelectorAll('a[href*="/core_tasks/"], a[href*="/tasks/"]').length > 1) {
        card = null;
        break;
      }
      const cls = String(card.className || '');
      if (card.tagName === 'TR' || card.tagName === 'LI' || /task|card|row|item/i.test(cls)) break;
      if (i === 3) break;
      card = card.parentElement;
    }
    const container = card || link.parentElement?.parentElement || link.parentElement;
    const cardText = clean(container?.textContent || '');
    const inferredCid = extractClassId(href) || courseId;
    const tid = extractTaskId(href) || hashId('task', `${inferredCid}|${title}`);

    const tags = Array.from(container?.querySelectorAll('.badge, .label, .tag, [class*="badge"], [class*="pill"], [class*="chip"]') || [])
      .map((el) => clean(el.textContent))
      .filter((t) => t && t.length <= 42);

    const typeTag = tags.find((t) => /^(summative|formative|homework|classwork|exam|quiz|lab)$/i.test(t))
      || (/\bsummative\b/i.test(cardText) ? 'Summative' : (/\bformative\b/i.test(cardText) ? 'Formative' : 'Task'));
    const categoryName = tags.find((t) => t !== typeTag && !/not assessed|submitted|missing|late|due/i.test(t)) || '';

    const dueDate = parseMonthDayBadge(
      container?.querySelector('time, .date, .date-badge, [class*="date"]')?.textContent || cardText,
    );

    const scoreInfo = parseFractionScore(
      container?.querySelector('.score, .grade, [class*="score"], [class*="grade"]')?.textContent || '',
    );

    let status = 'upcoming';
    let statusText = '';
    if (/not assessed yet/i.test(cardText)) {
      status = 'submitted';
      statusText = 'Not Assessed Yet';
    } else if (/missing|not submitted/i.test(cardText)) {
      status = 'missing';
      statusText = 'Missing';
    } else if (scoreInfo.score !== null) {
      status = 'graded';
      statusText = `${scoreInfo.score}/${scoreInfo.maxScore}`;
    } else if (/submitted|completed|turned in/i.test(cardText)) {
      status = 'submitted';
      statusText = 'Submitted';
    }

    map.set(tid, {
      id: `mb_${tid}`,
      courseId: inferredCid,
      courseName,
      title,
      typeTag,
      categoryName,
      status,
      statusText,
      dueDate,
      score: scoreInfo.score,
      maxScore: scoreInfo.maxScore,
      url: new URL(href, origin).toString(),
    });
  }
  return Array.from(map.values());
}

/** 尝试解析课表页 */
function parseTimetable(doc) {
  const slots = [];
  const table = doc.querySelector('table.timetable, #timetable table, table');
  if (!table || !/mon|tue|wed|thu|fri|周一|周二/i.test(table.textContent || '')) return { slots: [] };
  const headers = Array.from(table.querySelectorAll('thead th, tr:first-child th')).map((th) => clean(th.textContent));
  table.querySelectorAll('tbody tr').forEach((tr, rIdx) => {
    const cells = tr.querySelectorAll('th, td');
    if (cells.length < 2) return;
    const pText = clean(cells[0].textContent);
    const pMatch = /(\d+)/.exec(pText);
    const period = pMatch ? pMatch[1] : String(rIdx + 1);
    const tMatch = /(\d{1,2}:\d{2})\s*[-–~]\s*(\d{1,2}:\d{2})/.exec(pText);
    for (let c = 1; c < cells.length; c++) {
      const txt = clean(cells[c].textContent);
      if (!txt || /^[-—]$|free|lunch/i.test(txt)) continue;
      const h = headers[c] || '';
      const wd = /mon|周一/i.test(h) ? 1 : (/tue|周二/i.test(h) ? 2 : (/wed|周三/i.test(h) ? 3 : (/thu|周四/i.test(h) ? 4 : (/fri|周五/i.test(h) ? 5 : c))));
      if (wd < 1 || wd > 5) continue;
      slots.push({
        weekday: wd,
        period,
        start: tMatch ? tMatch[1] : '',
        end: tMatch ? tMatch[2] : '',
        courseName: clean(cells[c].querySelector('a, strong')?.textContent || txt.slice(0, 40)),
        room: clean(cells[c].querySelector('.room, .location')?.textContent),
      });
    }
  });
  return { slots };
}

/** 脱敏 DOM 诊断报告 */
function buildDiagnostic(doc, pageUrl) {
  const headings = Array.from(doc.querySelectorAll('h1,h2,h3,h4'))
    .map((h) => clean(h.textContent))
    .filter((t) => t && t.length < 60 && !/\d{4,}/.test(t))
    .slice(0, 20);
  const routePatterns = Array.from(new Set(
    Array.from(doc.querySelectorAll('a[href^="/student"]'))
      .map((a) => (a.getAttribute('href') || '').replace(/\/\d+/g, '/:id').split('?')[0]),
  )).slice(0, 30);
  const catTable = parseTaskCategoryAverages(doc);
  return {
    sanitizedPath: (() => { try { return new URL(pageUrl).pathname.replace(/\/\d+/g, '/:id'); } catch { return ''; } })(),
    host: (() => { try { return new URL(pageUrl).hostname.replace(/^[^.]+/, '<school>'); } catch { return ''; } })(),
    headings,
    routePatterns,
    categoryParserTest: {
      overallFound: catTable.overallPercent !== null,
      categoryCount: catTable.categories.length,
      categoryNames: catTable.categories.map((c) => `${c.name} (${c.weight ?? '?'}%)`),
    },
    taskLinkCount: doc.querySelectorAll('a[href*="/core_tasks/"]').length,
    classLinkCount: doc.querySelectorAll('a[href*="/student/classes/"]').length,
  };
}

function sendBg(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false }));
    } catch {
      resolve({ ok: false });
    }
  });
}

/** 采集当前页面 */
function collectCurrentPage() {
  const origin = location.origin;
  const schoolName = parseSchoolName(document);
  const courses = parseSidebarClasses(document, origin);
  const currentCid = extractClassId(location.pathname);
  const currentCourse = courses.find((c) => c.id === currentCid);
  const catAvg = parseTaskCategoryAverages(document);
  const completion = parseCompletionStats(document);
  const semester = parseSemesterLabel(document);

  if (currentCourse) {
    if (catAvg.overallPercent !== null) currentCourse.overallPercent = catAvg.overallPercent;
    if (catAvg.overallLetter) currentCourse.overallLetter = catAvg.overallLetter;
    if (catAvg.categories.length > 0) currentCourse.categories = catAvg.categories;
    if (completion) currentCourse.completionStats = completion;
  }

  const tasks = parseCoreTasks(document, origin, currentCid, currentCourse?.name || '');
  return { schoolName, schoolOrigin: origin, semester, courses, tasks, timetable: parseTimetable(document) };
}

let isSyncing = false;

/** 一键全量抓取全部课程的 /core_tasks（含右侧 Task Category Averages！）并推送到本地网页 */
async function syncFullAccount() {
  if (isSyncing) return { ok: false, reason: 'already_syncing' };
  isSyncing = true;
  updatePillState('同步中...');
  try {
    const origin = location.origin;
    const base = collectCurrentPage();
    const courseMap = new Map(base.courses.map((c) => [c.id, c]));
    const taskMap = new Map(base.tasks.map((t) => [t.id, t]));
    let timetable = base.timetable;
    let attendance = null;

    // 从当前导航补充 /classes 页面发现可能折叠的课程
    if (courseMap.size === 0) {
      try {
        const r = await fetch(`${origin}/student/classes`, { credentials: 'include' });
        if (r.ok) {
          const d = new DOMParser().parseFromString(await r.text(), 'text/html');
          parseSidebarClasses(d, origin).forEach((c) => courseMap.set(c.id, c));
        }
      } catch { /* ignore */ }
    }

    const courses = Array.from(courseMap.values());
    // 温和顺序抓取每门课的 /core_tasks，拿到全部 Task Category Averages 与作业！
    for (let i = 0; i < courses.length; i++) {
      const course = courses[i];
      if (course.id === extractClassId(location.pathname) && course.categories.length > 0) continue;
      updatePillState(`同步 ${i + 1}/${courses.length}`);
      try {
        const url = `${origin}/student/classes/${course.id}/core_tasks`;
        const resp = await fetch(url, { credentials: 'include', cache: 'no-store' });
        if (resp.ok) {
          const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
          const catAvg = parseTaskCategoryAverages(doc);
          const completion = parseCompletionStats(doc);
          if (catAvg.overallPercent !== null) course.overallPercent = catAvg.overallPercent;
          if (catAvg.overallLetter) course.overallLetter = catAvg.overallLetter;
          if (catAvg.categories.length > 0) course.categories = catAvg.categories;
          if (completion) course.completionStats = completion;
          parseCoreTasks(doc, origin, course.id, course.name).forEach((t) => taskMap.set(t.id, t));
        }
      } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 140));
    }

    // 尝试抓课表
    if (!timetable?.slots?.length) {
      try {
        const r = await fetch(`${origin}/student/timetable`, { credentials: 'include' });
        if (r.ok) {
          const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
          timetable = parseTimetable(doc);
        }
      } catch { /* ignore */ }
    }

    const payload = {
      schoolName: base.schoolName,
      schoolOrigin: origin,
      semester: base.semester,
      courses,
      tasks: Array.from(taskMap.values()),
      timetable,
      attendance,
    };

    const res = await sendBg({ type: 'PUSH_SYNC', payload });
    updatePillState(res.ok ? `已同步 ${courses.length} 科` : '已暂存本地', true);
    return { ...res, courseCount: courses.length, taskCount: payload.tasks.length };
  } finally {
    isSyncing = false;
  }
}

/* ==================== 极简克制的页内胶囊按钮 ==================== */
const PILL_ID = 'mbp2-pill';
const MENU_ID = 'mbp2-menu';

function updatePillState(label, autoReset = false) {
  const btn = document.getElementById(PILL_ID);
  if (!btn) return;
  btn.textContent = label || 'MB+';
  if (autoReset) {
    setTimeout(() => { if (!isSyncing) btn.textContent = 'MB+'; }, 3500);
  }
}

function toggleMenu() {
  const old = document.getElementById(MENU_ID);
  if (old) { old.remove(); return; }
  const menu = document.createElement('div');
  menu.id = MENU_ID;
  menu.innerHTML = `
    <div class="mbp2-head">ManageBac+ Collector</div>
    <button type="button" data-act="sync">同步全部课程到网页</button>
    <button type="button" data-act="open">打开本地 Web 看板</button>
    <button type="button" data-act="dark">切换网页深色模式</button>
    <button type="button" data-act="diag">发送脱敏 DOM 诊断</button>
  `;
  document.body.appendChild(menu);

  menu.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'sync') {
      menu.remove();
      await syncFullAccount();
    } else if (act === 'open') {
      window.open(WEB_APP_URL, '_blank', 'noopener');
      menu.remove();
    } else if (act === 'dark') {
      document.documentElement.classList.toggle('mbp2-dark');
      menu.remove();
    } else if (act === 'diag') {
      const report = buildDiagnostic(document, location.href);
      await sendBg({ type: 'PUSH_DIAGNOSTIC', report });
      await navigator.clipboard?.writeText(JSON.stringify(report, null, 2)).catch(() => {});
      updatePillState('诊断已复制', true);
      menu.remove();
    }
  });
}

function mountPill() {
  if (document.getElementById(PILL_ID)) return;
  const pill = document.createElement('button');
  pill.id = PILL_ID;
  pill.type = 'button';
  pill.textContent = 'MB+';
  pill.title = 'ManageBac+ 采集器';
  pill.addEventListener('click', toggleMenu);
  document.body.appendChild(pill);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'RUN_FULL_SYNC') {
    syncFullAccount().then(sendResponse);
    return true;
  }
  if (msg?.type === 'RUN_DIAGNOSTIC') {
    sendResponse({ ok: true, report: buildDiagnostic(document, location.href) });
    return false;
  }
  return false;
});

// 页面加载后静默同步当前页到缓存，并挂载极简胶囊
mountPill();
setTimeout(async () => {
  const partial = collectCurrentPage();
  if (partial.courses.length > 0 || partial.tasks.length > 0) {
    await sendBg({ type: 'PUSH_SYNC', payload: partial, silent: true });
  }
}, 900);
