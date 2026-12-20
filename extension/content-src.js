/**
 * ManageBac+ v0.3.0 New UI 精准采集脚本（由 scripts/build.mjs 打包为 extension/content.js）
 * 专门针对 bnds.managebac.cn My Workspace 新版布局与右侧 Task Category Averages 面板。
 * 支持：table + 非 table flex/grid 行解析、turbo-frame / 内嵌 JSON 发现、
 * SPA/Turbo 实时导航自动增量同步、后台标签页补全响应、教师评语采集与脱敏 DOM 诊断。
 */

const WEB_APP_URL = 'http://127.0.0.1:4321';
const MAX_TURBO_FRAMES_PER_COURSE = 5;
const MAX_BG_SWEEP_COURSES = 12;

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
  const s = clean(raw);
  if (!s || s === '-' || s === '–' || s === '—' || /^n\/a$/i.test(s) || /^no\s+(?:mark|grade|score)/i.test(s)) {
    return { letter: '', percent: null };
  }
  const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(s);
  const letterMatch = /(?:^|[\s(])([A-F][+-]?|A\*|U)(?=$|[\s),:])/.exec(s);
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
  let m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})\b/i.exec(s);
  if (m) {
    const mon = months[m[1].slice(0, 3).toLowerCase()];
    const day = Number(m[2]);
    if (day >= 1 && day <= 31) {
      const now = new Date();
      const curMon = now.getMonth();
      let yr = fallbackYear;
      if (curMon >= 7 && mon <= 5) yr += 1;
      else if (curMon <= 5 && mon >= 7) yr -= 1;
      return new Date(yr, mon, day, 23, 59, 0).toISOString();
    }
  }
  m = /\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 0).toISOString();
  return null;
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

