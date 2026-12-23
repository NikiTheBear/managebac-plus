/**
 * ManageBac+ New UI 采集脚本（由 scripts/build.mjs 打包为 extension/content.js）
 * 读取学生工作区的 AP、A-Level 和 IB DP 课程及课程总评。
 * 支持：table + 非 table flex/grid 行解析、turbo-frame / 内嵌 JSON 发现、
 * 任务分类权重匹配 / 提交类型 / 摘要 / 区块提示、多布局与 ICS 课表探测、
 * SPA/Turbo 实时导航自动增量同步、后台标签页补全响应、教师评语采集与脱敏 DOM 诊断。
 */

const MAX_TURBO_FRAMES_PER_COURSE = 5;
const MB_ROUTES = BNDS_AP_NEWUI_PROFILE.routes;
const TIMETABLE_ROUTE = /^\/student\/(?:timetables?|schedules?)(?:\/|$)/i;

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function hashId(prefix, text) {
  let h = 5381;
  const str = String(text || '');
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return `${prefix}_${(h >>> 0).toString(36)}`;
}

function isStandaloneDash(raw) {
  const text = clean(raw);
  return text === '-' || text === '–' || text === '—' || /(?:^|\s)[-–—](?:\s|$)/.test(text);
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
  const s = clean(raw).replace(/＊/g, '*');
  if (!s || s === '-' || s === '–' || s === '—' || /^n\/a$/i.test(s) || /^no\s+(?:mark|grade|score)/i.test(s)) {
    return { letter: '', percent: null };
  }
  const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(s);
  const letterMatch = /^(?:(?:Grade|Mark)\s*:?\s*|\d+(?:\.\d+)?\s*%\s*)?\(?\s*(A\*|[A-F][+-]?|U)(?=$|[\s(),:])/i.exec(s);
  const level = /^(?:(?:IB\s+)?(?:Grade|Level)\s*:?\s*)?([1-7])(?:\s*\/\s*7)?(?:(?:\s+|\s*\()\d+(?:\.\d+)?\s*%\)?)?$/i.exec(s);
  return {
    letter: letterMatch ? letterMatch[1].toUpperCase() : level?.[1] || '',
    percent: pctMatch ? Number(pctMatch[1]) : null,
  };
}

function hasOverall(result) {
  return result.overallPercent != null || Boolean(result.overallLetter);
}

function gradeDataScore(result) {
  return result.categories.length * 10 + (result.overallPercent != null ? 5 : 0) + (result.overallLetter ? 3 : 0);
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

function parseTimeFromSnippet(snippet, allowAnywhere = false) {
  const re = allowAnywhere
    ? /(?:^|[\s,@T·\-]|(?:\bat\s+))(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/i
    : /^\s*(?:,|\bat\b|@|T|-|·|\d{4}\s*)?(?:\s*(?:,|\bat\b|@|T|-|·))?\s*(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/i;
  const tm = re.exec(String(snippet || ''));
  if (!tm) return null;
  let hh = Number(tm[1]);
  const mm = Number(tm[2]);
  const ap = (tm[3] || '').toLowerCase();
  if (mm < 0 || mm > 59) return null;
  if (ap === 'pm' && hh < 12) hh += 12;
  else if (ap === 'am' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23) return null;
  return { hh, mm };
}

function parseDueDateInfo(text, fallbackYear = new Date().getFullYear(), { scanAnywhereForTime = false } = {}) {
  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const s = clean(text);
  if (!s) return { dueDate: null, dueTimeExplicit: false };
  let m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})(?:,?\s*(\d{4}))?\b/i.exec(s);
  if (m) {
    const mon = months[m[1].slice(0, 3).toLowerCase()];
    const day = Number(m[2]);
    if (day >= 1 && day <= 31) {
      let yr = m[3] ? Number(m[3]) : fallbackYear;
      if (!m[3]) {
        const now = new Date();
        const curMon = now.getMonth();
        if (curMon >= 7 && mon <= 5) yr += 1;
        else if (curMon <= 5 && mon >= 7) yr -= 1;
      }
      const tail = s.slice(m.index + m[0].length, m.index + m[0].length + 20);
      const timeInfo = parseTimeFromSnippet(tail, false) || (scanAnywhereForTime ? parseTimeFromSnippet(s, true) : null);
      if (timeInfo) {
        return { dueDate: new Date(yr, mon, day, timeInfo.hh, timeInfo.mm, 0).toISOString(), dueTimeExplicit: true };
      }
      return { dueDate: new Date(yr, mon, day, 23, 59, 0).toISOString(), dueTimeExplicit: false };
    }
  }
  m = /\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/.exec(s);
  if (m) {
    const yr = Number(m[1]);
    const mon = Number(m[2]) - 1;
    const day = Number(m[3]);
    const tail = s.slice(m.index + m[0].length, m.index + m[0].length + 20);
    const timeInfo = parseTimeFromSnippet(tail, false) || (scanAnywhereForTime ? parseTimeFromSnippet(s, true) : null);
    if (timeInfo) {
      return { dueDate: new Date(yr, mon, day, timeInfo.hh, timeInfo.mm, 0).toISOString(), dueTimeExplicit: true };
    }
    return { dueDate: new Date(yr, mon, day, 23, 59, 0).toISOString(), dueTimeExplicit: false };
  }
  return { dueDate: null, dueTimeExplicit: false };
}

function parseMonthDayBadge(text, fallbackYear = new Date().getFullYear()) {
  return parseDueDateInfo(text, fallbackYear, { scanAnywhereForTime: false }).dueDate;
}

function getAttrLabel(el) {
  if (!el || typeof el.getAttribute !== 'function') return '';
  return clean(
    el.getAttribute('title')
    || el.getAttribute('data-original-title')
    || el.getAttribute('aria-label')
    || '',
  );
}

/**
 * 提取元素完整未截断的名称（优先检查 cell 与内部 pill/span/a 的 tooltip/aria 属性）
 */
function getFullLabel(el) {
  if (!el) return '';
  const ownAttr = getAttrLabel(el);
  const ownText = clean(el.textContent);

  let innerBest = '';
  if (typeof el.querySelectorAll === 'function') {
    const inners = el.querySelectorAll('a, span, div, p, abbr, [title], [data-original-title], [aria-label]');
    for (const inner of inners) {
      const attr = getAttrLabel(inner);
      if (!attr) continue;
      const innerText = clean(inner.textContent);
      // 跳过纯图标类小按钮提示（如 "?" 或 "×"）
      if (innerText.length <= 1 && /^[?i!×✕]$/i.test(innerText)) continue;
      if ((attr.length > innerText.length || /\.\.\.|…/.test(innerText)) && attr.length > innerBest.length) {
        innerBest = attr;
      }
    }
  }

  const withWeightIfMissing = (candidate) => {
    if (!/\(\d+(?:\.\d+)?\s*%\)/.test(candidate)) {
      const w = /\(\d+(?:\.\d+)?\s*%\)/.exec(ownText);
      if (w) return clean(`${candidate} ${w[0]}`);
    }
    return candidate;
  };

  if (ownAttr && (ownAttr.length >= ownText.length || /\.\.\.|…/.test(ownText))) {
    return withWeightIfMissing(ownAttr);
  }
  if (innerBest && (innerBest.length >= ownText.length || /\.\.\.|…/.test(ownText))) {
    return withWeightIfMissing(innerBest);
  }
  if (ownAttr.length > ownText.length && ownAttr.length >= innerBest.length) {
    return withWeightIfMissing(ownAttr);
  }
  if (innerBest.length > ownText.length) {
    return withWeightIfMissing(innerBest);
  }
  return ownText;
}

/** 读取学校名称 */
function parseSchoolName(doc) {
  const el = doc.querySelector('header a, header .school-name, .navbar-brand, [class*="school"]');
  const t = clean(el?.textContent);
  return t && t.length < 80 ? t : '';
}

function studentUrl(raw, origin, base = origin) {
  if (!raw) return null;
  try {
    const url = new URL(raw, base);
    if (url.origin !== origin || url.username || url.password || !url.pathname.startsWith('/student/')) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function makeCourse(id, rawName, origin) {
  const meta = classifyCourse(rawName);
  return {
    id, rawName, name: meta.displayName, code: meta.code, gradeLevel: meta.gradeLevel,
    track: meta.track, defaultBonus: meta.defaultBonus, includeInGpa: meta.includeInGpa,
    url: new URL(BNDS_AP_NEWUI_PROFILE.routes.classCoreTasks(id), origin).href,
    overallLetter: '', overallPercent: null, categories: [],
  };
}

function mergeCourseList(map, courses) {
  for (const course of courses) {
    const prev = map.get(course.id);
    if (!prev) {
      map.set(course.id, course);
      continue;
    }
    // Keep a directly linked task list even if another link has a fuller name.
    if (/\/(?:tasks|assessments)$/.test(course.url)) prev.url = course.url;
    // 补全课程名称、编号，不让空白的导航链接覆盖当前页已加载的成绩。
    const quality = (c) => (c.code ? 4 : 0) + (c.gradeLevel ? 2 : 0) + (/[.…]{2,}|…/.test(c.rawName) ? 0 : 1)
      + (['ib_hl', 'ib_sl', 'ib_core', 'alevel', 'as', 'igcse'].includes(c.track) ? 1 : 0);
    if (quality(course) > quality(prev)) {
      Object.assign(prev, {
        name: course.name, rawName: course.rawName, code: course.code, gradeLevel: course.gradeLevel,
        track: course.track, defaultBonus: course.defaultBonus, includeInGpa: course.includeInGpa,
      });
    }
  }
}

/** 只采集学生自己的导航栏和课程列表，排除 Browse All Classes 与作业详情。 */
function parseSidebarClasses(doc, origin, pageUrl = location.href) {
  const map = new Map();
  const catalog = /\/student\/classes\/(?:all|browse|search|archived)\b/i.test(pageUrl || '');
  const add = (id, name, taskList = '') => {
    const rawName = clean(name).replace(/(\(Grade\s*)…\s*(\d+\))/i, '$1$2');
    if (!/^\d+$/.test(id) || rawName.length < 2 || rawName.length > 140) return;
    if (/^(?:\d+|classes|overview|tasks(?: & deadlines)?|units|calendar|more|view all|(?:class )?stream|members|files|discussions|grades|assignments|resources|browse all classes|课程|概览|任务|作业|日历|更多)$/i.test(rawName)) return;
    const course = makeCourse(id, rawName, origin);
    if (taskList) course.url = origin + '/student/classes/' + id + '/' + taskList;
    mergeCourseList(map, [course]);
  };
  for (const a of doc.querySelectorAll('a[href*="/student/classes/"], [data-class-id][data-class-name]')) {
    if (catalog && !a.closest?.('nav, aside, #menu, [role="navigation"], .sidebar')) continue;
    if (a.closest?.('[data-archived="true"], .archived-classes, .class-directory')) continue;
    const href = a.getAttribute('href');
    if (!href) {
      add(a.getAttribute('data-class-id'), a.getAttribute('data-class-name'));
      continue;
    }
    const url = studentUrl(href, origin);
    const match = /^\/student\/classes\/(\d+)(?:\/(?:(tasks|assessments)|core_tasks|overview|stream|units|calendar|members|files|discussions|grades))?\/?$/i.exec(url?.pathname || '');
    if (!match) continue;
    const label = a.getAttribute('data-class-name') || getFullLabel(a);
    add(match[1], label, match[2]?.toLowerCase());
  }
  const currentId = extractClassId(pageUrl);
  if (currentId && !extractTaskId(pageUrl) && !map.has(currentId)) {
    const heading = doc.querySelector('[data-class-name], .class-name, .course-name, main h1, #main-content h1');
    add(currentId, heading?.getAttribute('data-class-name') || getFullLabel(heading));
  }
  return Array.from(map.values());
}

/** 查找 "Task Category Averages" 标题节点（优先叶子节点，其次最小匹配节点） */
function findCategoryHeading(doc) {
  const candidates = Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, h6, div, span, p, th, strong, dt, label'));
  const matches = candidates.filter((el) => /^task\s+category\s+averages$/i.test(clean(el.textContent)));
  if (matches.length === 0) return null;
  const leaf = matches.find((el) => !el.children || el.children.length === 0);
  if (leaf) return leaf;
  matches.sort((a, b) => {
    const aDesc = a.querySelectorAll ? a.querySelectorAll('*').length : 0;
    const bDesc = b.querySelectorAll ? b.querySelectorAll('*').length : 0;
    if (aDesc !== bDesc) return aDesc - bDesc;
    return clean(a.textContent).length - clean(b.textContent).length;
  });
  return matches[0];
}

function isMarkOrDashText(raw) {
  const text = clean(raw);
  if (!text || text.length > 36) return false;
  // 排除纯括号权重 "(30%)"，避免误把左列 [名称, (权重%)] 当作 [分类, 成绩]
  if (/^\(\s*\d+(?:\.\d+)?\s*%\s*\)$/.test(text)) return false;
  if (/\d+(?:\.\d+)?\s*%/.test(text)) return true;
  if (isStandaloneDash(text)) return true;
  if (/^n\/a$/i.test(text)) return true;
  if (/^(?:[A-F][+-]?|A[*＊]|U|[1-7](?:\s*\/\s*7)?)$/i.test(text)) return true;
  return false;
}

function isHeaderRowText(leftText, rightText) {
  const l = clean(leftText);
  const r = clean(rightText);
  if (/^category\s*\(\s*weight\s*\)$/i.test(l)) return true;
  if (/^category$/i.test(l) && /(?:mark|score|average|grade)/i.test(r)) return true;
  if (/^task\s+category\s+averages$/i.test(l)) return true;
  return false;
}

function extractRowColumns(row) {
  const tag = String(row.tagName || '').toUpperCase();
  if (tag === 'TR') {
    const cells = Array.from(row.querySelectorAll('td, th'));
    if (cells.length < 2) return null;
    const leftText = getFullLabel(cells[0]);
    const rightText = clean(cells[cells.length - 1].textContent);
    let midWeightText = '';
    if (cells.length === 3) {
      const mid = clean(cells[1].textContent);
      if (/^\(?\d+(?:\.\d+)?\s*%\)?$/.test(mid)) midWeightText = mid;
    }
    return { leftText, rightText, midWeightText, isTableRow: true };
  }

  const ariaCells = Array.from(row.querySelectorAll('[role="cell"], [role="columnheader"]'));
  if (ariaCells.length >= 2) {
    const leftText = getFullLabel(ariaCells[0]);
    const rightText = clean(ariaCells[ariaCells.length - 1].textContent);
    let midWeightText = '';
    if (ariaCells.length === 3) {
      const mid = clean(ariaCells[1].textContent);
      if (/^\(?\d+(?:\.\d+)?\s*%\)?$/.test(mid)) midWeightText = mid;
    }
    return { leftText, rightText, midWeightText, isTableRow: false };
  }

  const children = Array.from(row.children || []);
  if (children.length < 2 || children.length > 5) return null;
  // 排除包含嵌套表格或大标题的容器
  if (row.querySelector?.('table, tr, h1, h2, h3, h4')) return null;

  const leftText = getFullLabel(children[0]);
  const rightText = clean(children[children.length - 1].textContent);
  let midWeightText = '';
  if (children.length === 3) {
    const mid = clean(children[1].textContent);
    if (/^\(?\d+(?:\.\d+)?\s*%\)?$/.test(mid)) midWeightText = mid;
  }
  return { leftText, rightText, midWeightText, isTableRow: false };
}

function parseCategoryRowEntry(row) {
  const cols = extractRowColumns(row);
  if (!cols) return null;
  const { leftText, rightText, midWeightText, isTableRow } = cols;
  if (!leftText || isHeaderRowText(leftText, rightText)) return null;
  if (/overall\s+task\s+completion|overall\s+attendance|tasks\s*&\s*deadlines|task\s+category\s+averages/i.test(leftText)) {
    return null;
  }
  if (/category\s*\(\s*weight\s*\)/i.test(leftText)) return null;

  // 对非 table 候选行严格验证右列确为分数/等级/占位横线，防止误匹配容器
  if (!isTableRow) {
    if (!isMarkOrDashText(rightText)) return null;
    const pctCountRight = (rightText.match(/\d+(?:\.\d+)?\s*%/g) || []).length;
    if (pctCountRight > 1) return null;
    const weightCountLeft = (leftText.match(/\(\d+(?:\.\d+)?\s*%\)/g) || []).length;
    if (weightCountLeft > 1) return null;
    // 左列若已含其它行拼接的 "Overall" + 百分比，视作包裹容器
    if (/\boverall\b/i.test(leftText) && /\d+(?:\.\d+)?\s*%/.test(leftText) && !/^overall\b/i.test(leftText)) {
      return null;
    }
  } else if (!rightText || (!isMarkOrDashText(rightText) && rightText.length > 36)) {
    return null;
  }

  const mark = parseMarkAndPercent(rightText);

  if (/^(?:overall(?:\s+(?:grade|mark|average|score))?|course grade|总评|总成绩)\s*[:：]?$/i.test(leftText)) {
    if (mark.percent === null && !mark.letter && !isStandaloneDash(rightText)) return null;
    return {
      kind: 'overall',
      overallLetter: mark.letter,
      overallPercent: mark.percent,
    };
  }

  // 解析左列中的权重：支持 "(30%)" 出现在任意位置，或 3 列布局中列独立呈现
  const weightMatch = /\((\d+(?:\.\d+)?)\s*%\)/.exec(leftText);
  let weight = weightMatch ? Number(weightMatch[1]) : null;
  if (weight === null && midWeightText) {
    const mw = /(\d+(?:\.\d+)?)\s*%/.exec(midWeightText);
    if (mw) weight = Number(mw[1]);
  }

  let name = clean(
    weightMatch
      ? leftText.replace(weightMatch[0], ' ').replace(/\s*[·|]\s*$/, '')
      : leftText,
  );
  if (!name) name = leftText;
  if (name.length < 2 || name.length > 100) return null;

  // 非 table 情况下过滤掉明显属于任务完成统计的纯状态标签或纯等级字母（如拆分的 ["A+", "98%"]）
  if (!isTableRow && weight === null && /^(submitted|pending|late|missing|unsubmitted|completed|not assessed|[A-F][+-]?|A\*|U|[1-7])$/i.test(name)) {
    return null;
  }
  // 非 table 行若左列无权重且右列既无百分比也非字母等级（仅 "-"），仍允许作为无权重分类（若名字像正常分类词）
  if (!isTableRow && weight === null && mark.percent === null && !mark.letter && !isStandaloneDash(rightText)) {
    return null;
  }

  const groupHint = clean(
    row.getAttribute?.('data-gpa-group')
      || row.getAttribute?.('data-category-group')
      || row.getAttribute?.('data-assessment-group')
      || row.getAttribute?.('data-major-minor')
      || '',
  );

  return {
    kind: 'category',
    category: {
      id: hashId('cat', name),
      name,
      weight,
      average: mark.percent,
      letter: mark.letter,
      ...(groupHint ? { gpaGroup: groupHint } : {}),
    },
  };
}

function extractEntriesFromContainer(container) {
  let overallLetter = '';
  let overallPercent = null;
  const categoryMap = new Map();

  const recordEntry = (entry) => {
    if (!entry) return;
    if (entry.kind === 'overall') {
      if (overallPercent === null && entry.overallPercent !== null) overallPercent = entry.overallPercent;
      if (!overallLetter && entry.overallLetter) overallLetter = entry.overallLetter;
      return;
    }
    const cat = entry.category;
    const key = clean(cat.name).toLowerCase();
    const prev = categoryMap.get(key);
    if (!prev) {
      categoryMap.set(key, cat);
      return;
    }
    // 同名去重：优先保留信息更完整的一条
    categoryMap.set(key, {
      id: prev.id,
      name: prev.name.length >= cat.name.length ? prev.name : cat.name,
      weight: prev.weight ?? cat.weight,
      average: prev.average ?? cat.average,
      letter: prev.letter || cat.letter,
    });
  };

  // 1) 扫描 table 行
  const trs = Array.from(container.querySelectorAll('tr'));
  for (const tr of trs) {
    recordEntry(parseCategoryRowEntry(tr));
  }

  // 2) 扫描非 table 行候选（flex/grid/div/li/role="row"）
  const isExplicitRowEl = (el) => {
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'LI') return true;
    if (el.getAttribute?.('role') === 'row') return true;
    return /row/i.test(typeof el.className === 'string' ? el.className : '');
  };
  const rawNonTable = Array.from(container.querySelectorAll('[class*="row"], [role="row"], li, div'));
  const nonTableCandidates = [];
  for (const el of rawNonTable) {
    if (el.closest?.('table')) continue;
    const entry = parseCategoryRowEntry(el);
    if (entry) nonTableCandidates.push({ el, entry, isExplicitRow: isExplicitRowEl(el) });
  }

  // 过滤嵌套重复：
  // - 若内层只是外层 2 列行的左列子容器（el === outer.children[0]）或外层是显式 row 而内层不是，保留外层；
  // - 若外层只是包裹多行的列表容器，保留内层真实行。
  const dropped = new Set();
  for (const a of nonTableCandidates) {
    for (const b of nonTableCandidates) {
      if (a === b || dropped.has(a.el) || dropped.has(b.el)) continue;
      if (!a.el.contains?.(b.el)) continue;
      const bIsFirstColOfA = a.el.children?.[0] === b.el;
      if ((a.isExplicitRow && !b.isExplicitRow) || (bIsFirstColOfA && a.isExplicitRow === b.isExplicitRow)) {
        dropped.add(b.el);
      } else {
        dropped.add(a.el);
      }
    }
  }
  for (const item of nonTableCandidates) {
    if (!dropped.has(item.el)) recordEntry(item.entry);
  }

  // 3) 兜底捕获单行文本形式的 "Overall: A+ (94.00%)"（若行式解析未捕获）
  if (overallPercent === null) {
    const singles = Array.from(container.querySelectorAll('div, p, li, span'));
    for (const el of singles) {
      if (el.children && el.children.length > 2) continue;
      const txt = clean(el.textContent);
      if (txt.length > 48) continue;
      if (/^overall\s*[:\-–—]?\s*(?:[A-F][+-]?|A\*|U)?\s*\(?\s*\d+(?:\.\d+)?\s*%\s*\)?$/i.test(txt)
        && !/completion|attendance/i.test(txt)) {
        const m = parseMarkAndPercent(txt.replace(/^overall\s*[:\-–—]?\s*/i, ''));
        if (m.percent !== null) {
          overallPercent = m.percent;
          if (!overallLetter) overallLetter = m.letter;
          break;
        }
      }
    }
  }

  return {
    overallLetter,
    overallPercent,
    categories: Array.from(categoryMap.values()),
  };
}

function locateCategoryContainer(doc) {
  const heading = findCategoryHeading(doc);
  if (heading) {
    let container = heading.parentElement;
    let bestMatch = null;
    for (let depth = 0; depth < 5 && container; depth++) {
      const txt = clean(container.textContent);
      const parsed = extractEntriesFromContainer(container);
      const hasMarker = /\boverall\b/i.test(txt) || /category\s*\(\s*weight\s*\)/i.test(txt);
      const score = gradeDataScore(parsed);

      if (score > 0 && (!bestMatch || score > bestMatch.score)) {
        bestMatch = { heading, container, parsed, score };
      }
      if (parsed.categories.length >= 2 || (hasMarker && parsed.categories.length >= 1)) {
        return { heading, container, parsed };
      }
      const tag = String(container.tagName || '').toUpperCase();
      if (depth > 0 && (tag === 'BODY' || tag === 'HTML')) break;
      container = container.parentElement;
    }
    if (bestMatch) return { heading: bestMatch.heading, container: bestMatch.container, parsed: bestMatch.parsed };
    return { heading, container: heading.parentElement || heading, parsed: { overallLetter: '', overallPercent: null, categories: [] } };
  }

  // 策略 2：兜底搜全页包含 "Category (Weight)" 表头的 table
  const tables = Array.from(doc.querySelectorAll('table'));
  const matchTable = tables.find((t) => /category.*weight/i.test(t.textContent || '') && /mark.*score|overall|average|%/i.test(t.textContent || ''));
  if (matchTable) {
    return { heading: null, container: matchTable, parsed: extractEntriesFromContainer(matchTable) };
  }

  // 策略 3：兜底搜包含 "Category (Weight)" 的最小非 table 容器
  const blocks = Array.from(doc.querySelectorAll('section, article, div'))
    .filter((el) => {
      const txt = clean(el.textContent);
      return txt.length < 2500 && /category\s*\(\s*weight\s*\)/i.test(txt) && (/overall/i.test(txt) || /\d+(?:\.\d+)?\s*%/.test(txt));
    })
    .sort((a, b) => clean(a.textContent).length - clean(b.textContent).length);

  for (const block of blocks.slice(0, 4)) {
    const parsed = extractEntriesFromContainer(block);
    if (parsed.categories.length > 0 || hasOverall(parsed)) {
      return { heading: null, container: block, parsed };
    }
  }

  return { heading: null, container: null, parsed: { overallLetter: '', overallPercent: null, categories: [] } };
}

/**
 * 精准解析 BNDS New UI 右侧 Details 面板中的「Task Category Averages」表（兼容 table 与非 table 布局）
 */
function parseTaskCategoryAverages(doc) {
  const { parsed } = locateCategoryContainer(doc);
  // Some class pages expose only an overall grade, outside the category table.
  // Require a course-level label so individual assignment marks cannot leak in.
  if (!parsed.overallLetter) {
    const rows = doc.querySelectorAll('[data-overall-grade], .overall-grade, tr, [role="row"], dt, li, div, p, span');
    for (const row of rows) {
      if (row.closest?.('.task-card, [data-task-id], [data-assessment-id], .task-details, .task-description')) continue;
      const label = clean(row.textContent);
      const adjacentGrade = /^(?:overall(?: grade)?|course grade|总评|总成绩)\s*[:：]?$/i.test(label)
        ? clean(row.nextElementSibling?.textContent) : '';
      const value = row.getAttribute?.('data-overall-grade')
        || (row.classList?.contains('overall-grade') && isMarkOrDashText(label) ? label.replace(/^overall(?: grade)?\s*[:：]?\s*/i, '') : '')
        || (isMarkOrDashText(adjacentGrade) ? adjacentGrade : '')
        || (label.length < 70 && /^(?:overall(?:\s+(?:grade|mark|average|score))?|course grade|总评|总成绩)\s*[:：]?\s*((?:[A-F][+-]?|A\*|A＊|U|[1-7](?:\s*\/\s*7)?)(?:\s*\(?\d+(?:\.\d+)?\s*%\)?)?|\d+(?:\.\d+)?\s*%)$/i.exec(label)?.[1]);
      if (!value) continue;
      const mark = parseMarkAndPercent(value);
      parsed.overallPercent ??= mark.percent;
      if (mark.letter) {
        parsed.overallLetter = mark.letter;
        break;
      }
    }
  }
  return parsed;
}

/** 递归扫描内嵌 JSON 数据中的分类加权均分 */
function extractCategoriesFromJsonData(root) {
  let best = { overallLetter: '', overallPercent: null, categories: [] };
  const visited = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

  const toNumberOrNull = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
      const s = clean(v);
      if (!s || isStandaloneDash(s) || /^n\/a$/i.test(s)) return null;
      const m = /(\d+(?:\.\d+)?)/.exec(s);
      if (m) return Number(m[1]);
    }
    return null;
  };

  const scan = (node, parentObj, depth, inList = false) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (visited) {
      if (visited.has(node)) return;
      visited.add(node);
    }

    if (Array.isArray(node)) {
      if (node.length >= 1 && node.length <= 30 && node.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
        const extracted = [];
        let looksLikeCategories = false;
        for (const item of node) {
          // 排除明显是作业列表的对象
          if ('due_date' in item || 'dueDate' in item || 'submitted_at' in item || 'task_type' in item) {
            looksLikeCategories = false;
            break;
          }
          const rawName = item.name ?? item.category ?? item.category_name ?? item.categoryName ?? item.title ?? item.label;
          const name = clean(rawName);
          if (!name || name.length < 2 || name.length > 100) continue;

          const hasWeight = 'weight' in item || 'weighting' in item || 'weight_percent' in item || 'percentage_weight' in item;
          const hasScore = 'average' in item || 'avg' in item || 'score' in item || 'mark' in item
            || 'percent' in item || 'percentage' in item || 'grade_percent' in item || 'average_percent' in item;

          if (!hasWeight || !hasScore) continue;
          looksLikeCategories = true;

          const weightRaw = item.weight ?? item.weighting ?? item.weight_percent ?? item.percentage_weight;
          const weight = toNumberOrNull(weightRaw);
          if (weight !== null && (weight < 0 || weight > 100)) continue;

          const scoreRaw = item.average ?? item.avg ?? item.score ?? item.mark
            ?? item.percent ?? item.percentage ?? item.grade_percent ?? item.average_percent;
          const parsedScore = typeof scoreRaw === 'string'
            ? parseMarkAndPercent(scoreRaw)
            : { letter: '', percent: toNumberOrNull(scoreRaw) };
          const letter = parsedScore.letter || clean(item.letter || item.grade || '').toUpperCase();

          if (/^overall\b/i.test(name)) {
            extracted.push({ kind: 'overall', overallPercent: parsedScore.percent, overallLetter: letter });
          } else {
            const groupValue = item.gpaGroup ?? item.gpa_group
              ?? item.categoryGroup ?? item.category_group
              ?? item.assessmentGroup ?? item.assessment_group
              ?? item.group ?? '';
            const isMajor = item.isMajor ?? item.is_major;
            const isMinor = item.isMinor ?? item.is_minor;
            extracted.push({
              kind: 'category',
              category: {
                id: hashId('cat', name),
                name,
                weight,
                average: parsedScore.percent !== null && parsedScore.percent <= 150 ? parsedScore.percent : null,
                letter: parseMarkAndPercent(letter).letter,
                ...(groupValue ? { gpaGroup: clean(groupValue) } : {}),
                ...(typeof isMajor === 'boolean' ? { isMajor } : {}),
                ...(typeof isMinor === 'boolean' ? { isMinor } : {}),
              },
            });
          }
        }

        if (looksLikeCategories && extracted.length > 0) {
          const catMap = new Map();
          let overallPercent = null;
          let overallLetter = '';
          for (const e of extracted) {
            if (e.kind === 'overall') {
              if (overallPercent === null) overallPercent = e.overallPercent;
              if (!overallLetter) overallLetter = e.overallLetter;
            } else {
              catMap.set(clean(e.category.name).toLowerCase(), e.category);
            }
          }
          if (parentObj && typeof parentObj === 'object') {
            if (overallPercent === null) {
              const ovRaw = parentObj.overall_percent ?? parentObj.overallPercent
                ?? parentObj.overall_average ?? parentObj.overallAverage
                ?? parentObj.overall ?? parentObj.overall_mark ?? parentObj.overallMark;
              if (ovRaw !== undefined && ovRaw !== null) {
                const ov = typeof ovRaw === 'string'
                  ? parseMarkAndPercent(ovRaw)
                  : { letter: '', percent: toNumberOrNull(ovRaw) };
                overallPercent = ov.percent;
                if (!overallLetter) overallLetter = ov.letter;
              }
            }
            if (!overallLetter) {
              const lRaw = parentObj.overall_letter ?? parentObj.overallLetter ?? parentObj.overall_grade ?? parentObj.overallGrade;
              overallLetter = parseMarkAndPercent(lRaw).letter;
            }
          }
          const categories = Array.from(catMap.values());
          const score = gradeDataScore({ categories, overallPercent, overallLetter });
          const bestScore = gradeDataScore(best);
          if (score > bestScore) {
            best = { overallLetter, overallPercent, categories };
          }
        }
      }
      for (const item of node) scan(item, null, depth + 1, true);
      return;
    }

    // Only accept standalone grades in a single class payload, not a list of
    // tasks or a directory containing other classes.
    const taskData = 'due_date' in node || 'dueDate' in node || 'task_id' in node || 'taskId' in node || 'assessment_id' in node;
    if (!inList && !taskData) {
      const raw = node.overall_grade ?? node.overallGrade ?? node.overall_letter ?? node.overallLetter;
      const mark = parseMarkAndPercent(raw);
      best.overallLetter ||= mark.letter;
      best.overallPercent ??= toNumberOrNull(node.overall_percent ?? node.overallPercent) ?? mark.percent;
    }
    for (const key of Object.keys(node)) {
      const val = node[key];
      if (val && typeof val === 'object') scan(val, node, depth + 1, inList || taskData || /^(?:task|assignment|assessment)$/i.test(key));
    }
  };

  scan(root, null, 0);
  return best;
}

