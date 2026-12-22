/**
 * ManageBac+ 独立本地 Web 工作台
 * 零框架、零构建依赖，直接从本地 API (/api/state + SSE /api/stream) 同步状态并调用 /shared/* 引擎。
 */
import { classifyTaskBucket, isNotAssessed, parseDueMs } from '/shared/diff.js';
import { taskCollections, taskKind, getTimelineBucket } from '/shared/tasks.js';
import { TRACK_LABELS, courseTrack } from '/shared/courses.js';
import { buildInbox, schoolLink } from '/shared/inbox.js';
import { renderInbox } from './inbox.js';
import {
  computeWeightedPoint,
  evaluatePortfolio,
  getSortedBands,
  isRulesConfigured,
  roundTo,
  roundWithMode,
  scoreToBand,
  solveRequiredFinal,
  toNum,
} from '/shared/grading.js';
import { buildWeekTimetable, resolveClassNow, summarizeAttendance } from '/shared/schedule.js';
import { exportTasksToIcs } from '/shared/ical.js';
import { buildTaskGradeHistory } from '/shared/trends.js';

let appState = null;
const IS_EXTENSION_RUNTIME = Boolean(globalThis.chrome?.runtime?.id && location.protocol === 'chrome-extension:');
let storageListenerRegistered = false;
let sseSource = null;

// TAB_META must stay declared before ui, since parseRoute reads it.
const TAB_META = {
  home: ['首页', '总绩点、各科 GPA 统计图与自定义小时窗口最新消息'],
  gpa: ['GPA 与算分', '查看各科成绩，模拟期末分数对 GPA 的影响'],
  course: ['科目详情', '本课作业、消息与成绩模拟'],
  messages: ['消息中心', '汇总学校通知、班级消息和作业反馈。已读和收藏只保存在本机。'],
  tasks: ['作业与 DDL', '点击统计卡筛选任务，按截止时间查看作业'],
  schedule: ['智能课表', '今日与明日轮换雷达、周课表视图与一键导入/排课'],
  history: ['成绩趋势', '按日追踪总 GPA 与每门学科的总评、Major、Minor 曲线'],
  'gpa-rules': ['课程体系与 GPA 规则', '选择 AP / A-Level / IB DP 课程体系，核对分界线与绩点，实时试算并支持 JSON 导入导出分享'],
};

const ui = {
  ...parseRoute(location.hash),
  homeMsgFilter: 'all',
  homeChartSort: 'gpa',
  inbox: { kind: '', mode: 'all', query: '', selected: '', mobileOpen: false, scroll: 0 },
  customTargetPct: {},
  nonGpaExpanded: true,
  taskView: 'timeline',
  taskDayFilter: null,
  taskWeekOnly: false,
  pressureOpen: globalThis.innerWidth > 860,
  taskCourse: 'all',
  taskQuickFilter: 'all',
  taskQuery: '',
  addTaskOpen: false,
  calOffset: 0,
  historyMode: 'gpa',
  historyCourseId: null,
  historyRange: 'all',
  historyFeedOpen: false,
  scheduleWeekOffset: 0,
  ttImportOpen: false,
  ttEditOpen: false,
  schedSettingsOpen: false,
  rulesDraft: null,
  rulesScale: '',
  ruleOverrides: {},
  rulesTargetGpa: null,
  rulesUseWeighted: true,
  rulesDirty: false,
  activeTplKey: null,
  sseConnected: false,
  ssePendingUpdate: false,
};

const DEFAULT_NOTIFY_UI = {
  enabled: true,
  classReminder: true,
  classMode: 'break',
  leadMinutes: 5,
  messageAlert: true,
  gradeAlert: true,
};

const notifyUi = {
  loaded: false,
  loading: false,
  config: null,
  clock: null,
  nextReminder: null,
};

const WD_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

const GRADE_EVENT_TYPES = new Set([
  'course_overall_changed',
  'category_graded',
  'new_grade',
  'grade_changed',
  'new_comment',
]);

const TPL_META = [
  { key: 'bnds_ref_43', title: 'BNDS 官方 4.3 (无加权 · .5进位)', desc: 'AP/DD: A+ 95=4.3 …；CNCC 2026–27: A* 94.5=4.3 / A 89.5=4.15 / A- 84.5=4.0 / B 69.5=3.0 / C 59.5=2.0' },
  { key: 'alevel_40', title: 'A-Level · 4.0 制', desc: 'AL / AS / IGCSE · A*–U 等级或百分比' },
  { key: 'ibdp_7', title: 'IB DP · 7 分制', desc: 'HL / SL · 1–7 分，默认排除 CAS、EE、TOK' },
  { key: 'blank_custom', title: '空白填空模板', desc: '全部留空，按学校手册逐项填写' },
  { key: 'us_40', title: '美高标准 4.0', desc: 'AP +1.0 / PreAP +0.5 · 经典 4.0' },
  { key: 'table_example', title: '独立加权表范例', desc: '每档位独立配置各轨道加权绩点' },
];

/* ==================== Subject Color Identity Engine ==================== */
const FALLBACK_PALETTES = [
  { accent: '#3f7fd9', accent2: '#6da3f2', icon: '📚' },
  { accent: '#c65b8a', accent2: '#e086ae', icon: '✨' },
  { accent: '#2f8f7e', accent2: '#57a894', icon: '🔬' },
  { accent: '#c98a2e', accent2: '#e3ab57', icon: '💡' },
  { accent: '#7656b8', accent2: '#9a86e8', icon: '🧭' },
  { accent: '#2c7f9c', accent2: '#4f9fc4', icon: '🎯' },
  { accent: '#c1552f', accent2: '#e27755', icon: '📝' },
  { accent: '#4b8a5a', accent2: '#73b286', icon: '🌟' },
];

function hexToRgba(hex, alpha) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return `rgba(200, 67, 50, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function makeSubjectTheme(accent, accent2, icon) {
  return {
    accent,
    accent2,
    soft: hexToRgba(accent, 0.12),
    border: hexToRgba(accent, 0.34),
    gradient: `linear-gradient(135deg, ${accent}, ${accent2})`,
    icon,
  };
}

function getSubjectTheme(courseName = '', track = '') {
  const s = `${courseName || ''} ${track || ''}`.toLowerCase();
  // 十一配色：红砖朱红 / 晴空蓝 / 暖金 / 青绿 / 绛紫 / 玫红，明暗两套主题通用
  if (/chem|化学/.test(s)) return makeSubjectTheme('#2f8f7e', '#57a894', '🧪');
  if (/phys|物理/.test(s)) return makeSubjectTheme('#2c7f9c', '#4f9fc4', '⚡');
  if (/\bcs\b|computer|tech|comp\s*sci|program|coding|信息|编程|计算机/.test(s)) return makeSubjectTheme('#c98a2e', '#e3ab57', '💻');
  if (/calc|math|stat|alg|geom|微积分|数学|统计/.test(s)) return makeSubjectTheme('#3f7fd9', '#6da3f2', '📐');
  if (/eng|lit|lang|writing|composition|英语|英文|文学/.test(s)) return makeSubjectTheme('#7656b8', '#9a86e8', '📖');
  if (/art|music|drama|visual|choir|band|theatre|theater|film|美术|艺术|音乐|戏剧|视觉/.test(s)) return makeSubjectTheme('#c65b8a', '#e086ae', '🎨');
  if (/chin|mandarin|语文|中文|汉语/.test(s)) return makeSubjectTheme('#c84332', '#e26b59', '🏮');
  if (/geo|hist|econ|social|psych|gov|pol|global|地理|历史|经济|政治|心理/.test(s)) return makeSubjectTheme('#4b8a5a', '#73b286', '🌍');
  if (/bio|anatomy|env|生物/.test(s)) return makeSubjectTheme('#3f8f5a', '#67b07e', '🧬');
  if (/\bpe\b|sport|phys\s*ed|health|gym|体育/.test(s)) return makeSubjectTheme('#4f8fe8', '#7fb3fa', '🏃');

  const key = String(courseName || track || 'course').trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  const p = FALLBACK_PALETTES[Math.abs(hash) % FALLBACK_PALETTES.length];
  return makeSubjectTheme(p.accent, p.accent2, p.icon);
}

function subjectStyleVars(theme) {
  return `--subj-accent:${theme.accent};--subj-accent2:${theme.accent2};--subj-soft:${theme.soft};--subj-border:${theme.border};--subj-gradient:${theme.gradient};`;
}

/* ==================== Common Helpers ==================== */
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const safeUrl = (u) => {
  try {
    const p = new URL(String(u || ''));
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.toString() : '';
  } catch {
    return '';
  }
};

function toLocalDayKey(input = new Date()) {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getTodayDayKey() {
  const raw = appState?.todayDayKey;
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    return raw.trim();
  }
  return toLocalDayKey(new Date());
}

function parseDayKeyLocal(dayKey) {
  const m = String(dayKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function fmtDaySlash(dayKey) {
  return String(dayKey || '').replace(/-/g, '/');
}

function fmtDayShort(dayKey) {
  return String(dayKey || '').length >= 10 ? String(dayKey).slice(5).replace('-', '/') : String(dayKey || '');
}

function isDateLikeLabel(s) {
  const v = String(s || '').trim();
  if (!v) return true;
  return /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s*\d{1,2}(?:[,\s]+\d{2,4})?$/i.test(v)
    || /^\d{1,4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?$/.test(v)
    || /^\d{1,2}\s*月\s*\d{1,2}\s*日?$/.test(v);
}

function shortCourseName(name = '', max = 20) {
  const clean = String(name || '').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

function isTaskActive(task, localDoneMap = {}, now = new Date()) {
  if (!task) return false;
  return classifyTaskBucket(task, localDoneMap, now) !== 'done';
}

function formatRichCountdown(isoDate, todayKey = getTodayDayKey(), now = new Date()) {
  if (!isoDate) return { text: '待定', level: 'muted' };
  const d = new Date(parseDueMs(isoDate));
  if (Number.isNaN(d.getTime())) return { text: '待定', level: 'muted' };
  const diffMs = d.getTime() - now.getTime();
  if (diffMs < 0) return { text: '🔥 已逾期', level: 'danger' };
  const taskKey = toLocalDayKey(d);
  const wd = `周${WD_NAMES[d.getDay()]}`;
  const hrs = Math.max(1, Math.round(diffMs / 3600000));
  if (taskKey === todayKey) {
    if (diffMs < 3600000) return { text: `🔥 ${Math.max(1, Math.round(diffMs / 60000))} 分后`, level: 'danger' };
    return { text: '🔥 今天截止', level: 'danger' };
  }
  const tStart = parseDayKeyLocal(todayKey).getTime();
  const dStart = parseDayKeyLocal(taskKey).getTime();
  const dayDiff = Math.round((dStart - tStart) / 86400000);
  if (dayDiff === 1) return { text: `明天 ${wd} · 剩 ${hrs}h`, level: 'warn' };
  if (dayDiff <= 3) return { text: `${dayDiff} 天后 · ${wd}`, level: 'warn' };
  if (dayDiff <= 7) return { text: `${dayDiff} 天后 · ${wd}`, level: 'info' };
  return { text: `${fmtDayShort(taskKey)} ${wd}`, level: 'muted' };
}

function formatDueWithWeekday(task) {
  const isoDate = task?.dueDate;
  if (!isoDate) return '未定';
  const d = new Date(parseDueMs(isoDate));
  if (Number.isNaN(d.getTime())) return '未定';
  const day = fmtDayShort(toLocalDayKey(d));
  const wd = `周${WD_NAMES[d.getDay()]}`;
  const hh = d.getHours();
  const mm = d.getMinutes();
  const showTime = Boolean(task?.dueTimeExplicit) || !((hh === 0 && mm === 0) || (hh === 23 && mm === 59));
  return showTime ? `${day} ${wd} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : `${day} ${wd}`;
}

function inferTaskKindLabel(title = '') {
  const t = String(title || '').toLowerCase();
  if (/\blab\b|experiment|实验/.test(t)) return '实验任务';
  if (/\bquiz\b|小测/.test(t)) return '随堂小测';
  if (/\b(test|exam|midterm|final)\b|考试|测验|期中|期末/.test(t)) return '测验考试';
  if (/\b(essay|writing|paper|draft|reflection)\b|论文|写作|作文/.test(t)) return '论文写作';
  if (/\b(project|poster|presentation|slides|video)\b|项目|展示|演讲/.test(t)) return '项目展示';
  if (/\b(hw|homework|worksheet|practice|workbook|reading)\b|p\d+q|作业|练习/.test(t)) return '课后作业';
  return '课程任务';
}

function resolveTaskCategoryWeight(task, course) {
  const direct = toNum(task?.categoryWeight, null);
  if (direct !== null && direct > 0) return direct;
  const catName = String(task?.categoryName || '').trim().toLowerCase();
  if (!catName || !Array.isArray(course?.categories)) return null;
  const exact = course.categories.find((c) => String(c.name || '').trim().toLowerCase() === catName);
  if (exact && toNum(exact.weight, null) > 0) return toNum(exact.weight, null);
  if (catName.length >= 3) {
    const fuzzy = course.categories.find((c) => {
      const n = String(c.name || '').trim().toLowerCase();
      return n.length >= 3 && (n.includes(catName) || catName.includes(n));
    });
    if (fuzzy && toNum(fuzzy.weight, null) > 0) return toNum(fuzzy.weight, null);
  }
  return null;
}

function isHighSignalGradeEvent(ev) {
  if (!ev) return false;
  if (ev.category === 'grade') return true;
  return GRADE_EVENT_TYPES.has(ev.type);
}

function getEventDeltaPill(ev) {
  const hay = `${ev.detail || ''} ${ev.title || ''}`;
  const arrowMatch = hay.match(/(\d+(?:\.\d+)?%?\s*→\s*\d+(?:\.\d+)?%?)/);
  if (arrowMatch) {
    const cls = ev.severity === 'positive' ? 'pill-positive' : (ev.severity === 'warning' ? 'pill-warn' : 'pill-info');
    return { text: arrowMatch[1].replace(/\s+/g, ' '), cls };
  }
  if (ev.type === 'new_grade') return { text: '新评分', cls: 'pill-positive' };
  if (ev.type === 'category_graded') return { text: '分类出分', cls: 'pill-positive' };
  if (ev.type === 'new_comment') return { text: '教师评语', cls: 'pill-info' };
  if (ev.type === 'course_overall_changed') return { text: '总评变动', cls: ev.severity === 'positive' ? 'pill-positive' : 'pill-warn' };
  if (ev.type === 'grade_changed') return { text: '成绩变动', cls: ev.severity === 'positive' ? 'pill-positive' : 'pill-warn' };
  return { text: '成绩动态', cls: 'pill-accent' };
}

const EXT_LINK_SVG = '<svg class="cmd-ext-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></svg>';

function deepClone(v) {
  return JSON.parse(JSON.stringify(v));
}

function chartCourseLabel(name = '') {
  let clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '课程';
  clean = clean.replace(/^HS\s+/i, '').trim();
  const isAp = /^AP\s+/i.test(clean);
  const isPreAp = /^Pre[-\s]?AP\s+/i.test(clean);
  const apPrefix = isAp ? 'AP ' : (isPreAp ? 'PreAP ' : '');
  const body = clean.replace(/^(?:AP|Pre[-\s]?AP)\s+/i, '').trim();

  if (/^visual\s+arts?\b/i.test(body)) {
    const gr = body.match(/\b(\d{1,2})\b/);
    return gr ? `Art ${gr[1]}` : 'Art';
  }
  if (/^computer\s*science\s*a\b/i.test(body) || /^csa\b/i.test(body)) return `${apPrefix}CSA`;
  if (/^computer\s*science\s*principles?\b/i.test(body) || /^csp\b/i.test(body)) return `${apPrefix}CSP`;
  if (/^chem(?:istry)?\b/i.test(body)) return `${apPrefix}Chem`;
  if (/^phys(?:ics)?\b/i.test(body)) return `${apPrefix}Phys`;
  if (/^calc(?:ulus)?\b/i.test(body)) return `${apPrefix}Calc`;
  if (/^eng(?:lish)?\b/i.test(body)) return `${apPrefix}Eng`;
  if (/^chinese\b/i.test(body)) return `${apPrefix}Chinese`;
  if (/^geography\b/i.test(body)) return `${apPrefix}Geography`;
  if (/^bio(?:logy)?\b/i.test(body)) return `${apPrefix}Bio`;
  if (/^stat(?:istics)?\b/i.test(body)) return `${apPrefix}Stats`;
  if (/^econ(?:omics)?\b/i.test(body)) return `${apPrefix}Econ`;
  if (/^psych(?:ology)?\b/i.test(body)) return `${apPrefix}Psych`;
  if (/^pre[-\s]?calc(?:ulus)?\b/i.test(body)) return 'PreCalc';

  const stripped = clean.replace(/\s+(?:G?\d{1,2}|I{1,3})$/i, '').trim();
  return shortCourseName(stripped || clean, 9);
}

function formatRelativeAgo(iso, nowMs = Date.now()) {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffMs = Math.max(0, nowMs - ts);
  if (diffMs < 60000) return '刚刚';
  if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)} 分钟前`;
  if (diffMs < 86400000) return `${Math.floor(diffMs / 3600000)} 小时前`;
  return `${Math.floor(diffMs / 86400000)} 天前`;
}

function describeEventMeta(ev) {
  switch (ev?.type) {
    case 'new_grade':
      return { label: '🎉 新出分', cls: 'pill-positive', isGrade: true };
    case 'course_overall_changed':
      return { label: '📈 总评变动', cls: ev.severity === 'positive' ? 'pill-positive' : 'pill-warn', isGrade: true };
    case 'category_graded':
      return { label: '🏷 板块出分', cls: 'pill-positive', isGrade: true };
    case 'grade_changed':
      return { label: '✏️ 成绩调整', cls: ev.severity === 'positive' ? 'pill-positive' : 'pill-warn', isGrade: true };
    case 'new_comment':
      return { label: '💬 老师评语', cls: 'pill-info', isGrade: true };
    case 'new_task':
      return { label: '📌 新作业', cls: 'pill-violet', isGrade: false };
    case 'due_changed':
      return { label: '⏰ DDL 改期', cls: 'pill-warn', isGrade: false };
    case 'task_status_changed':
      return { label: '✅ 状态更新', cls: 'pill-accent', isGrade: false };
    default: {
      const isGrade = isHighSignalGradeEvent(ev);
      return {
        label: isGrade ? '📊 成绩动态' : '🔔 课程更新',
        cls: isGrade ? 'pill-positive' : 'pill-accent',
        isGrade,
      };
    }
  }
}

function normalizeTab(raw) {
  if (Object.hasOwn(TAB_META, raw)) return raw;
  if (raw === '' || raw === 'overview') return 'home';
  if (raw === 'courses') return 'gpa';
  if (raw === 'profiles') return 'schedule';
  return 'gpa';
}

function parseRoute(hash = '') {
  const [raw, param = ''] = hash.replace(/^#/, '').split('/');
  const tab = normalizeTab(raw);
  let id = '';
  try { id = decodeURIComponent(param); } catch { /* malformed bookmark */ }
  return { tab, selectedCourseId: tab === 'course' ? id : '', inboxCourse: tab === 'messages' ? id : '' };
}

const courseHref = id => `#course/${encodeURIComponent(id)}`;

function nullableInputNum(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function fmtInputVal(v) {
  return v === null || v === undefined ? '' : String(v);
}

function fmtPct(val, rules, suffix = '%') {
  const n = toNum(val, null);
  if (n === null) return '—';
  const digits = rules?.precision === 3 ? 3 : 2;
  const mode = rules?.rounding === 'truncate' ? 'truncate' : 'round';
  return `${roundWithMode(n, digits, mode).toFixed(digits)}${suffix}`;
}

function fmtGpa(val, rules) {
  const n = toNum(val, null);
  if (n === null) return '—';
  const digits = rules?.gpaPrecision === 2 ? 2 : 3;
  const mode = rules?.rounding === 'truncate' ? 'truncate' : 'round';
  return roundWithMode(n, digits, mode).toFixed(digits);
}

function fmtDeltaGpa(delta, rules) {
  const n = toNum(delta, null);
  if (n === null) return '';
  const digits = rules?.gpaPrecision === 2 ? 2 : 3;
  const rounded = roundWithMode(n, digits, rules?.rounding === 'truncate' ? 'truncate' : 'round');
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}`;
}

function statusBadge(status) {
  if (status === 'secured') return ['pill-positive', '已稳拿'];
  if (status === 'achievable') return ['pill-accent', '可达成'];
  if (status === 'stretch') return ['pill-warn', '需冲刺'];
  if (status === 'unreachable') return ['pill-danger', '超 100%'];
  return ['', '—'];
}

function fmtReq(req, rules) {
  if (!req || req.requiredPercent === null || req.requiredPercent === undefined) return '—';
  if (req.status === 'secured') return '≤ 0%';
  return fmtPct(req.requiredPercent, rules);
}

function coursePointOf(res, portfolio, settings) {
  if (!res) return null;
  if (portfolio?.isUnweightedMode || settings?.useWeightedGpa === false) {
    return res.unweightedPoint ?? null;
  }
  return res.weightedPoint ?? res.unweightedPoint ?? null;
}

function hasCourseSim(simObj) {
  if (!simObj || typeof simObj !== 'object') return false;
  return (
    simObj.finalExamPercent != null
    || Boolean(simObj.categoryOverrides && Object.keys(simObj.categoryOverrides).length > 0)
    || simObj.otherAssumePercent != null
    || (Array.isArray(simObj.hypotheticalTasks) && simObj.hypotheticalTasks.length > 0)
  );
}

function isValidTimetableItem(item) {
  if (!item || typeof item !== 'object' || !item.courseName) return false;
  const name = String(item.courseName).trim();
  if (name.length < 2 || /^\d+$/.test(name) || /^\d{1,2}[:/-]\d{1,2}$/.test(name)) return false;
  const periodStr = item.period !== '' && item.period !== null && item.period !== undefined
    ? String(item.period).trim()
    : '';
  if (periodStr && /^\d+$/.test(periodStr) && Number(periodStr) > 15 && !item.start) return false;
  return true;
}

function formatSlotRoom(room) {
  const clean = String(room ?? '').trim();
  if (!clean) return '未标教室';
  if (/^[A-Za-z]?\d{2,4}[A-Za-z]?$/.test(clean)) return `教室 ${clean}`;
  return clean;
}

function formatSlotTeacher(teacher) {
  return String(teacher ?? '')
    .replace(/\S+@\S+/g, '')
    .replace(/\(\s*\)|\[\s*\]|<\s*>/g, '')
    .replace(/^[\s,;|·–—/-]+|[\s,;|·–—/-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripFinalSims(simulations = {}) {
  const out = {};
  for (const [k, v] of Object.entries(simulations || {})) {
    if (!v || typeof v !== 'object') continue;
    const copy = { ...v };
    delete copy.finalExamPercent;
    out[k] = copy;
  }
  return out;
}

function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

function downloadBlobFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function downloadDeadlinesIcs() {
  const ics = exportTasksToIcs(appState?.dataset?.tasks || [], 'ManageBac+ Deadlines');
  downloadBlobFile(ics, 'managebac-deadlines.ics', 'text/calendar;charset=utf-8');
}

function sendExtensionMessage(message) {
  return new Promise((resolve) => {
    if (!IS_EXTENSION_RUNTIME) {
      resolve({ ok: false, reason: 'not_extension_runtime' });
      return;
    }
    try {
      globalThis.chrome.runtime.sendMessage(message, (res) => {
        const err = globalThis.chrome.runtime?.lastError;
        if (err) resolve({ ok: false, reason: err.message || 'extension_message_failed' });
        else resolve(res || { ok: false });
      });
    } catch (err) {
      resolve({ ok: false, reason: err?.message || 'extension_message_failed' });
    }
  });
}

function manageBacOriginPatterns() {
  const origin = appState?.settings?.schoolOrigin;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'https:' && /(^|\.)managebac\.(?:cn|com)$/i.test(parsed.hostname)) {
      return [`${parsed.origin}/*`];
    }
  } catch { /* fall through to the declared host patterns */ }
  return ['https://*.managebac.cn/*', 'https://*.managebac.com/*'];
}

function requestManageBacHostAccess() {
  return new Promise((resolve) => {
    if (!IS_EXTENSION_RUNTIME || !globalThis.chrome?.permissions?.request) {
      resolve(true);
      return;
    }
    try {
      globalThis.chrome.permissions.request({ origins: manageBacOriginPatterns() }, (granted) => {
        const err = globalThis.chrome.runtime?.lastError;
        resolve(!err && Boolean(granted));
      });
    } catch {
      resolve(false);
    }
  });
}

async function api(path, options = {}) {
  if (IS_EXTENSION_RUNTIME) {
    return new Promise((resolve) => {
      try {
        let body = options.body;
        if (typeof body === 'string') {
          try { body = JSON.parse(body); } catch { /* keep raw string */ }
        }
        globalThis.chrome.runtime.sendMessage(
          {
            type: 'WORKBENCH_API',
            method: options.method || 'GET',
            pathname: path,
            body,
          },
          (res) => {
            const err = globalThis.chrome.runtime?.lastError;
            if (err) {
              resolve({ ok: false, error: err.message || 'extension_api_failed' });
              return;
            }
            resolve(res?.data ?? { ok: false, error: res?.reason || 'extension_api_failed' });
          },
        );
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'extension_api_failed' });
      }
    });
  }
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body !== undefined
      ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body))
      : undefined,
  });
  const data = await r.json().catch(() => ({ ok: false, error: `http_${r.status}` }));
  if (!r.ok && data.ok !== false) return { ok: false, error: `http_${r.status}` };
  return data;
}

function syncRulesDraftFromState() {
  if (!appState?.settings) return;
  ui.rulesDraft = deepClone(appState.settings.gpaRules || { name: '自定义规则', bands: [], tracks: {} });
  ui.rulesScale = '';
  ui.ruleOverrides = {};
  ui.rulesTargetGpa = toNum(appState.settings.targetGpa, 4.0);
  ui.rulesUseWeighted = appState.settings.useWeightedGpa !== false;
  ui.rulesDirty = false;
  ui.activeTplKey = Object.entries(appState.gpaRuleTemplates || {}).find(([, template]) =>
    template.profileId === ui.rulesDraft.profileId && template.name === ui.rulesDraft.name)?.[0] || null;
}

async function loadState({ forceResetDraft = false, silent = false } = {}) {
  const next = await api('/api/state');
  if (!next || next.ok === false) {
    if (!silent) {
      toast(IS_EXTENSION_RUNTIME ? '读取扩展本地数据失败，请刷新页面或检查扩展状态' : '读取本地服务失败，请确认服务已启动');
    }
    return;
  }
  const activeId = document.activeElement?.id;
  const searchActive = activeId === 't-q' || activeId === 'inbox-query';
  const caretStart = searchActive ? document.activeElement.selectionStart : null;
  const caretEnd = searchActive ? document.activeElement.selectionEnd : null;

  appState = next;
  ui.ssePendingUpdate = false;
  if (forceResetDraft || !ui.rulesDraft || !ui.rulesDirty) {
    syncRulesDraftFromState();
  }
  render();

  if (searchActive) {
    const qEl = document.getElementById(activeId);
    if (qEl) {
      qEl.focus({ preventScroll: true });
      if (caretStart !== null) {
        qEl.setSelectionRange(caretStart, caretEnd ?? caretStart);
      }
    }
  }
}

async function patchSettings(patch) {
  const res = await api('/api/settings', { method: 'PATCH', body: patch });
  if (res.ok) {
    appState.settings = res.settings;
    if (!ui.rulesDirty && patch.gpaRules) syncRulesDraftFromState();
    render();
    return true;
  }
  toast(`保存设置失败：${res.error || '未知错误'}`);
  return false;
}

async function updateInbox(ids, patch) {
  if (!ids.length) return;
  try {
    const res = await api('/api/inbox', { method: 'PATCH', body: { ids, ...patch } });
    if (!res.ok) throw Error();
    await loadState({ silent: true });
    if (ids.length > 1) toast(`已在本机将 ${ids.length} 条消息标为已读`);
  } catch {
    toast('未能保存消息状态，请检查本地服务');
  }
}

async function saveSims() {
  const res = await api('/api/simulations', { method: 'PATCH', body: appState.simulations });
  if (!res.ok) toast('保存模拟状态失败');
}

function showRoute() {
  const route = parseRoute(location.hash);
  if (route.tab === 'messages' && route.inboxCourse !== ui.inboxCourse) {
    Object.assign(ui.inbox, { mode: 'all', kind: '', query: '', selected: '', mobileOpen: false, scroll: 0 });
  }
  Object.assign(ui, route);
  if (ui.tab === 'gpa-rules' && !ui.rulesDraft) syncRulesDraftFromState();
  render();
  const returnId = history.state?.focusCourse;
  const card = returnId && document.querySelector(`[data-pick-course="${CSS.escape(returnId)}"]`);
  (card || document.getElementById('page-title'))?.focus({ preventScroll: true });
  window.scrollTo(0, history.state?.scrollY ?? 0);
}

function goTab(path, { replace = false } = {}) {
  const hash = `#${path.replace(/^#/, '')}`;
  if (replace || location.hash === hash) {
    history.replaceState({ ...history.state, scrollY: 0 }, '', hash);
  } else {
    const dest = parseRoute(hash);
    history.replaceState({ ...history.state, scrollY: window.scrollY, focusCourse: dest.selectedCourseId }, '');
    history.pushState({ fromOverview: ui.tab === 'gpa' && dest.tab === 'course' }, '', hash);
  }
  showRoute();
}

/* ==================== SSE 实时推送 ==================== */
function updateSseIndicator() {
  const dot = document.getElementById('sse-dot');
  const lbl = document.getElementById('sse-label');
  if (!dot || !lbl) return;
  dot.classList.toggle('on', ui.sseConnected);
  if (IS_EXTENSION_RUNTIME) {
    lbl.textContent = '扩展本地直连 · 实时同步';
  } else {
    lbl.textContent = ui.sseConnected ? '实时同步通道已连接' : '实时通道重连中…';
  }
}

function connectSse() {
  if (IS_EXTENSION_RUNTIME) {
    ui.sseConnected = true;
    updateSseIndicator();
    if (!storageListenerRegistered && globalThis.chrome?.storage?.onChanged) {
      storageListenerRegistered = true;
      globalThis.chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes?.mbp_db_rev) return;
        if (ui.tab === 'gpa-rules' && ui.rulesDirty) {
          ui.ssePendingUpdate = true;
          renderBanners();
          return;
        }
        loadState({ forceResetDraft: false, silent: true });
      });
    }
    return;
  }
  if (sseSource) {
    try { sseSource.close(); } catch { /* ignore */ }
  }
  try {
    sseSource = new EventSource('/api/stream');
    sseSource.addEventListener('open', () => {
      ui.sseConnected = true;
      updateSseIndicator();
    });
    sseSource.addEventListener('error', () => {
      ui.sseConnected = false;
      updateSseIndicator();
    });
    sseSource.addEventListener('state_updated', () => {
      if (ui.tab === 'gpa-rules' && ui.rulesDirty) {
        ui.ssePendingUpdate = true;
        renderBanners();
        return;
      }
      loadState({ silent: true });
    });
  } catch {
    ui.sseConnected = false;
    updateSseIndicator();
  }
}

function isGpaSetupCompleted(settings) {
  return Boolean(settings?.gpaRulesCompleted && isRulesConfigured(settings?.gpaRules).configured);
}

