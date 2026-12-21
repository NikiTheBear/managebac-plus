/**
 * 本地持久化存储与历史快照引擎（data/db.json — 严格被 .gitignore 忽略）
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PROFILE_ID, GPA_RULE_TEMPLATES, getProfileById } from '../profiles/index.js';
import { diffSnapshots } from '../shared/diff.js';
import { buildInbox, mergeMessages } from '../shared/inbox.js';
import { evaluatePortfolio, isRulesConfigured, toNum } from '../shared/grading.js';
import { parseIcsToTimetable } from '../shared/ical.js';
import { createSamplePreviewDataset } from '../shared/sample-data.js';
import { parseRichTimetableSlot, slotsForWeek, timetableItemKey } from '../shared/timetable.js';

const TRACK_KEYS = ['ap', 'preap', 'dd', 'cncc'];

const JUNK_TASK_TITLE_RE = /^(tasks|all tasks|view all|new task|export|submit coursework|submit|view task|view submission|dropbox|edit|download|more)$/i;
const MONTH_DAY_BADGE_RE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})$/i;
const NOT_ASSESSED_RE = /not\s+assessed(\s+yet)?/i;
const MISSING_STATUS_RE = /missing|overdue|not\s+submitted/i;
const STALE_PAST_MS = 7 * 86400000;
const NON_ACADEMIC_COURSE_RE = /\b(self\s*study|grade\s*\d+\s*ss|study\s*hall|advisory|homeroom)\b/i;
const DEFAULT_NON_ACADEMIC_EXCLUDES = ['Self\\s*Study', 'Grade\\s*\\d+\\s*SS'];
const MONTH_MAP = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};
const TASK_STATUS_RANK = {
  graded: 4,
  missing: 3,
  upcoming: 2,
  submitted: 1,
};
const BULK_NOISE_EVENT_TYPES = new Set(['new_task', 'task_status_changed', 'due_changed']);
const GRADE_EVENT_TYPES = new Set([
  'course_overall_changed',
  'category_graded',
  'new_grade',
  'grade_changed',
  'new_comment',
]);

/**
 * 将 Date / ISO 字符串 / YYYY-MM-DD 转为本地日历键 YYYY-MM-DD（避免 +08:00 等时区的 UTC 偏移）
 */
