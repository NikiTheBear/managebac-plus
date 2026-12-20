/**
 * 本地持久化存储与历史快照引擎（data/db.json — 严格被 .gitignore 忽略）
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PROFILE_ID, GPA_RULE_TEMPLATES, getProfileById } from '../profiles/index.js';
import { diffSnapshots } from '../shared/diff.js';
import { evaluatePortfolio, isRulesConfigured, toNum } from '../shared/grading.js';
import { createSamplePreviewDataset } from '../shared/sample-data.js';

const TRACK_KEYS = ['ap', 'preap', 'dd', 'cncc'];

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
        if (migrated) {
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
    const coursePercents = {};
    for (const r of portfolio.results) {
      if (r.currentPercent !== null && r.currentPercent !== undefined) {
        coursePercents[r.course.id] = r.currentPercent;
      }
    }

    const snaps = this.db.snapshots || [];
    if (snaps.length > 0) {
      const last = snaps[snaps.length - 1];
      snaps[snaps.length - 1] = {
        ...last,
        weightedGpa: portfolio.weightedGpa,
        unweightedGpa: portfolio.unweightedGpa,
        coursePercents: { ...(last.coursePercents || {}), ...coursePercents },
      };
    } else if (portfolio.primaryGpa !== null || Object.keys(coursePercents).length > 0) {
      snaps.push({
        at: nowIso,
        minuteKey: nowIso.slice(0, 16),
        weightedGpa: portfolio.weightedGpa,
        unweightedGpa: portfolio.unweightedGpa,
        coursePercents,
      });
    }
    this.db.snapshots = snaps.slice(-180);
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
        timetable: { slots: [] },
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
          maxScore: t.score !== null && t.score !== undefined ? (t.maxScore ?? old.maxScore) : (t.maxScore ?? old.maxScore),
          statusText: t.statusText || old.statusText,
          teacherComment: t.teacherComment ?? old.teacherComment,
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

    // 保存真实同步报告（lastSyncReport）
    if (payload.syncReport && typeof payload.syncReport === 'object') {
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

    // 写入历史 GPA / 课程分数快照（同一分钟内合并，避免刷屏）
    const portfolio = evaluatePortfolio(next.courses, this.db.settings, {});
    const minuteKey = nowIso.slice(0, 16);
    const coursePercents = {};
    for (const r of portfolio.results) {
      if (r.currentPercent !== null && r.currentPercent !== undefined) {
        coursePercents[r.course.id] = r.currentPercent;
      }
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
    } else if (portfolio.primaryGpa !== null || Object.keys(coursePercents).length > 0) {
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

  markEventsRead(ids = null) {
    const set = Array.isArray(ids) ? new Set(ids) : null;
    this.db.events = (this.db.events || []).map((e) => (!set || set.has(e.id) ? { ...e, read: true } : e));
    this.save();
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