/* ==================== 壳层与横幅 ==================== */
function renderBanners() {
  if (!appState) return;
  const { settings, dataset } = appState;
  const sourceBanner = document.getElementById('source-banner');
  const rulesBanner = document.getElementById('rules-banner');
  const sseBanner = document.getElementById('sse-banner');

  if (dataset.source === 'sample') {
    sourceBanner.classList.remove('hidden');
    sourceBanner.innerHTML = `
      <span><strong>合成样例预览</strong> · 同步课程后切换为你的数据</span>
      <div class="row">
        <button class="btn btn-xs" id="banner-clear" type="button">清空样例</button>
      </div>
    `;
    sourceBanner.querySelector('#banner-clear')?.addEventListener('click', async () => {
      await api('/api/reset', { method: 'POST' });
      toast('已清空预览样例');
      loadState({ forceResetDraft: true });
    });
  } else {
    sourceBanner.classList.add('hidden');
  }

  const rulesStatus = isRulesConfigured(settings.gpaRules);
  const setupCompleted = isGpaSetupCompleted(settings);
  const rulesDot = document.getElementById('nav-rules-dot');
  if (rulesDot) rulesDot.classList.toggle('hidden', setupCompleted && !ui.rulesDirty);

  if (!rulesStatus.configured && ['gpa', 'course'].includes(ui.tab)) {
    rulesBanner.classList.remove('hidden');
    rulesBanner.innerHTML = `
      <span>当前 GPA 规则尚未填写完整（缺少 <strong>${rulesStatus.missingCount}</strong> 项边界或绩点）。百分比均分与期末分数反推仍可正常使用；补全规则后立即解锁 GPA 计算。</span>
      <button class="btn btn-xs btn-primary" id="banner-go-rules" type="button">去配置 GPA 规则</button>
    `;
    rulesBanner.querySelector('#banner-go-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  } else if (!setupCompleted && ui.tab === 'gpa') {
    rulesBanner.classList.remove('hidden');
    rulesBanner.innerHTML = `
      <span>请先选择 AP、A-Level 或 IB DP 课程体系，再核对学校的换算规则。</span>
      <button class="btn btn-xs btn-primary" id="banner-go-rules" type="button">去配置 GPA 规则</button>
    `;
    rulesBanner.querySelector('#banner-go-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  } else {
    rulesBanner.classList.add('hidden');
  }

  if (ui.ssePendingUpdate) {
    sseBanner.classList.remove('hidden');
    sseBanner.innerHTML = `
      <span>后台已收到新的本地数据变更。为避免覆盖你正在编辑的 GPA 规则草稿，页面暂未自动重载。</span>
      <button class="btn btn-xs btn-accent" id="banner-apply-sse" type="button">加载最新数据（保留草稿）</button>
    `;
    sseBanner.querySelector('#banner-apply-sse')?.addEventListener('click', async () => {
      await loadState({ forceResetDraft: false });
      toast('已更新课程/任务数据，当前规则草稿已保留');
    });
  } else {
    sseBanner.classList.add('hidden');
  }
}

function renderShell() {
  const { settings, dataset, events } = appState;
  const theme = settings.theme || 'light';
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.palette = 'bnds';
  const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const themeBtn = document.getElementById('btn-theme');
  if (themeBtn) {
    themeBtn.textContent = isDark ? '☀️ 十一浅色' : '🌙 十一深色';
    const themeLabel = isDark ? '切换到浅色（十一配色）' : '切换到深色（十一配色）';
    themeBtn.title = themeLabel;
    themeBtn.setAttribute('aria-label', themeLabel);
  }

  document.querySelectorAll('.nav-btn').forEach((b) => {
    const current = b.dataset.tab === (ui.tab === 'course' ? 'gpa' : ui.tab);
    b.classList.toggle('active', current);
    if (current) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const [title, sub] = TAB_META[ui.tab] || TAB_META.home;
  const activeName = ui.tab === 'course' && dataset.courses.find(c => c.id === ui.selectedCourseId)?.name;
  document.getElementById('page-title').textContent = activeName || title;
  document.title = `${activeName || title} · ManageBac+`;
  document.getElementById('page-sub').textContent = sub;

  const profileTag = document.getElementById('profile-tag');
  const activeProfile = (appState.profiles || []).find((p) => p.id === settings.profileId);
  if (profileTag && activeProfile) {
    profileTag.textContent = `${activeProfile.shortName || activeProfile.name} · v0.6.1`;
  }

  const dot = document.getElementById('source-dot');
  const lbl = document.getElementById('source-label');
  const st = document.getElementById('sync-time');

  if (dataset.source === 'live') {
    dot.className = 'status-dot live';
    lbl.textContent = '真实同步数据';
    st.textContent = dataset.syncedAt
      ? new Date(dataset.syncedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '已连接';
  } else if (dataset.source === 'sample') {
    dot.className = 'status-dot sample';
    lbl.textContent = '样例预览模式';
    st.textContent = '非真实账号数据';
  } else {
    dot.className = 'status-dot';
    lbl.textContent = '等待首次同步';
    st.textContent = '请通过扩展同步';
  }

  const urgentDdl = (dataset.tasks || []).filter((t) => ['overdue', 'soon48'].includes(getTimelineBucket(t, settings.localDone))).length;
  const ddlBadge = document.getElementById('nav-ddl-count');
  ddlBadge.textContent = String(urgentDdl);
  ddlBadge.classList.toggle('hidden', urgentDdl === 0);

  const hasUnread = (events || []).some((e) => !e.read && isHighSignalGradeEvent(e));
  document.getElementById('nav-event-dot').classList.toggle('hidden', !hasUnread);
  const inboxCount = buildInbox(appState).filter(item => !item.read).length;
  const inboxBadge = document.getElementById('nav-inbox-count');
  inboxBadge.textContent = String(inboxCount);
  inboxBadge.classList.toggle('hidden', !inboxCount);

  updateSseIndicator();
  renderBanners();
}

function renderEmptyOnboarding(el) {
  el.innerHTML = `
    <div class="empty-hero">
      <div class="empty-icon" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
      </div>
      <h2>连接 ManageBac，解锁炫彩全科算分</h2>
      <p>所有课程成绩、任务与快照仅保存在本机 <code>data/db.json</code>。不上传云端，不内置任何真实账号信息。</p>
      <div class="steps">
        <div class="step-box">
          <div class="step-n">STEP 01</div>
          <div class="step-t">加载本地扩展</div>
          <div class="step-d">在 <code>chrome://extensions</code> 开启开发者模式，加载项目中的 <code>extension/</code> 文件夹</div>
        </div>
        <div class="step-box">
          <div class="step-n">STEP 02</div>
          <div class="step-t">打开 ManageBac 页面</div>
          <div class="step-d">登录你所在学校的 ManageBac 学生工作区（例如 <code>bnds.managebac.cn</code> 或 <code>*.managebac.com</code>）</div>
        </div>
        <div class="step-box">
          <div class="step-n">STEP 03</div>
          <div class="step-t">点击一键同步</div>
          <div class="step-d">点击右下角 <code>MB+</code> → 同步全部课程，本页将通过实时通道自动更新</div>
        </div>
      </div>
      <div class="row" style="justify-content:center;">
        <button class="btn btn-primary" id="btn-ob-rules" type="button">配置 GPA 规则</button>
        <button class="btn" id="btn-ob-sample" type="button">载入样例预览 (非真实数据)</button>
      </div>
    </div>
  `;
  el.querySelector('#btn-ob-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  el.querySelector('#btn-ob-sample')?.addEventListener('click', async () => {
    await api('/api/sample', { method: 'POST' });
    toast('已载入合成样例预览（非真实数据）');
    loadState();
  });
}

/* ==================== TAB 0: 首页 (#home) ==================== */
function renderHomeTab(el) {
  const { settings, dataset, events = [] } = appState;
  if ((dataset.courses || []).length === 0) return renderEmptyOnboarding(el);

  const portfolio = evaluatePortfolio(dataset.courses, settings, {});
  const rules = settings.gpaRules;
  const rulesOk = Boolean(portfolio.rulesStatus?.configured);
  const maxGpa = Math.max(0.1, toNum(rules?.maxGpa, 4.3) || 4.3);

  const scoredCourses = portfolio.results.filter((r) => r.includeInGpa && r.unweightedPoint !== null);
  const unscoredIncluded = portfolio.results.filter((r) => r.includeInGpa && r.unweightedPoint === null);

  const ptOf = (r) => (
    portfolio.isUnweightedMode || settings.useWeightedGpa === false
      ? r.unweightedPoint
      : (r.weightedPoint ?? r.unweightedPoint)
  );

  const chartCourses = ui.homeChartSort === 'gpa'
    ? scoredCourses.slice().sort((a, b) => {
      const pa = toNum(ptOf(a), -1);
      const pb = toNum(ptOf(b), -1);
      if (pb !== pa) return pb - pa;
      return toNum(b.effectivePercent, -1) - toNum(a.effectivePercent, -1);
    })
    : scoredCourses.slice();

  const avgPctIncluded = (() => {
    const vals = portfolio.results
      .filter((r) => r.includeInGpa && r.effectivePercent !== null)
      .map((r) => r.effectivePercent);
    return vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
  })();
  const scoredCredits = roundTo(scoredCourses.reduce((s, r) => s + (toNum(r.credits, 0) || 0), 0), 2);

  const gaugeVal = rulesOk && portfolio.primaryGpa !== null ? portfolio.primaryGpa : 0;
  const gaugeCirc = 2 * Math.PI * 36;
  const gaugePct = Math.max(0, Math.min(1, gaugeVal / maxGpa));
  const gaugeOffset = gaugeCirc * (1 - gaugePct);

  const modeLabel = portfolio.isUnweightedMode
    ? '无加权模式'
    : (settings.useWeightedGpa === false ? '未加权 GPA' : '加权 GPA');
  const altModeText = !portfolio.isUnweightedMode && rulesOk
    ? (settings.useWeightedGpa === false
      ? `加权 ${fmtGpa(portfolio.weightedGpa, rules)}`
      : `未加权 ${fmtGpa(portfolio.unweightedGpa, rules)}`)
    : '';
  const targetGapText = rulesOk && portfolio.gpaGap !== null
    ? (portfolio.gpaGap <= 0
      ? `🏆 已达标 (${fmtInputVal(portfolio.targetGpa)})`
      : `🎯 距目标 -${fmtGpa(Math.abs(portfolio.gpaGap), rules)}`)
    : '';

  // Interactive SVG Vertical Column Chart
  let chartHtml = '';
  if (chartCourses.length === 0) {
    chartHtml = `
      <div class="home-chart-empty">
        <div class="home-chart-empty-ico" aria-hidden="true">📊</div>
        <strong>暂无已出分且计入 GPA 的课程</strong>
        <span class="muted">${rulesOk
          ? (IS_EXTENSION_RUNTIME
            ? '请确认 ManageBac 课程页已显示成绩，并在扩展详情中把网站访问权限设为“在所有网站上”，再点击右上角“同步 ManageBac”；纯扩展模式不需要 Node.js'
            : '同步到课程总评后，将自动绘制各科彩色 GPA 柱状统计图')
          : '完成 GPA 规则配置后，将自动绘制各科 GPA 柱状统计图'}</span>
      </div>
    `;
  } else {
    const W = Math.max(540, chartCourses.length * 76 + 150);
    const H = 290;
    const padL = 44;
    const padR = 98;
    const padT = 46;
    const padB = 64;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const baseLineY = padT + plotH;
    const yOf = (v) => padT + (1 - Math.max(0, Math.min(maxGpa, v)) / maxGpa) * plotH;

    let ticks = [];
    if (maxGpa <= 5.5) {
      for (let t = 0; t <= Math.floor(maxGpa + 1e-6); t += 1) {
        if (maxGpa - t > 0.12) ticks.push(t);
      }
      ticks.push(maxGpa);
    } else {
      const step = maxGpa / 4;
      ticks = [0, step, step * 2, step * 3, maxGpa];
    }

    const slotW = plotW / chartCourses.length;
    const barW = Math.min(44, Math.max(26, slotW * 0.56));
    const avgGpaVal = rulesOk && portfolio.primaryGpa !== null ? portfolio.primaryGpa : null;
    const avgY = avgGpaVal !== null ? yOf(avgGpaVal) : null;
    const avgLabelText = avgGpaVal !== null ? `总绩点 ${fmtGpa(avgGpaVal, rules)}` : '';
    const avgPillW = Math.max(82, avgLabelText.length * 7.2 + 16);

    const roundedBarPath = (x, y, w, h, r) => {
      if (h <= 0.5) return '';
      const rad = Math.min(r, w / 2, h);
      return `M${x.toFixed(1)},${(y + h).toFixed(1)} V${(y + rad).toFixed(1)} Q${x.toFixed(1)},${y.toFixed(1)} ${(x + rad).toFixed(1)},${y.toFixed(1)} H${(x + w - rad).toFixed(1)} Q${(x + w).toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${(y + rad).toFixed(1)} V${(y + h).toFixed(1)} Z`;
    };

    chartHtml = `
      <svg class="home-gpa-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="min-width:${W}px;" role="img" aria-label="各科 GPA 统计柱状图">
        <defs>
          ${chartCourses.map((r, i) => {
            const theme = getSubjectTheme(r.course.name, r.track);
            return `
              <linearGradient id="home-bar-grad-${i}" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="${esc(theme.accent)}" stop-opacity="0.98" />
                <stop offset="100%" stop-color="${esc(theme.accent2)}" stop-opacity="0.82" />
              </linearGradient>
            `;
          }).join('')}
        </defs>

        ${ticks.map((tv) => {
          const y = yOf(tv);
          const isZero = Math.abs(tv) < 1e-6;
          return `
            <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
              stroke="${isZero ? 'var(--border-strong)' : 'var(--border)'}"
              stroke-width="${isZero ? 1.2 : 1}"
              ${isZero ? '' : 'stroke-dasharray="4 4"'} />
            <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" font-weight="600" fill="var(--muted)" class="tabnum">${tv.toFixed(1)}</text>
          `;
        }).join('')}

        ${chartCourses.map((r, i) => {
          const pt = Math.max(0, toNum(ptOf(r), 0) || 0);
          const theme = getSubjectTheme(r.course.name, r.track);
          const cx = padL + slotW * (i + 0.5);
          const x = cx - barW / 2;
          const y = yOf(pt);
          const h = Math.max(3, baseLineY - y);
          const bandLbl = r.effectiveBand?.label || '—';
          const bandColor = r.effectiveBand?.color || theme.accent;
          const shortLbl = chartCourseLabel(r.course.name);
          const tip = `${r.course.name} · ${fmtPct(r.effectivePercent, rules)} · ${bandLbl} · ${fmtGpa(pt, rules)} GPA`;
          return `
            <g class="home-bar-hit" data-home-course="${esc(r.course.id)}" role="button" tabindex="0" aria-label="${esc(tip)}">
              <title>${esc(tip)}</title>
              <rect x="${(cx - slotW * 0.44).toFixed(1)}" y="${padT - 34}" width="${(slotW * 0.88).toFixed(1)}" height="${(plotH + 92).toFixed(1)}" rx="10" fill="transparent" class="home-bar-hover-bg" />
              <rect x="${x.toFixed(1)}" y="${padT}" width="${barW.toFixed(1)}" height="${plotH}" rx="8" fill="var(--surface-subtle)" opacity="0.52" />
              <path d="${roundedBarPath(x, y, barW, h, 8)}" fill="url(#home-bar-grad-${i})" class="home-bar-rect" />
              <text x="${cx.toFixed(1)}" y="${Math.max(14, y - 20).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="800" fill="var(--ink)" class="tabnum">${esc(fmtGpa(pt, rules))}</text>
              <text x="${cx.toFixed(1)}" y="${Math.max(27, y - 6).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="750" fill="${esc(bandColor)}">${esc(bandLbl)}</text>
              <text x="${cx.toFixed(1)}" y="${(baseLineY + 23).toFixed(1)}" text-anchor="middle" font-size="15">${theme.icon}</text>
              <text x="${cx.toFixed(1)}" y="${(baseLineY + 42).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="680" fill="var(--ink-2)">${esc(shortLbl)}</text>
            </g>
          `;
        }).join('')}

        ${avgY !== null ? `
          <g class="home-avg-line" pointer-events="none">
            <line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${W - padR + 4}" y2="${avgY.toFixed(1)}" stroke="#3f7fd9" stroke-width="1.6" stroke-dasharray="5 4" opacity="0.92" />
            <rect x="${(W - padR + 6).toFixed(1)}" y="${Math.max(4, Math.min(baseLineY - 22, avgY - 11)).toFixed(1)}" width="${Math.min(90, avgPillW).toFixed(1)}" height="22" rx="11" fill="#3f7fd9" />
            <text x="${(W - padR + 6 + Math.min(90, avgPillW) / 2).toFixed(1)}" y="${Math.max(19, Math.min(baseLineY - 7, avgY + 4)).toFixed(1)}" text-anchor="middle" font-size="10.2" font-weight="750" fill="#ffffff" class="tabnum">${esc(avgLabelText)}</text>
          </g>
        ` : ''}
      </svg>
    `;
  }

  // Right panel: recent N hours messages + upcoming deadlines in window
  const now = new Date();
  const nowMs = now.getTime();
  const todayKey = getTodayDayKey();
  const hours = Math.min(720, Math.max(1, Math.round(Number(settings.homeRecentHours) || 24)));
  const windowMs = hours * 3600000;
  const courseById = new Map((dataset.courses || []).map((c) => [c.id, c]));

  const windowEvents = (events || [])
    .map((ev) => ({ ev, ts: ev?.createdAt ? new Date(ev.createdAt).getTime() : NaN }))
    .filter(({ ts }) => Number.isFinite(ts) && nowMs - ts <= windowMs && nowMs - ts >= -60000)
    .sort((a, b) => b.ts - a.ts)
    .map(({ ev }) => ev);

  const hasOlderEvents = (events || []).some((ev) => {
    const ts = ev?.createdAt ? new Date(ev.createdAt).getTime() : NaN;
    return Number.isFinite(ts) && nowMs - ts > windowMs;
  });

  const filteredMsgs = windowEvents.filter((ev) => {
    if (ui.homeMsgFilter === 'grade') return isHighSignalGradeEvent(ev);
    if (ui.homeMsgFilter === 'ddl') return !isHighSignalGradeEvent(ev);
    return true;
  });
  const unreadWindowIds = windowEvents.filter((e) => !e.read && e.id).map((e) => e.id);

  const { lists: pendingLists, buckets } = taskCollections(dataset.tasks || [], { localDone: settings.localDone, now });
  const upcomingAll = pendingLists.all.filter(t => {
    const ts = parseDueMs(t.dueDate);
    return ts >= nowMs && ts <= nowMs + windowMs;
  });
  const upcomingTop3 = upcomingAll.slice(0, 3);

  const presets = [
    [6, '6h'],
    [24, '24h'],
    [48, '48h'],
    [72, '72h'],
    [168, '7天'],
  ];

  // Bottom 3-Card Quick-Glance Strip
  const rawTimetable = dataset.timetable || {};
  const cleanTimetable = {
    ...rawTimetable,
    slots: (rawTimetable.slots || []).filter(isValidTimetableItem),
    datedEvents: (rawTimetable.datedEvents || []).filter(isValidTimetableItem),
  };
  const hasTimetable = cleanTimetable.datedEvents.length > 0 || cleanTimetable.slots.length > 0;
  const clsNow = hasTimetable ? resolveClassNow(cleanTimetable, settings.bellSchedule, now) : null;

  let qRadarTitle = '尚未同步课表';
  let qRadarSub = '点击前往智能课表导入或排课';
  let qRadarPill = '去配置';
  let qRadarPillCls = 'pill-accent';
  if (hasTimetable && clsNow?.current) {
    qRadarTitle = shortCourseName(clsNow.current.courseName, 20);
    qRadarSub = `正在上课 · 剩 ${clsNow.current.minutesLeft} 分${clsNow.current.room ? ` · ${clsNow.current.room}` : ''}`;
    qRadarPill = '进行中';
    qRadarPillCls = 'pill-positive';
  } else if (hasTimetable && clsNow?.next) {
    qRadarTitle = shortCourseName(clsNow.next.courseName, 20);
    qRadarSub = `${clsNow.next.countdown}${clsNow.next.room ? ` · ${clsNow.next.room}` : ''}`;
    qRadarPill = '下一节';
    qRadarPillCls = 'pill-info';
  } else if (hasTimetable) {
    qRadarTitle = `${clsNow?.weekdayZh || '今日'} 暂无后续课程`;
    qRadarSub = '点击查看本周完整轮换课表';
    qRadarPill = '查看课表';
    qRadarPillCls = '';
  }

  const urgentTasks = pendingLists.soon48;
  const soonestTask = urgentTasks[0] || null;
  const overdueCount = urgentTasks.filter(t => buckets.get(t) === 'overdue').length;
  const soon48Count = urgentTasks.length - overdueCount;

  const topRoi = rulesOk ? (portfolio.opportunities?.[0] || null) : null;

  el.innerHTML = `
    <div class="stack">
      <div class="home-stage">
        <!-- Left Panel: Total GPA + Vertical Course Column Chart -->
        <section class="home-gpa-card" aria-label="总绩点与各科 GPA 统计图">
          <div class="home-gpa-top">
            <div class="home-gpa-hero-left">
              <div class="home-gpa-gauge" aria-hidden="true">
                <svg viewBox="0 0 88 88" width="88" height="88">
                  <defs>
                    <linearGradient id="home-gauge-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stop-color="#ffe3bd" />
                      <stop offset="50%" stop-color="#f7c37a" />
                      <stop offset="100%" stop-color="#f29b7a" />
                    </linearGradient>
                  </defs>
                  <circle cx="44" cy="44" r="36" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="8" />
                  <circle cx="44" cy="44" r="36" fill="none" stroke="url(#home-gauge-grad)" stroke-width="8" stroke-linecap="round"
                    stroke-dasharray="${gaugeCirc.toFixed(2)}" stroke-dashoffset="${gaugeOffset.toFixed(2)}" />
                </svg>
                <span class="home-gpa-gauge-pct">${rulesOk && portfolio.primaryGpa !== null ? `${Math.round(gaugePct * 100)}%` : '—'}</span>
              </div>
              <div class="home-gpa-readout">
                <div class="home-gpa-eyebrow">${esc(dataset.semester || '当前学期')} · ${esc(modeLabel)}</div>
                <div class="home-gpa-val-row">
                  <span class="home-gpa-val tabnum">${rulesOk ? fmtGpa(portfolio.primaryGpa, rules) : '—'}</span>
                  <span class="home-gpa-max tabnum">/ 满绩 ${esc(maxGpa)}</span>
                  ${altModeText ? `<span class="hero-pill">${esc(altModeText)}</span>` : ''}
                  ${!rulesOk ? '<button class="btn btn-xs hero-edit-rules-btn" id="home-go-rules" type="button">配置 GPA 规则</button>' : ''}
                </div>
                <div class="home-gpa-chips">
                  ${avgPctIncluded === null ? '' : `<span class="hero-pill">📊 百分制均分 ${fmtPct(avgPctIncluded, rules)}</span>`}
                  <span class="hero-pill">🎓 已计分 ${scoredCourses.length} 门 · ${scoredCredits} 学分</span>
                  ${targetGapText ? `<span class="hero-pill ${portfolio.gpaGap <= 0 ? 'ok' : ''}">${esc(targetGapText)}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="home-gpa-actions">
              <div class="seg home-seg" role="group" aria-label="图表排序">
                <button type="button" data-home-sort="gpa" class="${ui.homeChartSort === 'gpa' ? 'active' : ''}">按绩点</button>
                <button type="button" data-home-sort="order" class="${ui.homeChartSort === 'order' ? 'active' : ''}">按原序</button>
              </div>
              <button type="button" class="btn btn-xs home-enter-gpa-btn" id="home-go-gpa">进入全科算分 →</button>
            </div>
          </div>

          <div class="home-gpa-chart-wrap">
            ${chartHtml}
          </div>

          <div class="home-gpa-foot">
            <span class="muted">
              ${scoredCourses.length === 0 && IS_EXTENSION_RUNTIME
                ? `已读取 ${unscoredIncluded.length} 门课程但还没有成绩；若 ManageBac 已出分，请点击右上角“同步 ManageBac”重新读取`
                : (unscoredIncluded.length > 0
                  ? `另有 ${unscoredIncluded.length} 门暂无成绩课程，出分后将自动计入图表`
                  : '点击任意柱子直达对应课程的深度算分与期末反推')}
            </span>
            <button type="button" class="btn btn-xs" id="home-go-history">查看成绩趋势 →</button>
          </div>
        </section>

        <!-- Right Panel: Configurable N-Hour Latest Messages -->
        <section class="home-msg-card" aria-label="最新消息">
          <div class="home-msg-head">
            <div class="row" style="gap:8px;flex-wrap:nowrap;">
              <h2 class="card-title">最新消息</h2>
              <span class="pill pill-accent">${filteredMsgs.length} 条</span>
            </div>
            ${unreadWindowIds.length > 0
              ? `<button class="btn btn-xs" id="home-read-all" type="button">全部已读</button>`
              : ''}
          </div>

          <div class="home-hours-bar">
            <div class="home-hours-inline">
              <span class="muted" style="font-weight:620;white-space:nowrap;">最近</span>
              <input type="number" id="home-hours-input" class="home-hours-input tabnum" min="1" max="720" step="1" value="${hours}" aria-label="最新消息时间窗口（小时）" />
              <span class="muted" style="font-weight:620;white-space:nowrap;">小时</span>
              <button id="home-hours-apply" class="btn btn-xs btn-primary" type="button">确定</button>
            </div>
            <div class="home-preset-row" role="group" aria-label="时间窗口预设">
              ${presets.map(([val, lbl]) => `
                <button type="button" class="home-preset-btn ${hours === val ? 'active' : ''}" data-home-preset="${val}">${lbl}</button>
              `).join('')}
            </div>
          </div>

          <div class="home-msg-filters" role="group" aria-label="消息类型筛选">
            <button type="button" class="chip-btn ${ui.homeMsgFilter === 'all' ? 'active' : ''}" data-home-filter="all">全部</button>
            <button type="button" class="chip-btn ${ui.homeMsgFilter === 'grade' ? 'active' : ''}" data-home-filter="grade">成绩与评语</button>
            <button type="button" class="chip-btn ${ui.homeMsgFilter === 'ddl' ? 'active' : ''}" data-home-filter="ddl">作业与 DDL</button>
          </div>

          <div class="home-msg-list">
            ${filteredMsgs.length === 0
              ? `
                <div class="home-msg-empty">
                  <div class="home-msg-empty-ico" aria-hidden="true">🕊️</div>
                  <strong>最近 ${hours} 小时内暂无新的成绩、评语或作业变动</strong>
                  <span class="muted">扩展自动监测 ManageBac 更新</span>
                  ${hasOlderEvents && hours < 168
                    ? '<button type="button" class="btn btn-xs btn-primary" id="home-expand-7d" style="margin-top:6px;">扩大到 7 天 (168h)</button>'
                    : ''}
                </div>
              `
              : filteredMsgs.map((ev) => {
                const meta = describeEventMeta(ev);
                const course = ev.courseId ? courseById.get(ev.courseId) : null;
                const theme = getSubjectTheme(ev.courseName || course?.name || '', course?.track || '');
                const relTime = formatRelativeAgo(ev.createdAt, nowMs);
                return `
                  <button type="button" class="home-msg-item ${ev.read ? '' : 'unread'}" style="${subjectStyleVars(theme)}"
                    data-home-ev-id="${esc(ev.id || '')}"
                    data-home-ev-read="${ev.read ? '1' : '0'}"
                    data-home-ev-target="${meta.isGrade ? 'history' : 'tasks'}">
                    <div class="home-msg-top">
                      <span class="pill ${meta.cls}">${esc(meta.label)}</span>
                      <div class="home-msg-meta-right">
                        ${relTime ? `<span class="home-msg-time">${esc(relTime)}</span>` : ''}
                        ${ev.read ? '' : '<span class="home-unread-dot" aria-label="未读"></span>'}
                      </div>
                    </div>
                    <div class="home-msg-title">${esc(ev.title || '课程动态')}</div>
                    ${ev.detail ? `<div class="home-msg-detail">${esc(ev.detail)}</div>` : ''}
                  </button>
                `;
              }).join('')}
          </div>

          ${upcomingTop3.length > 0 ? `
            <div class="home-upcoming-mini">
              <div class="home-upcoming-head">
                <span>未来 ${hours} 小时内即将截止 (${upcomingAll.length})</span>
                <button type="button" class="btn-ghost" style="padding:2px 7px;font-size:11px;" id="home-upcoming-more">全部 →</button>
              </div>
              ${upcomingTop3.map((t) => {
                const course = courseById.get(t.courseId);
                const courseName = course?.name || t.courseName || '未标课程';
                const theme = getSubjectTheme(courseName, course?.track || '');
                const cd = formatRichCountdown(t.dueDate, todayKey, now);
                const cdCls = cd.level === 'danger' ? 'pill-danger' : (cd.level === 'warn' ? 'pill-warn' : (cd.level === 'info' ? 'pill-info' : ''));
                return `
                  <button type="button" class="home-upcoming-row" data-home-go-tasks="${esc(t.courseId || 'all')}" data-home-day="${toLocalDayKey(t.dueDate)}">
                    <span class="home-upcoming-dot" style="background:${esc(theme.accent)};"></span>
                    <span class="home-upcoming-course" title="${esc(courseName)}">${esc(shortCourseName(courseName, 14))}</span>
                    <span class="home-upcoming-title" title="${esc(t.title)}">${esc(t.title)}</span>
                    <span class="pill ${cdCls}" style="flex-shrink:0;">${esc(cd.text)}</span>
                  </button>
                `;
              }).join('')}
            </div>
          ` : ''}
        </section>
      </div>

      <!-- Bottom 3-Card Quick-Glance Strip -->
      <div class="home-quick-strip">
        <button type="button" class="home-quick-card radar" id="home-quick-schedule">
          <div class="home-quick-ico" aria-hidden="true">${clsNow?.current ? '🟢' : '🗓️'}</div>
          <div class="home-quick-body">
            <div class="home-quick-label">
              <span>下节课雷达</span>
              <span class="pill ${qRadarPillCls}">${esc(qRadarPill)}</span>
            </div>
            <div class="home-quick-val">${esc(qRadarTitle)}</div>
            <div class="home-quick-sub">${esc(qRadarSub)}</div>
          </div>
        </button>

        <button type="button" class="home-quick-card ddl" id="home-quick-tasks">
          <div class="home-quick-ico" aria-hidden="true">${urgentTasks.length > 0 ? '🔥' : '✨'}</div>
          <div class="home-quick-body">
            <div class="home-quick-label">
              <span>近期紧急 DDL</span>
              <span class="pill ${overdueCount > 0 ? 'pill-danger' : (urgentTasks.length > 0 ? 'pill-warn' : 'pill-positive')}">${urgentTasks.length > 0 ? `${urgentTasks.length} 项` : '轻松'}</span>
            </div>
            <div class="home-quick-val">
              ${urgentTasks.length > 0
                ? `${overdueCount > 0 ? `逾期 ${overdueCount} · ` : ''}48h 内 ${soon48Count} 项`
                : '未来 48h 暂无紧急作业'}
            </div>
            <div class="home-quick-sub">${soonestTask ? `最近：${esc(shortCourseName(soonestTask.title, 22))}` : '点击进入作业与月历管理'}</div>
          </div>
        </button>

        <button type="button" class="home-quick-card roi" id="home-quick-roi" ${topRoi ? `data-home-roi="${esc(topRoi.courseId)}"` : ''}>
          <div class="home-quick-ico" aria-hidden="true">🚀</div>
          <div class="home-quick-body">
            <div class="home-quick-label">
              <span>最划算提分机会</span>
              ${topRoi
                ? `<span class="pill pill-accent">差 ${Math.max(0, Number(topRoi.gapPercent || 0)).toFixed(1)}%</span>`
                : '<span class="pill">算分</span>'}
            </div>
            <div class="home-quick-val">
              ${!rulesOk
                ? '待配置 GPA 规则'
                : (topRoi ? esc(shortCourseName(topRoi.courseName, 20)) : '暂无可反推的提分机会')}
            </div>
            <div class="home-quick-sub">
              ${!rulesOk
                ? '配置规则后自动推荐提分杠杆'
                : (topRoi
                  ? `${esc(topRoi.currentLabel || '—')} → ${esc(topRoi.nextLabel || '下一档')}${topRoi.gpaGain > 0 ? ` · ${fmtDeltaGpa(topRoi.gpaGain, rules)} GPA` : ''}`
                  : '点击进入全科期末总分模拟器')}
            </div>
          </div>
        </button>
      </div>
    </div>
  `;

  el.querySelector('#home-go-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  el.querySelector('#home-go-gpa')?.addEventListener('click', () => goTab('gpa'));
  el.querySelector('#home-go-history')?.addEventListener('click', () => goTab('history'));
  el.querySelector('#home-quick-schedule')?.addEventListener('click', () => goTab('schedule'));
  el.querySelector('#home-quick-tasks')?.addEventListener('click', () => openTasks(urgentTasks.length ? 'soon48' : 'all'));
  el.querySelector('#home-upcoming-more')?.addEventListener('click', () => openTasks());
  el.querySelectorAll('[data-home-go-tasks]').forEach((b) => {
    b.addEventListener('click', () => openTasks('all', b.dataset.homeGoTasks, b.dataset.homeDay));
  });
  el.querySelector('#home-quick-roi')?.addEventListener('click', (e) => {
    const cid = e.currentTarget.dataset.homeRoi;
    goTab(cid ? courseHref(cid) : 'gpa');
  });

  el.querySelectorAll('[data-home-sort]').forEach((b) => {
    b.addEventListener('click', () => {
      ui.homeChartSort = b.dataset.homeSort;
      renderHomeTab(el);
    });
  });

  el.querySelectorAll('[data-home-course]').forEach((node) => {
    const openCourse = () => goTab(courseHref(node.dataset.homeCourse));
    node.addEventListener('click', openCourse);
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openCourse();
      }
    });
  });

  el.querySelectorAll('[data-home-filter]').forEach((b) => {
    b.addEventListener('click', () => {
      ui.homeMsgFilter = b.dataset.homeFilter;
      renderHomeTab(el);
    });
  });

  let lastSubmittedHours = hours;
  const applyHours = async (rawVal) => {
    const parsed = Math.round(Number(rawVal));
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(720, Math.max(1, parsed));
    const inp = el.querySelector('#home-hours-input');
    if (inp) inp.value = String(clamped);
    if (clamped === lastSubmittedHours) return;
    lastSubmittedHours = clamped;
    const ok = await patchSettings({ homeRecentHours: clamped });
    if (ok) toast(`已切换为最近 ${clamped} 小时消息窗口`);
    else lastSubmittedHours = hours;
  };

  const hoursInp = el.querySelector('#home-hours-input');
  el.querySelector('#home-hours-apply')?.addEventListener('click', () => applyHours(hoursInp?.value));
  hoursInp?.addEventListener('change', () => applyHours(hoursInp.value));
  hoursInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyHours(hoursInp.value);
    }
  });

  el.querySelectorAll('[data-home-preset]').forEach((b) => {
    b.addEventListener('click', () => applyHours(b.dataset.homePreset));
  });
  el.querySelector('#home-expand-7d')?.addEventListener('click', () => applyHours(168));

  el.querySelector('#home-read-all')?.addEventListener('click', async () => {
    if (unreadWindowIds.length === 0) return;
    const res = await api('/api/events/read', { method: 'POST', body: { ids: unreadWindowIds } });
    if (res.ok) {
      toast('已将当前窗口消息全部标记已读');
      loadState({ silent: true });
    } else {
      toast('标记已读失败');
    }
  });

  el.querySelectorAll('[data-home-ev-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.homeEvId;
      const isUnread = btn.dataset.homeEvRead === '0';
      const target = btn.dataset.homeEvTarget || 'history';
      if (isUnread && id) {
        await api('/api/events/read', { method: 'POST', body: { ids: [id] } });
        if (Array.isArray(appState.events)) {
          appState.events = appState.events.map((e) => (e.id === id ? { ...e, read: true } : e));
        }
      }
      goTab(target);
    });
  });
}

/* ==================== TAB 1: GPA 与算分 (#gpa) ==================== */
function renderGpaTab(el) {
  const { settings, dataset, simulations } = appState;
  if ((dataset.courses || []).length === 0) return renderEmptyOnboarding(el);

  const rules = settings.gpaRules;
  const basePortfolio = evaluatePortfolio(dataset.courses, settings, {});
  const portfolio = evaluatePortfolio(dataset.courses, settings, simulations);
  const rulesOk = Boolean(portfolio.rulesStatus?.configured);

  const primaryResults = portfolio.results.filter((r) => r.includeInGpa);
  const otherResults = portfolio.results.filter((r) => !r.includeInGpa);
  const gradedCount = basePortfolio.results.filter((r) => r.includeInGpa && r.unweightedPoint !== null).length;

  const matchedCount = portfolio.results.filter((r) => r.matchesOfficial === true).length;
  const checkedCount = portfolio.results.filter((r) => r.matchesOfficial !== null).length;
  const mismatchCount = portfolio.results.filter((r) => r.matchesOfficial === false).length;

  const avgPctIncluded = (() => {
    const vals = basePortfolio.results
      .filter((r) => r.includeInGpa && r.effectivePercent !== null)
      .map((r) => r.effectivePercent);
    return vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
  })();

  const simulatable = primaryResults.filter(r => r.canSimulate);
  const hasAnyFinalSim = simulatable.some((r) => hasCourseSim(simulations[r.course.id]));
  const maxGpa = Math.max(0.1, toNum(rules?.maxGpa, 4.3) || 4.3);
  const baseGpaVal = basePortfolio.primaryGpa;
  const simGpaVal = portfolio.primaryGpa;
  const simDelta = rulesOk && baseGpaVal !== null && simGpaVal !== null ? simGpaVal - baseGpaVal : null;
  const gaugeCirc = 2 * Math.PI * 52;
  const gaugeTargetVal = hasAnyFinalSim ? simGpaVal : baseGpaVal;
  const gaugePct = rulesOk ? Math.max(0, Math.min(1, (gaugeTargetVal ?? 0) / maxGpa)) : 0;
  const gaugeOffset = gaugeCirc * (1 - gaugePct);

  // Next-Class Radar chip
  const rawTimetable = dataset.timetable || {};
  const cleanTimetable = {
    ...rawTimetable,
    slots: (rawTimetable.slots || []).filter(isValidTimetableItem),
    datedEvents: (rawTimetable.datedEvents || []).filter(isValidTimetableItem),
  };
  const hasTimetable = cleanTimetable.datedEvents.length > 0 || cleanTimetable.slots.length > 0;
  const clsNow = hasTimetable ? resolveClassNow(cleanTimetable, settings.bellSchedule, new Date()) : null;
  let radarHtml = '';
  if (!hasTimetable) {
    radarHtml = `
      <button class="radar-chip" id="hero-radar-btn" type="button">
        <span>📅</span>
        <div style="text-align:left;">
          <div>同步课表</div>
          <div class="radar-chip-sub">打开插件同步全部课程和课表</div>
        </div>
      </button>
    `;
  } else if (clsNow?.current) {
    radarHtml = `
      <button class="radar-chip" id="hero-radar-btn" type="button">
        <span class="live-dot" aria-hidden="true"></span>
        <div style="text-align:left;">
          <div>正在上课 · 剩 ${clsNow.current.minutesLeft} 分</div>
          <div class="radar-chip-sub">${esc(shortCourseName(clsNow.current.courseName, 16))}${clsNow.current.room ? ` · ${esc(clsNow.current.room)}` : ''}</div>
        </div>
      </button>
    `;
  } else if (clsNow?.next) {
    radarHtml = `
      <button class="radar-chip" id="hero-radar-btn" type="button">
        <span>⏭</span>
        <div style="text-align:left;">
          <div>下节：${esc(clsNow.next.countdown)}</div>
          <div class="radar-chip-sub">${esc(shortCourseName(clsNow.next.courseName, 16))}${clsNow.next.room ? ` · ${esc(clsNow.next.room)}` : ''}</div>
        </div>
      </button>
    `;
  } else {
    radarHtml = `
      <button class="radar-chip" id="hero-radar-btn" type="button">
        <span>📅</span>
        <div style="text-align:left;">
          <div>查看智能课表</div>
          <div class="radar-chip-sub">${esc(clsNow?.weekdayZh || '')} 暂无排课</div>
        </div>
      </button>
    `;
  }

  // Today Command Strip: Urgent DDLs Top 4 & Best ROI Top 3
  const now = new Date();
  const todayKey = getTodayDayKey();
  const courseById = new Map((dataset.courses || []).map((c) => [c.id, c]));
  const urgentTop4 = taskCollections(dataset.tasks || [], { localDone: settings.localDone, now }).lists.all.slice(0, 4);

  const roiTop3 = rulesOk
    ? portfolio.opportunities.slice(0, 3)
    : [];

  const groups = [...new Set([...Object.keys(rules.tracks || {}), ...primaryResults.map(r => r.track)])]
    .map(key => ({
      key, label: (rules.tracks?.[key]?.label || TRACK_LABELS[key] || key) + ' 课程',
      items: primaryResults.filter(r => r.track === key),
    })).filter(group => group.items.length);

  const renderCourseCardHtml = (r) => {
    const theme = getSubjectTheme(r.course.name, r.track);
    const pct = r.effectivePercent;
    const bandColor = r.effectiveBand?.color || theme.accent;
    const gpVal = rulesOk && r.includeInGpa ? coursePointOf(r, portfolio, settings) : null;

    const catChips = (r.categories || []).slice(0, 4).map((cat) => {
      const avg = cat.effectiveAverage !== undefined && cat.effectiveAverage !== null ? cat.effectiveAverage : cat.average;
      const nm = shortCourseName(cat.name, 10);
      if (avg !== null && avg !== undefined) {
        return `<span class="cc-cat-chip">${esc(nm)} ${cat.weight}%: ${roundTo(avg, 0)}%</span>`;
      }
      return `<span class="cc-cat-chip pending">${esc(nm)} ${cat.weight}%: 待考</span>`;
    }).join('');
    const extraCats = (r.categories || []).length > 4
      ? `<span class="cc-cat-chip">+${r.categories.length - 4}</span>`
      : '';

    let verdictHtml = '<span class="cc-verdict">不计入 GPA</span>';
    if (r.includeInGpa && r.unweightedPoint !== null && r.gradeSource !== 'percent' && !r.hasSimulation) {
      verdictHtml = `<span class="cc-verdict">${r.gradeSource === 'manual' ? '手动等级' : 'ManageBac 总评'} · ${esc(r.currentBand.label)}</span>`;
    } else if (r.includeInGpa && pct === null) {
      verdictHtml = '<span class="cc-verdict">暂无成绩，暂不计入 GPA</span>';
    } else if (r.includeInGpa) {
      const tLbl = esc(r.targetLabel || '目标');
      const req = r.reqForTarget;
      if (req?.status === 'secured') {
        verdictHtml = `<span class="cc-verdict secured">✅ 已稳拿 ${tLbl}</span>`;
      } else if (req?.status === 'achievable') {
        verdictHtml = `<span class="cc-verdict achievable">🎯 期末 ≥ ${fmtReq(req, rules)} 稳 ${tLbl}</span>`;
      } else if (req?.status === 'stretch') {
        verdictHtml = `<span class="cc-verdict stretch">🔥 冲 ${tLbl} 需 ${fmtReq(req, rules)}</span>`;
      } else if (req?.status === 'unreachable') {
        verdictHtml = `<span class="cc-verdict unreachable">⚠️ 冲 ${tLbl} 超 100%</span>`;
      } else {
        verdictHtml = `<span class="cc-verdict">${esc(r.finalCategoryName)} 占 ${r.finalWeight}%</span>`;
      }
    }

    return `
      <a class="course-card ${r.includeInGpa ? '' : 'excluded'}" href="${esc(courseHref(r.course.id))}" style="${subjectStyleVars(theme)}" data-pick-course="${esc(r.course.id)}" data-route>
        <div class="cc-top">
          <div class="cc-title-row">
            <div class="cc-icon" aria-hidden="true">${theme.icon}</div>
            <div style="min-width:0;">
              <div class="cc-name">${esc(r.course.name)}</div>
              <div class="cc-code">${esc(r.course.code || '')}${r.credits ? `${r.course.code ? ' · ' : ''}${r.credits} 学分` : ''}</div>
            </div>
          </div>
          <span class="pill track-${esc(r.track)}">${esc(TRACK_LABELS[r.track] || r.track)}</span>
        </div>
        <div class="cc-score-row">
          <div class="cc-score-main">
            <div class="cc-score">${pct === null ? esc(r.effectiveBand.label) : fmtPct(pct, rules)}</div>
            ${pct === null ? '' : `<span class="pill" style="background:${hexToRgba(bandColor, 0.16)};color:${bandColor};font-weight:780;">${esc(r.effectiveBand.label)}</span>`}
          </div>
          ${gpVal !== null ? `<span class="cc-gp">绩点 ${fmtGpa(gpVal, rules)}</span>` : ''}
        </div>
        ${pct === null ? '' : `<div class="progress"><i style="width:${Math.max(0, Math.min(100, pct))}%;"></i></div>`}
        ${catChips ? `<div class="cc-cats">${catChips}${extraCats}</div>` : ''}
        <div class="cc-verdict-row">
          ${verdictHtml}
          ${r.matchesOfficial === true ? '<span class="muted" style="font-size:10.5px;">✓ MB一致</span>' : (r.matchesOfficial === false ? '<span style="color:var(--warn);font-size:10.5px;font-weight:650;">⚠ 权重偏差</span>' : '')}
        </div>
        <span class="cc-open">查看科目详情 <span aria-hidden="true">→</span></span>
      </a>
    `;
  };

  // Sprint simulator base map & projection renderer
  const baseByCourse = new Map(basePortfolio.results.map((r) => [r.course.id, r]));
  const buildSprintProjHtml = (rowRes, bRes, projPct, gp, theme) => {
    const disabled = !(rowRes.finalWeight > 0);
    const rowTrack = rowRes.track || bRes.track;
    const topBandLabel = getSortedBands(rules, rowTrack)[0]?.label || 'A+';
    const projBand = scoreToBand(projPct, rules, rowTrack);
    const bc = projBand?.color || theme.accent;
    const maxWith100 = disabled
      ? bRes.currentPercent
      : (Number(rowRes.preFinalContribution || 0) + 100 * (rowRes.finalWeight / 100));
    const maxBand = scoreToBand(maxWith100, rules, rowTrack);
    const showHint = rulesOk && !disabled && projBand?.label !== topBandLabel;
    const hintHtml = showHint
      ? `<div class="sprint-formula-hint">平时 ${Math.round(100 - rowRes.finalWeight)}% + 期末 ${rowRes.finalWeight}% · 期末满分最高 ${fmtPct(maxWith100, rules)} (${esc(maxBand?.label || '—')})</div>`
      : '';
    return `
      <div class="sprint-proj-main">
        <strong>${fmtPct(projPct, rules)}</strong>
        <span class="pill" style="background:${hexToRgba(bc, 0.16)};color:${bc};">${esc(projBand?.label || '—')}</span>
        ${gp !== null ? `<span class="muted">${fmtGpa(gp, rules)}</span>` : ''}
      </div>
      ${hintHtml}
    `;
  };

  el.innerHTML = `
    <div class="stack">
      <!-- Vibrant Gradient Hero GPA Card -->
      <section class="hero-gpa" aria-label="GPA 核心总览">
        <div class="hero-gauge-wrap">
          <svg class="hero-gauge-svg" viewBox="0 0 120 120" aria-hidden="true">
            <defs>
              <linearGradient id="hero-arc-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#ffe3bd" />
                <stop offset="50%" stop-color="#f7c37a" />
                <stop offset="100%" stop-color="#f29b7a" />
              </linearGradient>
            </defs>
            <circle cx="60" cy="60" r="52" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="10" />
            <circle class="hero-gauge-arc" id="hero-gauge-arc" cx="60" cy="60" r="52" fill="none"
              stroke="url(#hero-arc-grad)" stroke-width="10" stroke-linecap="round"
              stroke-dasharray="${gaugeCirc.toFixed(2)}" stroke-dashoffset="${gaugeOffset.toFixed(2)}" />
          </svg>
          <div class="hero-gauge-center">
            <div class="hero-gauge-lbl" id="hero-gauge-lbl">${hasAnyFinalSim ? '模拟 GPA' : '当前 GPA'}</div>
            <div class="hero-gauge-val" id="hero-gauge-val">${rulesOk ? fmtGpa(gaugeTargetVal, rules) : '—'}</div>
            <div class="hero-gauge-max">/ ${esc(rules?.maxGpa ?? '—')}</div>
          </div>
        </div>

        <div class="hero-main">
          <div class="hero-eyebrow">
            ${esc(dataset.semester || '当前学期')} · ${portfolio.isUnweightedMode ? '无加权模式' : (settings.useWeightedGpa === false ? '当前主显：未加权 GPA' : '当前主显：加权 GPA')}
          </div>
          <div class="hero-title-row">
            <div class="hero-big-num" id="hero-cur-gpa">${rulesOk ? fmtGpa(baseGpaVal, rules) : '—'}</div>
            <span class="hero-sim-chip ${hasAnyFinalSim ? (simDelta >= 0 ? 'up' : 'down') : 'hidden'}" id="hero-sim-chip">
              模拟最终 <strong id="hero-sim-val">${rulesOk ? fmtGpa(simGpaVal, rules) : '—'}</strong>
              <span id="hero-sim-delta">${simDelta !== null ? fmtDeltaGpa(simDelta, rules) : ''}</span>
            </span>
          </div>
          <div class="hero-pills">
            ${avgPctIncluded === null ? '' : `<span class="hero-pill">📊 百分制均分 ${fmtPct(avgPctIncluded, rules)}</span>`}
            <span class="hero-pill">🎓 ${basePortfolio.totalCredits} 学分 · ${gradedCount} 门计分</span>
            ${checkedCount > 0
              ? `<span class="hero-pill ${mismatchCount === 0 ? 'ok' : 'warn'}">${mismatchCount === 0 ? `✓ ${matchedCount}/${checkedCount} 与 MB 一致` : `⚠ ${mismatchCount} 门权重偏差`}</span>`
              : ''}
            ${rulesOk && portfolio.gpaGap !== null
              ? `<span class="hero-pill ${portfolio.gpaGap <= 0 ? 'ok' : ''}">${portfolio.gpaGap <= 0 ? `🏆 已达目标 ${fmtInputVal(portfolio.targetGpa)}` : `🎯 距目标 ${fmtInputVal(portfolio.targetGpa)} 差 ${fmtGpa(Math.abs(portfolio.gpaGap), rules)}`}</span>`
              : ''}
            ${!portfolio.isUnweightedMode && rulesOk
              ? `<span class="hero-pill">${settings.useWeightedGpa === false ? `加权 ${fmtGpa(portfolio.weightedGpa, rules)}` : `未加权 ${fmtGpa(portfolio.unweightedGpa, rules)}`}</span>`
              : ''}
          </div>
        </div>

        <div class="hero-side">
          ${radarHtml}
          <button class="btn btn-xs hero-edit-rules-btn" id="kpi-edit-rules" type="button">课程体系与 GPA 规则</button>
        </div>
      </section>

      <!-- Today Command Strip -->
      <div class="cmd-strip">
        <section class="cmd-card" aria-label="最近截止的作业">
          <div class="cmd-head">
            <div class="cmd-title-wrap">
              <span class="cmd-accent-dot warn" aria-hidden="true"></span>
              <h2 class="card-title">最近截止的作业</h2>
            </div>
            <button class="btn btn-xs" id="cmd-view-all-tasks" type="button">查看全部 →</button>
          </div>
          ${urgentTop4.length === 0
            ? '<div class="cmd-empty">🎉 近期暂无紧急 DDL，保持好节奏！</div>'
            : `<div class="cmd-list">
                ${urgentTop4.map((t) => {
                  const cd = formatRichCountdown(t.dueDate, todayKey, now);
                  const url = safeUrl(t.url);
                  const cdCls = cd.level === 'danger' ? 'pill-danger' : (cd.level === 'warn' ? 'pill-warn' : (cd.level === 'info' ? 'pill-info' : ''));
                  const course = courseById.get(t.courseId);
                  const courseName = course?.name || t.courseName || '未标课程';
                  const theme = getSubjectTheme(courseName, course?.track || '');
                  const kindBadge = taskKind(t) === 'summative'
                    ? '<span class="pill pill-warn">⭐ 计分</span>'
                    : (taskKind(t) === 'formative' ? '<span class="pill pill-info">📝 练习</span>' : '<span class="pill">普通</span>');
                  return `
                    <div class="cmd-row ${url ? 'cmd-row-link' : ''}" style="${subjectStyleVars(theme)}">
                      <div class="cmd-row-main">
                        <div class="cmd-row-top">
                          <span class="subj-pill">${theme.icon} ${esc(shortCourseName(courseName, 12))}</span>
                          ${url
                            ? `<a class="cmd-item-link" href="${esc(url)}" target="_blank" rel="noreferrer" title="${esc(t.title)}"><span class="cmd-item-title">${esc(t.title)}</span>${EXT_LINK_SVG}</a>`
                            : `<span class="cmd-item-title" title="${esc(t.title)}">${esc(t.title)}</span>`}
                        </div>
                        <div class="cmd-item-sub">
                          ${kindBadge}
                          <span>${esc(formatDueWithWeekday(t))}</span>
                        </div>
                      </div>
                      <div class="cmd-row-right">
                        <span class="pill ${cdCls}">${esc(cd.text)}</span>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>`}
        </section>

        <section class="cmd-card" aria-label="最划算提分机会 Top 3">
          <div class="cmd-head">
            <div class="cmd-title-wrap">
              <span class="cmd-accent-dot" aria-hidden="true"></span>
              <h2 class="card-title">最划算提分机会 Top 3</h2>
            </div>
            <span class="muted">按距下一档最近排序</span>
          </div>
          ${!rulesOk
            ? '<div class="cmd-empty">配置 GPA 规则后自动识别最划算提分机会</div>'
            : (roiTop3.length === 0
              ? '<div class="cmd-empty">🏆 暂无可按百分比反推的提分机会</div>'
              : `<div class="cmd-list">
                  ${roiTop3.map((o) => {
                    const theme = getSubjectTheme(o.courseName, o.track);
                    const gapVal = Math.max(0, Number(o.gapPercent || 0));
                    return `
                      <button class="cmd-row cmd-row-btn" type="button" style="${subjectStyleVars(theme)}" data-focus-roi="${esc(o.courseId)}">
                        <div class="cmd-row-main">
                          <div class="cmd-row-top">
                            <span class="subj-pill">${theme.icon} ${esc(TRACK_LABELS[o.track] || o.track)}</span>
                            <span class="cmd-item-title">${esc(o.courseName)}</span>
                          </div>
                          <div class="cmd-item-sub">
                            <span>${fmtPct(o.currentPercent, rules)} (${esc(o.currentLabel || '—')}) → <strong>${esc(o.nextLabel || '下一档')}</strong></span>
                            ${o.gpaGain > 0 ? `<span style="color:var(--positive);font-weight:720;">${fmtDeltaGpa(o.gpaGain, rules)} GPA</span>` : ''}
                          </div>
                        </div>
                        <div class="cmd-row-right">
                          <span class="pill pill-accent">仅差 ${gapVal.toFixed(1)}%</span>
                        </div>
                      </button>
                    `;
                  }).join('')}
                </div>`)}
        </section>
      </div>

      <!-- All-in-One Colorful Course Cards -->
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">全部科目</h2>
            <div class="muted">${esc(dataset.semester || '当前学期')} · 点击科目查看作业、消息和成绩详情</div>
          </div>
          <span class="pill pill-accent">共 ${portfolio.results.length} 门 · ${gradedCount} 门已计入 GPA</span>
        </div>
        <div class="stack">
          ${groups.length === 0
            ? '<div class="muted">当前暂无计入 GPA 的学术课程，可展开下方其他课程重新勾选计入。</div>'
            : settings.profileId !== 'bnds-ap-newui'
              ? `<div class="course-grid">${groups.flatMap(g => g.items).map(renderCourseCardHtml).join('')}</div>`
              : groups.map((g) => `
              <div class="track-group">
                <div class="track-group-head">
                  <span>${esc(g.label)}</span>
                  <span class="pill">${g.items.length}</span>
                </div>
                <div class="course-grid">
                  ${g.items.map(renderCourseCardHtml).join('')}
                </div>
              </div>
            `).join('')}

          ${otherResults.length > 0 ? `
            <details class="non-gpa-details" id="non-gpa-details" ${ui.nonGpaExpanded ? 'open' : ''}>
              <summary>
                <span>不计入 GPA 的课程 (${otherResults.length} 门)</span>
                <svg class="non-gpa-chevron" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
              </summary>
              <div class="non-gpa-body">
                <div class="course-grid">
                  ${otherResults.map(renderCourseCardHtml).join('')}
                </div>
              </div>
            </details>
          ` : ''}
        </div>
      </div>

      ${simulatable.length === 0 ? '' : `
      <section class="sim-sprint-card" id="sprint-simulator" aria-label="全科期末总分模拟器">
        <div class="sprint-head">
          <div>
            <h2 class="card-title" style="font-size:17px;">🚀 全科期末总分模拟器（All-in-One Final Sprint Simulator）</h2>
            <div class="muted" style="margin-top:3px;">以下滑块模拟各科「期末考试」分数（仅占期末权重，按平时成绩 + 期末加权合成最终总评），顶部 GPA 实时联动</div>
          </div>
          <div class="row">
            <div class="sprint-summary-bar">
              <span>当前 ${rulesOk ? fmtGpa(baseGpaVal, rules) : '—'}</span>
              <span class="sprint-gpa-arrow">→</span>
              <span class="sprint-gpa-sim" id="sprint-sim-gpa">${rulesOk ? fmtGpa(simGpaVal, rules) : '—'}</span>
              <span class="pill ${simDelta === null ? '' : (simDelta >= 0 ? 'pill-positive' : 'pill-danger')} ${hasAnyFinalSim ? '' : 'hidden'}" id="sprint-sim-delta">${simDelta !== null ? fmtDeltaGpa(simDelta, rules) : ''}</span>
            </div>
          </div>
        </div>
        <div class="row" style="margin-bottom:14px;">
          <button class="btn btn-xs" id="sprint-preset-cur" type="button">期末按当前均分</button>
          <button class="btn btn-xs btn-primary" id="sprint-preset-95" type="button">期末全考 95%</button>
          <button class="btn btn-xs" id="sprint-preset-100" type="button">期末全考 100%（极限最高）</button>
          <button class="btn btn-xs" id="sprint-preset-85" type="button">期末全考 85%</button>
          <button class="btn btn-xs btn-danger" id="sprint-preset-reset" type="button">清空全部模拟</button>
        </div>

        <div class="sprint-col-head" aria-hidden="true">
          <span>课程（当前平时总评）</span>
          <span class="sprint-col-center">期末占比</span>
          <span class="sprint-col-slider">模拟期末考试分 (0–100%)</span>
          <span class="sprint-col-right">合成最终总评 &amp; 绩点</span>
          <span class="sprint-col-center">操作</span>
        </div>

        <div class="sprint-list">
          ${simulatable.map((r) => {
            const theme = getSubjectTheme(r.course.name, r.track);
            const bRes = baseByCourse.get(r.course.id) || r;
            const simObj = simulations[r.course.id] || {};
            const hasTunedCats = Boolean(
              (simObj.categoryOverrides && Object.keys(simObj.categoryOverrides).length > 0)
              || simObj.otherAssumePercent != null
              || (Array.isArray(simObj.hypotheticalTasks) && simObj.hypotheticalTasks.length > 0),
            );
            const hasSavedFinal = simObj.finalExamPercent !== undefined && simObj.finalExamPercent !== null;
            const curVal = hasSavedFinal
              ? Number(simObj.finalExamPercent)
              : (bRes.currentPercent !== null ? roundTo(Math.max(0, Math.min(100, bRes.currentPercent)), 1) : 90);
            const disabled = !(r.finalWeight > 0);
            const projPct = disabled
              ? bRes.currentPercent
              : (Number(r.preFinalContribution || 0) + curVal * (r.finalWeight / 100));
            const gp = rulesOk ? coursePointOf(r, portfolio, settings) : null;
            return `
              <div class="sprint-row" style="${subjectStyleVars(theme)}" data-sprint-row="${esc(r.course.id)}">
                <div class="sprint-course">
                  <div class="cc-icon" style="width:30px;height:30px;font-size:15px;" aria-hidden="true">${theme.icon}</div>
                  <div class="sprint-course-info">
                    <div class="sprint-course-name" title="${esc(r.course.name)}">${esc(r.course.name)}</div>
                    <div class="sprint-course-cur">
                      <span>当前 ${fmtPct(bRes.currentPercent, rules)} (${esc(bRes.currentBand?.label || '—')})</span>
                      ${hasTunedCats ? '<span class="sprint-tuned-tag">含分类微调</span>' : ''}
                    </div>
                  </div>
                </div>
                <span class="pill sprint-weight-pill" style="background:${theme.soft};color:${theme.accent};">期末 ${r.finalWeight}%</span>
                <div class="sprint-slider-wrap">
                  <input class="sprint-slider" type="range" min="0" max="100" step="0.5" value="${curVal}"
                    data-sprint-slider="${esc(r.course.id)}" ${disabled ? 'disabled' : ''}
                    aria-label="${esc(r.course.name)} 期末模拟分数" />
                </div>
                <div class="sprint-val ${!disabled && !hasSavedFinal ? 'idle' : ''}" data-sprint-val="${esc(r.course.id)}">${disabled ? '定分' : (hasSavedFinal ? `${curVal}%` : `未锁 · ${curVal}%`)}</div>
                <div class="sprint-proj" data-sprint-proj="${esc(r.course.id)}">
                  ${buildSprintProjHtml(r, bRes, projPct, gp, theme)}
                </div>
                <button class="btn btn-xs" type="button" data-sprint-tune="${esc(r.course.id)}">精调</button>
              </div>
            `;
          }).join('')}
        </div>
      </section>`}

    </div>
  `;

  // Event bindings
  el.querySelector('#hero-radar-btn')?.addEventListener('click', () => goTab('schedule'));
  el.querySelector('#kpi-edit-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  el.querySelector('#cmd-view-all-tasks')?.addEventListener('click', () => openTasks());
  for (const btn of el.querySelectorAll('[data-focus-roi], [data-sprint-tune]')) {
    btn.addEventListener('click', () => goTab(courseHref(btn.dataset.focusRoi || btn.dataset.sprintTune)));
  }
  el.querySelector('#non-gpa-details')?.addEventListener('toggle', (e) => {
    ui.nonGpaExpanded = Boolean(e.currentTarget.open);
  });

  // All-in-One Final Sprint Simulator — 60fps live preview + persist on change
  const sprintSliders = Array.from(el.querySelectorAll('[data-sprint-slider]'));
  const readPreviewSims = (changedCid) => {
    const preview = deepClone(appState.simulations || {});
    if (!changedCid) return preview;
    const sl = sprintSliders.find((s) => s.dataset.sprintSlider === changedCid);
    if (sl && !sl.disabled) {
      if (!preview[changedCid]) preview[changedCid] = {};
      preview[changedCid].finalExamPercent = Number(sl.value);
    }
    return preview;
  };
  const updateSprintLive = (previewSims, changedCid) => {
    const nextPort = evaluatePortfolio(dataset.courses, settings, previewSims);
    const nextSimGpa = nextPort.primaryGpa;
    const nextDelta = rulesOk && baseGpaVal !== null && nextSimGpa !== null ? nextSimGpa - baseGpaVal : null;

    const spSimEl = el.querySelector('#sprint-sim-gpa');
    const spDeltaEl = el.querySelector('#sprint-sim-delta');
    if (spSimEl) spSimEl.textContent = rulesOk ? fmtGpa(nextSimGpa, rules) : '—';
    if (spDeltaEl) {
      spDeltaEl.classList.remove('hidden');
      spDeltaEl.className = `pill ${nextDelta === null ? '' : (nextDelta >= 0 ? 'pill-positive' : 'pill-danger')}`;
      spDeltaEl.textContent = nextDelta !== null ? fmtDeltaGpa(nextDelta, rules) : '—';
    }

    const heroArc = el.querySelector('#hero-gauge-arc');
    const heroGVal = el.querySelector('#hero-gauge-val');
    const heroGLbl = el.querySelector('#hero-gauge-lbl');
    const heroSimChip = el.querySelector('#hero-sim-chip');
    const heroSimVal = el.querySelector('#hero-sim-val');
    const heroSimDelta = el.querySelector('#hero-sim-delta');
    if (heroArc && rulesOk && nextSimGpa !== null) {
      heroArc.setAttribute('stroke-dashoffset', (gaugeCirc * (1 - Math.max(0, Math.min(1, nextSimGpa / maxGpa)))).toFixed(2));
    }
    if (heroGVal && rulesOk) heroGVal.textContent = fmtGpa(nextSimGpa, rules);
    if (heroGLbl) heroGLbl.textContent = '模拟 GPA';
    if (heroSimChip) {
      heroSimChip.classList.remove('hidden');
      heroSimChip.className = `hero-sim-chip ${nextDelta !== null && nextDelta < 0 ? 'down' : 'up'}`;
    }
    if (heroSimVal && rulesOk) heroSimVal.textContent = fmtGpa(nextSimGpa, rules);
    if (heroSimDelta) heroSimDelta.textContent = nextDelta !== null ? fmtDeltaGpa(nextDelta, rules) : '';

    for (const sl of sprintSliders) {
      const scid = sl.dataset.sprintSlider;
      const val = Number(sl.value);
      if (scid === changedCid && !sl.disabled) {
        const valEl = el.querySelector(`[data-sprint-val="${CSS.escape(scid)}"]`);
        if (valEl) {
          valEl.classList.remove('idle');
          valEl.textContent = `${val}%`;
        }
      }
      const rowRes = nextPort.results.find((r) => r.course.id === scid);
      const bRes = baseByCourse.get(scid) || rowRes;
      const projEl = el.querySelector(`[data-sprint-proj="${CSS.escape(scid)}"]`);
      if (rowRes && projEl) {
        const theme = getSubjectTheme(rowRes.course.name, rowRes.track);
        const disabled = !(rowRes.finalWeight > 0);
        const projPct = disabled
          ? bRes.currentPercent
          : (Number(rowRes.preFinalContribution || 0) + val * (rowRes.finalWeight / 100));
        const gp = rulesOk ? coursePointOf(rowRes, nextPort, settings) : null;
        projEl.innerHTML = buildSprintProjHtml(rowRes, bRes, projPct, gp, theme);
      }
    }
  };

  sprintSliders.forEach((sl) => {
    sl.addEventListener('input', () => {
      const scid = sl.dataset.sprintSlider;
      updateSprintLive(readPreviewSims(scid), scid);
    });
    sl.addEventListener('change', async () => {
      appState.simulations = readPreviewSims(sl.dataset.sprintSlider);
      await saveSims();
    });
  });

  const applySprintPreset = async (mode) => {
    if (mode === 'reset') {
      appState.simulations = {};
      await saveSims();
      toast('已清空全部模拟，已还原至 MB 官方成绩');
      render();
      return;
    }
    const nextSims = deepClone(appState.simulations || {});
    for (const r of simulatable) {
      const scid = r.course.id;
      if (r.finalWeight > 0) {
        const bRes = baseByCourse.get(scid) || r;
        const target = mode === 'cur'
          ? (bRes.currentPercent !== null ? roundTo(Math.max(0, Math.min(100, bRes.currentPercent)), 1) : 90)
          : (mode === '100' ? 100 : (mode === '95' ? 95 : 85));
        nextSims[scid] = { ...(nextSims[scid] || {}), finalExamPercent: target };
      }
    }
    appState.simulations = nextSims;
    await saveSims();
    const msg = mode === 'cur'
      ? '已按当前均分设置全科期末'
      : (mode === '100' ? '已设置全科期末 100%（极限最高）' : `已设置全科期末 ${mode}%`);
    toast(msg);
    render();
  };
  el.querySelector('#sprint-preset-cur')?.addEventListener('click', () => applySprintPreset('cur'));
  el.querySelector('#sprint-preset-95')?.addEventListener('click', () => applySprintPreset('95'));
  el.querySelector('#sprint-preset-100')?.addEventListener('click', () => applySprintPreset('100'));
  el.querySelector('#sprint-preset-85')?.addEventListener('click', () => applySprintPreset('85'));
  el.querySelector('#sprint-preset-reset')?.addEventListener('click', () => applySprintPreset('reset'));

}

function renderCoursePage(el) {
  const { settings, dataset, simulations } = appState;
  const rules = settings.gpaRules;
  const portfolio = evaluatePortfolio(dataset.courses, settings, simulations);
  const rulesOk = Boolean(portfolio.rulesStatus?.configured);
  const active = portfolio.results.find((r) => r.course.id === ui.selectedCourseId);
  if (!active) {
    el.innerHTML = `<section class="card"><h2 class="card-title">未找到这门课</h2><p>请检查是否已同步本学期课程，或从科目列表重新打开。</p><a class="btn" href="#gpa">返回全部科目</a></section>`;
    return;
  }
  const cid = active.course.id;
  const activeBands = getSortedBands(rules, active.track);
  const activeTrackScale = rules?.trackScales?.[active.track] || null;
  const sim = simulations[cid] || {};
  const sliderVal = sim.finalExamPercent !== undefined && sim.finalExamPercent !== null ? sim.finalExamPercent : 92;

  const customTarget = ui.customTargetPct[cid] !== undefined
    ? ui.customTargetPct[cid]
    : (active.targetBand?.minPercent ?? 90);
  const customReq = solveRequiredFinal({
    targetPercent: customTarget,
    preFinalContribution: active.preFinalContribution,
    finalWeight: active.finalWeight,
    currentPercent: active.currentPercent,
    precision: rules?.precision ?? 2,
    rounding: rules?.rounding || 'round',
  });
  const [customSCls, customSTxt] = statusBadge(customReq.status);

  const hypTasks = Array.isArray(sim.hypotheticalTasks) ? sim.hypotheticalTasks : [];
  const baseNoHypPort = hypTasks.length > 0
    ? evaluatePortfolio(dataset.courses, settings, {
      ...simulations,
      [cid]: { ...sim, hypotheticalTasks: [] },
    })
    : null;
  const hypCourseDelta = baseNoHypPort
    ? (() => {
      const baseRes = baseNoHypPort.results.find((r) => r.course.id === cid);
      if (!baseRes || baseRes.effectivePercent === null || active.effectivePercent === null) return null;
      return active.effectivePercent - baseRes.effectivePercent;
    })()
    : null;
  const hypGpaDelta = baseNoHypPort && rulesOk && portfolio.primaryGpa !== null && baseNoHypPort.primaryGpa !== null
    ? portfolio.primaryGpa - baseNoHypPort.primaryGpa
    : null;
  const hasOverride = Boolean(settings.courseOverrides?.[cid] && Object.keys(settings.courseOverrides[cid]).length > 0);
  const activeTheme = getSubjectTheme(active.course.name, active.track);
  const courseTasks = dataset.tasks.filter(t => t.courseId === cid);
  const pending = courseTasks.filter(t => isTaskActive(t, settings.localDone))
    .sort((a, b) => (Date.parse(a.dueDate) || Infinity) - (Date.parse(b.dueDate) || Infinity));
  const messages = buildInbox(appState).filter(m => m.courseId === cid);
  const unread = messages.filter(m => !m.read);
  const latest = unread[0] || messages[0];
  const classPath = dataset.source === 'live' && /^\d+$/.test(cid)
    ? schoolLink(dataset.schoolOrigin, `/student/classes/${cid}`) : '';
  const noGrade = !active.canSimulate && active.unweightedPoint === null;
  const gradeInfo = active.gradeSource === 'manual' ? '手动等级' : 'ManageBac 总评';

  el.innerHTML = `
    <div class="stack course-page" style="${subjectStyleVars(activeTheme)}">
      <div class="row-between course-nav">
        <a class="btn btn-sm" data-route data-back-overview href="#gpa">← 全部科目</a>
        <div class="row">
          ${classPath ? `<a class="btn btn-sm" href="${esc(classPath)}/class_stream" target="_blank" rel="noreferrer">班级动态 ${EXT_LINK_SVG}</a>
            <a class="btn btn-sm" href="${esc(classPath)}/discussions" target="_blank" rel="noreferrer">课程讨论 ${EXT_LINK_SVG}</a>` : ''}
          <select id="course-switch" aria-label="切换科目">
            ${dataset.courses.map(c => `<option value="${esc(c.id)}" ${c.id === cid ? 'selected' : ''}>${esc(c.name)}${c.code ? ` · ${esc(c.code)}` : ''}</option>`).join('')}
          </select>
        </div>
      </div>
      <section class="card course-summary" aria-label="本课概览">
        <div class="course-mark">
          <span class="muted">当前总评</span>
          <strong>${noGrade ? '待出分' : `${active.currentPercent !== null ? fmtPct(active.currentPercent, rules) + ' ' : ''}${esc(active.currentBand.label)}`}</strong>
          <span>${active.includeInGpa ? `${active.credits} 学分` : '不计入 GPA'}</span>
        </div>
        <button type="button" id="course-tasks" class="course-summary-item">
          <span class="course-summary-label">本课作业 · ${pending.length} 待办 <span aria-hidden="true">→</span></span>
          <strong>${esc(pending[0]?.title || '暂无待办')}</strong>
          <span class="muted">${pending[0] ? `截止 ${esc(formatDueWithWeekday(pending[0]))}` : `查看全部 ${courseTasks.length} 项记录`}</span>
        </button>
        <a href="#messages/${esc(encodeURIComponent(cid))}" data-route class="course-summary-item">
          <span class="course-summary-label">本课消息 · ${unread.length} 未读 <span aria-hidden="true">→</span></span>
          <strong>${esc(latest?.title || '暂无本课消息')}</strong>
          <span class="muted">${esc(latest?.detail || '查看本课通知和老师评语')}</span>
        </a>
      </section>
      <!-- Single-Course Deep Workbench -->
      <div class="card" id="deep-workbench" style="${subjectStyleVars(activeTheme)}">
        <div class="card-head" style="align-items:flex-start;">
          <div>
            <div class="row">
              <span class="cc-icon" style="width:30px;height:30px;font-size:15px;" aria-hidden="true">${activeTheme.icon}</span>
              <h2 class="card-title">成绩与算分</h2>
              <span class="pill track-${esc(active.track)}">${esc(TRACK_LABELS[active.track] || active.track)}</span>
              ${activeTrackScale ? `<span class="pill pill-info" title="该课程类型使用独立 GPA 换算表">${esc(activeTrackScale.name || `${TRACK_LABELS[active.track] || active.track} 专属 GPA 表`)}</span>` : ''}
              ${active.course.code ? `<span class="muted mono">${esc(active.course.code)}</span>` : ''}
              ${active.matchesOfficial === true ? '<span class="pill pill-positive">✓ 与 MB 官方总评一致</span>' : ''}
              ${active.matchesOfficial === false ? `<span class="pill pill-warn">MB 官方 ${fmtPct(active.officialPercent, rules)}（请核对权重）</span>` : ''}
            </div>
            <div class="muted" style="margin-top:6px;">
              ${noGrade ? '暂时没有总评，可手动选择等级。' : !active.canSimulate ? `${gradeInfo} ${esc(active.currentBand.label)} · 绩点 ${fmtGpa(coursePointOf(active, portfolio, settings), rules)}。有百分比后可模拟期末成绩。` : `已出分权重 ${active.earnedWeight}% / ${active.totalWeight}% · 模拟分类 <strong>${esc(active.finalCategoryName)} (${active.finalWeight}%)</strong>`}
              ${active.simulatedFinal !== null ? ` · <span style="color:var(--accent-ink);font-weight:650;">已锁定模拟期末 ${fmtPct(active.simulatedFinal, rules)}</span>` : ''}
            </div>
          </div>
          <div class="workbench-head-controls">
            <label class="inline-field">
              <input type="checkbox" id="co-include" ${active.includeInGpa ? 'checked' : ''} /> 计入 GPA
            </label>
            <label class="inline-field">学分
              <input type="number" id="co-credits" step="0.5" min="0.25" max="10" value="${active.credits}" style="width:62px;" />
            </label>
            ${rules?.weightingMode !== 'table' && rules?.weightingMode !== 'none' ? `
              <label class="inline-field">加权 +
                <input type="number" id="co-bonus" step="0.05" min="0" max="2" value="${active.bonus}" style="width:62px;" />
              </label>
            ` : ''}
            <label class="inline-field">总评
              <select id="co-grade">${gradeOptions(activeBands, settings.courseOverrides?.[cid]?.gradeLabel)}</select>
            </label>
            <label class="inline-field">目标
              <select id="co-target">
                ${activeBands.filter((b) => b.label).map((b) => `
                  <option value="${esc(b.label)}" ${active.targetLabel === b.label ? 'selected' : ''}>${esc(b.label)}${b.minPercent !== null ? ` (≥${b.minPercent}%)` : ''}</option>
                `).join('')}
              </select>
            </label>
            ${hasOverride ? '<button class="btn btn-xs" id="co-reset" type="button">还原覆盖</button>' : ''}
          </div>
        </div>

        ${!active.canSimulate ? '' : `<div class="grid-calc">
          <div class="stack">
            <div>
              <div class="row-between" style="margin-bottom:8px;">
                <strong>分类均分与权重</strong>
                ${active.otherUngradedCats.length > 0 ? `
                  <div class="row">
                    <button class="btn btn-xs" id="btn-assume-cur" type="button">未考项按均分 (${active.currentPercent !== null ? active.currentPercent.toFixed(1) : 90}%)</button>
                    <button class="btn btn-xs" id="btn-assume-100" type="button">按 100%</button>
                  </div>
                ` : ''}
              </div>
              <div class="table-wrap">
                <table class="tbl">
                  <thead>
                    <tr>
                      <th>分类</th>
                      <th class="num">权重</th>
                      <th class="num">当前均分</th>
                      <th class="num">假设分</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr class="hl-row">
                      <td><strong>Overall</strong></td>
                      <td class="num">100%</td>
                      <td class="num"><strong>${fmtPct(active.currentPercent, rules)}</strong> ${active.currentBand?.label ? `<span class="muted">${esc(active.currentBand.label)}</span>` : ''}</td>
                      <td class="num"><span class="muted">预测</span> <strong>${fmtPct(active.effectivePercent, rules)}</strong></td>
                    </tr>
                    ${active.categories.map((cat) => {
                      const isFinalRow = cat.id === active.finalCategoryId && !cat.hasScore;
                      const catDisplayAvg = cat.effectiveAverage !== undefined && cat.effectiveAverage !== null
                        ? cat.effectiveAverage
                        : cat.average;
                      const hasHypImpact = (cat.hypotheticalCount || 0) > 0;
                      return `
                        <tr>
                          <td>
                            <span>${esc(cat.name)}</span>
                            ${cat.inferredWeight ? ' <span class="pill" title="权重由 100% - 其余权重自动补全">推算权重</span>' : ''}
                            ${isFinalRow ? ' <span class="pill pill-accent">反推目标</span>' : ''}
                            ${hasHypImpact ? ` <span class="pill pill-info">含 ${cat.hypotheticalCount} 条假设</span>` : ''}
                          </td>
                          <td class="num">${cat.weight}%</td>
                          <td class="num">
                            ${cat.hasScore
                              ? `<strong>${fmtPct(catDisplayAvg, rules)}</strong> ${hasHypImpact ? `<span class="muted">原 ${fmtPct(cat.average, rules)}</span>` : `<span class="muted">${esc(cat.letter || cat.band?.label || '')}</span>`}`
                              : (catDisplayAvg !== null && catDisplayAvg !== undefined
                                ? `<strong>${fmtPct(catDisplayAvg, rules)}</strong> <span class="pill pill-info">假设</span>`
                                : '<span class="muted">未出分</span>')}
                          </td>
                          <td class="num">
                            ${isFinalRow
                              ? '<span class="muted">见右侧滑块</span>'
                              : (!cat.hasScore
                                ? `<input type="number" min="0" max="100" step="0.5" data-cat-sim="${esc(cat.id)}" value="${sim.categoryOverrides?.[cat.id] ?? active.defaultOtherAssume}" style="width:72px;text-align:right;" />`
                                : '<span class="muted">已定分</span>')}
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>

              <details style="margin-top:10px;">
                <summary class="muted" style="cursor:pointer;">展开编辑本课分类权重（若 MB 存在省略号截断）</summary>
                <div class="stack-sm" style="margin-top:8px;">
                  ${active.categories.map((c, idx) => `
                    <div style="display:grid;grid-template-columns:1fr 78px auto;gap:7px;align-items:center;">
                      <input type="text" data-ec-idx="${idx}" data-ec-field="name" data-ec-id="${esc(c.id)}" value="${esc(c.name)}" />
                      <input type="number" step="0.5" min="0" max="100" data-ec-idx="${idx}" data-ec-field="weight" value="${c.weight}" />
                      <label class="inline-field"><input type="checkbox" data-ec-idx="${idx}" data-ec-field="isFinal" ${c.isFinal ? 'checked' : ''} /> 期末</label>
                    </div>
                  `).join('')}
                  <div><button class="btn btn-xs btn-primary" id="btn-save-ec" type="button">保存权重并重新核对</button></div>
                </div>
              </details>
            </div>

            <div class="hypo-panel" ${active.categories.length ? '' : 'hidden'}>
              <div class="row-between">
                <strong style="font-size:13px;">+ 假设新增测验 / 作业模拟器</strong>
                <span class="muted">
                  ${hypTasks.length > 0 && hypCourseDelta !== null
                    ? `课程 ${hypCourseDelta >= 0 ? '+' : ''}${hypCourseDelta.toFixed(2)}%${hypGpaDelta !== null ? ` · 总 GPA ${fmtDeltaGpa(hypGpaDelta, rules)}` : ''}`
                    : '实时融合进分类均分与总 GPA'}
                </span>
              </div>
              <form class="hypo-form" id="hypo-form">
                <select id="hypo-cat" aria-label="选择分类">
                  ${active.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${c.weight}%)</option>`).join('')}
                </select>
                <input type="text" id="hypo-title" placeholder="例如 Unit 6 Quiz" />
                <input type="number" id="hypo-score" placeholder="得分" step="0.5" min="0" required />
                <input type="number" id="hypo-max" placeholder="满分" step="0.5" min="0.5" value="100" required />
                <button class="btn btn-xs btn-primary" type="submit">添加</button>
              </form>
              ${hypTasks.length === 0
                ? '<div class="muted" style="margin-top:8px;">尚未添加假设作业。输入得分/满分可查看对分类均分、本课总评与总 GPA 的实时影响。</div>'
                : hypTasks.map((ht, idx) => {
                  const catName = active.categories.find((c) => c.id === ht.categoryId)?.name || ht.categoryId || '未分类';
                  const htPct = ht.maxScore > 0 ? roundTo((ht.score / ht.maxScore) * 100, 1) : 0;
                  return `
                    <div class="hypo-item">
                      <div style="min-width:0;flex:1;">
                        <strong>${esc(ht.title || '假设任务')}</strong>
                        <span class="muted"> · ${esc(catName)} · ${ht.score}/${ht.maxScore} (${htPct}%)</span>
                      </div>
                      <button class="btn btn-xs btn-danger" data-del-hypo="${idx}" type="button">删除</button>
                    </div>
                  `;
                }).join('')}
            </div>
          </div>

          <div class="stack">
            <div class="sim-panel">
              <div class="row-between">
                <strong style="font-size:13.5px;">单科期末精调（${esc(active.finalCategoryName)} 占 ${active.finalWeight}%）</strong>
                <strong id="sim-exam-lbl" style="font-size:18px;color:var(--subj-accent);" class="tabnum">${sliderVal}%</strong>
              </div>
              <input type="range" id="sim-slider" min="0" max="100" step="0.5" value="${sliderVal}" aria-label="期末模拟分数" />
              <div class="sim-metrics" id="sim-metrics"></div>
              <div class="row-between" style="margin-top:11px;">
                <span class="muted">除期末外已累积贡献：<strong>${fmtPct(active.preFinalContribution, rules, '')}</strong> / ${active.preFinalWeight}%</span>
                <button class="btn btn-xs ${sim.finalExamPercent !== undefined ? 'btn-accent' : ''}" id="btn-lock-sim" type="button">
                  ${sim.finalExamPercent !== undefined ? '已计入总 GPA（点此解锁）' : '锁定并计入总 GPA'}
                </button>
              </div>
            </div>

            <div class="custom-target-box">
              <div class="row" style="gap:6px;">
                <span>想冲到</span>
                <input type="number" id="custom-target-pct" min="0" max="100" step="0.5" value="${customTarget}" style="width:74px;text-align:right;" />
                <span>%，期末至少考</span>
              </div>
              <div class="row" id="custom-target-out">
                <strong style="font-size:15px;" class="tabnum">${fmtReq(customReq, rules)}</strong>
                <span class="pill ${customSCls}">${customSTxt}</span>
              </div>
            </div>

            <div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>目标等级</th>
                    <th class="num">总评线</th>
                    <th class="num">${esc(active.finalCategoryName)} 至少</th>
                    <th>难度</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  ${active.targetMatrix.length === 0
                    ? '<tr><td colspan="5" class="muted">当前 GPA 规则尚无有效等级边界，可前往「GPA 规则配置」填写；上方自定义目标 % 仍可直接使用。</td></tr>'
                    : active.targetMatrix.map((row) => {
                      const [sCls, sTxt] = statusBadge(row.status);
                      const meterPct = Math.max(0, Math.min(100, row.requiredPercent ?? 0));
                      const color = row.status === 'secured' ? '#2c7a64' : (row.status === 'achievable' ? '#3f7fd9' : (row.status === 'stretch' ? '#c98a2e' : '#c84332'));
                      return `
                        <tr class="clickable ${row.label === active.targetLabel ? 'hl-row' : ''}" data-jump-req="${row.requiredPercent ?? ''}" title="点击将滑块定位到该分数">
                          <td><strong>${esc(row.label)}</strong></td>
                          <td class="num">${row.minPercent}%${rules?.roundToIntegerAtHalf && row.effectiveThreshold !== null && row.effectiveThreshold !== row.minPercent ? ` <span class="muted">(≥${row.effectiveThreshold}%)</span>` : ''}</td>
                          <td class="num"><strong>${fmtReq(row, rules)}</strong></td>
                          <td><span class="meter"><i style="width:${meterPct}%;background:${color};"></i></span></td>
                          <td><span class="pill ${sCls}">${sTxt}</span></td>
                        </tr>
                      `;
                    }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>`}
      </div>
    </div>
  `;

  // Deep workbench bindings
  el.querySelector('#course-switch').addEventListener('change', e => {
    goTab(courseHref(e.target.value), { replace: true });
  });
  el.querySelector('#course-tasks').addEventListener('click', () => openTasks(pending.length ? 'all' : 'done', cid));
  const saveOverride = (patch) => {
    const cur = settings.courseOverrides?.[cid] || {};
    patchSettings({ courseOverrides: { [cid]: { ...cur, ...patch } } });
  };
  el.querySelector('#co-include')?.addEventListener('change', (e) => saveOverride({ includeInGpa: e.target.checked }));
  el.querySelector('#co-credits')?.addEventListener('change', (e) => saveOverride({ credits: toNum(e.target.value, 1) || 1 }));
  el.querySelector('#co-bonus')?.addEventListener('change', (e) => saveOverride({ bonus: toNum(e.target.value, 0) ?? 0 }));
  el.querySelector('#co-grade')?.addEventListener('change', (e) => saveOverride({ gradeLabel: e.target.value }));
  el.querySelector('#co-target')?.addEventListener('change', (e) => saveOverride({ targetLabel: e.target.value }));
  el.querySelector('#co-reset')?.addEventListener('click', () => {
    patchSettings({ courseOverrides: { [cid]: null } });
    toast('已还原该课程的默认设置');
  });

  el.querySelectorAll('[data-cat-sim]').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const s = { ...(appState.simulations[cid] || {}) };
      s.categoryOverrides = { ...(s.categoryOverrides || {}), [inp.dataset.catSim]: toNum(inp.value, active.defaultOtherAssume) };
      appState.simulations[cid] = s;
      await saveSims();
      render();
    });
  });

  el.querySelector('#btn-assume-cur')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    s.categoryOverrides = {};
    s.otherAssumePercent = active.currentPercent ?? 90;
    appState.simulations[cid] = s;
    await saveSims();
    render();
  });

  el.querySelector('#btn-assume-100')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    s.categoryOverrides = {};
    s.otherAssumePercent = 100;
    appState.simulations[cid] = s;
    await saveSims();
    render();
  });

  el.querySelector('#btn-save-ec')?.addEventListener('click', () => {
    const map = new Map();
    el.querySelectorAll('[data-ec-idx]').forEach((inp) => {
      const i = Number(inp.dataset.ecIdx);
      const orig = active.categories[i];
      if (!map.has(i)) {
        map.set(i, { id: orig.id, name: orig.name, weight: orig.weight, average: orig.average, letter: orig.letter, isFinal: orig.isFinal });
      }
      const rec = map.get(i);
      const f = inp.dataset.ecField;
      if (f === 'name') rec.name = inp.value.trim() || orig.name;
      else if (f === 'weight') rec.weight = Math.max(0, toNum(inp.value, 0) ?? 0);
      else if (f === 'isFinal') rec.isFinal = inp.checked;
    });
    saveOverride({ categories: Array.from(map.values()) });
    toast('已保存分类权重并重新核对');
  });

  el.querySelector('#hypo-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const score = toNum(el.querySelector('#hypo-score').value, null);
    const maxScore = toNum(el.querySelector('#hypo-max').value, null);
    if (score === null || maxScore === null || maxScore <= 0) {
      toast('请输入有效的得分和满分');
      return;
    }
    const s = { ...(appState.simulations[cid] || {}) };
    const list = Array.isArray(s.hypotheticalTasks) ? [...s.hypotheticalTasks] : [];
    list.push({
      title: el.querySelector('#hypo-title').value.trim() || `假设任务 #${list.length + 1}`,
      categoryId: el.querySelector('#hypo-cat').value,
      score,
      maxScore,
      weightInCategory: 1,
    });
    s.hypotheticalTasks = list;
    appState.simulations[cid] = s;
    await saveSims();
    toast('已加入假设任务并重算');
    render();
  });

  el.querySelectorAll('[data-del-hypo]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delHypo);
      const s = { ...(appState.simulations[cid] || {}) };
      const list = Array.isArray(s.hypotheticalTasks) ? [...s.hypotheticalTasks] : [];
      list.splice(idx, 1);
      s.hypotheticalTasks = list;
      appState.simulations[cid] = s;
      await saveSims();
      render();
    });
  });

  const customInput = el.querySelector('#custom-target-pct');
  const customOut = el.querySelector('#custom-target-out');
  customInput?.addEventListener('input', () => {
    const val = toNum(customInput.value, null);
    ui.customTargetPct[cid] = val;
    const req = solveRequiredFinal({
      targetPercent: val,
      preFinalContribution: active.preFinalContribution,
      finalWeight: active.finalWeight,
      currentPercent: active.currentPercent,
      precision: rules?.precision ?? 2,
      rounding: rules?.rounding || 'round',
    });
    const [cls, txt] = statusBadge(req.status);
    customOut.innerHTML = `<strong style="font-size:15px;" class="tabnum">${fmtReq(req, rules)}</strong> <span class="pill ${cls}">${txt}</span>`;
  });

  const slider = el.querySelector('#sim-slider');
  if (!slider) return;
  const lbl = el.querySelector('#sim-exam-lbl');
  const metrics = el.querySelector('#sim-metrics');
  const updatePreview = () => {
    const exam = Number(slider.value);
    lbl.textContent = `${exam}%`;
    const projected = roundWithMode(
      active.preFinalContribution + exam * (active.finalWeight / 100),
      rules?.precision === 3 ? 3 : 2,
      rules?.rounding || 'round',
    );
    const band = scoreToBand(projected, rules, active.track);
    const previewSims = { ...appState.simulations, [cid]: { ...(appState.simulations[cid] || {}), finalExamPercent: exam } };
    const nextPort = evaluatePortfolio(dataset.courses, settings, previewSims);
    const wDelta = rulesOk && nextPort.weightedGpa !== null && portfolio.weightedGpa !== null ? nextPort.weightedGpa - portfolio.weightedGpa : null;
    const uwDelta = rulesOk && nextPort.unweightedGpa !== null && portfolio.unweightedGpa !== null ? nextPort.unweightedGpa - portfolio.unweightedGpa : null;

    metrics.innerHTML = portfolio.isUnweightedMode
      ? `
      <div class="sim-tile">
        <div class="sim-tile-l">预测本课总评</div>
        <div class="sim-tile-v">${fmtPct(projected, rules)}</div>
        <div class="sim-tile-sub" style="color:${band.color};font-weight:700;">等级 ${esc(band.label || '—')}</div>
      </div>
      <div class="sim-tile" style="grid-column:span 2;">
        <div class="sim-tile-l">预测总 GPA（无加权）</div>
        <div class="sim-tile-v">${rulesOk ? fmtGpa(nextPort.unweightedGpa, rules) : '—'}</div>
        <div class="sim-tile-sub" style="color:${uwDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${rulesOk && uwDelta !== null ? fmtDeltaGpa(uwDelta, rules) : '需先配置规则'}</div>
      </div>
      `
      : `
      <div class="sim-tile">
        <div class="sim-tile-l">预测本课总评</div>
        <div class="sim-tile-v">${fmtPct(projected, rules)}</div>
        <div class="sim-tile-sub" style="color:${band.color};font-weight:700;">等级 ${esc(band.label || '—')}</div>
      </div>
      <div class="sim-tile">
        <div class="sim-tile-l">加权总 GPA</div>
        <div class="sim-tile-v">${rulesOk ? fmtGpa(nextPort.weightedGpa, rules) : '—'}</div>
        <div class="sim-tile-sub" style="color:${wDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${rulesOk && wDelta !== null ? fmtDeltaGpa(wDelta, rules) : '需先配置规则'}</div>
      </div>
      <div class="sim-tile">
        <div class="sim-tile-l">未加权总 GPA</div>
        <div class="sim-tile-v">${rulesOk ? fmtGpa(nextPort.unweightedGpa, rules) : '—'}</div>
        <div class="sim-tile-sub" style="color:${uwDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${rulesOk && uwDelta !== null ? fmtDeltaGpa(uwDelta, rules) : '需先配置规则'}</div>
      </div>
      `;
  };
  updatePreview();
  slider?.addEventListener('input', updatePreview);

  el.querySelectorAll('[data-jump-req]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const target = toNum(tr.dataset.jumpReq, null);
      if (target === null) return;
      slider.value = String(Math.max(0, Math.min(100, target)));
      updatePreview();
    });
  });

  el.querySelector('#btn-lock-sim')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    if (s.finalExamPercent !== undefined) {
      delete s.finalExamPercent;
      toast('已解锁该科期末模拟');
    } else {
      s.finalExamPercent = Number(slider.value);
      toast(`已将 ${active.course.name} 期末 ${slider.value}% 锁定计入总 GPA`);
    }
    appState.simulations[cid] = s;
    await saveSims();
    render();
  });
}

