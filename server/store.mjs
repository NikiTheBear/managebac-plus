/**
 * 本地持久化存储与历史快照引擎（data/db.json — 严格被 .gitignore 忽略）
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PROFILE_ID, getProfileById } from '../profiles/index.js';
import { diffSnapshots } from '../shared/diff.js';
import { evaluatePortfolio } from '../shared/grading.js';
import { createSamplePreviewDataset } from '../shared/sample-data.js';

function createDefaultDb() {
  const profile = getProfileById(DEFAULT_PROFILE_ID);
  return {
    schemaVersion: 2,
    settings: {
      profileId: profile.id,
      schoolOrigin: profile.defaultOrigin,
      theme: 'system',
      useWeightedGpa: true,
      targetGpa: 4.3,
      gradingScale: JSON.parse(JSON.stringify(profile.gradingScale)),
      bellSchedule: JSON.parse(JSON.stringify(profile.bellSchedule)),
      attendanceWarningThreshold: 92,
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
      timetable: { slots: [] },
      attendance: { overallRate: null, present: 0, absent: 0, late: 0, excused: 0, byCourse: [] },
    },
    simulations: {},
    events: [],
    snapshots: [],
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
        return {
          ...base,
          ...parsed,
          settings: { ...base.settings, ...(parsed.settings || {}) },
          dataset: { ...base.dataset, ...(parsed.dataset || {}) },
        };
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

  /**
   * 接收来自浏览器扩展的增量/全量同步数据，记录历史快照并生成变动提醒
   */
  ingestSync(payload = {}) {
    const nowIso = new Date().toISOString();
    const isSwitchingFromNonLive = this.db.dataset.source !== 'live';
    const prev = isSwitchingFromNonLive
      ? { courses: [], tasks: [] }
      : JSON.parse(JSON.stringify(this.db.dataset));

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
        timetable: { slots: [] },
        attendance: { overallRate: null, present: 0, absent: 0, late: 0, excused: 0, byCourse: [] },
      }
      : JSON.parse(JSON.stringify(this.db.dataset));

    next.source = 'live';
    next.syncedAt = nowIso;
    if (payload.schoolName) next.schoolName = payload.schoolName;
    if (payload.schoolOrigin) {
      next.schoolOrigin = payload.schoolOrigin;
      this.db.settings.schoolOrigin = payload.schoolOrigin;
    }
    if (payload.semester) next.semester = payload.semester;

    // 合并课程（保留已有 categories / overallPercent，除非新数据非空）
    const courseMap = new Map((next.courses || []).map((c) => [c.id, c]));
    for (const c of payload.courses || []) {
      if (!c?.id) continue;
      const old = courseMap.get(c.id);
      if (!old) {
        courseMap.set(c.id, c);
      } else {
        courseMap.set(c.id, {
          ...old,
          ...c,
          name: c.name || old.name,
          rawName: c.rawName || old.rawName,
          code: c.code || old.code,
          track: c.track || old.track,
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
        taskMap.set(t.id, {
          ...old,
          ...t,
          dueDate: t.dueDate || old.dueDate,
          categoryName: t.categoryName || old.categoryName,
          typeTag: t.typeTag || old.typeTag,
          score: t.score !== null && t.score !== undefined ? t.score : old.score,
          maxScore: t.score !== null && t.score !== undefined ? (t.maxScore || old.maxScore) : old.maxScore,
          statusText: t.statusText || old.statusText,
          url: t.url || old.url,
        });
      }
    }
    next.tasks = Array.from(taskMap.values());

    if (payload.timetable?.slots?.length > 0) {
      next.timetable = payload.timetable;
    }
    if (payload.attendance && (payload.attendance.overallRate !== null || payload.attendance.present > 0 || payload.attendance.byCourse?.length > 0)) {
      next.attendance = payload.attendance;
    }

    const newEvents = isSwitchingFromNonLive ? [] : diffSnapshots(prev, next, nowIso);
    const evMap = new Map();
    for (const e of [...newEvents, ...(this.db.events || [])]) {
      if (e?.id && !evMap.has(e.id)) evMap.set(e.id, e);
    }
    this.db.events = Array.from(evMap.values()).slice(0, 120);
    this.db.dataset = next;

    // 写入历史 GPA / 课程分数快照（同一分钟内合并，避免刷屏）
    const portfolio = evaluatePortfolio(next.courses, this.db.settings, {});
    const minuteKey = nowIso.slice(0, 16);
    const coursePercents = {};
    for (const r of portfolio.results) {
      if (r.currentPercent !== null) coursePercents[r.course.id] = r.currentPercent;
    }
    const snap = {
      at: nowIso,
      minuteKey,
      weightedGpa: portfolio.weightedGpa,
      unweightedGpa: portfolio.unweightedGpa,
      coursePercents,
    };
    const snaps = this.db.snapshots || [];
    if (snaps.length > 0 && snaps[snaps.length - 1].minuteKey === minuteKey) {
      snaps[snaps.length - 1] = snap;
    } else if (portfolio.primaryGpa !== null) {
      snaps.push(snap);
    }
    this.db.snapshots = snaps.slice(-180);
    this.save();

    return {
      ok: true,
      syncedAt: nowIso,
      courseCount: next.courses.length,
      taskCount: next.tasks.length,
      newEventsCount: newEvents.length,
      weightedGpa: portfolio.weightedGpa,
      unweightedGpa: portfolio.unweightedGpa,
    };
  }

  updateSettings(patch = {}) {
    const cur = this.db.settings;
    const next = { ...cur, ...patch };
    if (patch.courseOverrides) {
      next.courseOverrides = { ...cur.courseOverrides, ...patch.courseOverrides };
    }
    if (patch.localDone) {
      next.localDone = { ...cur.localDone, ...patch.localDone };
    }
    if (patch.gradingScale) {
      next.gradingScale = { ...cur.gradingScale, ...patch.gradingScale };
    }
    if (patch.profileId && patch.profileId !== cur.profileId) {
      const p = getProfileById(patch.profileId);
      next.profileId = p.id;
      if (!patch.gradingScale) next.gradingScale = JSON.parse(JSON.stringify(p.gradingScale));
      if (p.bellSchedule && !patch.bellSchedule) next.bellSchedule = JSON.parse(JSON.stringify(p.bellSchedule));
    }
    this.db.settings = next;
    this.save();
    return next;
  }

  updateSimulations(sims = {}) {
    this.db.simulations = sims;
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
      maxScore: 100,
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

  markEventsRead(ids = null) {
    const set = Array.isArray(ids) ? new Set(ids) : null;
    this.db.events = (this.db.events || []).map((e) => (!set || set.has(e.id) ? { ...e, read: true } : e));
    this.save();
    return this.db.events;
  }

  loadSamplePreview() {
    this.db.dataset = createSamplePreviewDataset();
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
      { at: new Date(Date.now() - 86400000 * 28).toISOString(), weightedGpa: 4.18, unweightedGpa: 3.92, coursePercents: { '10000101': 92.4 } },
      { at: new Date(Date.now() - 86400000 * 21).toISOString(), weightedGpa: 4.22, unweightedGpa: 3.95, coursePercents: { '10000101': 93.1 } },
      { at: new Date(Date.now() - 86400000 * 14).toISOString(), weightedGpa: 4.25, unweightedGpa: 3.98, coursePercents: { '10000101': 93.5 } },
      { at: new Date(Date.now() - 86400000 * 7).toISOString(), weightedGpa: 4.28, unweightedGpa: 4.01, coursePercents: { '10000101': 93.8 } },
      { at: new Date().toISOString(), weightedGpa: 4.31, unweightedGpa: 4.03, coursePercents: { '10000101': 94.0 } },
    ];
    this.save();
    return this.db;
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