export function toLocalDayKey(isoOrDate) {
  if (isoOrDate === null || isoOrDate === undefined || isoOrDate === '') return '';
  if (typeof isoOrDate === 'string') {
    const trimmed = isoOrDate.trim();
    if (!trimmed) return '';
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (dateOnly) {
      const y = Number(dateOnly[1]);
      const m = Number(dateOnly[2]);
      const d = Number(dateOnly[3]);
      const check = new Date(y, m - 1, d);
      if (check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d) {
        return trimmed;
      }
      return '';
    }
    const dt = new Date(trimmed);
    if (Number.isNaN(dt.getTime())) return '';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }
  const dt = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return '';
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function inferMonthDayDueDate(badgeText, now = new Date()) {
  const m = MONTH_DAY_BADGE_RE.exec(String(badgeText || '').trim());
  if (!m) return null;
  const monKey = m[1].slice(0, 3).toLowerCase();
  const monthIdx = MONTH_MAP[monKey];
  const day = Number(m[2]);
  if (monthIdx === undefined || !Number.isInteger(day) || day < 1 || day > 31) return null;

  const curYear = now.getFullYear();
  const curMonth = now.getMonth();
  let year = curYear;
  if (curMonth >= 7 && monthIdx <= 5) {
    year = curYear + 1;
  } else if (curMonth <= 5 && monthIdx >= 7) {
    year = curYear - 1;
  }

  const d = new Date(year, monthIdx, day, 23, 59, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== monthIdx || d.getDate() !== day) {
    return null;
  }
  return d.toISOString();
}

function taskRichness(t) {
  let score = (TASK_STATUS_RANK[t?.status] || 0) * 100;
  if (t?.dueDate) score += 20;
  if (t?.score !== null && t?.score !== undefined && t?.score !== '') score += 15;
  if (t?.scoreText) score += 10;
  if (t?.categoryName) score += 8;
  if (t?.teacherComment) score += 6;
  if (t?.url) score += 4;
  if (t?.categoryWeight !== null && t?.categoryWeight !== undefined && t?.categoryWeight !== '') score += 3;
  if (t?.submissionType) score += 2;
  if (t?.description) score += 2;
  if (t?.dueTimeExplicit) score += 2;
  if (t?.typeTag && t.typeTag !== 'Task') score += 2;
  if (t?.sectionHint) score += 1;
  if (t?.source === 'manual') score += 200;
  return score;
}

function mergeDuplicateTask(existing, incoming, localDone = null) {
  const incomingWins = taskRichness(incoming) > taskRichness(existing);
  const winner = incomingWins ? { ...incoming } : { ...existing };
  const loser = incomingWins ? existing : incoming;
  let updated = incomingWins;

  const prevWinnerDueDate = winner.dueDate;
  const fillFields = ['dueDate', 'scoreText', 'categoryName', 'teacherComment', 'url', 'statusText', 'submissionType', 'description', 'sectionHint'];
  for (const field of fillFields) {
    if (!winner[field] && loser[field]) {
      winner[field] = loser[field];
      updated = true;
    }
  }
  if ((winner.categoryWeight === null || winner.categoryWeight === undefined || winner.categoryWeight === '')
    && loser.categoryWeight !== null && loser.categoryWeight !== undefined && loser.categoryWeight !== '') {
    winner.categoryWeight = loser.categoryWeight;
    updated = true;
  }
  if (!prevWinnerDueDate && loser.dueDate && loser.dueTimeExplicit !== undefined) {
    winner.dueTimeExplicit = loser.dueTimeExplicit;
    updated = true;
  } else if (winner.dueTimeExplicit === undefined && loser.dueTimeExplicit !== undefined) {
    winner.dueTimeExplicit = loser.dueTimeExplicit;
    updated = true;
  } else if (!winner.dueTimeExplicit && loser.dueTimeExplicit === true && (!winner.dueDate || winner.dueDate === loser.dueDate)) {
    winner.dueTimeExplicit = true;
    updated = true;
  }
  if ((winner.score === null || winner.score === undefined || winner.score === '')
    && loser.score !== null && loser.score !== undefined && loser.score !== '') {
    winner.score = loser.score;
    winner.maxScore = winner.maxScore ?? loser.maxScore;
    updated = true;
  }
  if ((!winner.typeTag || winner.typeTag === 'Task') && loser.typeTag && loser.typeTag !== 'Task') {
    winner.typeTag = loser.typeTag;
    updated = true;
  }
  if (localDone && loser.id && winner.id && loser.id !== winner.id
    && localDone[loser.id] && !(winner.id in localDone)) {
    localDone[winner.id] = Boolean(localDone[loser.id]);
    updated = true;
  }

  return { task: winner, updated };
}

function normalizeCategoryKey(name) {
  return String(name ?? '')
    .replace(/\s*\(\s*\d+(?:\.\d+)?\s*%\s*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function matchCategoryWeight(categoryName, course) {
  const needle = normalizeCategoryKey(categoryName);
  if (!needle || !course || !Array.isArray(course.categories) || course.categories.length === 0) return null;
  let prefixMatch = null;
  for (const cat of course.categories) {
    if (!cat || typeof cat !== 'object') continue;
    const w = nullableNum(cat.weight);
    if (w === null) continue;
    const key = normalizeCategoryKey(cat.name);
    if (!key) continue;
    if (key === needle) return w;
    if (prefixMatch === null && (key.startsWith(needle) || needle.startsWith(key))) {
      prefixMatch = w;
    }
  }
  return prefixMatch;
}

function isGarbageTimetableItem(item) {
  if (!item || typeof item !== 'object') return true;
  const trimmed = String(item.courseName ?? '').trim();
  if (!trimmed || trimmed.length < 2) return true;
  if (/^\d+$/.test(trimmed)) return true;
  if (/^\d{1,2}[:/-]\d{1,2}$/.test(trimmed)) return true;
  if (item.period !== '' && item.period !== null && item.period !== undefined
    && /^\d+$/.test(String(item.period).trim())
    && Number(item.period) > 15
    && !String(item.start ?? '').trim()) {
    return true;
  }
  return false;
}

function isLegacyGuessedBndsBell(bell) {
  if (!Array.isArray(bell) || bell.length === 0) return false;
  const p3 = bell.find((b) => b && String(b.period) === '3');
  const p5 = bell.find((b) => b && String(b.period) === '5');
  return p3?.start === '10:00' && p5?.start === '13:10';
}

function normalizeTimetable(tt, bellSchedule = []) {
  const raw = tt && typeof tt === 'object' && !Array.isArray(tt) ? tt : {};
  const rawSlots = Array.isArray(raw.slots) ? raw.slots : [];
  const rawDated = Array.isArray(raw.datedEvents) ? raw.datedEvents : [];

  const healAndDedupe = (items) => {
    const seen = new Map();
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const healed = parseRichTimetableSlot(item, bellSchedule);
      if (isGarbageTimetableItem(healed)) continue;
      const key = timetableItemKey(healed);
      if (!seen.has(key)) seen.set(key, healed);
    }
    return Array.from(seen.values());
  };

  const slots = healAndDedupe(rawSlots);
  const datedEvents = healAndDedupe(rawDated).filter((e) => e.date && toLocalDayKey(e.date) === e.date);
  const mode = datedEvents.length === 0
    ? 'weekly'
    : (raw.mode === 'dated' || raw.mode === 'weekly' ? raw.mode : 'dated');
  const hadRawItems = rawSlots.length > 0 || rawDated.length > 0;
  const hasItems = slots.length > 0 || datedEvents.length > 0;
  const source = !hasItems && hadRawItems
    ? ''
    : (typeof raw.source === 'string' && raw.source
      ? raw.source
      : (hasItems ? 'sync' : ''));
  const normalized = {
    ...raw,
    mode,
    source,
    updatedAt: raw.updatedAt || null,
    slots,
    datedEvents,
  };
  if (raw.stats && typeof raw.stats === 'object') {
    normalized.stats = raw.stats;
  }
  return normalized;
}

function mergeSyncedTimetable(previous, payload, courses, bellSchedule, nowIso) {
  if (previous?.source === 'manual') return previous;
  const partial = payload.syncReport?.mode === 'current_page';
  let incoming = normalizeTimetable(payload.timetable, bellSchedule);
  if (!incoming.datedEvents.length && !incoming.slots.length && typeof payload.timetableIcs === 'string') {
    try {
      incoming = normalizeTimetable(parseIcsToTimetable(payload.timetableIcs, courses), bellSchedule);
    } catch {
      return previous;
    }
  }
  if (!incoming.datedEvents.length && !incoming.slots.length) return previous;
  const prev = normalizeTimetable(previous, bellSchedule);
  if (partial && prev.source === 'ics') return previous;
  incoming.updatedAt ||= nowIso;
  if (!incoming.datedEvents.length) {
    if (partial && (prev.datedEvents.length || prev.slots.length > incoming.slots.length)) return previous;
    // 旧采集器误把首页日历当成无时间、无课程编号的周课表。
    if (prev.datedEvents.length && !incoming.slots.some((s) => s.start || s.courseId)) return previous;
    return incoming;
  }

  // 完整周表按其列出的日期更新，包括调课、停课。片段只更新对应时段。
  const covered = new Set((!partial && Array.isArray(incoming.coveredDates) ? incoming.coveredDates : [])
    .filter((date) => date && date === toLocalDayKey(date)));
  const oldDates = Array.isArray(prev.coveredDates) ? prev.coveredDates : [];
  const timeKey = (e) => `${e.date}|${e.start || e.period || e.courseName}`;
  if (partial) {
    const byTime = new Map(prev.datedEvents.map((e) => [timeKey(e), e]));
    for (const event of incoming.datedEvents) {
      const old = byTime.get(timeKey(event));
      if (!old || old.courseName !== event.courseName
        || (event.courseId && old.courseId && event.courseId !== old.courseId)
        || (event.courseCode && old.courseCode && event.courseCode !== old.courseCode)) continue;
      for (const key of ['courseId', 'courseCode', 'teacher', 'room', 'end', 'dayLabel']) {
        if (!event[key] && old[key]) event[key] = old[key];
      }
    }
  }
  const times = new Set(incoming.datedEvents.map(timeKey));
  const keep = prev.datedEvents.filter((e) => !covered.has(e.date) && !times.has(timeKey(e)));
  const datedEvents = [...keep, ...incoming.datedEvents]
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start || '').localeCompare(b.start || ''));
  return {
    ...incoming, mode: 'dated', datedEvents, slots: slotsForWeek(datedEvents),
    coveredDates: [...new Set([...oldDates, ...covered])].sort(),
  };
}

function weekdayFromDateKey(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return null;
  return d.getDay();
}

function normalizeWeekday(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const n = Number(value);
  if (!Number.isInteger(n)) return null;
  if (n === 7) return 0;
  return n >= 0 && n <= 6 ? n : null;
}

function sanitizeTimetableSlot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const weekday = normalizeWeekday(raw.weekday);
  if (weekday === null) return null;
  const courseName = String(raw.courseName ?? '').trim();
  const courseId = String(raw.courseId ?? '').trim();
  if (!courseName && !courseId) return null;
  const periodNum = nullableNum(raw.period);
  const period = periodNum !== null
    ? periodNum
    : (raw.period !== null && raw.period !== undefined && String(raw.period).trim() ? String(raw.period).trim() : null);
  return {
    weekday,
    period,
    start: String(raw.start ?? '').trim(),
    end: String(raw.end ?? '').trim(),
    courseName,
    courseId,
    room: String(raw.room ?? '').trim(),
    teacher: String(raw.teacher ?? '').trim(),
    dayLabel: String(raw.dayLabel ?? '').trim(),
  };
}

function sanitizeDatedEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const dateRaw = String(raw.date ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw) || toLocalDayKey(dateRaw) !== dateRaw) return null;
  const courseName = String(raw.courseName ?? '').trim();
  const courseId = String(raw.courseId ?? '').trim();
  if (!courseName && !courseId) return null;
  const weekday = normalizeWeekday(raw.weekday) ?? weekdayFromDateKey(dateRaw) ?? 0;
  return {
    date: dateRaw,
    weekday,
    start: String(raw.start ?? '').trim(),
    end: String(raw.end ?? '').trim(),
    courseName,
    courseId,
    room: String(raw.room ?? '').trim(),
    teacher: String(raw.teacher ?? '').trim(),
    dayLabel: String(raw.dayLabel ?? '').trim(),
  };
}