/** 精准读取左侧栏 Classes 中的全部课程 */
function parseSidebarClasses(doc, origin) {
  const map = new Map();
  const anchors = doc.querySelectorAll('a[href*="/student/classes/"]');
  anchors.forEach((a) => {
    const href = a.getAttribute('href') || '';
    const id = extractClassId(href);
    if (!id) return;
    const stripped = href.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (/\/student\/classes\/\d+\/(?:core_tasks\/\d+|units|calendar|stream|members|files|discussions)/i.test(stripped)) return;

    const rawName = getFullLabel(a);
    if (!rawName || rawName.length < 3 || rawName.length > 140) return;
    if (/^(classes|overview|tasks|units|calendar|more|view all|class stream)$/i.test(rawName)) return;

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
  if (/^(?:[A-F][+-]?|A\*|U)$/i.test(text)) return true;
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

  if (/^overall\b/i.test(leftText)) {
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
  if (!isTableRow && weight === null && /^(submitted|pending|late|missing|unsubmitted|completed|not assessed|[A-F][+-]?|A\*|U)$/i.test(name)) {
    return null;
  }
  // 非 table 行若左列无权重且右列既无百分比也非字母等级（仅 "-"），仍允许作为无权重分类（若名字像正常分类词）
  if (!isTableRow && weight === null && mark.percent === null && !mark.letter && !isStandaloneDash(rightText)) {
    return null;
  }

  return {
    kind: 'category',
    category: {
      id: hashId('cat', name),
      name,
      weight,
      average: mark.percent,
      letter: mark.letter,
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
      const score = parsed.categories.length * 10 + (parsed.overallPercent !== null ? 5 : 0);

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
    if (parsed.categories.length > 0 || parsed.overallPercent !== null) {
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

  const scan = (node, parentObj, depth) => {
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
            extracted.push({
              kind: 'category',
              category: {
                id: hashId('cat', name),
                name,
                weight,
                average: parsedScore.percent !== null && parsedScore.percent <= 150 ? parsedScore.percent : null,
                letter: /^(?:[A-F][+-]?|A\*|U)$/.test(letter) ? letter : '',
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
              const lRaw = clean(parentObj.overall_letter ?? parentObj.overallLetter ?? parentObj.overall_grade ?? '');
              if (/^(?:[A-F][+-]?|A\*|U)$/i.test(lRaw)) overallLetter = lRaw.toUpperCase();
            }
          }
          const categories = Array.from(catMap.values());
          const score = categories.length * 10 + (overallPercent !== null ? 5 : 0);
          const bestScore = best.categories.length * 10 + (best.overallPercent !== null ? 5 : 0);
          if (score > bestScore) {
            best = { overallLetter, overallPercent, categories };
          }
        }
      }
      for (const item of node) scan(item, null, depth + 1);
      return;
    }

    for (const key of Object.keys(node)) {
      const val = node[key];
      if (val && typeof val === 'object') scan(val, node, depth + 1);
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
    const score = found.categories.length * 10 + (found.overallPercent !== null ? 5 : 0);
    const bestScore = best.categories.length * 10 + (best.overallPercent !== null ? 5 : 0);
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
async function fetchTurboFrameCategoryAverages(doc, origin, baseUrl, courseId, courseName) {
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
      const resp = await fetch(fullUrl, { credentials: 'include', cache: 'no-store', headers });
      if (!resp.ok) continue;
      const frameDoc = new DOMParser().parseFromString(await resp.text(), 'text/html');
      let parsed = parseTaskCategoryAverages(frameDoc);
      let sourceMethod = 'turbo_frame';
      if (parsed.categories.length === 0) {
        const jsonParsed = parseEmbeddedJsonCategories(frameDoc);
        if (jsonParsed.categories.length > 0 || jsonParsed.overallPercent !== null) {
          parsed = {
            overallLetter: parsed.overallLetter || jsonParsed.overallLetter,
            overallPercent: parsed.overallPercent ?? jsonParsed.overallPercent,
            categories: jsonParsed.categories,
          };
          sourceMethod = 'embedded_json';
        }
      }
      const score = parsed.categories.length * 10 + (parsed.overallPercent !== null ? 5 : 0);
      const bestScore = bestCat.categories.length * 10 + (bestCat.overallPercent !== null ? 5 : 0);
      if (score > bestScore) {
        bestCat = parsed;
        method = sourceMethod;
      }
      if (!completion) completion = parseCompletionStats(frameDoc);
      const frameTasks = parseCoreTasks(frameDoc, origin, courseId, courseName);
      if (frameTasks.length > 0) tasks = tasks.concat(frameTasks);
      if (bestCat.categories.length > 0 && bestCat.overallPercent !== null) break;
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

/** 精准解析课程 Tasks 卡片与全校任务页（含可选教师评语 teacherComment） */
const NON_TASK_LINK_RE = /^(tasks|all tasks|view all|new task|export|submit coursework|submit|view task|view submission|dropbox|edit|download|more)$/i;
const DATE_BADGE_RE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*\d{1,2}$/i;

function taskRichness(t) {
  return (
    (t.score !== null && t.score !== undefined ? 8 : 0)
    + (t.dueDate ? 4 : 0)
    + (t.teacherComment ? 2 : 0)
    + (t.categoryName ? 1 : 0)
    + (t.status === 'missing' ? 1 : 0)
  );
}

function parseCoreTasks(doc, origin, courseId = '', courseName = '') {
  const byTid = new Map();
  const byContent = new Map();
  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const todayStartMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const taskLinks = Array.from(doc.querySelectorAll('a[href*="/core_tasks/"], a[href*="/tasks/"]'));
  for (const link of taskLinks) {
    const href = link.getAttribute('href') || '';
    const title = getFullLabel(link);
    const linkText = clean(link.textContent);
    if (!title || title.length < 2 || NON_TASK_LINK_RE.test(title) || (linkText && NON_TASK_LINK_RE.test(linkText))) continue;

    let card = link.parentElement;
    for (let i = 0; i < 4 && card; i++) {
      const siblingTaskLinks = Array.from(card.querySelectorAll('a[href*="/core_tasks/"], a[href*="/tasks/"]'))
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
    const inferredCid = extractClassId(href) || courseId;
    const tid = extractTaskId(href) || hashId('task', `${inferredCid}|${title}`);

    const rawTags = Array.from(container?.querySelectorAll('.badge, .label, .tag, [class*="badge"], [class*="pill"], [class*="chip"]') || [])
      .map((el) => getFullLabel(el))
      .filter((t) => t && t.length <= 60);

    const dateBadgeTexts = rawTags.filter((t) => DATE_BADGE_RE.test(clean(t)));
    const tags = rawTags.filter((t) => !DATE_BADGE_RE.test(clean(t)));

    const typeTag = tags.find((t) => /^(summative|formative|homework|classwork|exam|quiz|lab)$/i.test(t))
      || (/\bsummative\b/i.test(cardText) ? 'Summative' : (/\bformative\b/i.test(cardText) ? 'Formative' : 'Task'));
    const categoryName = tags.find((t) => t !== typeTag && !DATE_BADGE_RE.test(clean(t)) && !/not assessed|submitted|missing|late|due/i.test(t)) || '';

    let dueDate = parseMonthDayBadge(
      container?.querySelector('time, .date, .date-badge, [class*="date"]')?.textContent || '',
    );
    if (!dueDate) {
      for (const badge of dateBadgeTexts) {
        dueDate = parseMonthDayBadge(badge);
        if (dueDate) break;
      }
    }
    if (!dueDate) {
      dueDate = parseMonthDayBadge(cardText);
    }

    const scoreInfo = parseFractionScore(
      container?.querySelector('.score, .grade, [class*="score"], [class*="grade"]')?.textContent || '',
    );

    const commentEl = container?.querySelector('.comment, .teacher-comment, .feedback, [class*="comment"]');
    const rawComment = clean(commentEl?.textContent || '');
    const teacherComment = (
      rawComment
      && !/^(?:add|leave|no|view)\s+comments?$/i.test(rawComment)
      && !/^comments?\s*(?:\(\s*0\s*\))?$/i.test(rawComment)
      && !/^\d+$/.test(rawComment)
    ) ? rawComment.slice(0, 500) : '';

    const dueMs = dueDate ? new Date(dueDate).getTime() : NaN;
    const isFutureDue = Number.isFinite(dueMs) && (dueMs > nowMs || dueMs >= todayStartMs);
    const statusEls = Array.from(container?.querySelectorAll('.status, [class*="status"], .submission-status, [class*="submission"]') || []);
    const statusElText = statusEls.map((el) => clean(el.textContent || '')).join(' ');
    const cardTextWithoutTitle = clean(cardText.replace(title, ' '));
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
    } else if (hasExplicitMissing) {
      status = 'missing';
      statusText = /\b(missing|not\s+submitted)\b/i.test(`${tags.join(' ')} ${statusElText} ${cardTextWithoutTitle}`) ? 'Missing' : 'Overdue';
    } else if (hasExplicitSubmitted) {
      status = 'submitted';
      statusText = 'Submitted';
    } else if (hasNotAssessedYet) {
      status = isFutureDue ? 'upcoming' : 'submitted';
      statusText = 'Not Assessed Yet';
    } else {
      status = isFutureDue ? 'upcoming' : 'submitted';
      statusText = '';
    }

    const taskObj = {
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
      if (!txt || /^[-–—]$|free|lunch/i.test(txt)) continue;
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
      overallFound: catTable.overallPercent !== null,
      overallLetterFound: Boolean(catTable.overallLetter),
      categoryCount: catTable.categories.length,
      categoryNames: catTable.categories.map((c) => `${sanitizeDiagText(c.name)} (${c.weight ?? '?'}%)`),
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
    coursesWithOverall: courses.filter((c) => c.overallPercent !== null && c.overallPercent !== undefined).length,
    totalTasks: tasks.length,
    perCourse,
    warnings,
  };
}

function isBgSweepTab() {
  return String(location.hash || '').includes('mbp_bg_sweep=1');
}

/** 采集当前页面 */
function collectCurrentPage() {
  const origin = location.origin;
  const schoolName = parseSchoolName(document);
  const courses = parseSidebarClasses(document, origin);
  const currentCid = extractClassId(location.pathname);
  const currentCourse = courses.find((c) => c.id === currentCid);
  let catAvg = parseTaskCategoryAverages(document);
  let currentMethod = catAvg.categories.length > 0 || catAvg.overallPercent !== null ? 'current_page' : 'none';
  if (catAvg.categories.length === 0) {
    const jsonCat = parseEmbeddedJsonCategories(document);
    if (jsonCat.categories.length > 0 || jsonCat.overallPercent !== null) {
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

  const tasks = parseCoreTasks(document, origin, currentCid, currentCourse?.name || '');
  const courseMetaMap = new Map();
  if (currentCourse) {
    courseMetaMap.set(currentCourse.id, {
      method: currentMethod,
      note: currentCourse.categories.length > 0
        ? '当前页面实时采集'
        : (currentCourse.overallPercent !== null ? '仅读取到 Overall，未发现分类行' : '当前页面尚未渲染 Task Category Averages'),
    });
  }
  return {
    schoolName,
    schoolOrigin: origin,
    semester,
    courses,
    tasks,
    timetable: parseTimetable(document),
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
    const warnings = [];
    let timetable = base.timetable;
    let semester = base.semester;
    const attendance = null;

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
    const currentCid = extractClassId(location.pathname);

    for (let i = 0; i < courses.length; i++) {
      const course = courses[i];
      if (course.id === currentCid && course.categories.length > 0) {
        if (!courseMetaMap.has(course.id)) {
          courseMetaMap.set(course.id, { method: 'current_page', note: '当前页面已渲染分类均分' });
        }
        continue;
      }
      updatePillState(`同步 ${i + 1}/${courses.length}`);
      let method = 'none';
      let note = '';
      try {
        const url = `${origin}/student/classes/${course.id}/core_tasks`;
        const resp = await fetch(url, { credentials: 'include', cache: 'no-store' });
        if (resp.ok) {
          const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
          let catAvg = parseTaskCategoryAverages(doc);
          let completion = parseCompletionStats(doc);
          parseCoreTasks(doc, origin, course.id, course.name).forEach((t) => taskMap.set(t.id, t));
          if (!semester) semester = parseSemesterLabel(doc);

          if (catAvg.categories.length > 0 || catAvg.overallPercent !== null) {
            method = 'fetch';
          }

          if (catAvg.categories.length === 0) {
            // 1) 尝试同源 <turbo-frame src="...">
            const tfRes = await fetchTurboFrameCategoryAverages(doc, origin, url, course.id, course.name);
            if (tfRes.catAvg.categories.length > 0 || tfRes.catAvg.overallPercent !== null) {
              catAvg = {
                overallLetter: catAvg.overallLetter || tfRes.catAvg.overallLetter,
                overallPercent: catAvg.overallPercent ?? tfRes.catAvg.overallPercent,
                categories: tfRes.catAvg.categories.length > 0 ? tfRes.catAvg.categories : catAvg.categories,
              };
              method = tfRes.method !== 'none' ? tfRes.method : 'turbo_frame';
              note = '通过 turbo-frame 补全';
            }
            if (!completion && tfRes.completion) completion = tfRes.completion;
            tfRes.tasks.forEach((t) => taskMap.set(t.id, t));
          }

          if (catAvg.categories.length === 0) {
            // 2) 尝试 [data-react-props] / <script type="application/json">
            const jsonCat = parseEmbeddedJsonCategories(doc);
            if (jsonCat.categories.length > 0 || jsonCat.overallPercent !== null) {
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

          if (!note) {
            note = course.categories.length > 0
              ? '抓取成功'
              : (course.overallPercent !== null ? '仅读取到 Overall，未发现分类行' : '静态 HTML 未包含 Task Category Averages');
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

    const buildPayload = (mode) => {
      const allTasks = Array.from(taskMap.values());
      return {
        schoolName: base.schoolName,
        schoolOrigin: origin,
        semester,
        courses,
        tasks: allTasks,
        timetable,
        attendance,
        syncReport: buildSyncReport(mode, courses, allTasks, courseMetaMap, warnings),
      };
    };

    const missingCourses = courses.filter((c) => c.categories.length === 0 && c.overallPercent === null);
    let finalMode = 'fetch';
    let finalRes;

    if (allowBgSweep && missingCourses.length > 0) {
      // 先静默推送快抓结果，防止用户提前关闭页面丢失数据
      const fastPayload = buildPayload('fetch');
      await sendBg({ type: 'PUSH_SYNC', payload: fastPayload, silent: true });

      const sweepTargets = missingCourses.slice(0, MAX_BG_SWEEP_COURSES);
      if (missingCourses.length > MAX_BG_SWEEP_COURSES) {
        warnings.push(`缺失分类均分的课程超过 ${MAX_BG_SWEEP_COURSES} 门，本次后台标签页仅补全前 ${MAX_BG_SWEEP_COURSES} 门`);
      }
      updatePillState(`后台补全 ${sweepTargets.length} 科...`);
      const sweepRes = await sendBg({
        type: 'SWEEP_COURSES_IN_BG_TAB',
        courses: sweepTargets.map((c) => ({ id: c.id, name: c.name, url: c.url })),
      });

      if (Array.isArray(sweepRes?.warnings)) {
        sweepRes.warnings.forEach((w) => warnings.push(w));
      }

      if (sweepRes?.ok && Array.isArray(sweepRes.results)) {
        finalMode = 'background_tab';
        for (const item of sweepRes.results) {
          const target = courseMap.get(String(item.id));
          if (!target) continue;
          const gotCat = Array.isArray(item.categories) && item.categories.length > 0;
          const gotOverall = item.overallPercent !== null && item.overallPercent !== undefined;
          if (gotOverall) target.overallPercent = item.overallPercent;
          if (item.overallLetter) target.overallLetter = item.overallLetter;
          if (gotCat) target.categories = item.categories;
          if (item.completionStats && !target.completionStats) target.completionStats = item.completionStats;
          if (!semester && item.semester) semester = item.semester;
          if (Array.isArray(item.tasks)) {
            item.tasks.forEach((t) => taskMap.set(t.id, t));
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
    const withCat = finalPayload.syncReport.coursesWithCategories;
    updatePillState(finalRes.ok ? `已同步 ${courses.length} 科 (${withCat} 含分类)` : '已暂存本地', true);
    return {
      ...finalRes,
      courseCount: courses.length,
      coursesWithCategories: withCat,
      taskCount: finalPayload.tasks.length,
      syncReport: finalPayload.syncReport,
    };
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
  if (partial.courses.length === 0 && partial.tasks.length === 0) return;

  const currentCid = extractClassId(location.pathname);
  const currentCourse = partial.courses.find((c) => c.id === currentCid);
  const sig = JSON.stringify([
    location.pathname,
    partial.courses.length,
    partial.tasks.length,
    currentCourse?.overallPercent ?? null,
    currentCourse?.categories?.length ?? 0,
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
    <div class="mbp2-head">ManageBac+ Collector v0.3</div>
    <button type="button" data-act="sync">同步全部课程到网页</button>
    <button type="button" data-act="open">打开 Web 工作台</button>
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
      await syncFullAccount();
    } else if (act === 'open') {
      window.open(WEB_APP_URL, '_blank', 'noopener');
      menu.remove();
    } else if (act === 'gpa') {
      window.open(`${WEB_APP_URL}/#gpa-rules`, '_blank', 'noopener');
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
      if (jsonCat.categories.length > 0 || jsonCat.overallPercent !== null) {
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
    const tasks = parseCoreTasks(document, origin, currentCid, currentCourse?.name || '');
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
    syncFullAccount({ silent: true, allowBgSweep: false }).catch(() => {});
  }, ms);
}

// 非后台补全标签页时：挂载极简胶囊、启动 30s/60s 自动全量同步、监听 SPA/Turbo 导航
if (!isBgSweepTab()) {
  mountPill();
  setTimeout(async () => {
    try {
      const check = await sendBg({ type: 'SHOULD_AUTO_SYNC' });
      const enabled = check?.enabled !== false;
      const intervalSec = Number(check?.intervalSeconds) || 60;
      scheduleLiveAutoSync(enabled, intervalSec);
      if (check?.shouldSync) {
        await syncFullAccount({ silent: true, allowBgSweep: true });
        return;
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