/** 扫描 [data-react-props] 与 <script type="application/json"> 中的分类数据 */
function parseEmbeddedJsonCategories(doc) {
  let best = { overallLetter: '', overallPercent: null, categories: [] };
  const tryPayload = (raw) => {
    if (!raw || raw.length > 2_000_000) return;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const found = extractCategoriesFromJsonData(parsed);
    const score = gradeDataScore(found);
    const bestScore = gradeDataScore(best);
    if (score > bestScore) best = found;
  };

  doc.querySelectorAll('[data-react-props]').forEach((el) => {
    tryPayload(el.getAttribute('data-react-props') || '');
  });
  doc.querySelectorAll('script[type="application/json"]').forEach((el) => {
    tryPayload(el.textContent || '');
  });
  return best;
}

/** 当 fetch 的 HTML 未直接包含分类均分时，尝试抓取同源 <turbo-frame src="..."> */
async function fetchTurboFrameCategoryAverages(doc, origin, baseUrl, courseId, courseName, courseCategories = []) {
  const frames = Array.from(doc.querySelectorAll('turbo-frame[src]'));
  const seen = new Set();
  let bestCat = { overallLetter: '', overallPercent: null, categories: [] };
  let completion = null;
  let tasks = [];
  let method = 'none';

  for (const frame of frames) {
    if (seen.size >= MAX_TURBO_FRAMES_PER_COURSE) break;
    const rawSrc = frame.getAttribute('src') || '';
    if (!rawSrc) continue;
    let resolved;
    try {
      resolved = new URL(rawSrc, baseUrl || origin);
    } catch {
      continue;
    }
    if (resolved.origin !== origin) continue;
    const fullUrl = resolved.toString();
    if (seen.has(fullUrl)) continue;
    seen.add(fullUrl);

    try {
      const headers = {};
      if (frame.id) headers['Turbo-Frame'] = frame.id;
      const resp = await fetch(fullUrl, { credentials: 'include', cache: 'no-store', headers, signal: AbortSignal.timeout(10000) });
      if (!resp.ok) continue;
      const frameDoc = new DOMParser().parseFromString(await resp.text(), 'text/html');
      let parsed = parseTaskCategoryAverages(frameDoc);
      let sourceMethod = 'turbo_frame';
      if (parsed.categories.length === 0) {
        const jsonParsed = parseEmbeddedJsonCategories(frameDoc);
        if (jsonParsed.categories.length > 0 || hasOverall(jsonParsed)) {
          parsed = {
            overallLetter: parsed.overallLetter || jsonParsed.overallLetter,
            overallPercent: parsed.overallPercent ?? jsonParsed.overallPercent,
            categories: jsonParsed.categories,
          };
          sourceMethod = 'embedded_json';
        }
      }
      const score = gradeDataScore(parsed);
      const bestScore = gradeDataScore(bestCat);
      if (score > bestScore) {
        bestCat = parsed;
        method = sourceMethod;
      }
      if (!completion) completion = parseCompletionStats(frameDoc);
      const activeCats = bestCat.categories.length > 0 ? bestCat.categories : courseCategories;
      const frameTasks = parseCoreTasks(frameDoc, origin, courseId, courseName, activeCats);
      if (frameTasks.length > 0) tasks = tasks.concat(frameTasks);
      if (bestCat.categories.length > 0 && hasOverall(bestCat)) break;
    } catch { /* ignore */ }
  }

  return { catAvg: bestCat, completion, tasks, method };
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

/** 精准解析课程 Tasks 卡片与全校任务页（含可选教师评语、分类权重、提交类型、摘要、区块提示） */
const NON_TASK_LINK_RE = /^(tasks|all tasks|view all|new task|export|submit coursework|submit|view task|view submission|dropbox|edit|download|more)$/i;
const DATE_BADGE_RE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*\d{1,2}(?:,?\s*\d{4})?(?:\s*,?\s*(?:at\s+|@)?\d{1,2}:\d{2}(?:\s*[ap]m)?)?$/i;
const PURE_STATUS_LABEL_RE = /^(?:not\s+assessed(?:\s+yet)?|submitted|turned\s+in|missing|not\s+submitted|overdue|late|pending|graded|draft|completed|upcoming|n\/a)$/i;

function taskRichness(t) {
  return (
    (t.score != null || t.gradeLabel ? 8 : 0)
    + (/^(summative|formative|generic)$/i.test(t.typeTag) ? 2 : 0)
    + (t.dueDate ? 4 : 0)
    + (t.teacherComment ? 2 : 0)
    + (t.categoryName ? 2 : 0)
    + (t.description ? 1 : 0)
    + (t.status === 'missing' ? 1 : 0)
  );
}

function normalizeCategoryName(raw) {
  return clean(raw)
    .replace(/\(\s*\d+(?:\.\d+)?\s*%\s*\)/g, ' ')
    .replace(/(?:\.\.\.|…)+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchCourseCategory(chipTexts, cardTextWithoutTitle, courseCategories = []) {
  if (!Array.isArray(courseCategories) || courseCategories.length === 0) return null;
  const normalizedCats = courseCategories
    .filter((c) => c && c.name)
    .map((c) => ({
      name: clean(String(c.name).replace(/\s*\(\s*\d+(?:\.\d+)?\s*%\s*\)\s*$/, '')),
      weight: typeof c.weight === 'number' && Number.isFinite(c.weight) ? c.weight : null,
      norm: normalizeCategoryName(c.name),
    }))
    .filter((c) => c.norm.length >= 2)
    .sort((a, b) => b.norm.length - a.norm.length);
  if (normalizedCats.length === 0) return null;

  const chips = chipTexts
    .map((raw) => ({ raw: clean(raw), norm: normalizeCategoryName(raw), truncated: /(?:\.\.\.|…)$/.test(clean(raw)) }))
    .filter((c) => c.norm.length >= 2);

  // 1) Exact match against chips (longest category name wins)
  for (const cat of normalizedCats) {
    if (chips.some((chip) => chip.norm === cat.norm)) {
      return { name: cat.name, weight: cat.weight };
    }
  }
  // 2) Prefix match for truncated chips (e.g. "Summative Assess...")
  for (const cat of normalizedCats) {
    if (chips.some((chip) => chip.truncated && chip.norm.length >= 3 && cat.norm.startsWith(chip.norm))) {
      return { name: cat.name, weight: cat.weight };
    }
  }
  // 3) Substring / boundary match inside chips
  for (const cat of normalizedCats) {
    const re = cat.norm.length <= 4 ? new RegExp(`(?:^|\\W)${escapeRegExp(cat.norm)}(?:$|\\W)`, 'i') : null;
    if (chips.some((chip) => (re ? re.test(chip.norm) : chip.norm.includes(cat.norm)))) {
      return { name: cat.name, weight: cat.weight };
    }
  }
  // 4) Boundary match inside cardText (excluding title)
  const normCard = normalizeCategoryName(cardTextWithoutTitle);
  if (normCard) {
    for (const cat of normalizedCats) {
      const re = new RegExp(`(?:^|\\W)${escapeRegExp(cat.norm)}(?:$|\\W)`, 'i');
      if (re.test(normCard)) {
        return { name: cat.name, weight: cat.weight };
      }
    }
  }
  return null;
}

function detectSubmissionType(container, cardTextWithoutTitle) {
  const actionParts = [cardTextWithoutTitle];
  if (container?.querySelectorAll) {
    container.querySelectorAll('a, button, .badge, .label, .tag, [class*="badge"], [class*="pill"], [class*="chip"], [class*="submit"], [class*="dropbox"]').forEach((el) => {
      actionParts.push(clean(el.textContent || ''));
      const href = el.getAttribute?.('href') || '';
      if (href) actionParts.push(href);
    });
  }
  const blob = actionParts.join(' ');
  if (/\b(submit\s+coursework|dropbox|turnitin|upload)\b/i.test(blob)) return 'dropbox';
  if (/\bin[\s-]*class\b/i.test(blob)) return 'in_class';
  return '';
}

function extractTaskDescription(container, title, teacherComment) {
  if (!container?.querySelectorAll) return '';
  const isBadSnippet = (txt) => {
    if (!txt || txt.length < 4) return true;
    if (txt === title || (teacherComment && txt === teacherComment)) return true;
    if (DATE_BADGE_RE.test(txt) || NON_TASK_LINK_RE.test(txt) || PURE_STATUS_LABEL_RE.test(txt)) return true;
    if (/^(?:submitted|turned\s+in|due)\s+(?:on|at|by)?\b/i.test(txt) && txt.length <= 40) return true;
    if (/^(?:summative|formative|generic|homework|classwork|exam|quiz|lab)$/i.test(txt)) return true;
    if (/^\d+(?:\.\d+)?\s*(?:\/\s*\d+(?:\.\d+)?|%)$/.test(txt)) return true;
    return false;
  };
  const primary = Array.from(container.querySelectorAll('.description, .task-description, .task-details, .details, .notes'));
  const secondary = Array.from(container.querySelectorAll('p'));
  for (const el of primary.concat(secondary)) {
    if (el.closest?.('a, .comment, .teacher-comment, .feedback, [class*="comment"]')) continue;
    const txt = clean(el.textContent || '');
    if (isBadSnippet(txt)) continue;
    return txt.slice(0, 240);
  }
  return '';
}

function extractSectionHint(container) {
  const classifyHeading = (raw) => {
    const t = clean(raw);
    if (!t || t.length > 80) return '';
    if (/\b(completed|past|archived)\b/i.test(t)) return 'completed';
    if (/\b(upcoming|current|to\s*do)\b/i.test(t)) return 'upcoming';
    return '';
  };

  let node = container;
  for (let depth = 0; depth < 6 && node; depth++) {
    const tag = String(node.tagName || '').toUpperCase();
    if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN') break;
    let prev = node.previousElementSibling;
    while (prev) {
      const prevTag = String(prev.tagName || '').toUpperCase();
      if (/^H[1-4]$/.test(prevTag)) {
        const hint = classifyHeading(prev.textContent);
        if (hint) return hint;
      } else {
        const hasTasks = Boolean(prev.querySelector?.('a[href*="/core_tasks/"], a[href*="/tasks/"]'));
        if (hasTasks) break;
        const headings = prev.querySelectorAll ? Array.from(prev.querySelectorAll('h1, h2, h3, h4')) : [];
        for (let i = headings.length - 1; i >= 0; i--) {
          const hint = classifyHeading(headings[i].textContent);
          if (hint) return hint;
        }
      }
      prev = prev.previousElementSibling;
    }
    node = node.parentElement;
  }
  return '';
}

function parseCoreTasks(doc, origin, courseId = '', courseName = '', courseCategories = []) {
  const byTid = new Map();
  const byContent = new Map();
  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const todayStartMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const taskSelector = 'a[href*="/core_tasks/"], a[href*="/tasks/"], a[href*="/assessments/"]';
  const taskLinks = Array.from(doc.querySelectorAll(taskSelector));
  for (const link of taskLinks) {
    const href = link.getAttribute('href') || '';
    const title = getFullLabel(link);
    const linkText = clean(link.textContent);
    if (!title || title.length < 2 || NON_TASK_LINK_RE.test(title) || (linkText && NON_TASK_LINK_RE.test(linkText))) continue;

    let card = link.parentElement;
    for (let i = 0; i < 4 && card; i++) {
      const siblingTaskLinks = Array.from(card.querySelectorAll(taskSelector))
        .filter((a) => {
          const t = getFullLabel(a);
          const lt = clean(a.textContent);
          return t && t.length >= 2 && !NON_TASK_LINK_RE.test(t) && !(lt && NON_TASK_LINK_RE.test(lt));
        });
      if (siblingTaskLinks.length > 1) {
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
    const cardTextWithoutTitle = clean(cardText.replace(title, ' '));
    const inferredCid = extractClassId(href) || courseId;
    const tid = extractTaskId(href) || hashId('task', `${inferredCid}|${title}`);

    const rawTags = Array.from(container?.querySelectorAll('.badge, .label, .tag, [class*="badge"], [class*="pill"], [class*="chip"]') || [])
      .map((el) => getFullLabel(el))
      .filter((t) => t && t.length <= 60);

    const dateBadgeTexts = rawTags.filter((t) => DATE_BADGE_RE.test(clean(t)));
    const tags = rawTags.filter((t) => !DATE_BADGE_RE.test(clean(t)));

    const leafChipTexts = Array.from(container?.querySelectorAll('span, small, div, a') || [])
      .filter((el) => {
        if (el === link || (el.children && el.children.length > 0)) return false;
        const txt = clean(el.textContent || '');
        if (txt.length < 2 || txt.length > 45) return false;
        if (txt === title || txt === linkText) return false;
        if (DATE_BADGE_RE.test(txt) || NON_TASK_LINK_RE.test(txt) || PURE_STATUS_LABEL_RE.test(txt)) return false;
        return true;
      })
      .map((el) => getFullLabel(el))
      .filter((t) => t && t.length >= 2 && t.length <= 60 && t !== title && !DATE_BADGE_RE.test(clean(t)) && !NON_TASK_LINK_RE.test(clean(t)) && !PURE_STATUS_LABEL_RE.test(clean(t)));

    const typeTag = tags.find((t) => /^(summative|formative|generic)$/i.test(t))
      || cardTextWithoutTitle.match(/\b(Summative|Formative|Generic)\b/i)?.[1]
      || tags.find((t) => /^(homework|classwork|exam|quiz|lab)$/i.test(t)) || 'Task';

    const allChipCandidates = Array.from(new Set([...tags.filter((t) => !PURE_STATUS_LABEL_RE.test(clean(t))), ...leafChipTexts]));
    const matchedCat = matchCourseCategory(allChipCandidates, cardTextWithoutTitle, courseCategories);
    const categoryName = matchedCat
      ? matchedCat.name
      : (tags.find((t) => t !== typeTag && !DATE_BADGE_RE.test(clean(t)) && !/not assessed|submitted|missing|overdue|late|due|dropbox|in[\s-]*class|submit coursework|turnitin|upload/i.test(t)) || '');
    const categoryWeight = matchedCat ? matchedCat.weight : null;

    let dueInfo = parseDueDateInfo(
      container?.querySelector('time, .date, .date-badge, [class*="date"]')?.textContent || '',
      new Date().getFullYear(),
      { scanAnywhereForTime: true },
    );
    if (!dueInfo.dueDate) {
      for (const badge of dateBadgeTexts) {
        dueInfo = parseDueDateInfo(badge, new Date().getFullYear(), { scanAnywhereForTime: true });
        if (dueInfo.dueDate) break;
      }
    }
    if (!dueInfo.dueDate) {
      dueInfo = parseDueDateInfo(cardText, new Date().getFullYear(), { scanAnywhereForTime: false });
    }
    const { dueDate, dueTimeExplicit } = dueInfo;

    const scoreText = clean(container?.querySelector('.score, .grade, [class*="score"], [class*="grade"]')?.textContent);
    const scoreInfo = parseFractionScore(scoreText);
    const gradeLabel = scoreInfo.score == null && /^(?:[A-F][+-]?|A[*＊]|U|[1-7])$/i.test(scoreText)
      ? parseMarkAndPercent(scoreText).letter : '';

    const commentEl = container?.querySelector('.comment, .teacher-comment, .feedback, [class*="comment"]');
    const rawComment = clean(commentEl?.textContent || '');
    const teacherComment = (
      rawComment
      && !/^(?:add|leave|no|view)\s+comments?$/i.test(rawComment)
      && !/^comments?\s*(?:\(\s*0\s*\))?$/i.test(rawComment)
      && !/^\d+$/.test(rawComment)
    ) ? rawComment.slice(0, 1500) : '';

    const submissionType = detectSubmissionType(container, cardTextWithoutTitle);
    const description = extractTaskDescription(container, title, teacherComment);
    const sectionHint = extractSectionHint(container);

    const dueMs = dueDate ? new Date(dueDate).getTime() : NaN;
    const isFutureDue = Number.isFinite(dueMs) && (dueMs > nowMs || dueMs >= todayStartMs);
    const statusEls = Array.from(container?.querySelectorAll('.status, [class*="status"], .submission-status, [class*="submission"]') || []);
    const statusElText = statusEls.map((el) => clean(el.textContent || '')).join(' ');
    const hasNotAssessedYet = /not\s+assessed\s+yet/i.test(cardText);
    const hasExplicitMissing = tags.some((t) => /\b(missing|not\s+submitted|overdue)\b/i.test(t))
      || /\b(missing|not\s+submitted|overdue)\b/i.test(statusElText)
      || /\b(missing|not\s+submitted|overdue)\b/i.test(cardTextWithoutTitle);
    const isSubmittedLabel = (txt) => Boolean(txt) && txt.length <= 40 && !/not\s+submitted/i.test(txt) && /\b(submitted|turned\s+in)\b/i.test(txt);
    const hasExplicitSubmitted = tags.some((t) => isSubmittedLabel(t))
      || statusEls.some((el) => isSubmittedLabel(clean(el.textContent || '')))
      || Array.from(container?.querySelectorAll('td, span, small, p, div') || []).some((el) => {
        if (el.children && el.children.length > 0) return false;
        if (el.closest?.('h1, h2, h3, h4, h5, h6, a')) return false;
        const txt = clean(el.textContent || '');
        return txt.length > 0 && txt.length <= 32 && /^(submitted|turned\s+in)(?:\s+(?:on|at)\b.*)?$/i.test(txt);
      });

    let status = 'submitted';
    let statusText = '';
    if (scoreInfo.score !== null) {
      status = 'graded';
      statusText = `${scoreInfo.score}/${scoreInfo.maxScore}`;
    } else if (gradeLabel) {
      status = 'graded';
      statusText = gradeLabel;
    } else if (hasExplicitMissing) {
      status = 'missing';
      statusText = /\b(missing|not\s+submitted)\b/i.test(`${tags.join(' ')} ${statusElText} ${cardTextWithoutTitle}`) ? 'Missing' : 'Overdue';
    } else if (hasExplicitSubmitted) {
      status = 'submitted';
      statusText = 'Submitted';
    } else if (!dueDate && sectionHint === 'upcoming') {
      status = 'upcoming';
      statusText = hasNotAssessedYet ? 'Not Assessed Yet' : '';
    } else if (hasNotAssessedYet) {
      status = isFutureDue ? 'upcoming' : 'submitted';
      statusText = 'Not Assessed Yet';
    } else {
      status = isFutureDue ? 'upcoming' : 'submitted';
      statusText = '';
    }
    if (status === 'upcoming' && sectionHint === 'completed' && !hasExplicitMissing && Number.isFinite(dueMs) && dueMs < nowMs) {
      status = 'submitted';
    }

    const taskObj = {
      id: `mb_${tid}`,
      courseId: inferredCid,
      courseName,
      title,
      typeTag,
      categoryName,
      categoryWeight,
      submissionType,
      description,
      sectionHint,
      dueTimeExplicit,
      status,
      statusText,
      ...(gradeLabel ? { gradeLabel } : {}),
      dueDate,
      score: scoreInfo.score,
      maxScore: scoreInfo.maxScore,
      url: new URL(href, origin).toString(),
    };
    if (teacherComment) taskObj.teacherComment = teacherComment;

    const contentKey = `${inferredCid}|${title.toLowerCase().trim()}|${dueDate ? dueDate.slice(0, 10) : ''}`;
    const existing = byTid.get(tid) || byContent.get(contentKey);
    if (existing) {
      if (taskRichness(taskObj) > taskRichness(existing.taskObj)) {
        if (existing.tid !== tid) byTid.delete(existing.tid);
        byContent.delete(existing.contentKey);
        const updated = { tid, contentKey, taskObj };
        byTid.set(tid, updated);
        byContent.set(contentKey, updated);
      }
      continue;
    }
    const entry = { tid, contentKey, taskObj };
    byTid.set(tid, entry);
    byContent.set(contentKey, entry);
  }
  return Array.from(byTid.values(), (entry) => entry.taskObj);
}

const pad2Num = (n) => String(n).padStart(2, '0');

function toLocalDateKey(d) {
  return `${d.getFullYear()}-${pad2Num(d.getMonth() + 1)}-${pad2Num(d.getDate())}`;
}

function parseTimetableWeekday(raw) {
  const s = clean(raw);
  if (!s) return null;
  if (/\bmon(?:day)?\b|周一|星期一/i.test(s)) return 1;
  if (/\btue(?:s(?:day)?)?\b|周二|星期二/i.test(s)) return 2;
  if (/\bwed(?:nesday)?\b|周三|星期三/i.test(s)) return 3;
  if (/\bthu(?:r(?:s(?:day)?)?)?\b|周四|星期四/i.test(s)) return 4;
  if (/\bfri(?:day)?\b|周五|星期五/i.test(s)) return 5;
  if (/\bsat(?:urday)?\b|周六|星期六/i.test(s)) return 6;
  if (/\bsun(?:day)?\b|周日|星期日|星期天/i.test(s)) return 0;
  return null;
}

function extractDayCycleLabel(raw) {
  const m = /\b(day\s*(?:1[0-4]|[1-9]|[a-h]))\b/i.exec(clean(raw));
  if (!m) return '';
  return `Day ${m[1].replace(/^day\s*/i, '').toUpperCase()}`;
}

function parseTimetableDate(raw, reference = new Date()) {
  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const s = clean(raw);
  if (!s) return '';
  const dateKey = (yr, mon, day) => {
    const d = new Date(yr, mon, day);
    return d.getFullYear() === yr && d.getMonth() === mon && d.getDate() === day ? toLocalDateKey(d) : '';
  };
  let m = /\b(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})(?!\d)/.exec(s);
  if (m) {
    return dateKey(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const inferYear = (mon) => {
    const curMon = reference.getMonth();
    let yr = reference.getFullYear();
    if (curMon - mon > 6) yr += 1;
    else if (mon - curMon > 6) yr -= 1;
    return yr;
  };
  m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})(?:,?\s*(\d{4}))?\b/i.exec(s);
  if (m) {
    const mon = months[m[1].slice(0, 3).toLowerCase()];
    const day = Number(m[2]);
    const yr = m[3] ? Number(m[3]) : inferYear(mon);
    return dateKey(yr, mon, day);
  }
  m = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?\b/i.exec(s);
  if (m) {
    const day = Number(m[1]);
    const mon = months[m[2].slice(0, 3).toLowerCase()];
    const yr = m[3] ? Number(m[3]) : inferYear(mon);
    return dateKey(yr, mon, day);
  }
  m = /\b(\d{1,2})[\/月](\d{1,2})(?:\/(\d{4}))?\b/.exec(s);
  if (m) {
    const mon = Number(m[1]) - 1;
    const day = Number(m[2]);
    if (mon >= 0 && mon <= 11 && day >= 1 && day <= 31) {
      const yr = m[3] ? Number(m[3]) : inferYear(mon);
      return dateKey(yr, mon, day);
    }
  }
  return '';
}

function weekdayFromDateKey(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(dt.getTime()) ? dt.getDay() : null;
}

function parseIsoOrTime(val) {
  const s = clean(val);
  if (!s) return { date: '', weekday: null, time: '' };
  let m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (m) {
    if (/Z$/i.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) {
      const dt = new Date(s);
      if (Number.isFinite(dt.getTime())) {
        return {
          date: toLocalDateKey(dt),
          weekday: dt.getDay(),
          time: `${pad2Num(dt.getHours())}:${pad2Num(dt.getMinutes())}`,
        };
      }
    }
    const dateKey = `${m[1]}-${m[2]}-${m[3]}`;
    return { date: dateKey, weekday: weekdayFromDateKey(dateKey), time: to24HourTime(m[4], m[5]) };
  }
  m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(s);
  if (m) {
    return { date: '', weekday: null, time: to24HourTime(m[1], m[2], m[3]) };
  }
  const dk = parseTimetableDate(s);
  if (dk) return { date: dk, weekday: weekdayFromDateKey(dk), time: '' };
  return { date: '', weekday: null, time: '' };
}

function extractInlineRoom(raw) {
  const m = /(?:\broom|\brm\.?|教室)\s*[:#：]?\s*([A-Za-z0-9-]+(?:\s+[A-Za-z0-9-]+)?)/i.exec(clean(raw));
  return m ? clean(m[1].split(/[;,|)]/)[0]) : '';
}

function extractInlineTeacher(raw) {
  const m = /(?:teacher|instructor|faculty|老师|教师)\s*[:：]\s*([^|,;)\n]+)/i.exec(clean(raw));
  return m ? clean(m[1]) : '';
}

const STANDALONE_WEEKDAY_RE = /^(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|周一|周二|周三|周四|周五|周六|周日|星期[一二三四五六日天])$/i;

function isEmptyTimetableCell(txt) {
  const s = clean(txt);
  return !s || /^[-–—]+$/.test(s) || /^(?:free(?:\s+period)?|lunch|no\s+class|recess|break)$/i.test(s);
}

function isValidTimetableCourseName(name) {
  const s = clean(name);
  if (!s || s.length < 2) return false;
  if (/^\d+$/.test(s)) return false;
  if (/^\d{1,2}[:/-]\d{1,2}$/.test(s)) return false;
  if (STANDALONE_WEEKDAY_RE.test(s)) return false;
  if (isEmptyTimetableCell(s)) return false;
  return true;
}

function isMiniCalendarTable(table, headers, dataRows) {
  const isExplicitTimetable = Boolean(table?.matches?.('table.timetable') || table?.closest?.('#timetable'));
  if (isExplicitTimetable) return false;
  if (table?.closest?.('.calendar, .datepicker, .flatpickr, .mini-calendar, [class*="datepicker"], [class*="mini-cal"], [class*="calendar-widget"]')) {
    return true;
  }
  const hasWeekendHeader = headers.some((h) => /\b(?:sat(?:urday)?|sun(?:day)?)\b|周六|周日|星期六|星期日|星期天/i.test(h));
  const weekdayHeaderCount = headers.filter((h) => parseTimetableWeekday(h) !== null).length;
  const firstHeader = clean(headers[0] || '');
  const firstHeaderIsTimeOrPeriod = /(?:time|period|slot|时间|节次|时段)/i.test(firstHeader);
  if (!hasWeekendHeader && !(weekdayHeaderCount >= 6 && !firstHeaderIsTimeOrPeriod)) return false;

  let nonEmptyCells = 0;
  let bareNumberCells = 0;
  for (const tr of dataRows) {
    const cells = tr.querySelectorAll ? Array.from(tr.querySelectorAll('th, td')) : [];
    for (const cell of cells) {
      const txt = clean(cell.textContent);
      if (!txt) continue;
      nonEmptyCells += 1;
      if (/^\d{1,2}$/.test(txt)) bareNumberCells += 1;
    }
  }
  return nonEmptyCells > 0 && (bareNumberCells / nonEmptyCells) >= 0.5;
}

// DOMParser 读取相邻标签时 textContent 不会自动添加空格。
function timetableText(el) {
  if (!el?.childNodes?.length) return clean(el?.textContent);
  const chunks = [];
  const collect = (node) => {
    if (node.nodeType === 3) chunks.push(node.textContent);
    else if (!/^(SCRIPT|STYLE|SVG|TEMPLATE)$/i.test(node.nodeName)) {
      for (const child of node.childNodes || []) collect(child);
    }
  };
  collect(el);
  return clean(chunks.join(' '));
}

function extractCellDetails(el, fallbackPeriod, fallbackStart, fallbackEnd) {
  const label = getAttrLabel(el) || getAttrLabel(el.querySelector?.('button, [role="button"]'));
  const text = timetableText(el);
  const raw = extractTimeRangeFromText(label).matched && label.length >= text.length ? label : text;
  const pMatch = /\bperiod\s*(\d{1,2})\b/i.exec(raw);
  const parsed = parseRichTimetableSlot({
    courseName: raw,
    period: fallbackPeriod || el.getAttribute?.('data-period') || pMatch?.[1] || '',
  });
  const titleEl = el.querySelector?.('.course-name, .subject, .fc-event-title, [data-class-name], a[href*="/student/classes/"], .title, [class*="title"], strong');
  const title = parseRichTimetableSlot({ courseName: timetableText(titleEl) }).courseName;
  const cleanTitle = (s) => clean(s
    .replace(/(?:teacher|instructor|faculty|老师|教师)\s*[:：]\s*[^|,;\n]+/ig, ' ')
    .replace(/(?:room|rm\.?|教室)(?:\s*[:#：]\s*[A-Za-z0-9-]+|\s+[A-Za-z]*\d+[A-Za-z0-9-]*)/ig, ' ')
    .replace(/\bperiod\s*\d+\b/ig, ' ').replace(/[\s,;|–—-]+$/g, ''));
  const courseName = cleanTitle(parsed.courseCode || !isValidTimetableCourseName(title) ? parsed.courseName : title).slice(0, 100);
  const readField = (sel) => clean(timetableText(el.querySelector?.(sel)).replace(/\S+@\S+/g, '').replace(/[\s|–—-]+$/g, ''));
  return {
    ...parsed, courseName,
    start: parsed.start || fallbackStart || '',
    end: parsed.end || fallbackEnd || '',
    room: parsed.room || readField('.room, .location, [class*="room"], [class*="location"]') || extractInlineRoom(raw),
    teacher: parsed.teacher || readField('.teacher, .instructor, [class*="teacher"], [class*="instructor"]') || extractInlineTeacher(raw),
  };
}

function extractScheduleFromJsonData(root) {
  const datedEvents = [];
  const slots = [];
  const visited = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

  const scan = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (visited) {
      if (visited.has(node)) return;
      visited.add(node);
    }
    if (Array.isArray(node)) {
      if (node.length > 0) {
        for (const item of node) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          if ('due_date' in item || 'dueDate' in item || 'submitted_at' in item || 'weighting' in item || 'weight_percent' in item) {
            continue;
          }
          if (/task|deadline|assignment|assessment/i.test(item.type || item.event_type || '') || /\/(?:core_tasks|tasks)\//.test(item.url || '')) continue;
          const rawTitle = item.course?.name ?? item.course_name ?? item.courseName ?? item.course ?? item.subject?.name ?? item.subject ?? item.class_name ?? item.title ?? item.name ?? item.className;
          if (typeof rawTitle !== 'string') continue;
          const courseName = clean(rawTitle);
          if (!courseName || courseName.length < 2 || courseName.length > 100) continue;

          const startRaw = item.start ?? item.start_time ?? item.startTime ?? item.starts_at ?? item.startsAt;
          if (!startRaw && !item.period) continue;
          const endRaw = item.end ?? item.end_time ?? item.endTime ?? item.ends_at ?? item.endsAt ?? '';
          const sInfo = parseIsoOrTime(startRaw);
          const eInfo = parseIsoOrTime(endRaw);
          const explicitDate = parseTimetableDate(item.date ?? item.day ?? '');
          const date = explicitDate || sInfo.date;
          const rawWd = item.weekday ?? item.day_of_week ?? item.dayOfWeek;
          const wd = date ? weekdayFromDateKey(date) : (/^[0-7]$/.test(rawWd)
            ? Number(rawWd) % 7 : parseTimetableWeekday(rawWd ?? item.day));
          if (!sInfo.time && !item.period) continue;
          if (!date && (wd === null || wd < 0 || wd > 6)) continue;

          const room = clean(item.room?.name ?? item.room ?? item.location ?? '');
          const teacher = clean(item.teacher?.name ?? item.teacher ?? item.instructor ?? '');
          const dayLabel = extractDayCycleLabel(item.dayLabel ?? item.day_label ?? item.cycle_day ?? item.cycleDay ?? '');
          const period = item.period !== undefined && item.period !== null ? clean(item.period) : '';

          const code = clean(item.course?.code ?? item.courseCode ?? item.course_code ?? item.class_code).toUpperCase();
          const lesson = parseRichTimetableSlot({
            weekday: wd, dayLabel, period, start: sInfo.time, end: eInfo.time, courseName, room, teacher,
            ...(code ? { courseCode: code } : {}),
          });
          if (date) datedEvents.push({ ...lesson, date });
          else slots.push(lesson);
        }
      }
      for (const item of node) scan(item, depth + 1);
      return;
    }
    for (const key of Object.keys(node)) {
      const val = node[key];
      if (val && typeof val === 'object') scan(val, depth + 1);
    }
  };

  scan(root, 0);
  return { datedEvents, slots };
}

function finalizeTimetable(rawSlots, rawDated, coveredDates = []) {
  const unique = (list) => {
    const items = new Map();
    for (const item of list) {
      if (!item || !isValidTimetableCourseName(item.courseName)) continue;
      if (!item.date && (item.weekday === null || item.weekday === undefined)) continue;
      const key = timetableItemKey(item);
      if (!items.has(key)) items.set(key, item);
    }
    return Array.from(items.values()).sort((a, b) =>
      (a.date || '').localeCompare(b.date || '') || a.weekday - b.weekday
      || (a.start || '').localeCompare(b.start || '') || Number(a.period) - Number(b.period));
  };
  const datedEvents = unique(rawDated);
  const slots = datedEvents.length ? slotsForWeek(datedEvents) : unique(rawSlots);
  return {
    mode: datedEvents.length ? 'dated' : 'weekly',
    updatedAt: new Date().toISOString(),
    slots, datedEvents,
    coveredDates: [...new Set(coveredDates)].sort(),
  };
}

/** 扫描页面内同源 .ics 课表订阅地址 */
function findTimetableIcsUrl(doc, origin) {
  if (!doc?.querySelectorAll) return '';
  const candidates = [];
  const pushCandidate = (raw) => {
    const val = clean(raw);
    if (!val || !/\.ics(?:$|[?#])/i.test(val)) return;
    let normalizedVal = val;
    if (/^webcal:\/\//i.test(normalizedVal)) {
      try {
        const webcalUrl = new URL(normalizedVal.replace(/^webcal:\/\//i, 'https://'));
        const originUrl = new URL(origin);
        if (webcalUrl.hostname.toLowerCase() !== originUrl.hostname.toLowerCase()) return;
        normalizedVal = webcalUrl.toString();
      } catch {
        return;
      }
    }
    let resolved;
    try {
      resolved = new URL(normalizedVal, origin);
    } catch {
      return;
    }
    if (resolved.origin !== origin) return;
    const isLocalHost = resolved.hostname === 'localhost' || resolved.hostname === '127.0.0.1' || resolved.hostname === '[::1]';
    if (resolved.protocol !== 'https:' && !(resolved.protocol === 'http:' && isLocalHost)) return;
    const urlStr = resolved.toString();
    if (/task|deadline|assignment|assessment/i.test(resolved.pathname)) return;
    const score = /timetable|schedule/i.test(resolved.pathname) ? 2 : 1;
    candidates.push({ url: urlStr, score });
  };

  doc.querySelectorAll('a[href*=".ics"]').forEach((el) => pushCandidate(el.getAttribute('href')));
  doc.querySelectorAll('input[value*=".ics"]').forEach((el) => pushCandidate(el.getAttribute('value')));
  doc.querySelectorAll('[data-ics-url]').forEach((el) => pushCandidate(el.getAttribute('data-ics-url')));
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url || '';
}

function timetableReference(doc, pageUrl) {
  const raw = studentUrl(pageUrl, location.origin)?.searchParams.get('start_date')
    || doc.querySelector('input[name="start_date"], input[aria-label="Select Date"]')?.getAttribute('value');
  const date = parseTimetableDate(raw);
  return date ? new Date(`${date}T12:00:00`) : new Date();
}

function parseTimetable(doc, pageUrl = location.href) {
  const slots = [];
  const datedEvents = [];
  const coveredDates = [];
  const reference = timetableReference(doc, pageUrl);

  // Weekly Timetable 以日期列为准。首页的周日历、日期选择器也有星期表头。
  for (const table of doc.querySelectorAll('table')) {
    const rows = Array.from(table.rows || table.querySelectorAll('tr'));
    const cellsOf = (row) => Array.from(row.cells || row.querySelectorAll('th, td'));
    const headerIdx = rows.findIndex((row) => cellsOf(row).some((cell) => {
      const text = timetableText(cell);
      return text.length < 60 && (parseTimetableWeekday(text) !== null || extractDayCycleLabel(text)
        || parseTimetableDate(cell.getAttribute('data-date') || text, reference));
    }));
    if (headerIdx < 0) continue;
    const headerCells = cellsOf(rows[headerIdx]);
    const headers = headerCells.map(timetableText);
    const dataRows = rows.slice(headerIdx + 1);
    if (isMiniCalendarTable(table, headers, dataRows)) continue;
    const explicit = table.matches?.('.timetable, [aria-label*="timetable" i]')
      || table.closest?.('#timetable, [class*="timetable"]') || /period|time|节次|时段|时间/i.test(headers[0]);
    if (!explicit && !dataRows.some((row) => extractTimeRangeFromText(timetableText(row)).matched
      || /^(?:P(?:eriod)?\s*)?\d{1,2}$/i.test(timetableText(cellsOf(row)[0])))) continue;

    const columns = headerCells.flatMap((cell, idx) => {
      const text = headers[idx];
      const iso = cell.getAttribute('data-date') || cell.querySelector?.('time[datetime]')?.getAttribute('datetime');
      const date = parseTimetableDate(iso || text, reference);
      const dayLabel = extractDayCycleLabel(text);
      const weekday = date ? weekdayFromDateKey(date) : parseTimetableWeekday(text)
        ?? (dayLabel && idx >= 1 && idx <= 5 ? idx : null);
      return Array(Math.max(1, cell.colSpan || 1)).fill({ date, dayLabel, weekday });
    });
    const occupied = [];
    const tableEvents = [];
    const tableSlots = [];
    for (const [rowIdx, row] of dataRows.entries()) {
      const cells = cellsOf(row);
      const rowLabel = columns[0]?.weekday === null ? timetableText(cells[0]) : '';
      const rowTime = extractTimeRangeFromText(rowLabel);
      const period = /^(?:period|p|第)?\s*(\d{1,2})(?![\d:])/i.exec(rowLabel)?.[1] || '';
      let column = 0;
      for (const cell of cells) {
        while (occupied[column] > rowIdx) column++;
        const index = column;
        column += Math.max(cell.colSpan || 1, 1);
        for (let i = index; i < column; i++) occupied[i] = rowIdx + (cell.rowSpan || 1);
        const col = columns[index];
        if (col?.weekday == null || isEmptyTimetableCell(timetableText(cell))) continue;
        if (cell.querySelector?.('a[href*="/core_tasks/"], a[href*="/tasks/"]')) continue;
        const buttons = Array.from(cell.querySelectorAll('button, [role="button"]'))
          .filter((btn) => extractTimeRangeFromText(timetableText(btn)).matched);
        for (const block of buttons.length > 1 ? buttons : [cell]) {
          const details = extractCellDetails(block, period, rowTime.start, rowTime.end);
          if (!isValidTimetableCourseName(details.courseName)) continue;
          if (!details.start && !details.period && !explicit) continue;
          const item = { ...details, weekday: col.weekday, dayLabel: col.dayLabel || extractDayCycleLabel(timetableText(block)) };
          if (col.date) tableEvents.push({ ...item, date: col.date });
          else tableSlots.push(item);
        }
      }
    }
    if (tableEvents.some((e) => e.start || e.period)) {
      datedEvents.push(...tableEvents);
      // 只有实际读到课程的表格才视为完整快照，空的加载骨架不能清掉缓存。
      if (explicit) coveredDates.push(...columns.map((col) => col.date).filter(Boolean));
    }
    slots.push(...tableSlots);
  }

  // Layout 2: FullCalendar / Flex / Grid schedule blocks
  if (datedEvents.length === 0 && slots.length === 0) {
    const blockSel = '.fc-event, .fc-timegrid-event, [class*="timetable"] [class*="event"], [class*="timetable"] [class*="slot"], [class*="timetable"] button, [data-date], [data-start]';
    const rawBlocks = Array.from(doc.querySelectorAll(blockSel));
    const filteredBlocks = rawBlocks.filter((el) => {
      if (el.closest?.('a[href*="/core_tasks/"], a[href*="/tasks/"]') || el.querySelector?.('a[href*="/core_tasks/"], a[href*="/tasks/"]')) return false;
      if (el.children && el.children.length > 8) return false;
      const txt = clean(el.textContent || '');
      if (!txt || txt.length < 2 || txt.length > 260) return false;
      return !rawBlocks.some((other) => other !== el && el.contains?.(other) && clean(other.textContent || '').length >= 3);
    });

    for (const el of filteredBlocks) {
      const txt = clean(el.textContent || '');
      if (isEmptyTimetableCell(txt)) continue;
      const startAttr = el.getAttribute?.('data-start') || '';
      const endAttr = el.getAttribute?.('data-end') || '';
      const dateAttr = el.getAttribute?.('data-date') || el.closest?.('[data-date]')?.getAttribute?.('data-date') || '';
      const sInfo = parseIsoOrTime(startAttr);
      const eInfo = parseIsoOrTime(endAttr);
      const pair = extractTimeRangeFromText(timetableText(el.querySelector?.('.fc-event-time, [class*="time"]') || el));
      const date = parseTimetableDate(dateAttr) || sInfo.date;
      const start = sInfo.time || pair.start;
      const end = eInfo.time || pair.end;
      const dayLabel = extractDayCycleLabel(txt) || extractDayCycleLabel(el.closest?.('[data-day-label]')?.getAttribute?.('data-day-label') || '');
      const wdAttr = el.getAttribute?.('data-weekday') || el.closest?.('[data-weekday]')?.getAttribute?.('data-weekday') || '';
      const wd = parseTimetableWeekday(wdAttr)
        ?? (wdAttr && /^[0-6]$/.test(wdAttr.trim()) ? Number(wdAttr) : null)
        ?? (date ? weekdayFromDateKey(date) : null)
        ?? parseTimetableWeekday(txt);

      if (!start && !el.getAttribute?.('data-period')) continue;
      if (!date && (wd === null || wd < 0 || wd > 6)) continue;

      const details = extractCellDetails(el, el.getAttribute?.('data-period') || '', start, end);
      if (!isValidTimetableCourseName(details.courseName)) continue;

      const lesson = { ...details, dayLabel, weekday: wd };
      if (date) datedEvents.push({ ...lesson, date });
      else slots.push(lesson);
    }
  }

  // Layout 3: Embedded JSON ([data-react-props], script[type="application/json"])
  if (datedEvents.length === 0 && slots.length === 0) {
    const tryJson = (raw) => {
      if (!raw || raw.length > 2_000_000) return;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      const found = extractScheduleFromJsonData(parsed);
      datedEvents.push(...found.datedEvents);
      slots.push(...found.slots);
    };
    doc.querySelectorAll('[data-react-props]').forEach((el) => tryJson(el.getAttribute('data-react-props') || ''));
    doc.querySelectorAll('script[type="application/json"]').forEach((el) => tryJson(el.textContent || ''));
  }

  return finalizeTimetable(slots, datedEvents, coveredDates);
}

function sanitizeDiagText(raw) {
  let s = clean(raw);
  if (!s) return '';
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  s = s.replace(/\b(?:Mr|Mrs|Ms|Dr|Prof)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g, '<name>');
  s = s.replace(/\b(teacher|student|advisor|instructor)\s*:\s*[^|,\n)]+/gi, '$1: <name>');
  s = s.replace(/\d/g, '#');
  return s.slice(0, 140);
}

function sanitizeClassName(el) {
  if (!el) return '';
  return clean(typeof el.className === 'string' ? el.className : el.getAttribute?.('class') || '').slice(0, 120);
}

/** 脱敏 DOM 诊断报告 */
function buildDiagnostic(doc, pageUrl) {
  const headings = Array.from(doc.querySelectorAll('h1,h2,h3,h4'))
    .map((h) => sanitizeDiagText(h.textContent))
    .filter((t) => t && t.length < 60)
    .slice(0, 20);
  const routePatterns = Array.from(new Set(
    Array.from(doc.querySelectorAll('a[href^="/student"]'))
      .map((a) => (a.getAttribute('href') || '').replace(/\/\d+/g, '/:id').split('?')[0]),
  )).slice(0, 30);

  const turboFrameSrcs = Array.from(doc.querySelectorAll('turbo-frame[src]'))
    .map((f) => {
      const raw = f.getAttribute('src') || '';
      try {
        const u = new URL(raw, pageUrl);
        return u.pathname.replace(/\/\d+/g, '/:id');
      } catch {
        return raw.replace(/\/\d+/g, '/:id').split('?')[0];
      }
    })
    .slice(0, 20);

  const located = locateCategoryContainer(doc);
  const catTable = located.parsed;
  const containerEl = located.container;
  const containerDiag = {
    found: Boolean(containerEl),
    headingTag: located.heading ? String(located.heading.tagName || '').toLowerCase() : '',
    headingClass: sanitizeClassName(located.heading),
    tag: containerEl ? String(containerEl.tagName || '').toLowerCase() : '',
    className: sanitizeClassName(containerEl),
    tableCount: containerEl?.querySelectorAll ? containerEl.querySelectorAll('table').length : 0,
    rowLikeCount: containerEl?.querySelectorAll ? containerEl.querySelectorAll('tr, [role="row"], [class*="row"], li').length : 0,
    children: containerEl
      ? Array.from(containerEl.children || []).slice(0, 3).map((ch) => ({
        tag: String(ch.tagName || '').toLowerCase(),
        className: sanitizeClassName(ch),
        textSignature: sanitizeDiagText(ch.textContent),
      }))
      : [],
  };

  return {
    sanitizedPath: (() => { try { return new URL(pageUrl).pathname.replace(/\/\d+/g, '/:id'); } catch { return ''; } })(),
    host: (() => { try { return new URL(pageUrl).hostname.replace(/^[^.]+/, '<school>'); } catch { return ''; } })(),
    headings,
    routePatterns,
    turboFrameSrcs,
    embeddedJsonCount: doc.querySelectorAll('[data-react-props], script[type="application/json"]').length,
    categoryContainer: containerDiag,
    categoryParserTest: {
      overallFound: hasOverall(catTable),
      overallLetterFound: Boolean(catTable.overallLetter),
      categoryCount: catTable.categories.length,
      categoryNames: catTable.categories.map((c) => `${sanitizeDiagText(c.name)} (${c.weight ?? '?'}%)`),
    },
    taskLinkCount: doc.querySelectorAll('a[href*="/core_tasks/"], a[href*="/tasks/"], a[href*="/assessments/"]').length,
    classLinkCount: doc.querySelectorAll('a[href*="/student/classes/"]').length,
  };
}

function sendBg(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) resolve({ ok: false, reason: 'reload_mb_tab' });
        else resolve(res || { ok: false });
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

function buildSyncReport(mode, courses, tasks, courseMetaMap, warnings = []) {
  const taskCounts = new Map();
  for (const t of tasks) {
    if (!t.courseId) continue;
    taskCounts.set(t.courseId, (taskCounts.get(t.courseId) || 0) + 1);
  }
  const perCourse = courses.map((c) => {
    const meta = courseMetaMap?.get(c.id) || {};
    return {
      id: c.id,
      name: c.name,
      overallPercent: c.overallPercent ?? null,
      overallLetter: c.overallLetter || '',
      categoryCount: Array.isArray(c.categories) ? c.categories.length : 0,
      taskCount: taskCounts.get(c.id) || 0,
      method: meta.method || 'none',
      note: meta.note || '',
    };
  });
  return {
    syncedAt: new Date().toISOString(),
    mode,
    totalCourses: courses.length,
    coursesWithCategories: courses.filter((c) => Array.isArray(c.categories) && c.categories.length > 0).length,
    coursesWithOverall: courses.filter(hasOverall).length,
    totalTasks: tasks.length,
    perCourse,
    warnings,
  };
}

function isBgSweepTab() {
  return String(location.hash || '').includes('mbp_bg_sweep=1');
}

async function fetchStudentPage(url, frameId = '') {
  const headers = frameId ? { 'Turbo-Frame': frameId } : {};
  const resp = await fetch(url, {
    credentials: 'include', cache: 'no-store', headers, signal: AbortSignal.timeout(10000),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const finalUrl = studentUrl(resp.url || url, location.origin);
  if (!finalUrl) throw new Error('请检查 ManageBac 登录状态');
  const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
  return { doc, url: finalUrl };
}

async function discoverCourses(courseMap, origin, warnings) {
  // 即使当前侧栏已有课程，仍合并个人课程列表和延迟加载的 Classes 菜单。
  const queue = new Map();
  const enqueue = (doc, base) => {
    for (const el of doc.querySelectorAll('turbo-frame[src], a[rel="next"], .pagination a[href]')) {
      const src = el.getAttribute('src');
      const url = studentUrl(src || el.getAttribute('href'), origin, base);
      if (!url || !/^\/student\/(?:classes(?:\/(?:my|current))?|my_classes)\/?$/.test(url.pathname)) continue;
      if (!src && !url.searchParams.has('page')) continue;
      if (!queue.has(url.href)) queue.set(url.href, src ? el.id : '');
    }
  };
  enqueue(document, location.href);
  queue.set(new URL(MB_ROUTES.classes, origin).href, '');
  if (location.pathname !== MB_ROUTES.workspace) queue.set(new URL(MB_ROUTES.workspace, origin).href, '');
  let count = 0;
  for (const [href, frameId] of queue) {
    if (++count > 12) {
      warnings.push('课程列表分页过多，请在 Classes 菜单展开后重试');
      break;
    }
    try {
      const { doc, url } = await fetchStudentPage(href, frameId);
      mergeCourseList(courseMap, parseSidebarClasses(doc, origin, url.href));
      enqueue(doc, url.href);
    } catch {
      // 部分学校没有独立的课程列表，仍可用工作区和课表页的导航栏。
    }
  }
}

function hasTimetableData(tt) {
  return Boolean(tt?.datedEvents?.length || tt?.slots?.length);
}

function linkTimetableCourses(timetable, courses) {
  for (const item of [...timetable.datedEvents, ...timetable.slots]) {
    const matches = courses.filter((c) => item.courseCode
      ? c.code === item.courseCode : c.name.toLowerCase() === item.courseName.toLowerCase());
    if (matches.length === 1) {
      item.courseId = matches[0].id;
      item.courseName = matches[0].name;
    }
  }
}

async function collectTimetable(origin, base, courseMap, warnings) {
  let timetable = base;
  let timetableIcs = '';
  const seen = new Set();
  const icsLinks = new Set();
  const rememberFeed = (doc) => {
    const link = findTimetableIcsUrl(doc, origin);
    if (link) icsLinks.add(link);
  };
  rememberFeed(document);
  const collectPage = async (path, frameId = '') => {
    const target = studentUrl(path, origin);
    if (!target || seen.has(target.href)) return null;
    seen.add(target.href);
    try {
      const { doc, url } = await fetchStudentPage(target.href, frameId);
      if (!TIMETABLE_ROUTE.test(url.pathname)) return null;
      mergeCourseList(courseMap, parseSidebarClasses(doc, origin, url.href));
      rememberFeed(doc);
      const parsed = parseTimetable(doc, url.href);
      if (parsed.datedEvents.length) {
        const dates = new Set(parsed.coveredDates);
        const keep = timetable.datedEvents.filter((item) => !dates.has(item.date));
        timetable = finalizeTimetable([], [...parsed.datedEvents, ...keep], [...timetable.coveredDates, ...dates]);
      } else if (!timetable.datedEvents.length && parsed.slots.length > timetable.slots.length) {
        timetable = parsed;
      }
      return { doc, url };
    } catch {
      return null;
    }
  };

  // BNDS New UI 的入口是复数 /student/timetables，用户上次选择的视图可能是 3 Days。
  let page = await collectPage(MB_ROUTES.timetable);
  const weekLinks = (p) => Array.from(p?.doc.querySelectorAll('a[href*="timetables/weekly"]') || [])
    .map((el) => studentUrl(el.getAttribute('href'), origin, p.url.href))
    .filter((url) => url?.pathname === MB_ROUTES.weeklyTimetable);
  let links = weekLinks(page);
  if (timetable.coveredDates.length < 5) {
    const week = links.find((url) => !url.searchParams.has('direction'));
    const weeklyPage = await collectPage(week?.href || MB_ROUTES.weeklyTimetable);
    if (weeklyPage) {
      page = weeklyPage;
      links = weekLinks(page);
    }
  }
  if (!hasTimetableData(timetable) && page) {
    for (const frame of page.doc.querySelectorAll('turbo-frame[src]')) {
      const url = studentUrl(frame.getAttribute('src'), origin, page.url.href);
      if (!url || !/^\/student\/timetables?(?:\/|$)/.test(url.pathname)) continue;
      await collectPage(url.href, frame.id);
      if (hasTimetableData(timetable) || seen.size >= 6) break;
    }
  }
  // 只沿页面提供的前后周链接各走一步，不将某一周的课复制到其他日期。
  for (const direction of ['future', 'past']) {
    const adjacent = links.find((url) => url.searchParams.get('direction') === direction);
    if (adjacent) await collectPage(adjacent.href);
  }
  if (!hasTimetableData(timetable)) await collectPage('/student/timetable');
  if (!hasTimetableData(timetable)) {
    for (const path of ['/student/timetables.json', '/student/timetable.json', '/student/calendar.json']) {
      try {
        const resp = await fetch(origin + path, {
          credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(10000),
        });
        if (!resp.ok) continue;
        const raw = await resp.text();
        if (raw.length > 5_000_000) continue;
        const extracted = extractScheduleFromJsonData(JSON.parse(raw));
        timetable = finalizeTimetable(extracted.slots, extracted.datedEvents);
        if (hasTimetableData(timetable)) break;
      } catch { /* 此学校未提供 JSON 课表 */ }
    }
  }
  if (!hasTimetableData(timetable)) {
    try {
      const { doc } = await fetchStudentPage(origin + '/student/calendar');
      rememberFeed(doc);
      timetable = parseTimetable(doc, origin + '/student/calendar');
    } catch { /* 继续查找课表订阅 */ }
    for (const url of icsLinks) {
      try {
        const resp = await fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!resp.ok) continue;
        const text = await resp.text();
        if (text.includes('BEGIN:VEVENT') && text.length < 2_000_000) {
          timetableIcs = text;
          break;
        }
      } catch { /* 继续尝试下一个同源订阅 */ }
    }
  }
  if (!hasTimetableData(timetable) && !timetableIcs) {
    warnings.push('未读到课表，已保留本地记录。请打开 ManageBac → Timetables → Week 再同步。');
  }
  return { timetable, timetableIcs };
}

/** 采集当前页面 */
function collectCurrentPage() {
  const origin = location.origin;
  const schoolName = parseSchoolName(document);
  const courses = parseSidebarClasses(document, origin);
  const currentCid = extractClassId(location.pathname);
  const currentCourse = courses.find((c) => c.id === currentCid);
  // A task detail page can display its own "Overall Grade" and class link.
  const onCoursePage = currentCourse && !extractTaskId(location.pathname);
  let catAvg = onCoursePage ? parseTaskCategoryAverages(document) : { overallLetter: '', overallPercent: null, categories: [] };
  let currentMethod = catAvg.categories.length > 0 || hasOverall(catAvg) ? 'current_page' : 'none';
  if (onCoursePage && catAvg.categories.length === 0) {
    const jsonCat = parseEmbeddedJsonCategories(document);
    if (jsonCat.categories.length > 0 || hasOverall(jsonCat)) {
      catAvg = {
        overallLetter: catAvg.overallLetter || jsonCat.overallLetter,
        overallPercent: catAvg.overallPercent ?? jsonCat.overallPercent,
        categories: jsonCat.categories,
      };
      currentMethod = 'embedded_json';
    }
  }
  const completion = parseCompletionStats(document);
  const semester = parseSemesterLabel(document);

  if (currentCourse) {
    if (catAvg.overallPercent !== null) currentCourse.overallPercent = catAvg.overallPercent;
    if (catAvg.overallLetter) currentCourse.overallLetter = catAvg.overallLetter;
    if (catAvg.categories.length > 0) currentCourse.categories = catAvg.categories;
    if (completion) currentCourse.completionStats = completion;
  }

  const listPage = INBOX_LIST.test(location.pathname) || CLASS_LIST.test(location.pathname);
  const tasks = listPage ? [] : parseCoreTasks(document, origin, currentCid, currentCourse?.name || '', currentCourse?.categories || []);
  const courseMetaMap = new Map();
  if (currentCourse) {
    courseMetaMap.set(currentCourse.id, {
      method: currentMethod,
      note: currentCourse.categories.length > 0
        ? '当前页面实时采集'
        : (hasOverall(currentCourse) ? '仅读取到 Overall，未发现分类行' : '当前页面尚未渲染 Task Category Averages'),
    });
  }
  const timetable = TIMETABLE_ROUTE.test(location.pathname) ? parseTimetable(document) : finalizeTimetable([], []);
  linkTimetableCourses(timetable, courses);
  return {
    schoolName,
    schoolOrigin: origin,
    messages: parseMessageList(document, origin),
    semester,
    courses,
    tasks,
    timetable,
    courseMetaMap,
  };
}

let isSyncing = false;

/** 一键全量抓取全部课程的 /core_tasks（含 turbo-frame / 内嵌 JSON / 后台标签页补全）并推送到本地网页 */
async function syncFullAccount({ silent = false, allowBgSweep = true } = {}) {
  if (isSyncing) return { ok: false, reason: 'already_syncing' };
  isSyncing = true;
  updatePillState(silent ? '自动同步...' : '同步中...');
  try {
    const origin = location.origin;
    const base = collectCurrentPage();
    const courseMap = new Map(base.courses.map((c) => [c.id, c]));
    const taskMap = new Map(base.tasks.map((t) => [t.id, t]));
    const courseMetaMap = new Map(base.courseMetaMap);
    const feeds = new Set(discoverMessageLists(document, origin));
    const warnings = [];
    let semester = base.semester;
    const attendance = null;

    updatePillState('读取课程与课表…');
    const [, { timetable, timetableIcs }] = await Promise.all([
      discoverCourses(courseMap, origin, warnings),
      collectTimetable(origin, base.timetable, courseMap, warnings),
    ]);
    if (!courseMap.size && !hasTimetableData(timetable) && !timetableIcs && !taskMap.size) {
      const hint = '未读到课程，请确认已登录 ManageBac 并刷新工作区';
      updatePillState(hint, true);
      return { ok: false, reason: 'no_data', hint };
    }
    if (!courseMap.size) warnings.push('未找到课程，请展开 Classes 菜单后重新同步');
    const courses = Array.from(courseMap.values());
    const upsertTaskMap = (task) => {
      if (!task?.id) return;
      const prev = taskMap.get(task.id);
      if (!prev || taskRichness(task) >= taskRichness(prev)) {
        taskMap.set(task.id, task);
      }
    };
    linkTimetableCourses(timetable, courses);
    for (let i = 0; i < courses.length; i++) {
      const course = courses[i];
      updatePillState(`同步 ${i + 1}/${courses.length}`);
      let method = 'none';
      let note = '';
      try {
        const url = course.url;
        const resp = await fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (resp.ok) {
          if (resp.url && extractClassId(new URL(resp.url).pathname) !== course.id) throw new Error('课程页面跳转，请检查登录状态');
          const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
          for (const href of discoverMessageLists(doc, origin, course.id)) feeds.add(href);
          let catAvg = parseTaskCategoryAverages(doc);
          let completion = parseCompletionStats(doc);
          let turboTasks = [];
          if (!semester) semester = parseSemesterLabel(doc);

          if (catAvg.categories.length > 0 || hasOverall(catAvg)) {
            method = 'fetch';
          }

          if (catAvg.categories.length === 0) {
            // 1) 尝试同源 <turbo-frame src="...">
            const tfRes = await fetchTurboFrameCategoryAverages(doc, origin, url, course.id, course.name, course.categories || []);
            if (tfRes.catAvg.categories.length > 0 || hasOverall(tfRes.catAvg)) {
              catAvg = {
                overallLetter: catAvg.overallLetter || tfRes.catAvg.overallLetter,
                overallPercent: catAvg.overallPercent ?? tfRes.catAvg.overallPercent,
                categories: tfRes.catAvg.categories.length > 0 ? tfRes.catAvg.categories : catAvg.categories,
              };
              method = tfRes.method !== 'none' ? tfRes.method : 'turbo_frame';
              note = '通过 turbo-frame 补全';
            }
            if (!completion && tfRes.completion) completion = tfRes.completion;
            turboTasks = tfRes.tasks || [];
          }

          if (catAvg.categories.length === 0) {
            // 2) 尝试 [data-react-props] / <script type="application/json">
            const jsonCat = parseEmbeddedJsonCategories(doc);
            if (jsonCat.categories.length > 0 || hasOverall(jsonCat)) {
              catAvg = {
                overallLetter: catAvg.overallLetter || jsonCat.overallLetter,
                overallPercent: catAvg.overallPercent ?? jsonCat.overallPercent,
                categories: jsonCat.categories.length > 0 ? jsonCat.categories : catAvg.categories,
              };
              method = 'embedded_json';
              note = '通过内嵌 JSON 提取';
            }
          }

          if (catAvg.overallPercent !== null) course.overallPercent = catAvg.overallPercent;
          if (catAvg.overallLetter) course.overallLetter = catAvg.overallLetter;
          if (catAvg.categories.length > 0) course.categories = catAvg.categories;
          if (completion) course.completionStats = completion;

          parseCoreTasks(doc, origin, course.id, course.name, course.categories || []).forEach(upsertTaskMap);
          turboTasks.forEach(upsertTaskMap);

          if (!note) {
            note = course.categories.length > 0
              ? '抓取成功'
              : (hasOverall(course) ? '仅读取到 Overall，未发现分类行' : '静态 HTML 未包含 Task Category Averages');
          }
        } else {
          note = `请求返回 HTTP ${resp.status}`;
          warnings.push(`${course.name}: HTTP ${resp.status}`);
        }
      } catch (err) {
        note = `抓取异常: ${clean(err?.message || 'network_error')}`;
        warnings.push(`${course.name}: 抓取失败`);
      }
      courseMetaMap.set(course.id, { method, note });
      await new Promise((r) => setTimeout(r, 140));
    }

    const collected = await collectMessageLists(feeds, origin, silent);
    const messages = [...base.messages, ...collected];
    const buildPayload = (mode) => {
      const allTasks = Array.from(taskMap.values());
      const payload = {
        schoolName: base.schoolName,
        schoolOrigin: origin,
        semester,
        courses,
        tasks: allTasks,
        messages,
        timetable,
        attendance,
        syncReport: buildSyncReport(mode, courses, allTasks, courseMetaMap, warnings),
      };
      if (timetableIcs) payload.timetableIcs = timetableIcs;
      payload.syncReport.inbox = {
        lists: feeds.size,
        fromList: collected.length,
        fromPage: base.messages.length,
      };
      return payload;
    };

    const missingCourses = courses.filter((c) => c.categories.length === 0 && !c.overallLetter);
    let finalMode = 'fetch';
    let finalRes;

    if (allowBgSweep && missingCourses.length > 0) {
      // 先静默推送快抓结果，防止用户提前关闭页面丢失数据
      const fastPayload = buildPayload('fetch');
      await sendBg({ type: 'PUSH_SYNC', payload: fastPayload, silent: true });

      updatePillState(`后台补全 ${missingCourses.length} 科...`);
      const sweepRes = await sendBg({
        type: 'SWEEP_COURSES_IN_BG_TAB',
        courses: missingCourses.map((c) => ({ id: c.id, name: c.name, url: c.url })),
      });

      if (Array.isArray(sweepRes?.warnings)) {
        sweepRes.warnings.forEach((w) => warnings.push(w));
      }

      if (Array.isArray(sweepRes?.results) && sweepRes.results.length) {
        finalMode = 'background_tab';
        for (const item of sweepRes.results) {
          const target = courseMap.get(String(item.id));
          if (!target) continue;
          const gotCat = Array.isArray(item.categories) && item.categories.length > 0;
          const gotOverall = hasOverall(item);
          if (item.overallPercent != null) target.overallPercent = item.overallPercent;
          if (item.overallLetter) target.overallLetter = item.overallLetter;
          if (gotCat) target.categories = item.categories;
          if (item.completionStats && !target.completionStats) target.completionStats = item.completionStats;
          if (!semester && item.semester) semester = item.semester;
          if (Array.isArray(item.tasks)) {
            item.tasks.forEach(upsertTaskMap);
          }
          courseMetaMap.set(target.id, {
            method: (gotCat || gotOverall) ? (item.method || 'background_tab') : 'none',
            note: item.note || ((gotCat || gotOverall) ? '后台标签页补全成功' : '后台标签页未提取到分类均分'),
          });
        }
      } else if (sweepRes && !sweepRes.ok) {
        warnings.push(`后台标签页补全未完成: ${sweepRes.reason || 'unknown'}`);
      }
    }

    const finalPayload = buildPayload(finalMode);
    finalRes = await sendBg({ type: 'PUSH_SYNC', payload: finalPayload, silent: Boolean(silent) });
    const { coursesWithCategories, coursesWithOverall } = finalPayload.syncReport;
    updatePillState(finalRes.ok ? `已同步 ${courses.length} 科 · ${coursesWithOverall} 科有总评` : '同步失败，请刷新页面重试', true);
    return {
      ...finalRes,
      courseCount: courses.length,
      coursesWithCategories,
      coursesWithOverall,
      taskCount: finalPayload.tasks.length,
      syncReport: finalPayload.syncReport,
    };
  } catch (err) {
    updatePillState('同步失败，请刷新后重试', true);
    return { ok: false, reason: 'sync_failed', hint: clean(err?.message || '同步失败') };
  } finally {
    isSyncing = false;
  }
}

/* ==================== SPA / Turbo 实时导航自动增量同步 ==================== */
let lastObservedHref = location.href;
let lastLivePushSig = '';
let navObserver = null;
let navDebounceTimer = null;
let navStopTimer = null;

function stopNavObserver() {
  if (navObserver) {
    navObserver.disconnect();
    navObserver = null;
  }
  if (navDebounceTimer) {
    clearTimeout(navDebounceTimer);
    navDebounceTimer = null;
  }
  if (navStopTimer) {
    clearTimeout(navStopTimer);
    navStopTimer = null;
  }
}

async function pushCurrentPageLive(force = false) {
  if (isBgSweepTab() || isSyncing) return;
  const partial = collectCurrentPage();
  if (!partial.courses.length && !partial.tasks.length && !partial.messages.length && !hasTimetableData(partial.timetable)) return;

  const currentCid = extractClassId(location.pathname);
  const currentCourse = partial.courses.find((c) => c.id === currentCid);
  const sig = JSON.stringify([
    location.href,
    partial.courses.map((c) => c.id),
    partial.tasks.map((t) => [t.id, t.typeTag, t.status, t.score, t.gradeLabel, t.dueDate]),
    partial.timetable.datedEvents, partial.timetable.slots,
    partial.messages,
    currentCourse?.overallPercent ?? null,
    currentCourse?.overallLetter || '',
    currentCourse?.categories,
    currentCourse?.completionStats?.total ?? null,
  ]);
  if (!force && sig === lastLivePushSig) return;
  lastLivePushSig = sig;

  const payload = {
    schoolName: partial.schoolName,
    schoolOrigin: partial.schoolOrigin,
    semester: partial.semester,
    courses: partial.courses,
    tasks: partial.tasks,
    messages: partial.messages,
    timetable: partial.timetable,
    syncReport: buildSyncReport('current_page', partial.courses, partial.tasks, partial.courseMetaMap, []),
  };
  await sendBg({ type: 'PUSH_SYNC', payload, silent: true });
}

function scheduleDebouncedLivePush() {
  if (isBgSweepTab() || isSyncing) return;
  if (navDebounceTimer) clearTimeout(navDebounceTimer);
  navDebounceTimer = setTimeout(async () => {
    const catCheck = parseTaskCategoryAverages(document);
    await pushCurrentPageLive(false);
    if (catCheck.categories.length > 0) {
      stopNavObserver();
    }
  }, 420);
}

function startNavWatchWindow() {
  if (isBgSweepTab()) return;
  stopNavObserver();

  // 立即排一次短延迟采集
  scheduleDebouncedLivePush();

  const root = document.body || document.documentElement;
  if (!root || typeof MutationObserver === 'undefined') return;

  navObserver = new MutationObserver(() => {
    if (isBgSweepTab() || isSyncing) {
      stopNavObserver();
      return;
    }
    scheduleDebouncedLivePush();
  });
  navObserver.observe(root, { childList: true, subtree: true });

  // 最长观察 5 秒，避免长期占用内存与 CPU
  navStopTimer = setTimeout(() => {
    pushCurrentPageLive(false);
    stopNavObserver();
  }, 5000);
}

/* ==================== 极简克制的页内胶囊按钮 ==================== */
const PILL_ID = 'mbp2-pill';
const MENU_ID = 'mbp2-menu';
let currentPalette = 'bnds';

function normalizeUiPalette(val) {
  return String(val ?? '').trim().toLowerCase() === 'prism' ? 'prism' : 'bnds';
}

function applyPaletteToElements(palette) {
  currentPalette = normalizeUiPalette(palette);
  const isPrism = currentPalette === 'prism';
  document.getElementById(PILL_ID)?.classList.toggle('mbp2-prism', isPrism);
  document.getElementById(MENU_ID)?.classList.toggle('mbp2-prism', isPrism);
}

function loadSavedPalette() {
  try {
    chrome?.storage?.local?.get?.(['mbp_db_v1'], (res) => {
      void chrome?.runtime?.lastError;
      applyPaletteToElements(res?.mbp_db_v1?.settings?.palette);
    });
  } catch { /* ignore when storage is unavailable or mocked */ }
}

try {
  chrome?.storage?.onChanged?.addListener?.((changes, area) => {
    if (area === 'local' && changes?.mbp_db_v1) {
      applyPaletteToElements(changes.mbp_db_v1.newValue?.settings?.palette);
    }
  });
} catch { /* ignore when storage events are unavailable */ }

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
  if (currentPalette === 'prism') menu.classList.add('mbp2-prism');
  menu.innerHTML = `
    <div class="mbp2-head">ManageBac+ Collector v0.6.2</div>
    <button type="button" data-act="sync">同步全部课程到网页</button>
    <button type="button" data-act="open">打开工作台</button>
    <button type="button" data-act="inbox">打开消息中心</button>
    <button type="button" data-act="gpa">配置 GPA 规则</button>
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
      const result = await sendBg({ type: 'TRIGGER_SYNC' });
      if (!result.ok) updatePillState(result.hint || '同步失败，请刷新页面后重试', true);
    } else if (act === 'open') {
      menu.remove();
      await sendBg({ type: 'OPEN_WORKBENCH', hash: '' });
    } else if (act === 'inbox') {
      menu.remove();
      await sendBg({ type: 'OPEN_WORKBENCH', hash: '#messages' });
    } else if (act === 'gpa') {
      menu.remove();
      await sendBg({ type: 'OPEN_WORKBENCH', hash: '#gpa-rules' });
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
  if (currentPalette === 'prism') pill.classList.add('mbp2-prism');
  pill.addEventListener('click', toggleMenu);
  document.body.appendChild(pill);
  loadSavedPalette();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'RUN_FULL_SYNC') {
    syncFullAccount({ silent: Boolean(msg.silent), allowBgSweep: msg.allowBgSweep !== false }).then(sendResponse);
    return true;
  }
  if (msg?.type === 'AUTO_SYNC_CONFIG_UPDATED') {
    scheduleLiveAutoSync(Boolean(msg.enabled), Number(msg.intervalSeconds) || 60);
    sendResponse({ ok: true });
    return false;
  }
  if (msg?.type === 'RUN_DIAGNOSTIC') {
    sendResponse({ ok: true, report: buildDiagnostic(document, location.href) });
    return false;
  }
  if (msg?.type === 'EXTRACT_CURRENT_RENDERED_PAGE') {
    const origin = location.origin;
    const currentCid = extractClassId(location.pathname);
    const courses = parseSidebarClasses(document, origin);
    const currentCourse = courses.find((c) => c.id === currentCid);
    let catAvg = parseTaskCategoryAverages(document);
    let method = 'background_tab';
    if (catAvg.categories.length === 0) {
      const jsonCat = parseEmbeddedJsonCategories(document);
      if (jsonCat.categories.length > 0 || hasOverall(jsonCat)) {
        catAvg = {
          overallLetter: catAvg.overallLetter || jsonCat.overallLetter,
          overallPercent: catAvg.overallPercent ?? jsonCat.overallPercent,
          categories: jsonCat.categories,
        };
        method = 'embedded_json';
      }
    }
    const completionStats = parseCompletionStats(document);
    const semester = parseSemesterLabel(document);
    const effectiveCats = catAvg.categories.length > 0 ? catAvg.categories : (currentCourse?.categories || []);
    const tasks = parseCoreTasks(document, origin, currentCid, currentCourse?.name || '', effectiveCats);
    sendResponse({
      ok: true,
      classId: currentCid,
      readyState: document.readyState,
      hasCategoryHeading: Boolean(findCategoryHeading(document)),
      overallPercent: catAvg.overallPercent,
      overallLetter: catAvg.overallLetter,
      categories: catAvg.categories,
      completionStats,
      tasks,
      semester,
      method,
    });
    return false;
  }
  return false;
});

let autoSyncTimer = null;

function scheduleLiveAutoSync(enabled, intervalSeconds) {
  if (autoSyncTimer) {
    clearInterval(autoSyncTimer);
    autoSyncTimer = null;
  }
  if (!enabled || isBgSweepTab()) return;
  const ms = Math.max(30, Number(intervalSeconds) || 60) * 1000;
  autoSyncTimer = setInterval(() => {
    if (isBgSweepTab() || isSyncing) return;
    sendBg({ type: 'TRIGGER_SYNC', silent: true });
  }, ms);
}

// 非后台补全标签页时：挂载极简胶囊、启动 30s/60s 自动全量同步、监听 SPA/Turbo 导航
if (!isBgSweepTab()) {
  mountPill();
  // The bell loads a notification drawer without a URL change. Observe this short load too.
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('a[href$="/student/notifications"], #mnn-sidebar-content, #js-messages-and-notifications-list-container')) {
      startNavWatchWindow();
    }
  }, true);
  setTimeout(async () => {
    try {
      const check = await sendBg({ type: 'GET_AUTO_SYNC_CONFIG' });
      const enabled = check?.enabled !== false;
      const intervalSec = Number(check?.intervalSeconds) || 60;
      scheduleLiveAutoSync(enabled, intervalSec);
      if (enabled) {
        const result = await sendBg({ type: 'TRIGGER_SYNC', silent: true });
        // 全量同步可能由另一个标签页处理，当前打开的指定周仍要单独采集。
        if (result.ok && !result.skipped && !TIMETABLE_ROUTE.test(location.pathname)
          && !INBOX_LIST.test(location.pathname) && !CLASS_LIST.test(location.pathname)) return;
      }
    } catch { /* fallback to lightweight incremental sync */ }
    startNavWatchWindow();
  }, 1500);

  setInterval(() => {
    if (isBgSweepTab()) return;
    if (location.href !== lastObservedHref) {
      lastObservedHref = location.href;
      lastLivePushSig = '';
      startNavWatchWindow();
    }
  }, 1000);

  document.addEventListener('turbo:load', () => {
    if (isBgSweepTab()) return;
    if (location.href !== lastObservedHref) {
      lastObservedHref = location.href;
      lastLivePushSig = '';
      startNavWatchWindow();
    } else {
      scheduleDebouncedLivePush();
    }
  });
  document.addEventListener('turbo:frame-load', () => {
    if (isBgSweepTab()) return;
    scheduleDebouncedLivePush();
  });
}