function healCoursesAndExcludePatterns(db) {
  let changed = false;
  let coursesChanged = false;

  const excludePatterns = db.settings?.gpaRules?.excludePatterns;
  if (Array.isArray(excludePatterns)) {
    const existingLower = new Set(excludePatterns.map((p) => String(p ?? '').trim().toLowerCase()).filter(Boolean));
    for (const pat of DEFAULT_NON_ACADEMIC_EXCLUDES) {
      if (!existingLower.has(pat.toLowerCase())) {
        excludePatterns.push(pat);
        existingLower.add(pat.toLowerCase());
        changed = true;
      }
    }
  }

  const overrides = db.settings?.courseOverrides || {};
  const courses = Array.isArray(db.dataset?.courses) ? db.dataset.courses : [];
  for (const course of courses) {
    if (!course || typeof course !== 'object') continue;
    const label = `${course.name || ''} ${course.rawName || ''}`.trim();
    const matchesName = NON_ACADEMIC_COURSE_RE.test(label);

    // 侧栏快照没有成绩。旧版曾因此把所有课程永久标为非学术课程。
    if (matchesName) {
      if (course.nonAcademic !== true) {
        course.nonAcademic = true;
        changed = true;
        coursesChanged = true;
      }
      const hasOverride = overrides?.[course.id]?.includeInGpa !== undefined;
      if (!hasOverride && course.includeInGpa !== false) {
        course.includeInGpa = false;
        changed = true;
        coursesChanged = true;
      }
    } else if (course.nonAcademic === true) {
      delete course.nonAcademic;
      const profile = getProfileById(db.settings?.profileId || DEFAULT_PROFILE_ID);
      // 用户的逐科选择保存在 courseOverrides，优先级高于这里的默认值。
      course.includeInGpa = profile.classifyCourse?.(course.rawName || course.name)?.includeInGpa ?? true;
      changed = true;
      coursesChanged = true;
    }
  }

  return { changed, coursesChanged };
}

function healTasksArray(rawTasks, localDone = null, now = new Date(), courses = []) {
  if (!Array.isArray(rawTasks)) return { tasks: [], changed: Boolean(rawTasks) };
  const nowMs = now.getTime();
  let changed = false;

  const cleaned = [];
  for (const raw of rawTasks) {
    if (!raw || typeof raw !== 'object') {
      changed = true;
      continue;
    }
    const task = { ...raw };
    const trimmedTitle = String(task.title || '').trim();
    if (task.source !== 'manual' && JUNK_TASK_TITLE_RE.test(trimmedTitle)) {
      changed = true;
      continue;
    }

    const rawCat = String(task.categoryName || '').trim();
    if (rawCat && MONTH_DAY_BADGE_RE.test(rawCat)) {
      if (!task.dueDate) {
        const inferred = inferMonthDayDueDate(rawCat, now);
        if (inferred) task.dueDate = inferred;
      }
      task.categoryName = '';
      changed = true;
    }

    const statusText = String(task.statusText || task.rawStatus || '');
    if (task.status === 'submitted' && NOT_ASSESSED_RE.test(statusText) && task.dueDate) {
      const dueMs = new Date(task.dueDate).getTime();
      if (Number.isFinite(dueMs) && dueMs > nowMs) {
        task.status = 'upcoming';
        changed = true;
      }
    }
    if (task.status === 'upcoming' && !MISSING_STATUS_RE.test(statusText) && task.dueDate) {
      const dueMs = new Date(task.dueDate).getTime();
      if (Number.isFinite(dueMs) && dueMs < nowMs - STALE_PAST_MS) {
        task.status = 'submitted';
        task.statusText = task.statusText || '往期任务';
        changed = true;
      }
    }

    cleaned.push(task);
  }

  // 第一轮：按 task.id 去重
  const byId = new Map();
  const noId = [];
  for (const task of cleaned) {
    if (!task.id) {
      noId.push(task);
      continue;
    }
    if (byId.has(task.id)) {
      const { task: merged } = mergeDuplicateTask(byId.get(task.id), task, localDone);
      byId.set(task.id, merged);
      changed = true;
    } else {
      byId.set(task.id, task);
    }
  }
  const pass1 = [...byId.values(), ...noId];

  // 第二轮：按课程 + 标题 + 日期语义去重（不合并两条不同的手动任务）
  const bySem = new Map();
  const pass2 = [];
  for (const task of pass1) {
    const normTitle = String(task.title || '').toLowerCase().trim();
    if (!normTitle) {
      pass2.push(task);
      continue;
    }
    const semKey = `${task.courseId || ''}|${normTitle}|${String(task.dueDate || '').slice(0, 10)}`;
    if (!bySem.has(semKey)) {
      bySem.set(semKey, pass2.length);
      pass2.push(task);
      continue;
    }
    const prevIdx = bySem.get(semKey);
    const prevTask = pass2[prevIdx];
    if (prevTask.source === 'manual' && task.source === 'manual' && prevTask.id !== task.id) {
      pass2.push(task);
      continue;
    }
    const { task: merged } = mergeDuplicateTask(prevTask, task, localDone);
    pass2[prevIdx] = merged;
    changed = true;
  }

  // 第三轮：基于课程 categories 回填缺失的 categoryWeight
  if (Array.isArray(courses) && courses.length > 0) {
    const courseById = new Map();
    const courseByName = new Map();
    for (const c of courses) {
      if (!c || typeof c !== 'object') continue;
      if (c.id) courseById.set(String(c.id), c);
      const cname = String(c.name || '').trim().toLowerCase();
      if (cname && !courseByName.has(cname)) courseByName.set(cname, c);
    }
    for (const task of pass2) {
      if (task.categoryName && (task.categoryWeight === null || task.categoryWeight === undefined || task.categoryWeight === '')) {
        const course = (task.courseId && courseById.get(String(task.courseId)))
          || (task.courseName && courseByName.get(String(task.courseName).trim().toLowerCase()))
          || null;
        const matchedWeight = matchCategoryWeight(task.categoryName, course);
        if (matchedWeight !== null) {
          task.categoryWeight = matchedWeight;
          changed = true;
        }
      }
    }
  }

  return { tasks: pass2, changed };
}

function dedupeSnapshotsByDay(rawSnaps, effectiveWeightingMode = 'none') {
  if (!Array.isArray(rawSnaps)) return { snapshots: [], changed: Boolean(rawSnaps) };
  let changed = false;
  const byDay = new Map();
  const inputOrder = [];

  for (const s of rawSnaps) {
    if (!s || typeof s !== 'object') {
      changed = true;
      continue;
    }
    const dayKey = toLocalDayKey(s.at) || toLocalDayKey(s.dayKey);
    if (!dayKey) {
      changed = true;
      continue;
    }
    const tsRaw = new Date(s.at).getTime();
    const ts = Number.isFinite(tsRaw) ? tsRaw : 0;
    const unweighted = s.unweightedGpa ?? null;
    const weighted = effectiveWeightingMode === 'none' ? unweighted : (s.weightedGpa ?? null);

    if (s.dayKey !== dayKey || (s.weightedGpa ?? null) !== weighted || 'minuteKey' in s) {
      changed = true;
    }

    const normalized = { ...s, dayKey, weightedGpa: weighted, unweightedGpa: unweighted };
    delete normalized.minuteKey;

    if (byDay.has(dayKey)) {
      changed = true;
      const prev = byDay.get(dayKey);
      if (ts >= prev.ts) {
        byDay.set(dayKey, { ts, snap: normalized });
      }
    } else {
      byDay.set(dayKey, { ts, snap: normalized });
      inputOrder.push(dayKey);
    }
  }

  const sortedKeys = Array.from(byDay.keys()).sort((a, b) => a.localeCompare(b));
  if (sortedKeys.length !== inputOrder.length || sortedKeys.some((k, i) => k !== inputOrder[i])) {
    changed = true;
  }

  let snapshots = sortedKeys.map((k) => byDay.get(k).snap);
  if (snapshots.length > 180) {
    snapshots = snapshots.slice(-180);
    changed = true;
  }

  return { snapshots, changed };
}