/* ==================== TAB 2: 作业与 DDL (#tasks) ==================== */
const TASK_CARDS = [
  { key: 'all', label: '全部待办', hint: '所有类型', icon: 'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5' },
  { key: 'soon48', label: '紧急 / 逾期', hint: '48 小时内及逾期', icon: 'M13 2 4 14h7l-1 8 10-12h-8z' },
  { key: 'summative', label: '计分任务', hint: 'Summative', icon: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3L7.5 14 3 9.6l6.2-.9z' },
  { key: 'formative', label: '平时练习', hint: 'Formative', icon: 'M15 5l4 4M4 16 17 3a2 2 0 0 1 4 4L8 20l-5 1zM13 21h8' },
  { key: 'generic', label: '普通任务', hint: 'Generic', icon: 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h4' },
  { key: 'done', label: '已完成', hint: '含已提交和出分', icon: 'M22 12a10 10 0 1 1-4-8M8 11l4 4 10-11' },
];
const TASK_TYPES = { summative: '计分', formative: '练习', generic: '普通' };

function openTasks(filter = 'all', course = 'all', day = null) {
  Object.assign(ui, {
    taskCourse: course, taskQuickFilter: filter, taskQuery: '', taskDayFilter: day,
    taskWeekOnly: false, taskView: 'timeline', addTaskOpen: false,
  });
  goTab('tasks');
}

function renderTasksTab(el) {
  const { settings, dataset } = appState;
  const courseById = new Map((dataset.courses || []).map(c => [c.id, c]));
  const now = new Date();
  const todayKey = toLocalDayKey(now);
  const todayStart = parseDayKeyLocal(todayKey);
  const query = ui.taskQuery.trim().toLowerCase();
  const filtered = (dataset.tasks || []).filter(t => {
    if (ui.taskCourse !== 'all' && t.courseId !== ui.taskCourse) return false;
    return !query || [t.title, t.courseName, courseById.get(t.courseId)?.name, t.categoryName, t.typeTag,
      taskKind(t), TASK_TYPES[taskKind(t)], t.statusText, t.description, t.teacherComment].join(' ').toLowerCase().includes(query);
  });
  const { lists, buckets } = taskCollections(filtered, { localDone: settings.localDone, now, weekOnly: ui.taskWeekOnly });
  const onDay = t => !ui.taskDayFilter || (t.dueDate && toLocalDayKey(t.dueDate) === ui.taskDayFilter);
  const selected = ui.taskQuickFilter;
  const archive = selected === 'done';
  const selectedCard = TASK_CARDS.find(c => c.key === selected);
  const visible = lists[selected].filter(onDay);
  const calTasks = selected === 'all' && !ui.taskWeekOnly ? [...lists.all, ...lists.done] : lists[selected];
  const hasFilters = query || ui.taskCourse !== 'all' || ui.taskDayFilter || ui.taskWeekOnly;
  const pressureDays = Array.from({ length: ui.taskWeekOnly ? 8 : 14 }, (_, i) => {
    const d = new Date(todayStart.getFullYear(), todayStart.getMonth(), todayStart.getDate() + i);
    const key = toLocalDayKey(d);
    const count = lists[selected].filter(t => t.dueDate && toLocalDayKey(t.dueDate) === key).length;
    return { d, key, count, isToday: key === todayKey };
  });
  const maxDayCount = Math.max(1, ...pressureDays.map(x => x.count));
  const total14DayCount = pressureDays.reduce((sum, x) => sum + x.count, 0);

  const renderTask = t => {
    const course = courseById.get(t.courseId);
    const name = course?.name || t.courseName || '未标课程';
    const theme = getSubjectTheme(name, course?.track);
    const kind = taskKind(t);
    const url = safeUrl(t.url);
    const due = formatDueWithWeekday(t);
    const countdown = formatRichCountdown(t.dueDate, todayKey, now);
    const relative = countdown.text.replace(/^🔥 /, '').replace(/ · 周[一二三四五六日]$/, '').replace(/^明天 周. · /, '明天 · ');
    const local = Boolean(settings.localDone?.[t.id]);
    const category = !isDateLikeLabel(t.categoryName) ? t.categoryName : '';
    const weight = resolveTaskCategoryWeight(t, course);
    const details = [
      category ? category + (weight !== null ? ` · 占总评 ${weight}%` : '') : inferTaskKindLabel(t.title),
      kind === 'generic' && t.typeTag && !/^(?:generic|task)$/i.test(t.typeTag) && t.typeTag,
      t.description,
      t.teacherComment && '老师评语 · ' + t.teacherComment,
    ].filter(Boolean);
    const missing = t.status === 'missing' || t.missing;
    const score = t.score != null && t.score !== '' ? String(t.score) + (t.maxScore ? '/' + t.maxScore : '') : '';
    const scorePct = score && t.maxScore > 0 && t.maxScore !== 100 ? roundTo(t.score / t.maxScore * 100, 1) : null;
    let status = '';
    if (archive) {
      if (score) status = scorePct === null ? score : score + ' · ' + scorePct + '%';
      else if (t.status === 'graded') status = t.gradeLabel || '已出分';
      else if (local) status = '本地完成';
      else if (isNotAssessed(t)) status = '待评分';
      else status = t.status === 'submitted' ? '已提交' : '已归档';
    } else if (missing && buckets.get(t) === 'overdue') status = '缺交';
    else if (t.submissionType === 'dropbox') status = '需上传';
    else if (missing) status = '待提交';
    const showCountdown = !archive && countdown.level !== 'muted';
    return `
      <article class="agenda-row" data-bucket="${buckets.get(t)}" data-task-id="${esc(t.id)}" style="${subjectStyleVars(theme)}">
        <div class="agenda-top-line">
          <span class="task-subject" title="${esc(name)}">${esc(name)}</span>
          <span class="task-kind ${kind}">${TASK_TYPES[kind]}</span>
        </div>
        <h3 class="agenda-title">${url ? `<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(t.title)}</a>` : esc(t.title)}</h3>
        <div class="agenda-meta">
          <span class="agenda-date">${esc(due === '未定' ? '截止时间待定' : due)}</span>
          ${showCountdown ? `<span class="deadline-${countdown.level}">${esc(relative)}</span>` : ''}
          ${status ? `<span class="task-status">${esc(status)}</span>` : ''}
        </div>
        <div class="agenda-bottom">
          <details class="task-details">
            <summary>${t.teacherComment ? '详情与评语' : '任务详情'}</summary>
            <div class="agenda-note">
              ${details.map(line => `<div>${esc(line)}</div>`).join('')}
              ${t.submissionType === 'dropbox' ? '<div>需在 ManageBac 上传提交</div>' : ''}
              ${!archive && isNotAssessed(t) ? '<div>尚未评分</div>' : ''}
            </div>
          </details>
          <div class="agenda-actions">
            ${url ? `<a class="task-link" href="${esc(url)}" target="_blank" rel="noreferrer">ManageBac ${EXT_LINK_SVG}</a>` : ''}
            ${!archive || local ? `<button type="button" class="btn btn-xs task-complete" data-done="${esc(t.id)}">${local ? '撤销完成' : '✓ 完成'}</button>` : ''}
          </div>
        </div>
      </article>`;
  };

  let viewHtml = '';
  if (ui.taskView !== 'calendar') {
    viewHtml = visible.length === 0 ? `
      <div class="empty-state-card">
        <strong>暂无符合条件的${archive ? '已完成记录' : '待办任务'}</strong>
        <button class="btn btn-sm" data-clear-tasks type="button">查看全部待办</button>
      </div>` : `
      <div class="agenda-list">${visible.map(renderTask).join('')}</div>`;
  } else {
    const base = new Date(todayStart.getFullYear(), todayStart.getMonth() + ui.calOffset, 1);
    const y = base.getFullYear();
    const m = base.getMonth();
    const start = new Date(y, m, 1 - ((base.getDay() + 6) % 7));
    viewHtml = `
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">${y} 年 ${m + 1} 月</h2>
            <div class="muted">点击日期查看当天任务，浅色文字表示已归档</div>
          </div>
          <div class="row">
            <button class="btn btn-xs" id="cal-p" type="button">← 上月</button>
            <button class="btn btn-xs" id="cal-t" type="button">本月</button>
            <button class="btn btn-xs" id="cal-n" type="button">下月 →</button>
          </div>
        </div>
        <div class="cal-grid">
          ${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<div class="cal-wd">周${w}</div>`).join('')}
          ${Array.from({ length: 42 }, (_, i) => {
            const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
            const key = toLocalDayKey(d);
            const hitAll = calTasks.filter((t) => t.dueDate && toLocalDayKey(t.dueDate) === key);
            const hitActive = hitAll.filter((t) => isTaskActive(t, settings.localDone, now));
            const hitDone = hitAll.filter((t) => !isTaskActive(t, settings.localDone, now));
            const sorted = [...hitActive, ...hitDone];
            const isSelected = ui.taskDayFilter === key;
            return `
              <button type="button" class="cal-cell ${d.getMonth() !== m ? 'muted' : ''} ${key === todayKey ? 'today' : ''} ${isSelected ? 'active-day' : ''} ${hitActive.length > 0 ? 'has-active' : ''}" data-cal-day="${hitAll.length ? key : ''}" data-archived="${hitActive.length === 0}" ${!hitAll.length ? 'disabled' : ''}>
                <div class="cal-num-row">
                  <span class="cal-num">${d.getDate()}</span>
                  ${hitActive.length > 0 ? `<span class="pill pill-accent" style="padding:0 6px;font-size:10px;">${hitActive.length}</span>` : ''}
                </div>
                ${sorted.slice(0, 3).map((t) => {
                  const active = isTaskActive(t, settings.localDone, now);
                  const bkt = active ? getTimelineBucket(t, settings.localDone, now) : 'done';
                  const course = courseById.get(t.courseId);
                  const theme = getSubjectTheme(course?.name || t.courseName || '', course?.track || '');
                  const evCls = !active ? 'muted' : (bkt === 'overdue' ? 'danger' : (bkt === 'soon48' ? 'warn' : ''));
                  return `<div class="cal-ev ${evCls}" style="${active && evCls === '' ? subjectStyleVars(theme) : ''}" title="${esc(`${t.courseName || ''} · ${t.title}`)}">${esc(t.title)}</div>`;
                }).join('')}
                ${sorted.length > 3 ? `<div class="muted" style="font-size:10px;">+${sorted.length - 3} 项</div>` : ''}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  el.innerHTML = `
    <div class="stack tasks-page">
      <div class="mini-stats-row" role="group" aria-label="按任务统计筛选">
        ${TASK_CARDS.map(card => `
          <button class="mini-stat-card" data-qf="${card.key}" type="button" aria-controls="task-results"
            aria-pressed="${selected === card.key && ui.taskView !== 'calendar'}"
            ${card.key === 'generic' ? 'title="Generic 和未标明计分或练习的任务"' : ''}>
            <span class="mini-stat-l">${card.label}</span>
            <span class="mini-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${card.icon}"/></svg></span>
            <strong class="mini-stat-v">${lists[card.key].filter(onDay).length}</strong>
            <span class="mini-stat-hint">${card.key === 'soon48' && ui.taskWeekOnly ? '48 小时内' : card.hint}</span>
          </button>
        `).join('')}
      </div>
      <div class="tasks-toolbar">
        <div class="tasks-filters">
          <input type="search" id="t-q" aria-label="搜索任务" placeholder="搜索任务、课程或评语" value="${esc(ui.taskQuery)}" />
          <select id="t-c" aria-label="按课程筛选">
            <option value="all">全部课程</option>
            ${(dataset.courses || []).map(c => `<option value="${esc(c.id)}" ${ui.taskCourse === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
          ${!archive ? `<button class="btn btn-sm week-filter" aria-pressed="${ui.taskWeekOnly}" type="button" id="task-week">未来 7 天</button>` : ''}
        </div>
        <div class="tasks-actions">
          <div class="seg" role="group" aria-label="任务视图">
            <button data-tv="timeline" class="${ui.taskView !== 'calendar' ? 'active' : ''}" type="button">卡片</button>
            <button data-tv="calendar" class="${ui.taskView === 'calendar' ? 'active' : ''}" type="button">月历</button>
          </div>
          <button class="btn btn-sm btn-primary" id="btn-toggle-add-task" type="button">${ui.addTaskOpen ? '收起表单' : '+ 添加 DDL'}</button>
          <a class="btn btn-sm" href="/api/export.ics" data-export-ics>导出 .ics</a>
        </div>
      </div>
      ${!archive && ui.taskView !== 'calendar' ? `
      <details class="task-pressure" ${ui.pressureOpen ? 'open' : ''}>
        <summary>${ui.taskWeekOnly ? '未来 7 天' : '未来 14 天'} · ${total14DayCount} 项<span class="muted">按日期筛选</span></summary>
        <div class="ddl-strip${ui.taskWeekOnly ? ' week' : ''}">
          ${pressureDays.map(x => {
            const height = x.count ? Math.max(20, x.count / maxDayCount * 100) : 6;
            const level = !x.count ? '' : x.count >= 3 ? 'danger' : x.count === 2 ? 'warn' : 'ok';
            return `
              <button class="ddl-day ${x.isToday ? 'today' : ''} ${ui.taskDayFilter === x.key ? 'active-day' : ''}" type="button"
                data-pick-day="${x.key}" aria-pressed="${ui.taskDayFilter === x.key}" aria-label="${x.key} · ${x.count} 项">
                <span class="ddl-wd">${x.isToday ? '今' : '周' + WD_NAMES[x.d.getDay()]}</span>
                <span class="ddl-num">${x.d.getDate()}</span>
                <span class="ddl-bar-wrap"><span class="ddl-bar ${level}" style="height:${height}%"></span></span>
                <span class="ddl-cnt">${x.count || '·'}</span>
              </button>`;
          }).join('')}
        </div>
      </details>` : ''}

      ${ui.addTaskOpen ? `
        <div class="add-task-drawer">
          <div class="row-between" style="margin-bottom:10px;">
            <strong style="font-size:13.5px;">新增自定义 DDL</strong>
            <button class="btn-ghost" id="btn-close-add-task" type="button">取消</button>
          </div>
          <form id="add-task" class="add-task-form">
            <input type="text" id="nt-title" placeholder="例如 Lab Report Draft" required />
            <select id="nt-course">
              ${(dataset.courses || []).length === 0 ? '<option value="">自定义课程</option>' : (dataset.courses || []).map((c) => `<option value="${esc(c.id)}" data-name="${esc(c.name)}" ${ui.taskCourse === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
            </select>
            <select id="nt-type">
              <option value="Summative">Summative · 计分任务</option>
              <option value="Formative" ${selected === 'formative' ? 'selected' : ''}>Formative · 平时练习</option>
              <option value="Generic" ${selected === 'generic' ? 'selected' : ''}>Generic · 普通任务</option>
            </select>
            <input type="datetime-local" id="nt-due" required />
            <button type="submit" class="btn btn-primary btn-sm">保存 DDL</button>
          </form>
        </div>
      ` : ''}

      <div class="task-summary" role="status">
        <strong>${selectedCard.label} · ${visible.length} 项</strong>
        ${ui.taskDayFilter ? `<button class="clear-filter-pill" data-clear-day type="button">${esc(fmtDayShort(ui.taskDayFilter))} ×</button>` : ''}
        ${hasFilters ? '<button class="task-link" data-clear-tasks type="button">清空筛选</button>' : ''}
      </div>
      <div id="task-results">${viewHtml}</div>
    </div>
  `;

  const qEl = el.querySelector('#t-q');
  qEl?.addEventListener('input', (e) => {
    const start = e.target.selectionStart ?? e.target.value.length;
    const end = e.target.selectionEnd ?? start;
    ui.taskQuery = e.target.value;
    renderTasksTab(el);
    const n = el.querySelector('#t-q');
    if (n) {
      n.focus();
      n.setSelectionRange(start, end);
    }
  });
  el.querySelector('#t-c')?.addEventListener('change', (e) => { ui.taskCourse = e.target.value; renderTasksTab(el); });
  const showList = key => {
    ui.taskQuickFilter = key;
    ui.taskView = 'timeline';
    if (key === 'done') ui.taskWeekOnly = false;
    renderTasksTab(el);
  };
  el.querySelector('.task-pressure')?.addEventListener('toggle', e => {
    if (e.target.isConnected) ui.pressureOpen = e.target.open;
  });
  el.querySelector('#task-week')?.addEventListener('click', () => {
    ui.taskWeekOnly = !ui.taskWeekOnly;
    ui.taskDayFilter = null;
    showList(selected);
  });
  el.querySelectorAll('[data-clear-tasks]').forEach(btn => btn.addEventListener('click', () => {
    Object.assign(ui, { taskQuery: '', taskCourse: 'all', taskDayFilter: null, taskWeekOnly: false });
    showList('all');
  }));
  el.querySelectorAll('[data-qf]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.qf;
      showList(key === selected && ui.taskView !== 'calendar' ? 'all' : key);
      el.querySelector(`[data-qf="${key}"]`)?.focus({ preventScroll: true });
    });
  });
  el.querySelectorAll('[data-pick-day], [data-cal-day]').forEach(btn => {
    const key = btn.dataset.pickDay || btn.dataset.calDay;
    if (!key) return;
    btn.addEventListener('click', () => {
      ui.taskDayFilter = btn.dataset.pickDay && ui.taskDayFilter === key ? null : key;
      showList(btn.dataset.archived === 'true' ? 'done' : selected);
    });
  });
  el.querySelector('[data-clear-day]')?.addEventListener('click', () => { ui.taskDayFilter = null; renderTasksTab(el); });
  el.querySelectorAll('[data-tv]').forEach(b => b.addEventListener('click', () => {
    ui.taskView = b.dataset.tv;
    if (ui.taskView === 'calendar') ui.taskDayFilter = null;
    renderTasksTab(el);
  }));
  el.querySelector('#btn-toggle-add-task')?.addEventListener('click', () => {
    ui.addTaskOpen = !ui.addTaskOpen;
    renderTasksTab(el);
    if (ui.addTaskOpen) el.querySelector('#nt-title')?.focus();
  });
  el.querySelector('#btn-close-add-task')?.addEventListener('click', () => {
    ui.addTaskOpen = false;
    renderTasksTab(el);
  });
  el.querySelectorAll('[data-done]').forEach((b) => b.addEventListener('click', async () => {
    const done = !settings.localDone?.[b.dataset.done];
    const res = await api(`/api/tasks/${encodeURIComponent(b.dataset.done)}/done`, { method: 'POST', body: { done } });
    if (!res.ok) return toast('更新失败，请检查本地服务');
    toast(done ? '已在本机标记完成' : '已撤销完成');
    loadState();
  }));
  el.querySelector('#cal-p')?.addEventListener('click', () => { ui.calOffset -= 1; renderTasksTab(el); });
  el.querySelector('#cal-n')?.addEventListener('click', () => { ui.calOffset += 1; renderTasksTab(el); });
  el.querySelector('#cal-t')?.addEventListener('click', () => { ui.calOffset = 0; renderTasksTab(el); });
  el.querySelector('#add-task')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sel = el.querySelector('#nt-course');
    const dueRaw = el.querySelector('#nt-due').value;
    const res = await api('/api/tasks', {
      method: 'POST',
      body: {
        title: el.querySelector('#nt-title').value.trim(),
        courseId: sel.value,
        courseName: sel.selectedOptions[0]?.dataset.name || '自定义',
        typeTag: el.querySelector('#nt-type').value,
        dueDate: dueRaw ? new Date(dueRaw).toISOString() : null,
      },
    });
    if (res && res.ok !== false) {
      ui.addTaskOpen = false;
      Object.assign(ui, { taskView: 'timeline', taskQuickFilter: 'all', taskDayFilter: null, taskWeekOnly: false, taskQuery: '', taskCourse: 'all' });
      toast('已添加自定义 DDL');
      loadState();
    } else {
      toast('添加 DDL 失败');
    }
  });
}

/* ==================== TAB 3: 智能课表 (#schedule) ==================== */
async function refreshNotifyState({ rerender = false } = {}) {
  if (!IS_EXTENSION_RUNTIME || notifyUi.loading) return;
  notifyUi.loading = true;
  const res = await sendExtensionMessage({ type: 'GET_NOTIFY_CONFIG' });
  notifyUi.loading = false;
  if (!res?.ok) return;
  notifyUi.loaded = true;
  notifyUi.config = { ...DEFAULT_NOTIFY_UI, ...(res.config || {}) };
  notifyUi.clock = res.clock || null;
  notifyUi.nextReminder = res.nextReminder || null;
  if (rerender && ui.tab === 'schedule') renderScheduleTab(document.getElementById('view'));
}

function formatClockSyncLabel(clock) {
  const tz = clock?.timezone ? ` · 本机时区 ${clock.timezone}` : '';
  if (!clock?.syncedAt || !clock?.source) return `本地设备时钟（尚未联网校时）${tz}`;
  const at = new Date(clock.syncedAt);
  const atLabel = Number.isFinite(at.getTime())
    ? at.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    : '';
  const offsetSec = (Number(clock.offsetMs) || 0) / 1000;
  const offsetLabel = Math.abs(offsetSec) < 1
    ? '与本机时钟一致'
    : (offsetSec > 0 ? `本机时钟偏慢 ${offsetSec.toFixed(1)} 秒` : `本机时钟偏快 ${Math.abs(offsetSec).toFixed(1)} 秒`);
  return `${clock.source} · ${offsetLabel}${atLabel ? ` · 校准于 ${atLabel}` : ''}${tz}`;
}

function formatNextReminderLabel(next) {
  if (!next) return '暂无（同步课表后生效，或后续暂无课程）';
  const at = new Date(next.reminderAt);
  const when = Number.isFinite(at.getTime())
    ? `${at.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} ${at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`
    : (next.reminderTime || '—');
  const kind = next.trigger === 'break' ? '刚下课提醒' : '课前提醒';
  const room = next.room ? ` · ${next.room}` : '';
  const start = next.start || next.reminderTime || '';
  return `${when} ${kind}：${next.courseName || '下一节课'}${room}${start ? `（${start} 上课）` : ''}`;
}

function renderReminderSettingsCardHtml() {
  if (!IS_EXTENSION_RUNTIME) {
    return `
      <div class="card" style="box-shadow:none;" id="reminder-settings-card">
        <div class="card-head"><h3 class="card-title">🔔 桌面提醒与精准校时</h3></div>
        <div class="muted">桌面提醒由浏览器扩展后台提供；请使用扩展内置工作台（扩展管理页加载的离线工作台）配置，本地服务器网页版无法发送系统通知。</div>
      </div>`;
  }
  const c = { ...DEFAULT_NOTIFY_UI, ...(notifyUi.config || {}) };
  const clockText = formatClockSyncLabel(notifyUi.clock);
  const nextText = formatNextReminderLabel(notifyUi.nextReminder);
  return `
    <div class="card" style="box-shadow:none;" id="reminder-settings-card">
      <div class="card-head">
        <div>
          <h3 class="card-title">🔔 桌面提醒与精准校时</h3>
          <div class="muted">通过系统右下角通知提醒，点击可跳转到对应页面；浏览器完全关闭时不会提醒。</div>
        </div>
        <button class="btn btn-xs" id="btn-sync-clock" type="button">立即校时</button>
      </div>
      <div class="row" style="flex-wrap:wrap;gap:12px 18px;margin-bottom:12px;">
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="notify-enabled" ${c.enabled ? 'checked' : ''}/> <span>开启桌面提醒</span>
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="notify-class" ${c.classReminder ? 'checked' : ''}/> <span>上课提醒</span>
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="notify-message" ${c.messageAlert ? 'checked' : ''}/> <span>老师新消息</span>
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="notify-grade" ${c.gradeAlert ? 'checked' : ''}/> <span>成绩 / 评语更新</span>
        </label>
      </div>
      <div class="row" style="flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <label for="notify-class-mode" class="muted">上课提醒时机</label>
        <select id="notify-class-mode">
          <option value="break" ${c.classMode === 'break' ? 'selected' : ''}>刚下课（当天上一节结束时提醒）</option>
          <option value="before" ${c.classMode === 'before' ? 'selected' : ''}>上课前自定义提前分钟数</option>
        </select>
        <label for="notify-lead-minutes" class="muted">提前</label>
        <input type="number" id="notify-lead-minutes" min="1" max="60" step="1" value="${esc(c.leadMinutes)}" style="width:68px;" />
        <span class="muted">分钟${c.classMode === 'break' ? '（当天第一节或长课间回退使用）' : ''}</span>
      </div>
      <div class="muted" style="line-height:1.7;font-size:12px;">
        <div>🕒 授时：<span id="notify-clock-status">${esc(clockText)}</span></div>
        <div>⏰ 下次提醒：<span id="notify-next-reminder">${esc(nextText)}</span></div>
      </div>
    </div>`;
}

function renderTtImportDrawerHtml() {
  return `
    <div class="tt-onboard-card" style="margin-bottom:14px;">
      <div class="row-between">
        <strong>📥 导入 ManageBac .ics 课表</strong>
        <span class="pill">可选</span>
      </div>
      <div class="muted" style="line-height:1.55;">
        1. 登录 ManageBac → 打开左侧 <strong>Calendar / Timetable</strong> → 点击导出 / 订阅 <strong>.ics</strong><br/>
        2. 在下方选择下载的 <code>.ics</code> 文件，或直接粘贴日历文本<br/>
        3. 点击「解析并导入课表」，系统将自动识别每天的轮换课程与教室
      </div>
      <div class="row">
        <label class="btn btn-xs" for="tt-ics-file" style="cursor:pointer;">📂 选择 .ics 文件</label>
        <input type="file" id="tt-ics-file" accept=".ics,text/calendar" class="hidden" />
        <span class="muted" id="tt-ics-filename">支持 ManageBac 标准 VEVENT 课表</span>
      </div>
      <textarea id="tt-ics-text" rows="4" placeholder="或者在此粘贴 BEGIN:VCALENDAR ... 文本内容"></textarea>
      <div class="row">
        <button class="btn btn-sm btn-primary" id="btn-tt-import-ics" type="button">解析并导入课表</button>
      </div>
    </div>
  `;
}

function renderTtEditorDrawerHtml(bell, courses, existingSlots) {
  const periods = bell.length > 0 ? bell : [
    { period: 1, label: '第 1 节', start: '08:00', end: '08:40' },
    { period: 2, label: '第 2 节', start: '08:50', end: '09:30' },
    { period: 3, label: '第 3 节', start: '09:50', end: '10:30' },
    { period: 4, label: '第 4 节', start: '10:40', end: '11:20' },
  ];
  const findSlot = (wd, period) => (existingSlots || []).find((s) => Number(s.weekday) === wd && String(s.period) === String(period));
  return `
    <div class="tt-onboard-card" style="margin-bottom:14px;">
      <div class="row-between">
        <strong>✏️ 可视化手动排课编辑器（周循环课表）</strong>
        <button class="btn btn-sm btn-primary" id="btn-tt-save-manual" type="button">保存课表</button>
      </div>
      <div class="muted">从已同步课程中为周一至周五每节课选择科目并填写教室（留空表示自习/无课）。</div>
      <div class="table-wrap">
        <table class="tt-editor-tbl">
          <thead>
            <tr>
              <th style="width:92px;">节次</th>
              <th>周一</th>
              <th>周二</th>
              <th>周三</th>
              <th>周四</th>
              <th>周五</th>
            </tr>
          </thead>
          <tbody>
            ${periods.map((b) => `
              <tr>
                <td style="text-align:center;" class="muted"><strong>${esc(b.label)}</strong><br/><span class="tabnum">${esc(b.start)}–${esc(b.end)}</span></td>
                ${[1, 2, 3, 4, 5].map((wd) => {
                  const slot = findSlot(wd, b.period);
                  const matchedCourseId = slot?.courseId || (courses.find((c) => c.name === slot?.courseName)?.id || '');
                  return `
                    <td>
                      <div class="tt-editor-cell">
                        <select data-tte-wd="${wd}" data-tte-p="${esc(b.period)}" data-tte-start="${esc(b.start)}" data-tte-end="${esc(b.end)}" data-tte-f="course" aria-label="周${WD_NAMES[wd]} ${esc(b.label)} 课程">
                          <option value="">（无课）</option>
                          ${courses.map((c) => `<option value="${esc(c.id)}" data-name="${esc(c.name)}" ${matchedCourseId === c.id ? 'selected' : ''}>${esc(shortCourseName(c.name, 22))}</option>`).join('')}
                          ${slot && !matchedCourseId && slot.courseName ? `<option value="" data-name="${esc(slot.courseName)}" selected>${esc(slot.courseName)}</option>` : ''}
                        </select>
                        <input type="text" data-tte-wd="${wd}" data-tte-p="${esc(b.period)}" data-tte-f="room" value="${esc(slot?.room || '')}" placeholder="教室（如 B302）" />
                      </div>
                    </td>
                  `;
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderScheduleTab(el) {
  const { settings, dataset, profiles, diagnostics, lastSyncReport } = appState;
  const bell = settings.bellSchedule || [];
  const courses = dataset.courses || [];
  const rawTimetable = dataset.timetable || {};
  const cleanTimetable = {
    ...rawTimetable,
    slots: (rawTimetable.slots || []).filter(isValidTimetableItem),
    datedEvents: (rawTimetable.datedEvents || []).filter(isValidTimetableItem),
  };
  const hasTimetable = cleanTimetable.datedEvents.length > 0 || cleanTimetable.slots.length > 0;
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const cls = resolveClassNow(cleanTimetable, bell, now);
  const week = buildWeekTimetable(cleanTimetable, bell, now, ui.scheduleWeekOffset);
  const lessonCount = (items) => items.filter((s) => s.start || s.period).length;
  const weekLessons = week.days.reduce((n, day) => n + lessonCount(day.items), 0);
  // 区分学校已返回的空白日期和还未打开过的周次。
  const covered = new Set(Array.isArray(cleanTimetable.coveredDates) ? cleanTimetable.coveredDates : []);
  const isMissingDay = (dayKey, items) => week.isRotating && cleanTimetable.source === 'sync'
    && !items.length && !covered.has(dayKey);
  const missingDays = week.days.filter((day) => isMissingDay(day.dayKey, day.items));
  const missingToday = isMissingDay(cls.todayDayKey, cls.today) && now.getDay() >= 1 && now.getDay() <= 5;
  const missingTomorrow = isMissingDay(cls.tomorrowDayKey, cls.tomorrow);
  let todayStatus = lessonCount(cls.today) ? '今日已下课' : '今日无课';
  if (!hasTimetable || missingToday) todayStatus = '待同步';
  else if (cls.current) todayStatus = `🟢 上课中 · 剩 ${cls.current.minutesLeft} 分`;
  else if (cls.next) todayStatus = `⏭ 下节：${cls.next.countdown}`;
  const schoolOrigin = dataset.schoolOrigin || settings.schoolOrigin || '';
  const weekUrl = /^https:\/\/[a-z0-9.-]+\.managebac\.cn$/i.test(schoolOrigin)
    ? `${schoolOrigin}/student/timetables/weekly?start_date=${week.days[0].dayKey}` : '';
  const att = summarizeAttendance(dataset.attendance, settings.attendanceWarningThreshold);

  const syncModeLabel = {
    fetch: '后台 Fetch 采集',
    background_tab: '后台标签页采集',
    current_page: '当前页 DOM 采集',
    sample_preview: '合成样例预览',
    ingest: '直接写入',
  };

  const courseById = new Map(courses.map((c) => [c.id, c]));
  const themeForClass = (s) => {
    const c = courseById.get(s.courseId);
    return getSubjectTheme(s.courseName || c?.name || '', c?.track || '');
  };

  // Build time-first rows for week grid
  const timeToSortMin = (hhmm) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return Number.POSITIVE_INFINITY;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const bellRows = [];
  const rowsByKey = new Map();
  for (const b of bell) {
    const period = String(b.period ?? '').trim();
    const key = `bell_${period}`;
    if (rowsByKey.has(key)) continue;
    const row = {
      key,
      kind: 'bell',
      period,
      label: b.label || `第 ${b.period} 节`,
      start: String(b.start || '').trim(),
      end: String(b.end || '').trim(),
    };
    bellRows.push(row);
    rowsByKey.set(key, row);
  }
  const extraRows = [];
  const generalRow = { key: 'general', kind: 'general', period: '', label: '晨会 / 常规', start: '', end: '' };
  let hasGeneralItems = false;
  const cellItems = new Map();
  const pushCellItem = (rowKey, dayKey, item) => {
    const ck = `${rowKey}::${dayKey}`;
    if (!cellItems.has(ck)) cellItems.set(ck, []);
    cellItems.get(ck).push(item);
  };

  for (const day of week.days || []) {
    for (const item of day.items || []) {
      const start = String(item.start || '').trim();
      const end = String(item.end || '').trim();
      const pk = item.period !== '' && item.period !== null && item.period !== undefined ? String(item.period).trim() : '';

      let targetRow = null;
      if (start) {
        // 1. Exact start-time match on bell row
        targetRow = bellRows.find((r) => r.start && r.start === start) || null;
        // 2. Dedicated timed row when start doesn't match any bell row
        if (!targetRow) {
          const tk = `time_${start}_${end}`;
          if (!rowsByKey.has(tk)) {
            const timedRow = {
              key: tk,
              kind: 'timed',
              period: '',
              label: end ? `${start}–${end}` : start,
              start,
              end,
            };
            rowsByKey.set(tk, timedRow);
            extraRows.push(timedRow);
          }
          targetRow = rowsByKey.get(tk);
        }
      } else if (pk && !(/^\d+$/.test(pk) && Number(pk) > 15)) {
        // 3. No start time, valid period fallback
        targetRow = bellRows.find((r) => r.period === pk) || null;
        if (!targetRow) {
          const pRowKey = `period_${pk}`;
          if (!rowsByKey.has(pRowKey)) {
            const periodRow = { key: pRowKey, kind: 'period', period: pk, label: `第 ${pk} 节`, start: '', end: '' };
            rowsByKey.set(pRowKey, periodRow);
            extraRows.push(periodRow);
          }
          targetRow = rowsByKey.get(pRowKey);
        }
      } else {
        // 4. No start and no valid period -> dedicated top general row
        hasGeneralItems = true;
        targetRow = generalRow;
      }

      pushCellItem(targetRow.key, day.dayKey, item);
    }
  }

  const timedRows = [...bellRows, ...extraRows]
    .map((row, idx) => ({ row, idx, sortMin: timeToSortMin(row.start) }))
    .sort((a, b) => (a.sortMin - b.sortMin) || (a.idx - b.idx))
    .map((entry) => entry.row);
  const gridRows = hasGeneralItems ? [generalRow, ...timedRows] : timedRows;

  const renderWeekPillHtml = (item) => {
    const theme = themeForClass(item);
    const start = String(item.start || '').trim();
    const end = String(item.end || '').trim();
    const timeText = start ? `${start}${end ? `–${end}` : ''}` : '';
    const roomText = formatSlotRoom(item.room);
    const teacherText = formatSlotTeacher(item.teacher);
    const metaParts = [];
    if (timeText) metaParts.push(esc(timeText));
    metaParts.push(roomText === '未标教室' ? `<span class="muted">${esc(roomText)}</span>` : esc(roomText));
    if (teacherText) metaParts.push(esc(teacherText));
    return `
      <div class="tt-pill" style="${subjectStyleVars(theme)}">
        <div class="tt-pill-name">${theme.icon} ${esc(item.courseName || '课程')}</div>
        <div class="tt-pill-meta">${metaParts.join(' · ')}</div>
      </div>
    `;
  };

  const renderSlotListHtml = (list, isTodayCard) => {
    if (!list || list.length === 0) {
      const missing = isTodayCard ? missingToday : missingTomorrow;
      const message = !hasTimetable ? '请先登录 ManageBac，在插件中点击“同步全部课程和课表”。'
        : missing ? '这一天的课表尚未同步。' : '这一天暂无排课。';
      return `<div class="muted" style="padding:14px 4px;">${message}</div>`;
    }
    return `
      <div class="sched-slot-list">
        ${list.map((s) => {
          const theme = themeForClass(s);
          const start = String(s.start || '').trim();
          const end = String(s.end || '').trim();
          const isOngoing = Boolean(isTodayCard && start && cls.current && cls.current.start === start && cls.current.courseName === s.courseName);
          const isPast = isTodayCard && !isOngoing && s.endMin !== null && s.endMin <= nowMin;
          const roomText = formatSlotRoom(s.room);
          const teacherText = formatSlotTeacher(s.teacher);
          return `
            <div class="sched-slot-row ${isOngoing ? 'ongoing' : ''} ${isPast ? 'past' : ''}" style="${subjectStyleVars(theme)}">
              <div class="sched-time">
                <div${start ? '' : ' class="muted" style="font-weight:600;"'}>${esc(start || '常规')}</div>
                ${end ? `<div class="sched-time-sub">${esc(end)}</div>` : ''}
              </div>
              <div class="sched-main">
                <div class="sched-name">
                  <span>${theme.icon}</span>
                  <span>${esc(s.courseName || '未命名课程')}</span>
                  ${isOngoing ? `<span class="pill pill-positive"><span class="live-dot" style="width:6px;height:6px;"></span> 上课中 · 剩 ${cls.current.minutesLeft} 分</span>` : ''}
                  ${isPast ? '<span class="pill">已结束</span>' : ''}
                </div>
                <div class="sched-room">${esc(roomText)}${teacherText ? ` · ${esc(teacherText)}` : ''}</div>
                ${isOngoing ? `<div class="sched-progress"><i style="width:${cls.current.progress || 0}%;"></i></div>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  };

  // Fixed sync report keys: perCourse || courses, totalCourses ?? courseCount, totalTasks ?? taskCount
  const reportCourses = lastSyncReport ? (lastSyncReport.perCourse || lastSyncReport.courses || []) : [];
  const reportCourseTotal = lastSyncReport ? (lastSyncReport.totalCourses ?? lastSyncReport.courseCount ?? reportCourses.length) : 0;
  const reportTaskTotal = lastSyncReport ? (lastSyncReport.totalTasks ?? lastSyncReport.taskCount ?? '—') : '—';

  el.innerHTML = `
    <div class="stack">
      <!-- Top Vibrant Today & Tomorrow Dual Cards -->
      <div class="grid-2">
        <section class="sched-day-card">
          <div class="card-head" style="margin-bottom:2px;">
            <div class="row">
              <h2 class="card-title">今日课表 · ${esc(cls.weekdayZh)}</h2>
              ${cls.todayDayLabel ? `<span class="pill pill-accent">${esc(cls.todayDayLabel)}</span>` : ''}
            </div>
            <span class="pill ${cls.current ? 'pill-positive' : 'pill-accent'}">
              ${esc(todayStatus)}
            </span>
          </div>
          ${renderSlotListHtml(cls.today, true)}
        </section>

        <section class="sched-day-card tomorrow">
          <div class="card-head" style="margin-bottom:2px;">
            <div class="row">
              <h2 class="card-title">${esc(cls.tomorrowHeading || '明日课表')}</h2>
              ${cls.tomorrowDayLabel ? `<span class="pill pill-violet">${esc(cls.tomorrowDayLabel)}</span>` : ''}
            </div>
            <span class="pill">${!hasTimetable || missingTomorrow ? '待同步' : `${lessonCount(cls.tomorrow)} 节课`}</span>
          </div>
          ${renderSlotListHtml(cls.tomorrow, false)}
        </section>
      </div>

      <!-- Full Week Timetable Grid / Onboarding -->
      <div class="card">
        <div class="card-head">
          <div class="row">
            <h2 class="card-title">${ui.scheduleWeekOffset === 0 ? '本周课表' : '周课表'}</h2>
            <span class="pill">${esc(week.rangeLabel)}</span>
            ${hasTimetable && missingDays.length < week.days.length ? `<span class="pill">${weekLessons} 节课</span>` : ''}
            ${missingDays.length > 0 ? `<span class="pill pill-warn">${missingDays.length === week.days.length ? '该周尚未同步' : '部分日期尚未同步'}</span>` : ''}
            ${cleanTimetable.source === 'manual' ? '<span class="pill pill-warn">手动课表 · 已暂停自动覆盖</span>' : ''}
            ${hasTimetable
              ? `<span class="pill ${week.isRotating ? 'pill-accent' : 'pill-info'}">${week.isRotating ? '🔄 轮换课表模式' : '📅 周循环课表'}</span>`
              : '<span class="pill pill-warn">请在插件中点击“同步全部课程和课表”</span>'}
          </div>
          <div class="row">
            <div class="seg" role="group" aria-label="切换周次">
              <button type="button" id="tt-week-prev">← 上周</button>
              <button type="button" id="tt-week-now" class="${ui.scheduleWeekOffset === 0 ? 'active' : ''}">本周</button>
              <button type="button" id="tt-week-next">下周 →</button>
            </div>
            <button class="btn btn-xs ${ui.ttImportOpen ? 'btn-accent' : ''}" id="btn-toggle-tt-import" type="button">📥 导入 .ics 课表</button>
            <button class="btn btn-xs ${ui.ttEditOpen ? 'btn-accent' : ''}" id="btn-toggle-tt-edit" type="button">✏️ 编辑课表</button>
            <button class="btn btn-xs" id="btn-sched-reminders" type="button">🔔 提醒设置</button>
          </div>
        </div>

        ${(!hasTimetable || missingDays.length) && weekUrl ? `
          <div class="row" style="margin-bottom:12px;">
            <a class="btn btn-sm" href="${esc(weekUrl)}" target="_blank" rel="noreferrer">在 ManageBac 打开这一周 ↗</a>
            <span class="muted">打开学校周课表后，插件会自动补充这周的课程。</span>
          </div>
        ` : ''}
        ${!hasTimetable ? `
          <div class="tt-onboard-grid">
            ${renderTtImportDrawerHtml()}
            ${renderTtEditorDrawerHtml(bell, courses, cleanTimetable.slots)}
          </div>
        ` : `
          ${ui.ttImportOpen ? renderTtImportDrawerHtml() : ''}
          ${ui.ttEditOpen ? renderTtEditorDrawerHtml(bell, courses, cleanTimetable.slots) : ''}
          <div class="table-wrap">
            <table class="tt-tbl">
              <thead>
                <tr>
                  <th style="width:92px;">节次</th>
                  ${(week.days || []).map((d) => `
                    <th class="${d.isToday ? 'tt-today-col' : ''}">
                      <div>${esc(d.weekdayZh)} ${esc(d.shortDate)}</div>
                      ${isMissingDay(d.dayKey, d.items) ? '<div class="tt-th-sub">未同步</div>' : ''}
                      ${d.dayLabel ? `<div class="tt-th-sub">${esc(d.dayLabel)}</div>` : ''}
                    </th>
                  `).join('')}
                </tr>
              </thead>
              <tbody>
                ${gridRows.map((row) => `
                  <tr>
                    <td class="tt-period-cell">
                      <strong${row.kind === 'timed' ? ' class="tabnum"' : ''}>${esc(row.label)}</strong>
                      ${row.kind === 'bell' && row.start ? `<div class="muted tabnum" style="font-size:10.5px;">${esc(row.start)}${row.end ? `–${esc(row.end)}` : ''}</div>` : ''}
                    </td>
                    ${(week.days || []).map((d) => {
                      const matched = cellItems.get(`${row.key}::${d.dayKey}`) || [];
                      if (matched.length === 0) return '<td></td>';
                      return `<td>${matched.map(renderWeekPillHtml).join('')}</td>`;
                    }).join('')}
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>

      <!-- Collapsible Secondary Settings, Attendance & Diagnostics -->
      <details class="settings-details" id="sched-settings-details" ${ui.schedSettingsOpen ? 'open' : ''}>
        <summary>
          <span>⚙️ 考勤、作息表、同步诊断与系统设置</span>
          <svg class="non-gpa-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </summary>
        <div class="settings-details-body">
          ${renderReminderSettingsCardHtml()}
          <div class="grid-2">
            <div class="card" style="box-shadow:none;">
              <div class="card-head"><h3 class="card-title">考勤概览</h3></div>
              <div style="font-size:28px;font-weight:840;margin-bottom:8px;" class="tabnum">${att.rate !== null ? `${att.rate}%` : '—'}</div>
              <div class="row" style="gap:16px;font-size:13px;">
                <span>出勤 <strong>${att.present}</strong></span>
                <span>迟到 <strong style="color:var(--warn)">${att.late}</strong></span>
                <span>缺勤 <strong style="color:var(--danger)">${att.absent}</strong></span>
                <span>请假 <strong>${att.excused}</strong></span>
              </div>
            </div>

            <div class="card" style="box-shadow:none;">
              <div class="card-head" style="align-items:center;">
                <h3 class="card-title">数据管理</h3>
                ${IS_EXTENSION_RUNTIME
                  ? '<span class="runtime-mode-pill ext">🟢 纯扩展零服务器模式（chrome.storage.local）</span>'
                  : '<span class="runtime-mode-pill http">🔵 本地服务器模式（127.0.0.1:4321）</span>'}
              </div>
              <p class="muted" style="margin:0 0 12px;line-height:1.6;">
                ${IS_EXTENSION_RUNTIME
                  ? '所有真实数据仅保存在当前浏览器本地（<code>chrome.storage.local</code>）。导出 JSON 备份可在设备间迁移，也可无损导入本地服务器模式；样例预览仅供体验界面（真实同步后会自动替换）。'
                  : '所有真实数据仅保存在本机 <code>data/db.json</code>。导出 JSON 备份可在设备间迁移，也可一键导入纯扩展零服务器模式；样例预览仅供体验界面（真实同步后会自动替换）。'}
              </p>
              <div class="row data-mgmt-actions">
                <button class="btn btn-sm btn-primary" id="btn-export-backup" type="button">📤 导出 JSON 备份</button>
                <button class="btn btn-sm" id="btn-import-backup" type="button">📥 导入备份 / 迁移 db.json</button>
                <input type="file" id="inp-import-backup" accept=".json,application/json" class="hidden" />
                <button class="btn btn-sm" id="btn-s-sample" type="button">载入样例预览 (非真实数据)</button>
                <button class="btn btn-sm btn-danger" id="btn-s-reset" type="button">清空全部本地数据</button>
              </div>
            </div>
          </div>

          <div class="card" style="box-shadow:none;">
            <div class="card-head"><h3 class="card-title">编辑 BNDS 作息铃声时间表</h3></div>
            <div class="grid-4">
              ${bell.map((b, i) => `
                <div style="background:var(--surface-subtle);padding:10px;border-radius:11px;border:1px solid var(--border);">
                  <div style="font-weight:660;margin-bottom:6px;">${esc(b.label)}</div>
                  <div style="display:flex;gap:5px;">
                    <input type="time" data-bi-bell="${i}" data-bf-bell="start" value="${esc(b.start)}" style="width:100%;" />
                    <input type="time" data-bi-bell="${i}" data-bf-bell="end" value="${esc(b.end)}" style="width:100%;" />
                  </div>
                </div>
              `).join('')}
            </div>
            <button class="btn btn-primary btn-xs" id="btn-save-bell" style="margin-top:12px;" type="button">保存作息表</button>
          </div>

          <div class="card" style="box-shadow:none;">
            <div class="card-head">
              <div>
                <h3 class="card-title">真实同步健康面板</h3>
                <div class="muted">展示最近一次同步的模式、各课程采集明细与异常告警</div>
              </div>
              ${lastSyncReport ? `<span class="pill pill-accent">${esc(syncModeLabel[lastSyncReport.mode] || lastSyncReport.mode || '未知模式')}</span>` : ''}
            </div>
            ${!lastSyncReport
              ? '<div class="muted">尚未收到同步报告。点击 ManageBac 页面右下角 <code>MB+ → 同步全部课程</code> 后这里将显示真实健康明细。</div>'
              : `
                <div class="row" style="margin-bottom:12px;font-size:12.5px;">
                  <span class="pill">课程数：${reportCourseTotal}</span>
                  <span class="pill">任务数：${reportTaskTotal}</span>
                  ${lastSyncReport.timetable ? `<span class="pill">本地课表：${esc(lastSyncReport.timetable.days)} 天 · ${esc(lastSyncReport.timetable.lessons)} 节</span>` : ''}
                  <span class="muted">同步时间：${lastSyncReport.syncedAt ? new Date(lastSyncReport.syncedAt).toLocaleString('zh-CN') : '—'}</span>
                </div>
                ${Array.isArray(lastSyncReport.warnings) && lastSyncReport.warnings.length > 0
                  ? `<ul class="warn-list">${lastSyncReport.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
                  : ''}
                <div class="table-wrap">
                  <table class="tbl">
                    <thead>
                      <tr>
                        <th>课程</th>
                        <th class="num">总评 %</th>
                        <th class="num">分类数</th>
                        <th class="num">任务数</th>
                        <th>采集方式</th>
                        <th>备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${reportCourses.length === 0
                        ? '<tr><td colspan="6" class="muted">无逐课报告条目</td></tr>'
                        : reportCourses.map((c) => `
                          <tr>
                            <td><strong>${esc(c.name || c.id || '—')}</strong></td>
                            <td class="num">${c.overallPercent != null ? `${Number(c.overallPercent).toFixed(2)}%` : esc(c.overallLetter || '—')}</td>
                            <td class="num">${c.categoryCount ?? '—'}</td>
                            <td class="num">${c.taskCount ?? '—'}</td>
                            <td><span class="pill">${esc(syncModeLabel[c.method] || c.method || '—')}</span></td>
                            <td class="muted">${esc(c.note || '')}</td>
                          </tr>
                        `).join('')}
                    </tbody>
                  </table>
                </div>
              `}
          </div>

          <div class="card" style="box-shadow:none;">
            <div class="card-head"><h3 class="card-title">DOM 脱敏诊断 JSON</h3></div>
            ${diagnostics
              ? `<pre class="code-box">${esc(JSON.stringify(diagnostics, null, 2))}</pre>`
              : '<div class="muted">尚未收到诊断报告。在 ManageBac 页面点击 <code>MB+ → 发送脱敏 DOM 诊断</code> 即可同步到这里。</div>'}
          </div>

          <div class="card" style="box-shadow:none;">
            <div class="card-head">
              <div>
                <h3 class="card-title">课程体系</h3>
                <div class="muted">在「课程体系与规则」中选择课程体系</div>
              </div>
            </div>
            <div class="profile-grid">
              ${(profiles || []).map((p) => {
                const isCur = p.id === settings.profileId;
                return `
                  <div class="profile-card ${isCur ? 'active' : ''}">
                    <div class="row-between">
                      <strong>${esc(p.name)}</strong>
                      <span class="pill ${p.status === 'active' ? 'pill-positive' : ''}">${isCur ? '当前使用' : p.status === 'active' ? '可选' : '规划中'}</span>
                    </div>
                    <div class="muted">${esc(p.region || '')} · ${esc(p.uiGeneration || '')}</div>
                    <div style="font-size:12.5px;color:var(--ink-2);">${esc(p.description || '')}</div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <div style="text-align:center;padding:4px 0 0;font-size:11.5px;color:var(--muted);">
            <button class="btn-ghost btn-sm" id="btn-reopen-rules" type="button" style="border:none;color:var(--muted);text-decoration:underline;">重新配置 GPA 规则</button>
            <span style="margin-left:8px;">双击左上角 M+ 或按 ⌘⇧G 也可随时唤出</span>
          </div>
        </div>
      </details>
    </div>
  `;

  // Schedule bindings
  el.querySelector('#sched-settings-details')?.addEventListener('toggle', (e) => {
    ui.schedSettingsOpen = Boolean(e.currentTarget.open);
  });
  el.querySelector('#btn-sched-reminders')?.addEventListener('click', () => {
    ui.schedSettingsOpen = true;
    renderScheduleTab(el);
    document.getElementById('reminder-settings-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  if (IS_EXTENSION_RUNTIME) {
    if (!notifyUi.loaded && !notifyUi.loading) refreshNotifyState({ rerender: true });
    const saveNotifyConfig = async (patch) => {
      const nextConfig = { ...DEFAULT_NOTIFY_UI, ...(notifyUi.config || {}), ...patch };
      const res = await sendExtensionMessage({ type: 'SET_NOTIFY_CONFIG', config: nextConfig });
      if (!res?.ok) {
        toast('保存提醒设置失败');
        return;
      }
      notifyUi.config = { ...DEFAULT_NOTIFY_UI, ...(res.config || nextConfig) };
      notifyUi.nextReminder = res.nextReminder || null;
      toast('已保存提醒设置');
      renderScheduleTab(el);
      refreshNotifyState({ rerender: true });
    };
    el.querySelector('#notify-enabled')?.addEventListener('change', (e) => saveNotifyConfig({ enabled: e.target.checked }));
    el.querySelector('#notify-class')?.addEventListener('change', (e) => saveNotifyConfig({ classReminder: e.target.checked }));
    el.querySelector('#notify-message')?.addEventListener('change', (e) => saveNotifyConfig({ messageAlert: e.target.checked }));
    el.querySelector('#notify-grade')?.addEventListener('change', (e) => saveNotifyConfig({ gradeAlert: e.target.checked }));
    el.querySelector('#notify-class-mode')?.addEventListener('change', (e) => saveNotifyConfig({ classMode: e.target.value === 'before' ? 'before' : 'break' }));
    el.querySelector('#notify-lead-minutes')?.addEventListener('change', (e) => {
      const n = Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 5)));
      saveNotifyConfig({ leadMinutes: n });
    });
    el.querySelector('#btn-sync-clock')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '校时中…';
      const res = await sendExtensionMessage({ type: 'SYNC_CLOCK' });
      btn.disabled = false;
      btn.textContent = '立即校时';
      if (res?.ok) toast(`校时成功：${res.clock?.source || '网络时间'}`);
      else toast('校时失败，继续使用本机或上次校准的时钟');
      await refreshNotifyState({ rerender: true });
    });
  }
  el.querySelector('#tt-week-prev')?.addEventListener('click', () => { ui.scheduleWeekOffset -= 1; renderScheduleTab(el); });
  el.querySelector('#tt-week-now')?.addEventListener('click', () => { ui.scheduleWeekOffset = 0; renderScheduleTab(el); });
  el.querySelector('#tt-week-next')?.addEventListener('click', () => { ui.scheduleWeekOffset += 1; renderScheduleTab(el); });
  el.querySelector('#btn-toggle-tt-import')?.addEventListener('click', () => { ui.ttImportOpen = !ui.ttImportOpen; renderScheduleTab(el); });
  el.querySelector('#btn-toggle-tt-edit')?.addEventListener('click', () => { ui.ttEditOpen = !ui.ttEditOpen; renderScheduleTab(el); });

  el.querySelector('#tt-ics-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const ta = el.querySelector('#tt-ics-text');
    const lbl = el.querySelector('#tt-ics-filename');
    if (ta) ta.value = text;
    if (lbl) lbl.textContent = `已读取：${file.name}`;
  });

  el.querySelector('#btn-tt-import-ics')?.addEventListener('click', async () => {
    const icsText = el.querySelector('#tt-ics-text')?.value || '';
    if (!icsText.trim()) {
      toast('请先选择 .ics 文件或粘贴日历文本');
      return;
    }
    const res = await api('/api/timetable/import-ics', { method: 'POST', body: { icsText } });
    if (!res.ok) {
      toast(res.error || '导入 .ics 课表失败');
      return;
    }
    ui.ttImportOpen = false;
    toast(`课表导入成功！识别到 ${res.stats?.timedClasses ?? res.timetable?.datedEvents?.length ?? 0} 节课程`);
    loadState();
  });

  el.querySelector('#btn-tt-save-manual')?.addEventListener('click', async () => {
    const slots = [];
    el.querySelectorAll('select[data-tte-f="course"]').forEach((sel) => {
      const wd = Number(sel.dataset.tteWd);
      const period = sel.dataset.tteP;
      const opt = sel.selectedOptions[0];
      const courseId = sel.value;
      const courseName = opt?.dataset?.name || '';
      if (!courseId && !courseName) return;
      const roomInp = el.querySelector(`input[data-tte-wd="${wd}"][data-tte-p="${CSS.escape(period)}"][data-tte-f="room"]`);
      slots.push({
        weekday: wd,
        period,
        start: sel.dataset.tteStart || '',
        end: sel.dataset.tteEnd || '',
        courseId,
        courseName,
        room: roomInp?.value.trim() || '',
      });
    });
    const res = await api('/api/timetable', { method: 'PUT', body: { mode: 'weekly', slots } });
    if (!res.ok) {
      toast('保存课表失败');
      return;
    }
    ui.ttEditOpen = false;
    toast(`已保存 ${slots.length} 节周循环课程`);
    loadState();
  });

  el.querySelector('#btn-reopen-rules')?.addEventListener('click', () => goTab('gpa-rules'));

  el.querySelector('#btn-save-bell')?.addEventListener('click', () => {
    const next = bell.map((b) => ({ ...b }));
    el.querySelectorAll('[data-bi-bell]').forEach((inp) => {
      next[Number(inp.dataset.biBell)][inp.dataset.bfBell] = inp.value;
    });
    patchSettings({ bellSchedule: next });
    toast('已保存作息表');
  });

  el.querySelector('#btn-export-backup')?.addEventListener('click', async () => {
    const res = await api('/api/backup.json');
    if (!res || res.ok === false) {
      toast(`导出备份失败：${res?.error || '未知错误'}`);
      return;
    }
    const filename = `managebac-plus-backup-${getTodayDayKey()}.json`;
    downloadBlobFile(JSON.stringify(res, null, 2), filename, 'application/json;charset=utf-8');
    toast(`已导出备份：${filename}`);
  });

  const backupInp = el.querySelector('#inp-import-backup');
  el.querySelector('#btn-import-backup')?.addEventListener('click', () => {
    backupInp?.click();
  });
  backupInp?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      toast('备份文件 JSON 解析失败，请确认文件格式有效');
      e.target.value = '';
      return;
    }
    try {
      const res = await api('/api/backup/import', { method: 'POST', body: parsed });
      if (res?.ok) {
        await loadState({ forceResetDraft: true });
        toast(`已恢复备份：${res.courseCount} 门课程 · ${res.taskCount} 条任务 · ${res.snapshotCount} 条历史快照`);
      } else {
        toast(`导入备份失败：${res?.error || '未知错误'}`);
      }
    } catch (err) {
      toast(`导入备份失败：${err?.message || '未知错误'}`);
    } finally {
      e.target.value = '';
    }
  });

  el.querySelector('#btn-s-sample')?.addEventListener('click', async () => {
    await api('/api/sample', { method: 'POST' });
    toast('已载入样例预览（非真实数据）');
    loadState();
  });

  el.querySelector('#btn-s-reset')?.addEventListener('click', async () => {
    const msg = IS_EXTENSION_RUNTIME
      ? '确认清空当前浏览器扩展本地存储（chrome.storage.local）中的全部同步数据？'
      : '确认清空本机 data/db.json 中的全部同步数据？';
    if (!confirm(msg)) return;
    await api('/api/reset', { method: 'POST' });
    toast('已清空全部本地数据');
    loadState({ forceResetDraft: true });
  });
}

/* ==================== Trend chart primitives (#history) ==================== */
function trendScale(values, tickCount = 4) {
  const finite = (values || []).map(Number).filter(Number.isFinite);
  if (finite.length === 0) return { min: 0, max: 1, ticks: [0, 0.5, 1] };
  let min = Math.min(...finite);
  let max = Math.max(...finite);
  if (min === max) {
    const pad = Math.max(0.1, Math.abs(min) * 0.04);
    min -= pad;
    max += pad;
  }
  const rawStep = Math.max((max - min) / Math.max(1, tickCount - 1), 1e-6);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = niceMin; v <= niceMax + step * 0.001; v += step) {
    ticks.push(Number(v.toFixed(6)));
  }
  return { min: niceMin, max: niceMax, ticks };
}

function trendAxisLabel(value) {
  const abs = Math.abs(value);
  if (abs >= 10) return value.toFixed(0);
  return value.toFixed(2);
}

function trendTickIndexes(length, maxTicks = 6) {
  if (length <= maxTicks) return Array.from({ length }, (_, i) => i);
  const picked = new Set();
  for (let i = 0; i < maxTicks; i++) {
    picked.add(Math.round((i * (length - 1)) / (maxTicks - 1)));
  }
  return [...picked].sort((a, b) => a - b);
}

function trendDayLabel(dayKey, includeYear = false) {
  const d = parseDayKeyLocal(dayKey);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return includeYear ? `${String(d.getFullYear()).slice(2)}/${mm}/${dd}` : `${mm}/${dd}`;
}

function trendLineChart(series = [], { ariaLabel = '', unit = 'GPA' } = {}) {
  const cleanSeries = (series || [])
    .map((item) => ({
      ...item,
      points: (item.points || []).filter((p) => p && p.dayKey && Number.isFinite(p.value)),
    }))
    .filter((item) => item.points.length > 0);
  if (cleanSeries.length === 0) return '';

  const allPoints = cleanSeries.flatMap((item) => item.points);
  const orderedDays = [...new Set(allPoints.map((p) => p.dayKey))].sort();
  const dayMs = orderedDays.map((key) => parseDayKeyLocal(key).getTime()).filter(Number.isFinite);
  if (dayMs.length === 0) return '';

  const minMs = Math.min(...dayMs);
  const maxMs = Math.max(...dayMs);
  const scale = trendScale(allPoints.map((p) => p.value), 4);
  const W = 780;
  const H = 286;
  const padL = 54;
  const padR = 24;
  const padT = 22;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const baseY = padT + plotH;
  const xOf = (dayKey) => {
    if (maxMs === minMs) return padL + plotW / 2;
    const ms = parseDayKeyLocal(dayKey).getTime();
    return padL + ((ms - minMs) / (maxMs - minMs)) * plotW;
  };
  const yOf = (value) => padT + (1 - (value - scale.min) / (scale.max - scale.min)) * plotH;
  const toPath = (pts) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const toArea = (pts) => `${toPath(pts)} L${pts[pts.length - 1].x.toFixed(1)},${baseY.toFixed(1)} L${pts[0].x.toFixed(1)},${baseY.toFixed(1)} Z`;
  const lineIndexes = trendTickIndexes(orderedDays.length, 6);
  const includeYear = new Date(minMs).getFullYear() !== new Date(maxMs).getFullYear();
  const primary = cleanSeries.find((item) => item.area) || cleanSeries[0];
  const model = {
    w: W,
    h: H,
    padL,
    padR,
    padT,
    padB,
    series: cleanSeries.map((item) => ({
      label: item.label || '',
      color: item.color || 'var(--accent)',
      dashed: Boolean(item.dashed),
      points: item.points
        .slice()
        .sort((a, b) => a.dayKey.localeCompare(b.dayKey))
        .map((point) => ({ dayKey: point.dayKey, value: point.value })),
    })),
  };

  return `
    <svg class="trend-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ariaLabel || '成绩趋势图')}" data-trend-model="${esc(JSON.stringify(model))}">
      <defs>
        <linearGradient id="trend-main-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${esc(primary.color || 'var(--accent)')}" stop-opacity="0.28" />
          <stop offset="100%" stop-color="${esc(primary.color || 'var(--accent)')}" stop-opacity="0.015" />
        </linearGradient>
      </defs>
      ${scale.ticks.map((tick) => {
        const y = yOf(tick);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 5" />
          <text x="${padL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-weight="610" fill="var(--muted)" class="tabnum">${esc(trendAxisLabel(tick))}</text>
        `;
      }).join('')}
      <text x="${padL}" y="${padT - 8}" font-size="10" font-weight="700" fill="var(--muted)" letter-spacing="0.04em">${esc(unit)}</text>
      ${cleanSeries.map((item) => {
        const pts = item.points
          .slice()
          .sort((a, b) => a.dayKey.localeCompare(b.dayKey))
          .map((p) => ({ ...p, x: xOf(p.dayKey), y: yOf(p.value) }));
        const showAllDots = pts.length <= 30;
        const dots = showAllDots ? pts : [pts[pts.length - 1]];
        return `
          ${item.area && pts.length >= 2 ? `<path d="${toArea(pts)}" fill="url(#trend-main-area)" />` : ''}
          ${pts.length >= 2 ? `<path d="${toPath(pts)}" fill="none" stroke="${esc(item.color || 'var(--accent)')}" stroke-width="${item.dashed ? 2 : (item.width || 2.7)}" stroke-linejoin="round" stroke-linecap="round" ${item.dashed ? 'stroke-dasharray="6 5"' : ''} opacity="${item.opacity ?? 1}" />` : ''}
          ${dots.map((p) => `
            <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${showAllDots ? 3.4 : 4.2}" fill="var(--surface-solid)" stroke="${esc(item.color || 'var(--accent)')}" stroke-width="2.1" />
          `).join('')}
        `;
      }).join('')}
      ${lineIndexes.map((idx) => {
        const dayKey = orderedDays[idx];
        const anchor = orderedDays.length === 1 ? 'middle' : (idx === 0 ? 'start' : (idx === orderedDays.length - 1 ? 'end' : 'middle'));
        return `<text x="${xOf(dayKey).toFixed(1)}" y="${H - 13}" text-anchor="${anchor}" font-size="10.2" fill="var(--muted)" class="tabnum">${esc(trendDayLabel(dayKey, includeYear))}</text>`;
      }).join('')}
      <line class="trend-crosshair" x1="0" y1="${padT}" x2="0" y2="${baseY}" visibility="hidden" />
    </svg>
  `;
}

function wireTrendChartHover(svg) {
  if (!svg) return;
  const rawModel = svg.getAttribute('data-trend-model');
  if (!rawModel) return;
  let model;
  try {
    model = JSON.parse(rawModel);
  } catch {
    return;
  }
  const wrap = svg.closest('.trend-chart-wrap');
  if (!wrap || !Array.isArray(model.series) || model.series.length === 0) return;

  const tooltip = document.createElement('div');
  tooltip.className = 'trend-tooltip';
  wrap.appendChild(tooltip);
  const crosshair = svg.querySelector('.trend-crosshair');

  const days = [...new Set(model.series.flatMap((item) => (item.points || []).map((point) => point.dayKey)))]
    .filter((dayKey) => Number.isFinite(parseDayKeyLocal(dayKey).getTime()))
    .sort();
  if (days.length === 0) return;
  const dayMs = new Map(days.map((dayKey) => [dayKey, parseDayKeyLocal(dayKey).getTime()]));
  const allMs = days.map((dayKey) => dayMs.get(dayKey));
  const minMs = Math.min(...allMs);
  const maxMs = Math.max(...allMs);
  const plotW = model.w - model.padL - model.padR;
  const xOfMs = (ms) => (
    maxMs === minMs ? model.padL + plotW / 2 : model.padL + ((ms - minMs) / (maxMs - minMs)) * plotW
  );
  const series = model.series.map((item) => ({
    ...item,
    points: (item.points || [])
      .map((point) => ({ ...point, ms: parseDayKeyLocal(point.dayKey).getTime() }))
      .filter((point) => Number.isFinite(point.ms))
      .sort((a, b) => a.ms - b.ms),
  })).filter((item) => item.points.length > 0);
  if (series.length === 0) return;

  const nearestDay = (ms) => {
    let found = days[0];
    let best = Infinity;
    for (const dayKey of days) {
      const distance = Math.abs(dayMs.get(dayKey) - ms);
      if (distance < best) {
        best = distance;
        found = dayKey;
      }
    }
    return found;
  };
  const valueAt = (item, ms) => {
    const points = item.points;
    if (!points.length || ms < points[0].ms || ms > points[points.length - 1].ms) return null;
    let previous = null;
    for (const point of points) {
      if (point.ms === ms) return point.value;
      if (point.ms > ms) {
        if (!previous) return point.value;
        const ratio = (ms - previous.ms) / (point.ms - previous.ms);
        return previous.value + (point.value - previous.value) * ratio;
      }
      previous = point;
    }
    return points[points.length - 1].value;
  };
  const hide = () => {
    tooltip.classList.remove('visible');
    if (crosshair) crosshair.setAttribute('visibility', 'hidden');
  };
  const show = (event) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const viewX = ((event.clientX - rect.left) / rect.width) * model.w;
    if (viewX < model.padL || viewX > model.w - model.padR) {
      hide();
      return;
    }
    const ms = maxMs === minMs
      ? minMs
      : minMs + ((viewX - model.padL) / plotW) * (maxMs - minMs);
    const dayKey = nearestDay(ms);
    const nearestMs = dayMs.get(dayKey);
    if (crosshair) {
      const x = xOfMs(nearestMs);
      crosshair.setAttribute('x1', x.toFixed(1));
      crosshair.setAttribute('x2', x.toFixed(1));
      crosshair.setAttribute('visibility', 'visible');
    }

    tooltip.replaceChildren();
    const dateEl = document.createElement('div');
    dateEl.className = 'trend-tooltip-date';
    dateEl.textContent = fmtDaySlash(dayKey);
    tooltip.appendChild(dateEl);
    for (const item of series) {
      const value = valueAt(item, nearestMs);
      const row = document.createElement('div');
      row.className = 'trend-tooltip-row';
      const dot = document.createElement('i');
      dot.className = 'trend-tooltip-dot';
      dot.style.background = item.color || 'var(--accent)';
      const label = document.createElement('span');
      label.textContent = item.label || 'GPA';
      const valueEl = document.createElement('strong');
      valueEl.textContent = value === null ? '—' : fmtGpa(value, appState?.settings?.gpaRules);
      row.append(dot, label, valueEl);
      tooltip.appendChild(row);
    }
    tooltip.classList.add('visible');

    const wrapRect = wrap.getBoundingClientRect();
    const tooltipWidth = tooltip.offsetWidth;
    const tooltipHeight = tooltip.offsetHeight;
    let left = event.clientX - wrapRect.left + 14;
    let top = event.clientY - wrapRect.top - 12;
    if (left + tooltipWidth > wrap.clientWidth - 8) left = event.clientX - wrapRect.left - tooltipWidth - 14;
    left = Math.max(8, left);
    top = Math.max(8, Math.min(wrap.clientHeight - tooltipHeight - 8, top));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  svg.addEventListener('pointermove', show);
  svg.addEventListener('pointerleave', hide);
}

function trendSparkline(points = [], color = 'var(--accent)') {
  const data = (points || []).filter((p) => p && p.dayKey && Number.isFinite(p.value));
  if (data.length === 0) return '<span class="trend-spark-empty" aria-hidden="true">—</span>';
  const W = 112;
  const H = 34;
  const padX = 4;
  const padY = 4;
  const ms = data.map((p) => parseDayKeyLocal(p.dayKey).getTime()).filter(Number.isFinite);
  const minMs = Math.min(...ms);
  const maxMs = Math.max(...ms);
  const scale = trendScale(data.map((p) => p.value), 3);
  const xOf = (p) => (
    maxMs === minMs ? padX + (W - padX * 2) / 2 : padX + ((parseDayKeyLocal(p.dayKey).getTime() - minMs) / (maxMs - minMs)) * (W - padX * 2)
  );
  const yOf = (v) => padY + (1 - (v - scale.min) / (scale.max - scale.min)) * (H - padY * 2);
  const pts = data.slice().sort((a, b) => a.dayKey.localeCompare(b.dayKey)).map((p) => ({ ...p, x: xOf(p), y: yOf(p.value) }));
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  return `
    <svg class="trend-spark-svg" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false">
      ${pts.length >= 2 ? `<path d="${line}" fill="none" stroke="${esc(color)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />` : ''}
      <circle cx="${pts[pts.length - 1].x.toFixed(1)}" cy="${pts[pts.length - 1].y.toFixed(1)}" r="2.6" fill="${esc(color)}" />
    </svg>
  `;
}

/* ==================== TAB 4: 成绩趋势 (#history) ==================== */
function renderHistoryTab(el) {
  const { snapshots = [], events = [], dataset, settings } = appState;
  const rules = settings?.gpaRules || {};
  const courses = dataset?.courses || [];

  if (courses.length === 0) {
    el.innerHTML = `
      <div class="trend-empty-page">
        <div class="trend-empty-ico" aria-hidden="true">📈</div>
        <h2>同步课程后，开始记录成绩趋势</h2>
        <p class="muted">课程总评、Major / Minor 分类均分和每日 GPA 快照会自动连成曲线。数据仅保存在本机。</p>
        <div class="row" style="justify-content:center;">
          <button class="btn btn-primary" id="hist-empty-home" type="button">返回首页</button>
          <button class="btn" id="hist-empty-rules" type="button">配置 GPA 规则</button>
        </div>
      </div>
    `;
    el.querySelector('#hist-empty-home')?.addEventListener('click', () => goTab('home'));
    el.querySelector('#hist-empty-rules')?.addEventListener('click', () => goTab('gpa-rules'));
    return;
  }

  const portfolio = evaluatePortfolio(courses, settings, {});
  const rulesOk = Boolean(portfolio.rulesStatus?.configured);
  const allResults = portfolio.results || [];
  const includedResults = allResults.filter((r) => r.includeInGpa);
  const coursePool = includedResults.length > 0 ? includedResults : allResults;

  if (!ui.historyCourseId || !coursePool.some((r) => r.course.id === ui.historyCourseId)) {
    ui.historyCourseId = coursePool[0]?.course.id || courses[0]?.id || null;
  }

  const primaryWeighted = !portfolio.isUnweightedMode && settings.useWeightedGpa !== false;
  const primaryKey = primaryWeighted ? 'weightedGpa' : 'unweightedGpa';
  const altKey = primaryWeighted ? 'unweightedGpa' : 'weightedGpa';
  const modeLabel = portfolio.isUnweightedMode ? '无加权' : (primaryWeighted ? '加权' : '未加权');
  const todayKey = getTodayDayKey();

  const dailyMap = new Map();
  for (const s of snapshots) {
    if (!s || (s.profileId || 'bnds-ap-newui') !== settings.profileId) continue;
    const dk = (typeof s.dayKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.dayKey))
      ? s.dayKey
      : toLocalDayKey(s.at);
    if (!dk) continue;
    const prev = dailyMap.get(dk);
    if (!prev || new Date(s.at || 0).getTime() >= new Date(prev.at || 0).getTime()) {
      dailyMap.set(dk, { ...s, _dayKey: dk });
    }
  }
  const dailySnapshots = Array.from(dailyMap.values()).sort((a, b) => a._dayKey.localeCompare(b._dayKey));

  if (!['30', '90', 'all'].includes(ui.historyRange)) ui.historyRange = 'all';
  const rangeDays = ui.historyRange === 'all' ? null : Number(ui.historyRange);
  const latestDayMs = dailySnapshots.length
    ? parseDayKeyLocal(dailySnapshots[dailySnapshots.length - 1]._dayKey).getTime()
    : NaN;
  const taskHistory = buildTaskGradeHistory(portfolio.results, dataset.tasks || [], settings);
  const taskPointsForCourse = (courseId) => (taskHistory[courseId]?.points || [])
    .filter((point) => point.dayKey <= todayKey);
  const allTaskPoints = (portfolio.results || [])
    .flatMap((result) => taskPointsForCourse(result.course.id));
  const latestTaskMs = allTaskPoints.length
    ? Math.max(...allTaskPoints.map((point) => parseDayKeyLocal(point.dayKey).getTime()))
    : NaN;
  const latestDataMs = Math.max(
    Number.isFinite(latestDayMs) ? latestDayMs : 0,
    Number.isFinite(latestTaskMs) ? latestTaskMs : 0,
  );
  const cutoffMs = rangeDays && latestDataMs > 0
    ? latestDataMs - (rangeDays - 1) * 86400000
    : null;
  const isInRange = (dayKey) => cutoffMs === null || parseDayKeyLocal(dayKey).getTime() >= cutoffMs;
  const rangeSnapshots = dailySnapshots.filter((snap) => isInRange(snap._dayKey));
  const hasTaskHistory = allTaskPoints.length > 0;

  const gpaFromPercent = (pct, result, metricKey) => {
    const value = toNum(pct, null);
    if (!rulesOk || value === null) return null;
    const band = scoreToBand(value, rules, result.track);
    if (!band || band.label === '—') return null;
    if (metricKey === 'weightedGpa') {
      return computeWeightedPoint(band, result.track, rules, result.bonus);
    }
    return toNum(band.unweightedGpa ?? band.gpa, null);
  };

  const currentPercentOf = (result) => (
    toNum(result.currentPercent, toNum(result.officialPercent, null))
  );

  const estimateGroupGpa = (snap, result, group, metricKey) => {
    const cid = result.course.id;
    const groupPct = toNum(result.categoryGroups?.[group]?.percent, null);
    const currentPct = currentPercentOf(result);
    const snapPct = toNum(snap.coursePercents?.[cid], null);
    if (groupPct === null || currentPct === null || snapPct === null) return null;
    const estimatePct = Math.max(0, Math.min(100, snapPct + groupPct - currentPct));
    return gpaFromPercent(estimatePct, result, metricKey);
  };

  const seriesCache = new Map();
  const buildCourseSeries = (result) => {
    const cid = result.course.id;
    if (seriesCache.has(cid)) return seriesCache.get(cid);
    const theme = getSubjectTheme(result.course.name, result.track);
    const overallPoints = [];
    const majorPoints = [];
    const minorPoints = [];
    let derived = false;
    let usedTaskHistory = false;

    const snapshotByDay = new Map(rangeSnapshots.map((snap) => [snap._dayKey, snap]));
    const taskPoints = taskPointsForCourse(cid).filter((point) => isInRange(point.dayKey));
    const taskByDay = new Map(taskPoints.map((point) => [point.dayKey, point]));
    const dayKeys = Array.from(new Set([...snapshotByDay.keys(), ...taskByDay.keys()])).sort();

    for (const dayKey of dayKeys) {
      const snap = snapshotByDay.get(dayKey);
      const taskPoint = taskByDay.get(dayKey);

      let overallValue = null;
      if (snap) {
        const stored = snap.courseGpas?.[cid];
        if (stored) overallValue = toNum(stored[primaryKey], null);
        if (overallValue === null && stored) overallValue = toNum(stored[altKey], null);
        if (overallValue === null) {
          const snapPct = toNum(snap.coursePercents?.[cid], null);
          if (snapPct !== null) {
            overallValue = gpaFromPercent(snapPct, result, primaryKey);
            if (overallValue !== null) derived = true;
          }
        }
      }
      if (overallValue === null && taskPoint) {
        overallValue = toNum(taskPoint[primaryKey], null);
        if (overallValue === null) overallValue = toNum(taskPoint[altKey], null);
        if (overallValue !== null) {
          derived = true;
          usedTaskHistory = true;
        }
      }
      if (overallValue !== null) {
        overallPoints.push({ dayKey, value: overallValue });
      }

      for (const group of ['major', 'minor']) {
        let value = null;
        const storedGroup = snap?.courseGroups?.[cid]?.[group];
        if (storedGroup) {
          value = toNum(storedGroup[primaryKey], null);
          if (value === null) value = toNum(storedGroup[altKey], null);
        }
        if (value === null && taskPoint && taskPoint[group]) {
          const taskGroup = taskPoint[group];
          value = toNum(taskGroup[primaryKey], null);
          if (value === null) value = toNum(taskGroup[altKey], null);
          if (value !== null) {
            derived = true;
            usedTaskHistory = true;
          }
        }
        if (value === null && snap) {
          const estimated = estimateGroupGpa(snap, result, group, primaryKey);
          if (estimated !== null) {
            value = estimated;
            derived = true;
          }
        }
        if (value === null) continue;
        if (group === 'major') majorPoints.push({ dayKey, value });
        else minorPoints.push({ dayKey, value });
      }
    }

    const info = {
      result,
      theme,
      overallPoints,
      majorPoints,
      minorPoints,
      derived,
      usedTaskHistory,
      currentGpa: coursePointOf(result, portfolio, settings),
      currentPct: currentPercentOf(result),
      band: result.currentBand,
    };
    seriesCache.set(cid, info);
    return info;
  };

  const currentGpa = (() => {
    const last = rangeSnapshots[rangeSnapshots.length - 1];
    const snapshotValue = last ? toNum(last[primaryKey], toNum(last[altKey], null)) : null;
    if (snapshotValue !== null) return snapshotValue;
    return rulesOk ? portfolio.primaryGpa : null;
  })();
  const gpaCourseResults = includedResults.length > 0 ? includedResults : allResults;
  const latestTaskPointAt = (points, dayKey) => {
    let found = null;
    for (const point of points) {
      if (point.dayKey <= dayKey) found = point;
      else break;
    }
    return found;
  };
  const totalValueAtTaskDate = (dayKey, metricKey) => {
    let credits = 0;
    let sum = 0;
    for (const result of gpaCourseResults) {
      const points = taskPointsForCourse(result.course.id);
      let value = null;
      if (points.length > 0) {
        const point = latestTaskPointAt(points, dayKey);
        if (!point) continue;
        value = toNum(point[metricKey], null);
        if (value === null) {
          value = toNum(point[metricKey === 'weightedGpa' ? 'unweightedGpa' : 'weightedGpa'], null);
        }
      } else {
        value = metricKey === 'weightedGpa'
          ? (result.weightedPoint ?? result.unweightedPoint)
          : result.unweightedPoint;
      }
      if (value === null || value === undefined) continue;
      const credit = toNum(result.credits, 1) || 1;
      credits += credit;
      sum += value * credit;
    }
    if (credits <= 0) return null;
    return roundWithMode(
      sum / credits,
      rules?.gpaPrecision === 2 ? 2 : 3,
      rules?.rounding === 'truncate' ? 'truncate' : 'round',
    );
  };

  const totalPrimaryByDay = new Map();
  const totalAltByDay = new Map();
  let totalEstimated = false;
  for (const snap of rangeSnapshots) {
    const primaryValue = toNum(snap[primaryKey], toNum(snap[altKey], null));
    if (primaryValue !== null) totalPrimaryByDay.set(snap._dayKey, primaryValue);
    if (!portfolio.isUnweightedMode) {
      const altValue = toNum(snap[altKey], null);
      if (altValue !== null) totalAltByDay.set(snap._dayKey, altValue);
    }
  }

  const taskDateKeys = new Set();
  for (const result of gpaCourseResults) {
    for (const point of taskPointsForCourse(result.course.id)) {
      if (isInRange(point.dayKey)) taskDateKeys.add(point.dayKey);
    }
  }
  for (const dayKey of Array.from(taskDateKeys).sort()) {
    if (!totalPrimaryByDay.has(dayKey)) {
      const value = totalValueAtTaskDate(dayKey, primaryKey);
      if (value !== null) {
        totalPrimaryByDay.set(dayKey, value);
        totalEstimated = true;
      }
    }
    if (!portfolio.isUnweightedMode && !totalAltByDay.has(dayKey)) {
      const value = totalValueAtTaskDate(dayKey, altKey);
      if (value !== null) totalAltByDay.set(dayKey, value);
    }
  }

  const totalPrimaryPoints = Array.from(totalPrimaryByDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dayKey, value]) => ({ dayKey, value }));
  const totalAltPoints = Array.from(totalAltByDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dayKey, value]) => ({ dayKey, value }));
  const rangeChange = totalPrimaryPoints.length >= 2
    ? totalPrimaryPoints[totalPrimaryPoints.length - 1].value - totalPrimaryPoints[0].value
    : null;
  const rangeChangeText = rangeChange === null ? '—' : fmtDeltaGpa(rangeChange, rules);
  const rangeTone = rangeChange === null ? '' : (rangeChange > 0 ? 'up' : (rangeChange < 0 ? 'down' : 'flat'));
  const rangeArrow = rangeChange === null ? '' : (rangeChange > 0 ? '↗ ' : (rangeChange < 0 ? '↘ ' : '→ '));

  const majorCourseCount = coursePool.filter((r) => (r.categories || []).some((c) => c.group === 'major')).length;
  const minorCourseCount = coursePool.filter((r) => (r.categories || []).some((c) => c.group === 'minor')).length;
  const lastDay = rangeSnapshots[rangeSnapshots.length - 1]?._dayKey || '';
  const firstTrendDay = totalPrimaryPoints[0]?.dayKey || '';
  const lastTrendDay = totalPrimaryPoints[totalPrimaryPoints.length - 1]?.dayKey || '';
  const rangeLabel = ui.historyRange === '30' ? '近 30 天' : (ui.historyRange === '90' ? '近 90 天' : '全部记录');
  const primaryValueByDay = new Map(totalPrimaryPoints.map((p) => [p.dayKey, p.value]));
  const hasAltLine = totalAltPoints.length > 0 && totalAltPoints.some((p) => {
    const primaryValue = primaryValueByDay.get(p.dayKey);
    return primaryValue === undefined || Math.abs(primaryValue - p.value) > 1e-6;
  });

  const totalSeries = [];
  if (totalPrimaryPoints.length > 0) {
    totalSeries.push({
      label: primaryWeighted ? '加权 GPA' : '未加权 GPA',
      color: 'var(--accent)',
      area: true,
      width: 2.9,
      points: totalPrimaryPoints,
    });
  }
  if (hasAltLine) {
    totalSeries.push({
      label: primaryWeighted ? '未加权 GPA' : '加权 GPA',
      color: 'var(--preap)',
      dashed: true,
      width: 2.1,
      points: totalAltPoints,
    });
  }

  const selectedCourse = coursePool.find((r) => r.course.id === ui.historyCourseId) || coursePool[0] || null;
  const selectedData = selectedCourse ? buildCourseSeries(selectedCourse) : null;

  let chartTitle = '总 GPA 轨迹';
  let chartSub = `按日快照${totalEstimated ? ' + 任务回填' : ''} · 当前主显 ${modeLabel}`;
  let chartSeries = totalSeries;
  let chartNote = totalEstimated ? '历史区间按已出分任务日期回填，未登分任务不计入；快照日优先使用官方快照。' : '';
  let chartEmpty = '';

  if (ui.historyMode === 'course' && selectedCourse && selectedData) {
    const majorCount = selectedData.result.categoryGroups?.major?.count || 0;
    const minorCount = selectedData.result.categoryGroups?.minor?.count || 0;
    const bandLabel = selectedData.band?.label && selectedData.band.label !== '—'
      ? selectedData.band.label
      : (selectedData.result.officialLetter || '');
    chartTitle = `${selectedData.theme.icon} ${shortCourseName(selectedData.result.course.name, 34)}`;
    chartSub = [
      TRACK_LABELS[selectedData.result.track] || selectedData.result.track,
      bandLabel ? `当前等级 ${bandLabel}` : '',
      `Major ${majorCount} 类`,
      `Minor ${minorCount} 类`,
    ].filter(Boolean).join(' · ');

    chartSeries = [
      {
        label: '总评',
        color: selectedData.theme.accent,
        area: true,
        width: 2.9,
        points: selectedData.overallPoints,
      },
      {
        label: 'Major',
        color: '#c98a2e',
        width: 2.2,
        points: selectedData.majorPoints,
      },
      {
        label: 'Minor',
        color: '#9b8b82',
        width: 2,
        dashed: true,
        points: selectedData.minorPoints,
      },
    ].filter((item) => item.points.length > 0);

    if (majorCount === 0 && minorCount === 0) {
      chartNote = '本课程的分类名中未识别到 Major / Minor 标签，当前仅显示总评曲线。';
    } else if (selectedData.derived || selectedData.usedTaskHistory) {
      chartNote = '历史区间按已出分任务与分类结构回填，未登分任务不计入；快照日优先使用官方快照。';
    }
    if (chartSeries.length === 0) {
      chartEmpty = rulesOk
        ? '这门学科还没有可用的历史数据。'
        : '补全 GPA 规则后，才能把课程总评与分类均分换算成 GPA 曲线。';
    }
  } else if (totalSeries.length === 0) {
    chartEmpty = rulesOk
      ? (dailySnapshots.length === 0 && !hasTaskHistory ? '还没有日级快照。同步一次 ManageBac 后会自动记录今日基准。' : '当前时间范围内没有可用的总 GPA 数据。')
      : 'GPA 规则尚未配置，暂时无法计算总 GPA 与 Major / Minor 曲线。';
  }

  const hasOlderData = ui.historyRange !== 'all' && (
    dailySnapshots.some((snap) => !isInRange(snap._dayKey))
    || Object.values(taskHistory).some((entry) => (entry.points || []).some((point) => (
      point.dayKey <= todayKey && !isInRange(point.dayKey)
    )))
  );
  const hasLineData = chartSeries.some((item) => item.points.length >= 2);
  if (chartSeries.length > 0 && !hasLineData && !chartEmpty) {
    chartEmpty = hasOlderData
      ? '当前范围只有 1 个数据点，更早历史在「全部」范围中。'
      : '当前只有 1 个数据点，趋势曲线还在积累。';
  }
  const chartHtml = chartSeries.length > 0 && hasLineData
    ? trendLineChart(chartSeries, {
      ariaLabel: ui.historyMode === 'course' ? `${selectedCourse?.course.name || '学科'} GPA 趋势图` : '总 GPA 趋势图',
      unit: 'GPA',
    })
    : `
      <div class="trend-chart-empty">
        <div class="trend-empty-ico" aria-hidden="true">📈</div>
        <strong>${esc(chartEmpty || '暂时没有可绘制的趋势数据')}</strong>
        <span class="muted">${chartSeries.length > 0 ? '下一次出分或同步后会自动连成曲线' : (ui.historyMode === 'course' ? '切回总 GPA 可以查看整体变化' : '每次出分或总评变化后都会记录一条日级快照')}</span>
        <div class="row" style="justify-content:center;">
          ${rulesOk
            ? '<button class="btn btn-xs" id="hist-refresh" type="button">刷新数据</button>'
            : '<button class="btn btn-xs btn-primary" id="hist-go-rules" type="button">去配置 GPA 规则</button>'}
        </div>
      </div>
    `;

  const legendHtml = chartSeries.length > 0
    ? chartSeries.map((item) => {
      if (!item.points.length) return '';
      const latestPoint = item.points[item.points.length - 1];
      return `
        <span class="trend-legend-item">
          <i class="trend-legend-line ${item.dashed ? 'dashed' : ''}" style="background:${esc(item.color)}"></i>
          <span>${esc(item.label)}</span>
          <strong class="tabnum">${esc(fmtGpa(latestPoint.value, rules))}</strong>
        </span>
      `;
    }).join('')
    : '';

  const courseRows = coursePool
    .slice()
    .sort((a, b) => {
      const av = toNum(coursePointOf(a, portfolio, settings), -999);
      const bv = toNum(coursePointOf(b, portfolio, settings), -999);
      if (bv !== av) return bv - av;
      return String(a.course.name || '').localeCompare(String(b.course.name || ''));
    });

  const railRows = courseRows.map((r) => {
    const data = buildCourseSeries(r);
    const active = r.course.id === ui.historyCourseId;
    const currentValue = data.currentGpa ?? (data.overallPoints[data.overallPoints.length - 1]?.value ?? null);
    const first = data.overallPoints[0]?.value;
    const last = data.overallPoints[data.overallPoints.length - 1]?.value;
    const delta = data.overallPoints.length >= 2 && first !== undefined && last !== undefined ? last - first : null;
    const deltaText = delta === null ? '' : fmtDeltaGpa(delta, rules);
    const tone = delta === null ? '' : (delta > 0 ? 'up' : (delta < 0 ? 'down' : 'flat'));
    const bandLabel = data.band?.label && data.band.label !== '—' ? data.band.label : '';
    const bandColor = data.band?.color || data.theme.accent;
    const groupBits = [];
    const majorCount = data.result.categoryGroups?.major?.count || 0;
    const minorCount = data.result.categoryGroups?.minor?.count || 0;
    if (majorCount > 0) groupBits.push(`Major ${majorCount} 类`);
    if (minorCount > 0) groupBits.push(`Minor ${minorCount} 类`);
    const subBits = [];
    if (bandLabel) subBits.push(`<span class="trend-band" style="color:${esc(bandColor)};">${esc(bandLabel)}</span>`);
    if (deltaText) subBits.push(`<span class="trend-delta ${tone}">${esc(deltaText)}</span>`);
    if (subBits.length === 0) subBits.push('<span class="muted">待累积</span>');
    const tipParts = [
      r.course.name,
      currentValue !== null ? `${fmtGpa(currentValue, rules)} GPA` : '',
      data.currentPct !== null ? fmtPct(data.currentPct, rules) : '',
      ...groupBits,
    ].filter(Boolean);

    return `
      <button type="button" class="trend-course-row ${active ? 'active' : ''}" data-hist-course="${esc(r.course.id)}" style="${subjectStyleVars(data.theme)}" aria-pressed="${active ? 'true' : 'false'}" title="${esc(tipParts.join(' · '))}">
        <span class="trend-course-top">
          <span class="trend-course-name">
            <span class="trend-course-ico" aria-hidden="true">${data.theme.icon}</span>
            <span class="trend-course-label">${esc(shortCourseName(r.course.name, 25))}</span>
          </span>
          <span class="trend-course-val tabnum">${currentValue !== null ? esc(fmtGpa(currentValue, rules)) : '—'}</span>
        </span>
        <span class="trend-course-bottom">
          <span class="trend-course-spark">${trendSparkline(data.overallPoints, data.theme.accent)}</span>
          <span class="trend-course-meta">${subBits.join('')}</span>
        </span>
      </button>
    `;
  }).join('');

  const gradeEvents = events
    .filter(isHighSignalGradeEvent)
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  const eventsByDay = new Map();
  for (const ev of gradeEvents) {
    const dk = toLocalDayKey(ev.createdAt) || todayKey;
    if (!eventsByDay.has(dk)) eventsByDay.set(dk, []);
    eventsByDay.get(dk).push(ev);
  }
  const eventDayGroups = Array.from(eventsByDay.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  const hasUnreadGrade = gradeEvents.some((e) => !e.read);

  const feedHtml = gradeEvents.length === 0 ? '' : `
    <details class="trend-feed card" ${ui.historyFeedOpen ? 'open' : ''}>
      <summary class="trend-feed-summary">
        <span class="trend-feed-summary-main">
          <span class="trend-feed-title">成绩与总评变动记录</span>
          <span class="muted">已过滤作业创建与 DDL 变更，仅保留出分、改分、总评变化与教师评语</span>
        </span>
        <span class="trend-feed-summary-side">
          <span class="pill">${gradeEvents.length} 条</span>
          ${hasUnreadGrade ? '<span class="pill pill-accent">NEW</span>' : ''}
        </span>
      </summary>
      <div class="trend-feed-body">
        ${hasUnreadGrade ? '<div class="row" style="justify-content:flex-end;margin-bottom:10px;"><button class="btn btn-xs" id="btn-read-all" type="button">全部标记已读</button></div>' : ''}
        ${eventDayGroups.map(([dk, items]) => `
          <div class="changes-day-group">
            <div class="changes-day-head">
              <span>${esc(fmtDaySlash(dk))}</span>
              ${dk === todayKey ? '<span class="pill pill-accent">今天</span>' : ''}
              <span class="muted" style="margin-left:auto;font-weight:560;">${items.length} 条变动</span>
            </div>
            ${items.map((ev) => {
              const delta = getEventDeltaPill(ev);
              const tStr = ev.createdAt
                ? new Date(ev.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                : '';
              return `
                <div class="change-row">
                  <div class="change-main">
                    <div class="change-title">${esc(ev.title)}</div>
                    <div class="change-sub">
                      <span class="pill ${delta.cls}">${esc(delta.text)}</span>
                      ${ev.detail ? `<span>${esc(ev.detail)}</span>` : ''}
                    </div>
                  </div>
                  <div class="row" style="flex-shrink:0;">
                    ${tStr ? `<span class="muted tabnum">${esc(tStr)}</span>` : ''}
                    ${!ev.read ? '<span class="pill pill-accent">NEW</span>' : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `).join('')}
      </div>
    </details>
  `;

  el.innerHTML = `
    <div class="stack trend-page">
      <section class="trend-overview">
        <div class="trend-overview-head">
          <div class="trend-overview-copy">
            <div class="trend-eyebrow-row">
              <span class="trend-eyebrow">GRADE TIMELINE</span>
              ${dataset.source === 'sample' ? '<span class="pill pill-warn">样例预览</span>' : ''}
              ${hasTaskHistory ? '<span class="pill pill-info" title="历史首尾点按已出分作业日期回填，未登分任务不计入，快照日优先使用官方快照。">任务回填</span>' : ''}
              ${!rulesOk ? '<span class="pill pill-warn">GPA 规则待补全</span>' : ''}
            </div>
            <h2 class="trend-title">总 GPA 与学科曲线</h2>
            <p class="muted">按日保留成绩快照，必要时用已出分任务的日期补全历史，追踪总 GPA、单科总评与 ManageBac 分类标签对应的 Major / Minor 曲线。</p>
          </div>
          <div class="trend-overview-controls">
            <div class="seg" role="group" aria-label="趋势视角">
              <button type="button" data-hm="gpa" class="${ui.historyMode === 'gpa' ? 'active' : ''}" aria-pressed="${ui.historyMode === 'gpa'}">总 GPA</button>
              <button type="button" data-hm="course" class="${ui.historyMode === 'course' ? 'active' : ''}" aria-pressed="${ui.historyMode === 'course'}">单科曲线</button>
            </div>
            <div class="seg" role="group" aria-label="时间范围">
              ${[['30', '30 天'], ['90', '90 天'], ['all', '全部']].map(([value, label]) => `
                <button type="button" data-hr="${value}" class="${ui.historyRange === value ? 'active' : ''}" aria-pressed="${ui.historyRange === value}">${label}</button>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="trend-kpi-grid">
          <div class="trend-kpi">
            <span class="trend-kpi-label">当前总 GPA</span>
            <span class="trend-kpi-value tabnum">${currentGpa !== null ? esc(fmtGpa(currentGpa, rules)) : '—'}</span>
            <span class="trend-kpi-sub">${esc(dataset.semester || '当前学期')} · ${esc(modeLabel)}</span>
          </div>
          <div class="trend-kpi">
            <span class="trend-kpi-label">区间变化</span>
            <span class="trend-kpi-value trend-delta ${rangeTone} tabnum">${rangeChange === null ? '—' : esc(`${rangeArrow}${rangeChangeText}`)}</span>
            <span class="trend-kpi-sub">${esc(rangeLabel)} · ${totalPrimaryPoints.length >= 2 ? (totalEstimated ? '含任务回填' : '快照区间') : '等待更多数据'}</span>
          </div>
          <div class="trend-kpi">
            <span class="trend-kpi-label">趋势覆盖</span>
            <span class="trend-kpi-value tabnum">${totalPrimaryPoints.length}<small>天</small></span>
            <span class="trend-kpi-sub">${firstTrendDay ? `${esc(fmtDaySlash(firstTrendDay))} → ${esc(fmtDaySlash(lastTrendDay))}` : '尚无趋势数据'}</span>
          </div>
          <div class="trend-kpi">
            <span class="trend-kpi-label">Major / Minor</span>
            <span class="trend-kpi-value tabnum">${majorCourseCount + minorCourseCount > 0 ? `${majorCourseCount} / ${minorCourseCount}<small>门</small>` : '<span style="font-size:15px;font-weight:750;">未识别</span>'}</span>
            <span class="trend-kpi-sub">${majorCourseCount + minorCourseCount > 0 ? '含对应分类标签（可重叠）' : '未识别到 Major / Minor 标签'}</span>
          </div>
        </div>
      </section>

      <div class="trend-layout">
        <section class="trend-chart-card card">
          <div class="trend-chart-head">
            <div class="trend-chart-title-wrap">
              <div class="trend-chart-title-row">
                <h3 class="card-title">${esc(chartTitle)}</h3>
                <span class="pill pill-accent">${esc(modeLabel)}</span>
              </div>
              <div class="muted">${esc(chartSub)}</div>
            </div>
            <div class="trend-chart-actions">
              ${ui.historyMode === 'course' ? `
                <label class="trend-select-label" for="hist-course-sel">切换学科</label>
                <select id="hist-course-sel" aria-label="选择学科">
                  ${courseRows.map((r) => `<option value="${esc(r.course.id)}" ${ui.historyCourseId === r.course.id ? 'selected' : ''}>${esc(r.course.name)}</option>`).join('')}
                </select>
              ` : ''}
            </div>
          </div>
          <div class="trend-chart-wrap">${chartHtml}</div>
          ${chartSeries.length > 0 ? `
            <div class="trend-chart-foot">
              <div class="trend-legend">${legendHtml}</div>
              <div class="trend-foot-note">
                ${chartNote ? `${esc(chartNote)} ` : ''}
                ${lastDay ? `最新快照 ${esc(fmtDaySlash(lastDay))}` : '等待首次同步'}
              </div>
            </div>
          ` : ''}
        </section>

        <aside class="trend-rail card">
          <div class="trend-rail-head">
            <div>
              <h3 class="card-title">学科曲线</h3>
              <div class="muted">点击任意学科查看 Major / Minor 分解</div>
            </div>
            <span class="pill">${courseRows.length} 门</span>
          </div>
          <div class="trend-course-list">${railRows}</div>
          <div class="trend-rail-foot">实线为总评 GPA，虚线为分类曲线；总评 / Major / Minor 均使用同一计算口径。</div>
        </aside>
      </div>

      ${feedHtml}
    </div>
  `;

  el.querySelectorAll('[data-hm]').forEach((b) => b.addEventListener('click', () => {
    ui.historyMode = b.dataset.hm;
    renderHistoryTab(el);
  }));
  el.querySelectorAll('[data-hr]').forEach((b) => b.addEventListener('click', () => {
    ui.historyRange = b.dataset.hr;
    renderHistoryTab(el);
  }));
  el.querySelector('#hist-course-sel')?.addEventListener('change', (e) => {
    ui.historyCourseId = e.target.value;
    renderHistoryTab(el);
  });
  el.querySelectorAll('[data-hist-course]').forEach((b) => b.addEventListener('click', () => {
    ui.historyMode = 'course';
    ui.historyCourseId = b.dataset.histCourse;
    renderHistoryTab(el);
  }));
  el.querySelector('#btn-read-all')?.addEventListener('click', async () => {
    await updateInbox(gradeEvents.filter((item) => !item.read).map((item) => item.id), { read: true });
  });
  el.querySelector('#hist-refresh')?.addEventListener('click', async () => {
    await loadState({ silent: true });
    toast('已刷新趋势数据');
  });
  el.querySelector('#hist-go-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  el.querySelector('.trend-feed')?.addEventListener('toggle', (e) => {
    ui.historyFeedOpen = e.currentTarget.open;
  });
  el.querySelectorAll('.trend-chart-svg').forEach((svg) => wireTrendChartHover(svg));
}

/* ==================== TAB 5: GPA 规则配置 (#gpa-rules) ==================== */
function gradeOptions(bands, selected) {
  return '<option value="">自动识别</option>' + bands.filter(b => b.label).map(b =>
    `<option value="${esc(b.label)}" ${selected === b.label ? 'selected' : ''}>${esc(b.label)}</option>`
  ).join('');
}

function draftRuleSettings() {
  const settings = appState.settings;
  const courseOverrides = { ...settings.courseOverrides };
  for (const [id, patch] of Object.entries(ui.ruleOverrides)) {
    courseOverrides[id] = { ...courseOverrides[id], ...patch };
  }
  return {
    ...settings, courseOverrides, profileId: ui.rulesDraft.profileId || settings.profileId,
    gpaRules: ui.rulesDraft, targetGpa: ui.rulesTargetGpa, useWeightedGpa: ui.rulesUseWeighted,
  };
}

function updateRulesSandboxDom() {
  const bar = document.getElementById('rules-sandbox-bar');
  if (!bar || !appState || !ui.rulesDraft) return;
  const { settings, dataset } = appState;
  const courses = dataset.courses || [];

  const savedPort = evaluatePortfolio(courses, settings);
  const draftSettings = draftRuleSettings();
  const draftPort = evaluatePortfolio(courses, draftSettings);
  const draftStatus = draftPort.rulesStatus;
  const sameScale = draftSettings.profileId === settings.profileId && settings.gpaRules.maxGpa === ui.rulesDraft.maxGpa;
  for (const r of draftPort.results) {
    const row = document.getElementById('rule-course-' + r.course.id);
    if (!row) continue;
    row.querySelector('[data-cov-f="includeInGpa"]').checked = r.includeInGpa;
    row.querySelector('[data-cov-f="credits"]').value = r.credits;
    row.querySelector('[data-preview-grade]').textContent = r.currentBand.label;
  }

  const uwDelta = sameScale && draftStatus.configured && savedPort.rulesStatus.configured
    && draftPort.unweightedGpa !== null && savedPort.unweightedGpa !== null
    ? draftPort.unweightedGpa - savedPort.unweightedGpa
    : null;
  const wDelta = sameScale && draftStatus.configured && savedPort.rulesStatus.configured
    && draftPort.weightedGpa !== null && savedPort.weightedGpa !== null
    ? draftPort.weightedGpa - savedPort.weightedGpa
    : null;

  const stEl = bar.querySelector('#sb-status');
  const uwEl = bar.querySelector('#sb-uw');
  const wEl = bar.querySelector('#sb-w');
  const dirtyEl = bar.querySelector('#sb-dirty');
  const saveBtn = bar.querySelector('#btn-save-rules');

  if (stEl) {
    stEl.innerHTML = draftStatus.configured
      ? `<span class="pill pill-positive">已就绪（${draftStatus.validBandsCount} 档）</span>`
      : `<span class="pill pill-warn">待补全（还差 ${draftStatus.missingCount} 项）</span>`;
  }
  const uwWrap = bar.querySelector('#sb-uw-wrap');
  const wWrap = bar.querySelector('#sb-w-wrap');
  const isNoneDraft = ui.rulesDraft?.weightingMode === 'none';
  if (uwWrap) uwWrap.querySelector('.sb-l').textContent = isNoneDraft ? '预览 GPA（无加权）' : '试算未加权 GPA';
  if (wWrap) wWrap.classList.toggle('hidden', isNoneDraft);
  if (uwEl) {
    uwEl.innerHTML = `${draftStatus.configured ? fmtGpa(draftPort.unweightedGpa, ui.rulesDraft) : '—'}${uwDelta !== null ? `<span class="sb-delta" style="color:${uwDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${fmtDeltaGpa(uwDelta, ui.rulesDraft)}</span>` : ''}`;
  }
  if (wEl) {
    wEl.innerHTML = `${draftStatus.configured ? fmtGpa(draftPort.weightedGpa, ui.rulesDraft) : '—'}${wDelta !== null ? `<span class="sb-delta" style="color:${wDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${fmtDeltaGpa(wDelta, ui.rulesDraft)}</span>` : ''}`;
  }
  if (dirtyEl) dirtyEl.classList.toggle('hidden', !ui.rulesDirty);
  if (saveBtn) saveBtn.disabled = false;

  const rulesDot = document.getElementById('nav-rules-dot');
  if (rulesDot) rulesDot.classList.toggle('hidden', isRulesConfigured(settings.gpaRules).configured && !ui.rulesDirty);
}

function renderGpaRulesTab(el) {
  if (!ui.rulesDraft) syncRulesDraftFromState();
  const draft = ui.rulesDraft;
  const templates = appState.gpaRuleTemplates || {};
  const courses = appState.dataset.courses || [];
  const settings = draftRuleSettings();
  const isNone = draft.weightingMode === 'none';
  const isTable = draft.weightingMode === 'table';

  const baseBands = Array.isArray(draft.bands) ? draft.bands : [];
  const trackMap = draft.tracks || {};
  const trackKeys = [...new Set([...Object.keys(trackMap),
    ...courses.map(c => courseTrack(c, settings.profileId)),
    ...courses.map(c => settings.courseOverrides[c.id]?.track).filter(Boolean)])]
    .filter(k => /^[a-zA-Z0-9_-]+$/.test(k));
  const trackLabel = key => trackMap[key]?.label || TRACK_LABELS[key] || key;
  const profile = appState.profiles.find(p => p.id === settings.profileId);
  const trackScales = draft.trackScales && typeof draft.trackScales === 'object' ? draft.trackScales : {};
  const scaleKeys = Object.keys(trackScales).filter(k => trackScales[k] && Array.isArray(trackScales[k].bands));
  if (ui.rulesScale && !scaleKeys.includes(ui.rulesScale)) ui.rulesScale = '';
  const activeScaleKey = ui.rulesScale || '';
  const activeScale = activeScaleKey ? trackScales[activeScaleKey] : null;
  const bandRows = activeScale ? activeScale.bands : baseBands;
  const weightTrackKeys = activeScaleKey
    ? [activeScaleKey]
    : trackKeys.filter((k) => !(trackScales[k] && Array.isArray(trackScales[k].bands)));
  const bandsForTrack = (trackKey) => {
    const scale = trackScales[trackKey];
    return scale && Array.isArray(scale.bands) ? scale.bands : baseBands;
  };

  el.innerHTML = `
    <div class="stack">
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">课程体系与换算模板 <span class="pill pill-accent">${esc(profile?.shortName || "")}</span></h2>
            <div class="muted">选择模板后可预览已同步课程的绩点，保存后生效。AL 和 IB 的分界线为参考值，请按校规调整。</div>
          </div>
          <div class="row">
            <label class="btn btn-xs" for="rules-import-file" style="cursor:pointer;">导入规则 JSON</label>
            <input type="file" id="rules-import-file" accept=".json,application/json" class="hidden" />
            <button class="btn btn-xs" id="btn-export-rules" type="button">导出分享 JSON</button>
          </div>
        </div>
        <div class="tpl-bar">
          ${TPL_META.map((tpl) => `
            <button class="tpl-card ${ui.activeTplKey === tpl.key ? 'active' : ''}" data-apply-tpl="${tpl.key}" aria-pressed="${ui.activeTplKey === tpl.key}" type="button" ${templates[tpl.key] ? '' : 'disabled'}>
              <span class="tpl-name">${esc(tpl.title)}</span>
              <span class="tpl-desc">${esc(tpl.desc)}</span>
            </button>
          `).join('')}
        </div>
        ${settings.profileId !== 'bnds-ap-newui' ? `<p class="rule-hint">${esc(profile?.description)} 优先使用 MB 总评等级，缺少等级时按下方百分比换算。可在第 4 项逐科修正。</p>` : ''}
      </div>

      <div class="card">
        <div class="card-head"><h2 class="card-title">1. 基础规则</h2></div>
        <div class="rules-grid">
          <div class="field" style="grid-column:span 2;">
            <label for="gr-name">规则名称</label>
            <input type="text" id="gr-name" value="${esc(draft.name || '')}" placeholder="例如：XX中学 2026 官方 GPA 规则" />
          </div>
          <div class="field">
            <label for="gr-max">满绩上限 (maxGpa)</label>
            <input type="number" id="gr-max" step="0.1" min="0" value="${fmtInputVal(draft.maxGpa)}" placeholder="留空表示未填" />
          </div>
          <div class="field">
            <label for="gr-target-gpa">目标 GPA</label>
            <input type="number" id="gr-target-gpa" step="0.05" min="0" value="${fmtInputVal(ui.rulesTargetGpa)}" />
          </div>
          <div class="field">
            <label for="gr-rounding">进位方式</label>
            <select id="gr-rounding">
              <option value="round" ${draft.rounding !== 'truncate' ? 'selected' : ''}>四舍五入 (round)</option>
              <option value="truncate" ${draft.rounding === 'truncate' ? 'selected' : ''}>直接截断 (truncate)</option>
            </select>
          </div>
          <div class="field">
            <label for="gr-prec">课程百分比小数位</label>
            <select id="gr-prec">
              <option value="2" ${Number(draft.precision) !== 3 ? 'selected' : ''}>2 位小数</option>
              <option value="3" ${Number(draft.precision) === 3 ? 'selected' : ''}>3 位小数</option>
            </select>
          </div>
          <div class="field">
            <label for="gr-gpaprec">GPA 小数位</label>
            <select id="gr-gpaprec">
              <option value="2" ${Number(draft.gpaPrecision) === 2 ? 'selected' : ''}>2 位小数</option>
              <option value="3" ${Number(draft.gpaPrecision) !== 2 ? 'selected' : ''}>3 位小数</option>
            </select>
          </div>
          <div class="field">
            <label for="gr-default-label">默认目标等级</label>
            <input type="text" id="gr-default-label" value="${esc(draft.defaultTargetLabel || '')}" placeholder="如 A+ 或 A" />
          </div>
        </div>
        <div class="row" style="margin-top:14px;gap:18px;flex-wrap:wrap;">
          <label class="inline-field"><input type="checkbox" id="gr-round-half" ${draft.roundToIntegerAtHalf ? 'checked' : ''} /> 定级前四舍五入到整数（94.5% → 95%）</label>
          ${!isNone ? `<label class="inline-field"><input type="checkbox" id="gr-use-weighted" ${ui.rulesUseWeighted ? 'checked' : ''} /> 首页默认主显加权 GPA</label>` : ''}
          ${!isNone ? `<label class="inline-field"><input type="checkbox" id="gr-no-bonus-fail" ${draft.noBonusOnFail !== false ? 'checked' : ''} /> 不及格 (0.0) 不加权</label>` : ''}
          ${!isNone ? `<label class="inline-field"><input type="checkbox" id="gr-cap-weighted" ${draft.capWeightedGpa ? 'checked' : ''} /> 加权绩点封顶（不超过 maxGpa）</label>` : ''}
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">2. 加权模式</h2>
            <div class="muted">${isNone ? '当前为无加权模式，所有课程统一按等级表换算 GPA。' : (isTable ? '在下方等级边界表中，分别填写各类课程的加权绩点。' : '当前为「累加加分制」：课程加权绩点 = 未加权绩点 + 轨道加分。')}</div>
          </div>
          <div class="seg" role="tablist">
            <button data-wm="none" class="${isNone ? 'active' : ''}" type="button">无加权</button>
            <button data-wm="additive" class="${draft.weightingMode === 'additive' ? 'active' : ''}" type="button">累加加分制</button>
            <button data-wm="table" class="${isTable ? 'active' : ''}" type="button">独立加权表制</button>
          </div>
        </div>
        ${isTable ? '<p class="muted">未填写加权绩点的等级，按未加权绩点计算。</p>' : ''}
        <div class="track-rule-grid">
              ${trackKeys.map((tk) => {
                const tr = trackMap[tk] || { label: TRACK_LABELS[tk], bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#7c6a62' };
                return `
                  <div class="track-rule-card">
                    <div class="row-between">
                      <span class="pill track-${tk}">${esc(tr.label || TRACK_LABELS[tk])}</span>
                      <label class="inline-field" style="font-size:11.5px;"><input type="checkbox" data-tk="${tk}" data-tf="includeInGpa" ${tr.includeInGpa !== false ? 'checked' : ''} /> 默认计入</label>
                    </div>
                    <div class="field ${isNone || isTable ? 'hidden' : ''}">
                      <label>轨道加分</label>
                      <input type="number" step="0.05" data-tk="${tk}" data-tf="bonus" value="${fmtInputVal(tr.bonus)}" placeholder="留空未填" />
                    </div>
                    <div class="field">
                      <label>默认学分</label>
                      <input type="number" step="0.5" min="0.25" data-tk="${tk}" data-tf="defaultCredits" value="${fmtInputVal(tr.defaultCredits ?? 1)}" />
                    </div>
                  </div>
                `;
              }).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">3. 等级边界表（空白输入保持留空，不会误填为 0）</h2>
            <div class="muted">可自由增删行，支持 A+ 到 F 或任意自定义等级。保存时自动按最低 % 从高到低排序。</div>
          </div>
          <div class="row">
            ${scaleKeys.length > 0 ? `<div class="seg" role="tablist">
              <button type="button" data-scale-tab="" class="${!activeScaleKey ? 'active' : ''}">通用等级表</button>
              ${scaleKeys.map((k) => `<button type="button" data-scale-tab="${esc(k)}" class="${activeScaleKey === k ? 'active' : ''}">${esc(trackLabel(k))} 专属</button>`).join('')}
            </div>` : ''}
            <button class="btn btn-xs btn-primary" id="btn-add-band" type="button">+ 新增等级行</button>
          </div>
        </div>
        ${activeScale ? `<p class="rule-hint">正在编辑 <strong>${esc(trackLabel(activeScaleKey))}</strong> 专属换算表${activeScale.name ? `（${esc(activeScale.name)}）` : ''}：该课程类型的等级边界与绩点独立于通用表，其余课程仍使用通用等级表。</p>` : ''}
        <div class="table-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:42px;">色</th>
                <th style="width:86px;">等级</th>
                <th class="num" style="width:105px;">最低 %</th>
                <th class="num" style="width:110px;">未加权绩点</th>
                ${isTable ? weightTrackKeys.map((tk) => `<th class="num" style="width:94px;">${esc(trackLabel(tk))} 绩点</th>`).join('') : ''}
                <th style="width:64px;text-align:right;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${bandRows.length === 0
                ? `<tr><td colspan="${isTable ? 5 + weightTrackKeys.length : 5}" class="muted">暂无等级行，请点击右上角「+ 新增等级行」或应用上方模板。</td></tr>`
                : bandRows.map((b, i) => `
                  <tr>
                    <td><input type="color" data-bi="${i}" data-bf="color" value="${esc(/^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#c84332')}" aria-label="等级颜色" /></td>
                    <td><input type="text" data-bi="${i}" data-bf="label" value="${esc(b.label || '')}" placeholder="如 A+" style="width:74px;" /></td>
                    <td class="num"><input type="number" step="0.1" data-bi="${i}" data-bf="minPercent" value="${fmtInputVal(b.minPercent)}" placeholder="留空" style="width:84px;text-align:right;" /></td>
                    <td class="num"><input type="number" step="0.05" data-bi="${i}" data-bf="unweightedGpa" value="${fmtInputVal(b.unweightedGpa)}" placeholder="留空" style="width:86px;text-align:right;" /></td>
                    ${isTable ? weightTrackKeys.map((tk) => `
                      <td class="num"><input type="number" step="0.05" data-bi="${i}" data-bw="${tk}" value="${fmtInputVal(b.weightedByTrack?.[tk])}" placeholder="留空" style="width:76px;text-align:right;" /></td>
                    `).join('') : ''}
                    <td style="text-align:right;"><button class="btn btn-xs btn-danger" data-del-band="${i}" type="button">删除</button></td>
                  </tr>
                `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h2 class="card-title">4. 逐科设置与排除规则</h2></div>
        <div class="field" style="margin-bottom:16px;">
          <label for="gr-exclude">自动排除课程关键词 / 正则（英文逗号分隔，匹配课程名或原始名）</label>
          <input type="text" id="gr-exclude" value="${esc((draft.excludePatterns || []).join(', '))}" placeholder="例如：\\bPE\\b, 体育, Advisory, Homeroom" />
        </div>
        ${courses.length === 0
          ? '<div class="muted">同步后可逐科修改课程类型、学分、成绩和是否计入 GPA。</div>'
          : `<div class="table-wrap">
              <table class="tbl course-rules">
                <thead>
                  <tr>
                    <th>课程</th>
                    <th>课程类型</th>
                    <th class="num">学分</th>
                    <th>计入 GPA</th>
                    <th>总评等级</th>
                    <th>目标等级</th>
                  </tr>
                </thead>
                <tbody>
                  ${courses.map((c) => {
                    const ov = settings.courseOverrides?.[c.id] || {};
                    const autoTrack = courseTrack(c, settings.profileId);
                    const courseTrackKey = ov.track || autoTrack;
                    const courseBands = bandsForTrack(courseTrackKey);
                    const defaultTarget = courseBands.some((b) => b.label && b.label === draft.defaultTargetLabel)
                      ? draft.defaultTargetLabel
                      : (courseBands.find((b) => b.label)?.label || '');
                    const tgt = ov.targetLabel || defaultTarget;
                    return `
                      <tr id="rule-course-${esc(c.id)}">
                        <td><strong>${esc(c.name)}</strong> ${c.code ? `<span class="muted mono">${esc(c.code)}</span>` : ''}</td>
                        <td data-label="课程类型">
                          <select aria-label="课程类型" data-cov-id="${esc(c.id)}" data-cov-f="track">
                            <option value="">自动 · ${esc(trackLabel(autoTrack))}</option>
                            ${[...new Set([...trackKeys, ...Object.keys(TRACK_LABELS)])].map((tk) =>
                              `<option value="${tk}" ${ov.track === tk ? 'selected' : ''}>${esc(trackLabel(tk))}</option>`).join('')}
                          </select>
                        </td>
                        <td data-label="学分" class="num"><input aria-label="学分" type="number" step="0.5" min="0.25" max="10" data-cov-id="${esc(c.id)}" data-cov-f="credits" style="width:66px;text-align:right;" /></td>
                        <td data-label="计入 GPA"><input aria-label="计入 GPA" type="checkbox" data-cov-id="${esc(c.id)}" data-cov-f="includeInGpa" /></td>
                        <td data-label="总评等级">
                          <select aria-label="总评等级" data-cov-id="${esc(c.id)}" data-cov-f="gradeLabel">${gradeOptions(courseBands, ov.gradeLabel)}</select>
                          <strong data-preview-grade></strong>
                        </td>
                        <td data-label="目标等级">
                          <select aria-label="目标等级" data-cov-id="${esc(c.id)}" data-cov-f="targetLabel">
                            ${courseBands.filter((b) => b.label).map((b) => `<option value="${esc(b.label)}" ${tgt === b.label ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
                          </select>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>`}
      </div>

      <div class="sandbox-bar" id="rules-sandbox-bar">
        <div class="sandbox-metrics">
          <div class="sb-item">
            <span class="sb-l">规则完整度</span>
            <div id="sb-status" style="margin-top:4px;"></div>
          </div>
          <div class="sb-item" id="sb-uw-wrap">
            <span class="sb-l">${isNone ? '预览 GPA（无加权）' : '试算未加权 GPA'}</span>
            <div class="sb-v" id="sb-uw">—</div>
          </div>
          <div class="sb-item ${isNone ? 'hidden' : ''}" id="sb-w-wrap">
            <span class="sb-l">试算加权 GPA</span>
            <div class="sb-v" id="sb-w">—</div>
          </div>
          <span class="pill pill-warn hidden" id="sb-dirty">未保存</span>
        </div>
        <div class="row">
          <button class="btn btn-sm" id="btn-discard-rules" type="button">还原未保存更改</button>
          <button class="btn btn-sm btn-accent" id="btn-save-rules" type="button">${isGpaSetupCompleted(appState.settings) ? '保存并返回' : '保存并完成配置'}</button>
        </div>
      </div>
    </div>
  `;

  const activeBands = () => {
    const key = ui.rulesScale && draft.trackScales?.[ui.rulesScale] && Array.isArray(draft.trackScales[ui.rulesScale].bands)
      ? ui.rulesScale
      : '';
    if (key) return draft.trackScales[key].bands;
    return Array.isArray(draft.bands) ? draft.bands : null;
  };
  const markDirty = () => { ui.rulesDirty = true; updateRulesSandboxDom(); };

  el.querySelectorAll('[data-scale-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.rulesScale = btn.dataset.scaleTab || '';
      renderGpaRulesTab(el);
    });
  });

  el.querySelectorAll('[data-apply-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.applyTpl;
      if (!templates[key]) return;
      const template = templates[key];
      if (template.profileId !== draft.profileId && template.maxGpa != null) ui.rulesTargetGpa = template.maxGpa;
      ui.rulesDraft = deepClone(template);
      ui.activeTplKey = key;
      ui.rulesScale = '';
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
      el.querySelector('[data-apply-tpl="' + key + '"]')?.focus({ preventScroll: true });
    });
  });

  el.querySelector('#btn-export-rules')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(ui.rulesDraft, null, 2)], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'managebac-plus-gpa-rules.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('已导出 GPA 规则 JSON，可直接分享给同学');
  });

  el.querySelector('#rules-import-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.bands)) {
        toast('JSON 格式不正确：缺少 bands 数组');
        return;
      }
      parsed.profileId ||= appState.settings.profileId;
      if (parsed.profileId !== draft.profileId && parsed.maxGpa != null) ui.rulesTargetGpa = parsed.maxGpa;
      ui.rulesDraft = parsed;
      ui.activeTplKey = null;
      ui.rulesScale = '';
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
      toast('已导入规则到草稿，请核对后点击「保存 GPA 规则」');
    } catch {
      toast('读取或解析 JSON 文件失败');
    } finally {
      e.target.value = '';
    }
  });

  el.querySelector('#gr-name')?.addEventListener('input', (e) => { draft.name = e.target.value; markDirty(); });
  el.querySelector('#gr-max')?.addEventListener('input', (e) => { draft.maxGpa = nullableInputNum(e.target.value); markDirty(); });
  el.querySelector('#gr-target-gpa')?.addEventListener('input', (e) => { ui.rulesTargetGpa = nullableInputNum(e.target.value); markDirty(); });
  el.querySelector('#gr-rounding')?.addEventListener('change', (e) => { draft.rounding = e.target.value; markDirty(); });
  el.querySelector('#gr-prec')?.addEventListener('change', (e) => { draft.precision = Number(e.target.value); markDirty(); });
  el.querySelector('#gr-gpaprec')?.addEventListener('change', (e) => { draft.gpaPrecision = Number(e.target.value); markDirty(); });
  el.querySelector('#gr-default-label')?.addEventListener('input', (e) => { draft.defaultTargetLabel = e.target.value.trim(); markDirty(); });
  el.querySelector('#gr-round-half')?.addEventListener('change', (e) => { draft.roundToIntegerAtHalf = e.target.checked; markDirty(); });
  el.querySelector('#gr-use-weighted')?.addEventListener('change', (e) => { ui.rulesUseWeighted = e.target.checked; markDirty(); });
  el.querySelector('#gr-no-bonus-fail')?.addEventListener('change', (e) => { draft.noBonusOnFail = e.target.checked; markDirty(); });
  el.querySelector('#gr-cap-weighted')?.addEventListener('change', (e) => { draft.capWeightedGpa = e.target.checked; markDirty(); });

  el.querySelectorAll('[data-wm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draft.weightingMode = ['none', 'additive', 'table'].includes(btn.dataset.wm) ? btn.dataset.wm : 'none';
      if (draft.weightingMode === 'none') ui.rulesUseWeighted = false;
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
    });
  });

  el.querySelectorAll('[data-tk]').forEach((inp) => {
    const handler = () => {
      const tk = inp.dataset.tk;
      const tf = inp.dataset.tf;
      if (!draft.tracks) draft.tracks = {};
      if (!draft.tracks[tk]) draft.tracks[tk] = { label: TRACK_LABELS[tk], bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#7c6a62' };
      if (tf === 'includeInGpa') draft.tracks[tk].includeInGpa = inp.checked;
      else draft.tracks[tk][tf] = nullableInputNum(inp.value);
      markDirty();
    };
    inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', handler);
  });

  el.querySelectorAll('[data-bi]').forEach((inp) => {
    const handler = () => {
      const bands = activeBands();
      const i = Number(inp.dataset.bi);
      if (!bands || !bands[i]) return;
      if (inp.dataset.bw) {
        if (!bands[i].weightedByTrack) bands[i].weightedByTrack = {};
        bands[i].weightedByTrack[inp.dataset.bw] = nullableInputNum(inp.value);
      } else {
        const f = inp.dataset.bf;
        if (f === 'label') bands[i].label = inp.value;
        else if (f === 'color') bands[i].color = inp.value;
        else bands[i][f] = nullableInputNum(inp.value);
      }
      markDirty();
    };
    inp.addEventListener('input', handler);
  });

  el.querySelector('#btn-add-band')?.addEventListener('click', () => {
    const bands = activeBands();
    if (bands) {
      bands.push({
        label: '',
        minPercent: null,
        unweightedGpa: null,
        color: '#7c6a62',
        weightedByTrack: {},
      });
    }
    ui.rulesDirty = true;
    renderGpaRulesTab(el);
  });

  el.querySelectorAll('[data-del-band]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bands = activeBands();
      if (bands) bands.splice(Number(btn.dataset.delBand), 1);
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
    });
  });

  el.querySelector('#gr-exclude')?.addEventListener('input', (e) => {
    draft.excludePatterns = e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    markDirty();
  });

  el.querySelectorAll('[data-cov-id]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const cid = inp.dataset.covId;
      const f = inp.dataset.covF;
      const val = f === 'includeInGpa' ? inp.checked : (f === 'credits' ? (toNum(inp.value, 1) || 1) : inp.value);
      ui.ruleOverrides[cid] = { ...ui.ruleOverrides[cid], [f]: val };
      markDirty();
    });
  });

  el.querySelector('#btn-discard-rules')?.addEventListener('click', () => {
    syncRulesDraftFromState();
    renderGpaRulesTab(el);
    toast('已还原为当前已保存的规则');
  });

  el.querySelector('#btn-save-rules')?.addEventListener('click', async () => {
    const res = await api('/api/settings', { method: 'PATCH', body: {
      gpaRules: ui.rulesDraft, courseOverrides: ui.ruleOverrides,
      targetGpa: ui.rulesTargetGpa ?? appState.settings.targetGpa, useWeightedGpa: ui.rulesUseWeighted,
    } });
    if (!res.ok) {
      toast(`保存失败：${res.error || '规则格式有误'}`);
      return;
    }
    ui.rulesDirty = false;
    const savedConfigured = res.settings.gpaRulesCompleted;
    await loadState({ forceResetDraft: true, silent: true });
    if (savedConfigured) {
      toast('已保存课程体系与 GPA 规则');
      goTab('gpa');
    } else {
      toast('已保存空白/未完成草稿，请补全边界与绩点后再完成配置');
    }
  });

  updateRulesSandboxDom();
}

/* ==================== 主渲染与全局监听 ==================== */
function render() {
  if (!appState) return;
  const el = document.getElementById('view');
  try {
    renderShell();
    if (ui.tab === 'home') renderHomeTab(el);
    else if (ui.tab === 'gpa') renderGpaTab(el);
    else if (ui.tab === 'course') renderCoursePage(el);
    else if (ui.tab === 'messages') renderInbox(el, appState, ui, {
      esc, courseHref, updateInbox, formatDueWithWeekday, extIcon: EXT_LINK_SVG,
    });
    else if (ui.tab === 'tasks') renderTasksTab(el);
    else if (ui.tab === 'schedule') renderScheduleTab(el);
    else if (ui.tab === 'history') renderHistoryTab(el);
    else if (ui.tab === 'gpa-rules') renderGpaRulesTab(el);
  } catch (err) {
    console.error('[ManageBac+] render error:', err);
    if (el) {
      el.innerHTML = `<div class="card"><strong>页面渲染出错</strong><div class="muted" style="margin-top:6px;">${esc(err?.message || String(err))}</div></div>`;
    }
  }
}

if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
document.getElementById('view').addEventListener('click', e => {
  const link = e.target.closest('a[data-route]');
  if (!link || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (link.hasAttribute('data-back-overview') && history.state?.fromOverview) history.back();
  else goTab(link.getAttribute('href'));
});
document.querySelectorAll('#nav .nav-btn').forEach((b) => {
  b.addEventListener('click', () => goTab(b.dataset.tab));
});
const refreshButton = document.getElementById('btn-refresh');
const refreshButtonLabel = document.getElementById('btn-refresh-label');
if (refreshButtonLabel && IS_EXTENSION_RUNTIME) {
  refreshButtonLabel.textContent = '同步 ManageBac';
  refreshButton?.setAttribute('title', '直接从 ManageBac 重新读取课程、作业与成绩（纯扩展模式无需 Node.js）');
}
refreshButton?.addEventListener('click', async () => {
  if (!IS_EXTENSION_RUNTIME) {
    await loadState({ silent: true });
    toast('已刷新本地数据库');
    return;
  }
  if (refreshButton.disabled) return;
  const originalLabel = refreshButtonLabel?.textContent || '同步 ManageBac';
  refreshButton.disabled = true;
  if (refreshButtonLabel) refreshButtonLabel.textContent = '同步中…';
  try {
    const hostAccessGranted = await requestManageBacHostAccess();
    toast('正在从 ManageBac 读取课程与成绩，请稍候…');
    const result = await sendExtensionMessage({ type: 'TRIGGER_SYNC', silent: false });
    await loadState({ silent: true });
    if (!result?.ok) {
      toast(result?.hint || '同步未完成，请确认 ManageBac 标签页已打开并登录');
      return;
    }
    const overall = result?.syncReport?.coursesWithOverall ?? result?.coursesWithOverall ?? null;
    const courseCount = result?.courseCount ?? result?.syncReport?.totalCourses ?? null;
    if (overall === 0 && courseCount) {
      toast(hostAccessGranted
        ? `已同步 ${courseCount} 门课程，但 ManageBac 仍返回 0 门成绩；请确认课程页成绩可见，并查看同步报告。`
        : '未授予 ManageBac 站点访问权限，后台成绩补全无法读取课程页。请在扩展详情 → 网站访问权限中设为“在所有网站上”，然后刷新 ManageBac 后重试。');
    } else {
      toast(`同步完成：${courseCount ?? '—'} 门课程${overall !== null ? `，${overall} 门有总评` : ''}`);
    }
  } finally {
    refreshButton.disabled = false;
    if (refreshButtonLabel) refreshButtonLabel.textContent = originalLabel;
  }
});
document.getElementById('btn-theme')?.addEventListener('click', () => {
  const cur = appState?.settings?.theme || 'light';
  const sysDark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const isDarkNow = cur === 'dark' || (cur === 'system' && sysDark);
  patchSettings({ theme: isDarkNow ? 'light' : 'dark' });
});
document.getElementById('brand-trigger')?.addEventListener('dblclick', () => {
  goTab('gpa-rules');
  toast('已通过隐藏入口打开课程体系与规则');
});
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'g') {
    e.preventDefault();
    goTab('gpa-rules');
    toast('已通过快捷键打开课程体系与规则');
  }
});
document.addEventListener('click', (e) => {
  const link = e.target?.closest?.('a[data-export-ics]');
  if (!link) return;
  e.preventDefault();
  downloadDeadlinesIcs();
  toast('已导出 DDL 日历 (.ics)');
});
window.addEventListener('hashchange', showRoute);

connectSse();
loadState({ forceResetDraft: true });