function inferEventCategory(ev) {
  return GRADE_EVENT_TYPES.has(ev?.type) ? 'grade' : 'ddl';
}

function healDbInPlace(db, now = new Date()) {
  if (!db || typeof db !== 'object') return false;
  let changed = false;

  if (!db.dataset || typeof db.dataset !== 'object') {
    db.dataset = { courses: [], tasks: [] };
    changed = true;
  }
  if (!db.settings || typeof db.settings !== 'object') {
    db.settings = {};
    changed = true;
  }
  const normalizedHomeRecentHours = normalizeHomeRecentHours(db.settings.homeRecentHours, 24);
  if (db.settings.homeRecentHours !== normalizedHomeRecentHours) {
    db.settings.homeRecentHours = normalizedHomeRecentHours;
    changed = true;
  }

  const courseRes = healCoursesAndExcludePatterns(db);
  if (courseRes.changed) changed = true;

  const taskRes = healTasksArray(db.dataset.tasks, db.settings.localDone || null, now, db.dataset.courses || []);
  if (taskRes.changed) {
    db.dataset.tasks = taskRes.tasks;
    changed = true;
  }

  const effectiveProfileId = db.settings?.profileId || DEFAULT_PROFILE_ID;
  if ((effectiveProfileId === 'bnds-ap-newui' || effectiveProfileId === DEFAULT_PROFILE_ID)
    && isLegacyGuessedBndsBell(db.settings?.bellSchedule)) {
    db.settings.bellSchedule = deepClone(getProfileById('bnds-ap-newui').bellSchedule);
    changed = true;
  }

  const rawTt = db.dataset.timetable;
  const normTt = normalizeTimetable(rawTt, db.settings?.bellSchedule);
  if (JSON.stringify(rawTt ?? null) !== JSON.stringify(normTt)) {
    db.dataset.timetable = normTt;
    changed = true;
  }

  const effectiveWeightingMode = db.settings?.gpaRules?.weightingMode || 'none';
  const snapRes = dedupeSnapshotsByDay(db.snapshots, effectiveWeightingMode);
  if (snapRes.changed) {
    db.snapshots = snapRes.snapshots;
    changed = true;
  }

  if (db.dataset.source === 'live'
    && Array.isArray(db.dataset.courses) && db.dataset.courses.length > 0
    && Array.isArray(db.snapshots) && db.snapshots.length > 0) {
    const portfolio = evaluatePortfolio(db.dataset.courses, db.settings, {});
    const nextUnweighted = portfolio.unweightedGpa;
    const nextWeighted = effectiveWeightingMode === 'none' ? nextUnweighted : portfolio.weightedGpa;
    if (nextUnweighted !== null || nextWeighted !== null || courseRes.coursesChanged) {
      const last = db.snapshots[db.snapshots.length - 1];
      if ((last.unweightedGpa ?? null) !== nextUnweighted
        || (last.weightedGpa ?? null) !== nextWeighted
        || courseRes.coursesChanged) {
        const coursePercents = {};
        for (const r of portfolio.results) {
          if (r.currentPercent !== null && r.currentPercent !== undefined) {
            coursePercents[r.course.id] = r.currentPercent;
          }
        }
        db.snapshots[db.snapshots.length - 1] = {
          ...last,
          weightedGpa: nextWeighted,
          unweightedGpa: nextUnweighted,
          coursePercents: { ...(last.coursePercents || {}), ...coursePercents },
        };
        changed = true;
      }
    }
  }

  if (Array.isArray(db.events)) {
    const newTaskCount = db.events.reduce((cnt, e) => cnt + (e?.type === 'new_task' ? 1 : 0), 0);
    let events = db.events;
    let eventsChanged = false;
    if (newTaskCount > 15) {
      events = events.filter((e) => !BULK_NOISE_EVENT_TYPES.has(e?.type));
      eventsChanged = true;
    }
    const tagged = events.map((e) => {
      if (!e || typeof e !== 'object') return e;
      if (e.category === 'grade' || e.category === 'ddl') return e;
      eventsChanged = true;
      return { ...e, category: inferEventCategory(e) };
    });
    if (eventsChanged) {
      db.events = tagged;
      changed = true;
    }
  }

  return changed;
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function nullableNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeColor(value, fallback = '#64748b') {
  const s = String(value ?? '').trim();
  return /^#[0-9a-f]{3,8}$/i.test(s) ? s : fallback;
}

function normalizeHomeRecentHours(val, fallback = 24) {
  if (val === null || val === undefined || typeof val === 'boolean') return fallback;
  const trimmed = String(val).trim();
  if (trimmed === '') return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(720, Math.max(1, Math.round(n)));
}

function getDefaultGpaRules(profile) {
  const tpl = GPA_RULE_TEMPLATES?.bnds_ref_43 || profile?.defaultGpaRules;
  if (tpl) return deepClone(tpl);
  return {
    name: '空白自定义模板',
    maxGpa: 4.0,
    rounding: 'round',
    precision: 2,
    gpaPrecision: 3,
    weightingMode: 'additive',
    noBonusOnFail: true,
    capWeightedGpa: false,
    defaultTargetLabel: 'A',
    excludePatterns: ['PE', 'Physical Education', '体育', 'Advisory', 'Homeroom', 'Club'],
    bands: [],
    tracks: {
      ap: { label: 'AP', bonus: 0.5, defaultCredits: 1, includeInGpa: true, color: '#0d9488' },
      preap: { label: 'PreAP', bonus: 0.25, defaultCredits: 1, includeInGpa: true, color: '#2563eb' },
      dd: { label: 'DD', bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#7c3aed' },
      cncc: { label: 'CNCC', bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#64748b' },
    },
  };
}

export function normalizeGpaRules(rawRules, fallbackRules = null) {
  if (!rawRules || typeof rawRules !== 'object' || Array.isArray(rawRules)) {
    throw new Error('invalid_gpa_rules');
  }
  if (!Array.isArray(rawRules.bands)) {
    throw new Error('invalid_gpa_rules_bands');
  }

  const base = fallbackRules || getDefaultGpaRules(getProfileById(DEFAULT_PROFILE_ID));
  const rawTracks = rawRules.tracks && typeof rawRules.tracks === 'object' ? rawRules.tracks : {};
  const tracks = {};
  const trackKeys = Array.from(new Set([...TRACK_KEYS, ...Object.keys(rawTracks)]));
  for (const key of trackKeys) {
    const bt = base.tracks?.[key] || { label: key.toUpperCase(), bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#64748b' };
    const rt = rawTracks[key] && typeof rawTracks[key] === 'object' ? rawTracks[key] : {};
    tracks[key] = {
      label: String(rt.label ?? bt.label ?? key.toUpperCase()).trim() || key.toUpperCase(),
      bonus: rt.bonus === null || rt.bonus === '' ? null : (toNum(rt.bonus, bt.bonus ?? 0)),
      defaultCredits: (() => {
        const c = toNum(rt.defaultCredits, bt.defaultCredits ?? 1);
        return c !== null && c > 0 ? c : 1;
      })(),
      includeInGpa: rt.includeInGpa !== undefined ? Boolean(rt.includeInGpa) : (bt.includeInGpa !== false),
      color: normalizeColor(rt.color, bt.color || '#64748b'),
    };
  }

  const bands = rawRules.bands.map((b) => {
    const row = b && typeof b === 'object' ? b : {};
    const rawWbt = row.weightedByTrack && typeof row.weightedByTrack === 'object' ? row.weightedByTrack : {};
    const weightedByTrack = {};
    for (const key of trackKeys) {
      weightedByTrack[key] = nullableNum(rawWbt[key]);
    }
    return {
      label: String(row.label ?? '').trim(),
      minPercent: nullableNum(row.minPercent ?? row.min),
      unweightedGpa: nullableNum(row.unweightedGpa ?? row.gpa),
      color: normalizeColor(row.color, '#64748b'),
      weightedByTrack,
    };
  });

  // 有数值边界的行按从高到低排列，空行保持在末尾便于继续填写
  bands.sort((a, b) => {
    if (a.minPercent === null && b.minPercent === null) return 0;
    if (a.minPercent === null) return 1;
    if (b.minPercent === null) return -1;
    return b.minPercent - a.minPercent;
  });

  const rawExclude = rawRules.excludePatterns;
  const excludePatterns = Array.isArray(rawExclude)
    ? rawExclude.map((s) => String(s ?? '').trim()).filter(Boolean)
    : (typeof rawExclude === 'string'
      ? rawExclude.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean)
      : deepClone(base.excludePatterns || []));

  return {
    name: String(rawRules.name ?? base.name ?? '自定义 GPA 规则').trim() || '自定义 GPA 规则',
    maxGpa: rawRules.maxGpa === null || rawRules.maxGpa === '' ? null : toNum(rawRules.maxGpa, base.maxGpa),
    rounding: rawRules.rounding === 'truncate' ? 'truncate' : 'round',
    roundToIntegerAtHalf: rawRules.roundToIntegerAtHalf !== undefined ? Boolean(rawRules.roundToIntegerAtHalf) : Boolean(base.roundToIntegerAtHalf),
    precision: Number(rawRules.precision) === 3 ? 3 : 2,
    gpaPrecision: Number(rawRules.gpaPrecision) === 3 ? 3 : 2,
    weightingMode: ['none', 'additive', 'table'].includes(rawRules.weightingMode) ? rawRules.weightingMode : (base.weightingMode || 'none'),
    noBonusOnFail: rawRules.noBonusOnFail !== undefined ? Boolean(rawRules.noBonusOnFail) : Boolean(base.noBonusOnFail),
    capWeightedGpa: rawRules.capWeightedGpa !== undefined ? Boolean(rawRules.capWeightedGpa) : Boolean(base.capWeightedGpa),
    defaultTargetLabel: String(rawRules.defaultTargetLabel ?? base.defaultTargetLabel ?? '').trim(),
    excludePatterns,
    bands,
    tracks,
  };
}

function migrateLegacyScaleToGpaRules(legacyScale, fallbackRules) {
  const base = deepClone(fallbackRules);
  if (!legacyScale || typeof legacyScale !== 'object') return base;

  const tracks = deepClone(base.tracks || {});
  if (legacyScale.trackBonuses && typeof legacyScale.trackBonuses === 'object') {
    for (const [k, v] of Object.entries(legacyScale.trackBonuses)) {
      if (!tracks[k]) {
        tracks[k] = { label: k.toUpperCase(), bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#64748b' };
      }
      const bn = nullableNum(v);
      if (bn !== null) tracks[k].bonus = bn;
    }
  }

  const migrated = {
    ...base,
    name: legacyScale.name || base.name,
    maxGpa: nullableNum(legacyScale.maxGpa) ?? base.maxGpa,
    defaultTargetLabel: legacyScale.defaultTargetLabel || base.defaultTargetLabel,
    rounding: legacyScale.rounding === 'truncate' ? 'truncate' : (base.rounding || 'round'),
    precision: Number(legacyScale.precision) === 3 ? 3 : (base.precision || 2),
    gpaPrecision: Number(legacyScale.gpaPrecision) === 3 ? 3 : (base.gpaPrecision || 3),
    weightingMode: legacyScale.weightingMode === 'table' ? 'table' : (base.weightingMode || 'additive'),
    noBonusOnFail: legacyScale.noBonusOnFail !== undefined ? Boolean(legacyScale.noBonusOnFail) : Boolean(base.noBonusOnFail),
    capWeightedGpa: legacyScale.capWeightedGpa !== undefined ? Boolean(legacyScale.capWeightedGpa) : Boolean(base.capWeightedGpa),
    excludePatterns: Array.isArray(legacyScale.excludePatterns) ? legacyScale.excludePatterns : base.excludePatterns,
    tracks,
    bands: Array.isArray(legacyScale.bands)
      ? legacyScale.bands.map((b) => ({
        label: String(b?.label ?? '').trim(),
        minPercent: nullableNum(b?.minPercent ?? b?.min),
        unweightedGpa: nullableNum(b?.unweightedGpa ?? b?.gpa),
        color: normalizeColor(b?.color, '#64748b'),
        weightedByTrack: b?.weightedByTrack && typeof b.weightedByTrack === 'object'
          ? deepClone(b.weightedByTrack)
          : { ap: null, preap: null, dd: null, cncc: null },
      }))
      : base.bands,
  };

  return normalizeGpaRules(migrated, base);
}

function createDefaultDb() {
  const profile = getProfileById(DEFAULT_PROFILE_ID);
  return {
    schemaVersion: 3,
    settings: {
      profileId: profile.id,
      schoolOrigin: profile.defaultOrigin,
      theme: 'light',
      useWeightedGpa: false,
      targetGpa: 4.3,
      gpaRules: getDefaultGpaRules(profile),
      gpaRulesCompleted: false,
      bellSchedule: deepClone(profile.bellSchedule),
      attendanceWarningThreshold: 92,
      homeRecentHours: 24,
      courseOverrides: {},
      localDone: {},
    },
    dataset: {
      source: 'empty', // 'empty' | 'sample' | 'live'
      profileId: profile.id,
      schoolName: '',
      schoolOrigin: profile.defaultOrigin,
      semester: '',
      syncedAt: null,
      courses: [],
      tasks: [],
      timetable: normalizeTimetable(null),
      attendance: { overallRate: null, present: 0, absent: 0, late: 0, excused: 0, byCourse: [] },
    },
    simulations: {},
    events: [],
    snapshots: [],
    lastSyncReport: null,
    diagnostics: null,
  };
}

export class LocalStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'db.json');
    this.db = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.dbPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
        const base = createDefaultDb();
        const rawSettings = parsed.settings || {};
        const mergedSettings = { ...base.settings, ...rawSettings };

        let migrated = false;
        if (!Object.prototype.hasOwnProperty.call(rawSettings, 'homeRecentHours')) {
          migrated = true;
        }
        if (!rawSettings.gpaRules && rawSettings.gradingScale) {
          mergedSettings.gpaRules = migrateLegacyScaleToGpaRules(rawSettings.gradingScale, base.settings.gpaRules);
          migrated = true;
        } else if (rawSettings.gpaRules) {
          try {
            mergedSettings.gpaRules = normalizeGpaRules(rawSettings.gpaRules, base.settings.gpaRules);
          } catch {
            mergedSettings.gpaRules = base.settings.gpaRules;
          }
        }
        delete mergedSettings.gradingScale;
        mergedSettings.gpaRulesCompleted = Boolean(rawSettings.gpaRulesCompleted);

        const nextDb = {
          ...base,
          ...parsed,
          schemaVersion: 3,
          settings: mergedSettings,
          dataset: { ...base.dataset, ...(parsed.dataset || {}) },
          lastSyncReport: parsed.lastSyncReport ?? null,
        };
        const healed = healDbInPlace(nextDb);
        if (migrated || healed) {
          this.db = nextDb;
          try { this.save(); } catch { /* ignore read-only dir during load */ }
        }
        return nextDb;
      }
    } catch {
      // fall through to default
    }
    return createDefaultDb();
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbPath);
  }

  getState() {
    return this.db;
  }

  getGpaRules() {
    return this.db.settings.gpaRules;
  }

  recalculateLatestSnapshot(nowIso = new Date().toISOString()) {
    const courses = this.db.dataset?.courses || [];
    if (courses.length === 0) return null;

    const portfolio = evaluatePortfolio(courses, this.db.settings, {});
    const effectiveWeightingMode = this.db.settings?.gpaRules?.weightingMode || 'none';
    const unweightedGpa = portfolio.unweightedGpa;
    const weightedGpa = effectiveWeightingMode === 'none' ? unweightedGpa : portfolio.weightedGpa;
    const coursePercents = {};
    for (const r of portfolio.results) {
      if (r.currentPercent !== null && r.currentPercent !== undefined) {
        coursePercents[r.course.id] = r.currentPercent;
      }
    }

    const todayKey = toLocalDayKey(nowIso);
    const snaps = dedupeSnapshotsByDay(this.db.snapshots, effectiveWeightingMode).snapshots;
    const todayIdx = todayKey
      ? snaps.findIndex((s) => (toLocalDayKey(s?.at) || toLocalDayKey(s?.dayKey)) === todayKey)
      : -1;

    if (todayIdx >= 0) {
      const prev = snaps[todayIdx];
      const nextSnap = {
        ...prev,
        dayKey: todayKey,
        weightedGpa,
        unweightedGpa,
        coursePercents: { ...(prev.coursePercents || {}), ...coursePercents },
      };
      delete nextSnap.minuteKey;
      snaps[todayIdx] = nextSnap;
    } else if (snaps.length > 0) {
      const last = snaps[snaps.length - 1];
      const lastDayKey = toLocalDayKey(last?.at) || toLocalDayKey(last?.dayKey);
      const nextSnap = {
        ...last,
        ...(lastDayKey ? { dayKey: lastDayKey } : {}),
        weightedGpa,
        unweightedGpa,
        coursePercents: { ...(last.coursePercents || {}), ...coursePercents },
      };
      delete nextSnap.minuteKey;
      snaps[snaps.length - 1] = nextSnap;
    } else if (portfolio.primaryGpa !== null || Object.keys(coursePercents).length > 0) {
      snaps.push({
        at: nowIso,
        dayKey: todayKey,
        weightedGpa,
        unweightedGpa,
        coursePercents,
      });
    }
    this.db.snapshots = dedupeSnapshotsByDay(snaps, effectiveWeightingMode).snapshots;
    return portfolio;
  }

  setGpaRules(rules) {
    const normalized = normalizeGpaRules(rules, this.db.settings.gpaRules);
    this.db.settings.gpaRules = normalized;
    this.db.settings.gpaRulesCompleted = Boolean(isRulesConfigured(normalized).configured);
    this.recalculateLatestSnapshot();
    this.save();
    return normalized;
  }

  /**
   * 接收来自浏览器扩展的增量/全量同步数据，记录历史快照并生成变动提醒
   */
  ingestSync(payload = {}) {
    const nowIso = new Date().toISOString();
    const isSwitchingFromNonLive = this.db.dataset.source !== 'live';
    const prev = isSwitchingFromNonLive
      ? { courses: [], tasks: [] }
      : deepClone(this.db.dataset);

    const next = isSwitchingFromNonLive
      ? {
        source: 'live',
        profileId: this.db.settings.profileId,
        schoolName: payload.schoolName || '',
        schoolOrigin: payload.schoolOrigin || this.db.settings.schoolOrigin,
        semester: payload.semester || '',
        syncedAt: nowIso,
        courses: [],
        tasks: [],
        timetable: this.db.dataset.source === 'empty' ? this.db.dataset.timetable : normalizeTimetable(null),
        attendance: { overallRate: null, present: 0, absent: 0, late: 0, excused: 0, byCourse: [] },
      }
      : deepClone(this.db.dataset);

    next.source = 'live';
    next.syncedAt = nowIso;
    if (payload.schoolName) next.schoolName = payload.schoolName;
    if (payload.schoolOrigin) {
      next.schoolOrigin = payload.schoolOrigin;
      this.db.settings.schoolOrigin = payload.schoolOrigin;
    }
    if (payload.semester) next.semester = payload.semester;

    // 合并课程（保留已有 categories / overallPercent，除非新数据非空）
    const courseMap = new Map((next.courses || []).map((c) => [String(c.id), c]));
    for (const c of payload.courses || []) {
      if (!c?.id) continue;
      const id = String(c.id);
      const old = courseMap.get(id);
      if (!old) {
        courseMap.set(id, { ...c, id });
      } else {
        const useOldLabel = old.code && !c.code && old.rawName;
        courseMap.set(id, {
          ...old,
          ...c,
          id,
          name: useOldLabel ? old.name : c.name || old.name,
          rawName: useOldLabel ? old.rawName : c.rawName || old.rawName,
          code: c.code || old.code,
          track: useOldLabel ? old.track : c.track || old.track,
          overallPercent: c.overallPercent !== null && c.overallPercent !== undefined ? c.overallPercent : old.overallPercent,
          overallLetter: c.overallLetter || old.overallLetter,
          categories: Array.isArray(c.categories) && c.categories.length > 0 ? c.categories : (old.categories || []),
          completionStats: c.completionStats || old.completionStats,
        });
      }
    }
    next.courses = Array.from(courseMap.values());

    // 合并任务
    const taskMap = new Map((next.tasks || []).map((t) => [t.id, t]));
    for (const t of payload.tasks || []) {
      if (!t?.id) continue;
      const old = taskMap.get(t.id);
      if (!old) {
        taskMap.set(t.id, t);
      } else {
        const merged = {
          ...old,
          ...t,
          courseName: t.courseName || old.courseName,
          courseId: t.courseId || old.courseId,
          dueDate: t.dueDate || old.dueDate,
          categoryName: t.categoryName || old.categoryName,
          typeTag: t.typeTag || old.typeTag,
          score: t.score !== null && t.score !== undefined ? t.score : old.score,
          maxScore: t.score !== null && t.score !== undefined ? (t.maxScore ?? old.maxScore) : (t.maxScore ?? old.maxScore),
          statusText: t.statusText || old.statusText,
          teacherComment: t.teacherComment ?? old.teacherComment,
          url: t.url || old.url,
        };
        if (t.categoryWeight === null || t.categoryWeight === undefined || t.categoryWeight === '') {
          if (old.categoryWeight !== null && old.categoryWeight !== undefined && old.categoryWeight !== '') {
            merged.categoryWeight = old.categoryWeight;
          }
        }
        if (!t.submissionType && old.submissionType) merged.submissionType = old.submissionType;
        if (!t.description && old.description) merged.description = old.description;
        if (!t.sectionHint && old.sectionHint) merged.sectionHint = old.sectionHint;
        if (t.dueTimeExplicit === undefined) {
          if (t.dueDate && old.dueDate && t.dueDate === old.dueDate && old.dueTimeExplicit !== undefined) {
            merged.dueTimeExplicit = old.dueTimeExplicit;
          } else if (!t.dueDate && old.dueTimeExplicit !== undefined) {
            merged.dueTimeExplicit = old.dueTimeExplicit;
          }
        } else if (t.dueTimeExplicit === false && t.dueDate && old.dueDate && t.dueDate === old.dueDate && old.dueTimeExplicit === true) {
          merged.dueTimeExplicit = true;
        }
        taskMap.set(t.id, merged);
      }
    }
    next.tasks = Array.from(taskMap.values());

    if (prev.schoolOrigin && prev.schoolOrigin !== next.schoolOrigin) {
      next.messages = [];
      next.messagesSyncedAt = null;
    }
    const newMessageCount = mergeMessages(next, payload.messages, nowIso);
    next.timetable = mergeSyncedTimetable(next.timetable, payload, next.courses, this.db.settings.bellSchedule, nowIso);
    if (payload.attendance && (payload.attendance.overallRate !== null || payload.attendance.present > 0 || payload.attendance.byCourse?.length > 0)) {
      next.attendance = payload.attendance;
    }

    // 在 diff 与快照前先对合并后的课程和任务做温和自愈（避免为垃圾链接/日期徽章误生成事件）
    const nowDate = new Date(nowIso);
    next.tasks = healTasksArray(next.tasks, this.db.settings.localDone || null, nowDate, next.courses).tasks;
    healCoursesAndExcludePatterns({ settings: this.db.settings, dataset: next });

    // 从 sample / empty 切换到 live 时不制造虚假 diff 事件，并清掉旧样例事件与快照
    const newEvents = isSwitchingFromNonLive ? [] : diffSnapshots(prev, next, nowIso);
    if (isSwitchingFromNonLive) {
      this.db.events = [];
      this.db.snapshots = [];
      this.db.simulations = {};
    } else {
      const evMap = new Map();
      for (const e of [...newEvents, ...(this.db.events || [])]) {
        if (e?.id && !evMap.has(e.id)) evMap.set(e.id, e);
      }
      this.db.events = Array.from(evMap.values()).slice(0, 120);
    }
    this.db.dataset = next;

    // 导航推送只含当前页，不能把全量采集诊断改成“其余科目均未读取”。
    const preserveReport = !isSwitchingFromNonLive && payload.syncReport?.mode === 'current_page'
      && ['fetch', 'background_tab'].includes(this.db.lastSyncReport?.mode);
    if (preserveReport) {
      this.db.lastSyncReport.lastPageUpdate = nowIso;
    } else if (payload.syncReport && typeof payload.syncReport === 'object') {
      this.db.lastSyncReport = {
        ...payload.syncReport,
        syncedAt: payload.syncReport.syncedAt || nowIso,
        receivedAt: nowIso,
      };
    } else {
      this.db.lastSyncReport = {
        mode: payload.mode || 'ingest',
        syncedAt: nowIso,
        receivedAt: nowIso,
        courseCount: next.courses.length,
        taskCount: next.tasks.length,
        warnings: [],
        courses: next.courses.map((c) => ({
          id: c.id,
          name: c.name,
          overallPercent: c.overallPercent ?? null,
          categoryCount: Array.isArray(c.categories) ? c.categories.length : 0,
          taskCount: next.tasks.filter((t) => t.courseId === c.id).length,
          method: 'ingest',
          note: '',
        })),
      };
    }

    const tt = next.timetable;
    const entries = tt.datedEvents.length ? tt.datedEvents : tt.slots;
    this.db.lastSyncReport.timetable = {
      source: tt.source, mode: tt.mode, updatedAt: tt.updatedAt,
      days: new Set(entries.map((e) => e.date || e.weekday)).size,
      lessons: entries.filter((e) => e.start || e.period).length,
    };

    // 写入历史 GPA / 课程分数快照（按本地自然日去重，每个本地日期最多保留 1 条最新快照）
    const portfolio = evaluatePortfolio(next.courses, this.db.settings, {});
    const effectiveWeightingMode = this.db.settings?.gpaRules?.weightingMode || 'none';
    const dayKey = toLocalDayKey(nowIso);
    const unweightedGpa = portfolio.unweightedGpa;
    const weightedGpa = effectiveWeightingMode === 'none' ? unweightedGpa : portfolio.weightedGpa;
    const coursePercents = {};
    for (const r of portfolio.results) {
      if (r.currentPercent !== null && r.currentPercent !== undefined) {
        coursePercents[r.course.id] = r.currentPercent;
      }
    }
    const snap = {
      at: nowIso,
      dayKey,
      weightedGpa,
      unweightedGpa,
      coursePercents,
    };
    const snaps = Array.isArray(this.db.snapshots) ? [...this.db.snapshots] : [];
    const existingIdx = dayKey
      ? snaps.findIndex((s) => (toLocalDayKey(s?.at) || toLocalDayKey(s?.dayKey)) === dayKey)
      : -1;
    if (existingIdx >= 0) {
      snaps[existingIdx] = snap;
    } else if (portfolio.primaryGpa !== null || Object.keys(coursePercents).length > 0) {
      snaps.push(snap);
    }
    this.db.snapshots = dedupeSnapshotsByDay(snaps, effectiveWeightingMode).snapshots;
    healDbInPlace(this.db, nowDate);
    this.save();

    return {
      ok: true,
      syncedAt: nowIso,
      courseCount: next.courses.length,
      taskCount: next.tasks.length,
      newEventsCount: newEvents.length + newMessageCount,
      unreadCount: buildInbox(this.db).filter(item => !item.read).length,
      weightedGpa: portfolio.weightedGpa,
      unweightedGpa: portfolio.unweightedGpa,
      rulesStatus: portfolio.rulesStatus,
      lastSyncReport: this.db.lastSyncReport,
    };
  }

  updateSettings(patch = {}) {
    const cur = this.db.settings;
    const next = { ...cur, ...patch };
    if (patch.courseOverrides) {
      next.courseOverrides = { ...cur.courseOverrides };
      for (const [cid, ov] of Object.entries(patch.courseOverrides)) {
        if (ov === null) delete next.courseOverrides[cid];
        else next.courseOverrides[cid] = { ...(cur.courseOverrides?.[cid] || {}), ...ov };
      }
    }
    if (patch.localDone) {
      next.localDone = { ...cur.localDone, ...patch.localDone };
    }
    if (patch.homeRecentHours !== undefined) {
      next.homeRecentHours = normalizeHomeRecentHours(
        patch.homeRecentHours,
        normalizeHomeRecentHours(cur.homeRecentHours, 24),
      );
    }
    if (patch.gpaRules) {
      next.gpaRules = normalizeGpaRules(patch.gpaRules, cur.gpaRules);
    } else if (patch.gradingScale) {
      next.gpaRules = migrateLegacyScaleToGpaRules(patch.gradingScale, cur.gpaRules);
    }
    delete next.gradingScale;

    if (patch.profileId && patch.profileId !== cur.profileId) {
      const p = getProfileById(patch.profileId);
      next.profileId = p.id;
      if (p.bellSchedule && !patch.bellSchedule) next.bellSchedule = deepClone(p.bellSchedule);
    }
    this.db.settings = next;
    if (patch.gpaRules || patch.courseOverrides) {
      this.recalculateLatestSnapshot();
    }
    this.save();
    return next;
  }

  updateSimulations(sims = {}) {
    this.db.simulations = sims && typeof sims === 'object' ? sims : {};
    this.save();
    return this.db.simulations;
  }

  addCustomTask(task = {}) {
    const item = {
      id: `manual_${Date.now()}`,
      courseId: task.courseId || '',
      courseName: task.courseName || '自定义',
      title: String(task.title || '').trim(),
      typeTag: task.typeTag || 'Formative',
      categoryName: task.categoryName || '',
      status: 'upcoming',
      dueDate: task.dueDate || null,
      score: null,
      maxScore: toNum(task.maxScore, 100) ?? 100,
      source: 'manual',
    };
    this.db.dataset.tasks = [item, ...(this.db.dataset.tasks || [])];
    this.save();
    return item;
  }

  toggleTaskDone(taskId, done) {
    this.db.settings.localDone = {
      ...(this.db.settings.localDone || {}),
      [taskId]: Boolean(done),
    };
    this.save();
    return this.db.settings.localDone;
  }

  updateInbox(ids, { read, starred }) {
    const set = new Set(ids);
    for (const item of [...(this.db.events || []), ...(this.db.dataset.messages || [])]) {
      if (!set.has(item.id)) continue;
      if (typeof read === 'boolean') item.read = read;
      if (typeof starred === 'boolean') item.starred = starred;
    }
    for (const task of this.db.dataset.tasks || []) {
      if (!task.teacherComment || !set.has(`comment:${task.id}`)) continue;
      if (typeof read === 'boolean') task.commentRead = read;
      if (typeof starred === 'boolean') task.commentStarred = starred;
    }
    this.save();
  }

  markEventsRead(ids = null) {
    this.updateInbox(ids ?? this.db.events.map(e => e.id), { read: true });
    return this.db.events;
  }

  loadSamplePreview() {
    const nowIso = new Date().toISOString();
    const sample = createSamplePreviewDataset();
    this.db.dataset = sample;
    this.db.simulations = {};
    this.db.events = [
      {
        id: 'sample_ev_1',
        type: 'category_graded',
        severity: 'positive',
        title: 'AP Chemistry 10 · Tests (Majors) 已更新',
        detail: '当前分类均分 91.00%（A · 权重 30%）',
        courseId: '10000101',
        createdAt: new Date(Date.now() - 3600000 * 5).toISOString(),
        read: false,
      },
      {
        id: 'sample_ev_2',
        type: 'new_task',
        severity: 'info',
        title: '新任务：Lab Report: Conservation of Momentum',
        detail: 'AP Physics I · 今日截止',
        courseId: '10000102',
        createdAt: new Date(Date.now() - 3600000 * 18).toISOString(),
        read: false,
      },
    ];
    this.db.snapshots = [
      { at: new Date(Date.now() - 86400000 * 28).toISOString(), weightedGpa: 4.18, unweightedGpa: 3.92, coursePercents: { '10000101': 92.4, '10000102': 90.8 } },
      { at: new Date(Date.now() - 86400000 * 21).toISOString(), weightedGpa: 4.22, unweightedGpa: 3.95, coursePercents: { '10000101': 93.1, '10000102': 91.2 } },
      { at: new Date(Date.now() - 86400000 * 14).toISOString(), weightedGpa: 4.25, unweightedGpa: 3.98, coursePercents: { '10000101': 93.5, '10000102': 91.8 } },
      { at: new Date(Date.now() - 86400000 * 7).toISOString(), weightedGpa: 4.28, unweightedGpa: 4.01, coursePercents: { '10000101': 93.8, '10000102': 92.1 } },
      { at: nowIso, weightedGpa: 4.31, unweightedGpa: 4.03, coursePercents: { '10000101': 94.0, '10000102': 92.4 } },
    ];
    this.db.lastSyncReport = {
      mode: 'sample_preview',
      syncedAt: nowIso,
      receivedAt: nowIso,
      courseCount: sample.courses.length,
      taskCount: sample.tasks.length,
      warnings: ['当前为非真实样例预览数据；通过扩展一键同步后会替换为真实健康报告。'],
      courses: sample.courses.map((c) => ({
        id: c.id,
        name: c.name,
        overallPercent: c.overallPercent ?? null,
        categoryCount: (c.categories || []).length,
        taskCount: sample.tasks.filter((t) => t.courseId === c.id).length,
        method: 'sample',
        note: '合成样例',
      })),
    };
    this.save();
    return this.db;
  }

  importTimetableIcs(icsText) {
    const emptyErr = '未在 .ics 中识别到有效课程时段（请确认导出的是含具体上课时间的课表日历）';
    if (typeof icsText !== 'string' || !icsText.trim()) {
      return { ok: false, error: emptyErr };
    }
    let parsed;
    try {
      parsed = parseIcsToTimetable(icsText, this.db.dataset.courses || []);
    } catch {
      return { ok: false, error: emptyErr };
    }
    const datedCount = Array.isArray(parsed?.datedEvents) ? parsed.datedEvents.length : 0;
    const slotCount = Array.isArray(parsed?.slots) ? parsed.slots.length : 0;
    if (datedCount === 0 && slotCount === 0) {
      return { ok: false, error: emptyErr };
    }
    this.db.dataset.timetable = normalizeTimetable({
      ...parsed,
      source: parsed.source || 'ics',
      updatedAt: new Date().toISOString(),
    }, this.db.settings?.bellSchedule);
    this.save();
    return {
      ok: true,
      timetable: this.db.dataset.timetable,
      stats: parsed.stats || {
        totalEvents: datedCount,
        timedClasses: datedCount,
      },
    };
  }

  saveManualTimetable(payload = {}) {
    const rawSlots = Array.isArray(payload?.slots) ? payload.slots : [];
    const rawDated = Array.isArray(payload?.datedEvents) ? payload.datedEvents : [];
    const slots = rawSlots.map(sanitizeTimetableSlot).filter(Boolean);
    const datedEvents = rawDated.map(sanitizeDatedEvent).filter(Boolean);
    const mode = payload?.mode === 'dated' || payload?.mode === 'weekly'
      ? payload.mode
      : (datedEvents.length > 0 ? 'dated' : 'weekly');
    this.db.dataset.timetable = normalizeTimetable({
      mode,
      source: 'manual',
      updatedAt: new Date().toISOString(),
      slots,
      datedEvents,
    }, this.db.settings?.bellSchedule);
    this.save();
    return { ok: true, timetable: this.db.dataset.timetable };
  }

  saveDiagnostic(report) {
    this.db.diagnostics = { ...report, savedAt: new Date().toISOString() };
    this.save();
    return this.db.diagnostics;
  }

  resetAll() {
    this.db = createDefaultDb();
    this.save();
    return this.db;
  }
}
