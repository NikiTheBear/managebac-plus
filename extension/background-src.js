/**
 * ManageBac+ Collector Service Worker 源码 (MV3)
 * 由 scripts/build.mjs 打包为经典脚本 extension/background.js（零外部依赖）。
 *
 * 职责：
 *   1. 在 chrome.storage.local（mbp_db_v1）内运行完整 StoreCore + API 路由，实现零服务器纯扩展工作台
 *   2. 同步或诊断时优先落盘扩展本地存储，并静默镜像至可选本地服务（http://127.0.0.1:4321）
 *   3. 后台复用单个隐藏标签页补全缺失 Task Category Averages 或总评等级的课程（SWEEP_COURSES_IN_BG_TAB）
 *   4. 维护自动同步闹钟、去重并发全量同步、未读角标与桌面通知
 */

import { StoreCore, dispatchApiRequest } from '../shared/store-core.js';
import { upcomingClassReminders } from '../shared/schedule.js';
import {
  CLOCK_REFRESH_MS,
  PUBLIC_TIME_SOURCES,
  computeClockOffsetMs,
  computeHttpDateOffsetMs,
  getLocalTimeZoneLabel,
  normalizeClockOffsetMs,
  parseTimeApiServerMs,
} from '../shared/clock.js';

const VERSION = typeof EXT_VERSION !== 'undefined' ? EXT_VERSION : '0.6.1';
const WEB_API = 'http://127.0.0.1:4321';
const MB_URL_PATTERNS = ['https://*.managebac.cn/*', 'https://*.managebac.com/*'];
const SWEEP_TIMEOUT_MS = 5000;
const SWEEP_POLL_INTERVAL_MS = 350;
const AUTO_SYNC_ALARM = 'mbp_auto_sync';
const DEFAULT_AUTO_SYNC_INTERVAL_SEC = 60;
const DB_STORAGE_KEY = 'mbp_db_v1';
const DB_REV_KEY = 'mbp_db_rev';
const CLOCK_SYNC_KEY = 'mbp_clock_sync';
const NOTIFY_CONFIG_KEY = 'mbp_notify_config';
const NOTIFY_BASELINE_KEY = 'mbp_notify_baseline_pending';
const CLASS_REMINDER_NOTIFIED_KEY = 'mbp_class_reminder_notified';
const NEXT_CLASS_REMINDER_KEY = 'mbp_next_class_reminder';
const CLOCK_SYNC_ALARM = 'mbp_clock_sync';
const CLASS_REMINDER_ALARM = 'mbp_class_reminder';
const CLOCK_SYNC_PERIOD_MINUTES = 360;
const CLOCK_FETCH_TIMEOUT_MS = 2500;
// Chrome 会限制过短的闹钟间隔；30 秒内的提醒直接立即触发。
const CLASS_REMINDER_MIN_LEAD_MS = 30000;
const DEFAULT_NOTIFY_CONFIG = {
  enabled: true,
  classReminder: true,
  classMode: 'break',
  leadMinutes: 5,
  messageAlert: true,
  gradeAlert: true,
};

let bgSweepInProgress = false;
let bgSweepTabId = null;

// 串行化 chrome.storage.local 持久化，避免并发消息覆盖写入。
let extStore = null;
let extDirty = false;
let storeQueue = Promise.resolve();

function withExtStore(reason, fn) {
  const task = storeQueue.then(async () => {
    if (!extStore) {
      const res = await chrome.storage.local.get([DB_STORAGE_KEY]);
      const raw = res?.[DB_STORAGE_KEY];
      extStore = new StoreCore({
        ...(raw ? { initialDb: raw } : {}),
        onSave: () => {
          extDirty = true;
        },
      });
    }
    extDirty = false;
    let revReason = String(reason || 'update');
    const setReason = (nextReason) => {
      if (nextReason) revReason = String(nextReason);
    };
    const out = await fn(extStore, setReason);
    if (extDirty) {
      await chrome.storage.local.set({
        [DB_STORAGE_KEY]: extStore.db,
        [DB_REV_KEY]: { at: new Date().toISOString(), reason: revReason },
      });
      extDirty = false;
    }
    return out;
  });
  storeQueue = task.catch(() => {});
  return task;
}

/* ==================== 桌面提醒、精准校时与课表提醒 ==================== */

async function storageGet(keys) {
  try {
    if (!chrome.storage?.local?.get) return {};
    return (await chrome.storage.local.get(Array.isArray(keys) ? keys : [keys])) || {};
  } catch {
    return {};
  }
}

async function storageSet(patch) {
  try {
    if (!chrome.storage?.local?.set) return;
    await chrome.storage.local.set(patch);
  } catch { /* ignore */ }
}

function normalizeNotifyConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawLead = Number(src.leadMinutes);
  const leadMinutes = Number.isFinite(rawLead)
    ? Math.max(1, Math.min(60, Math.round(rawLead)))
    : DEFAULT_NOTIFY_CONFIG.leadMinutes;
  return {
    enabled: src.enabled !== false,
    classReminder: src.classReminder !== false,
    classMode: src.classMode === 'before' ? 'before' : 'break',
    leadMinutes,
    messageAlert: src.messageAlert !== false,
    gradeAlert: src.gradeAlert !== false,
  };
}

async function getNotifyConfig() {
  const data = await storageGet([NOTIFY_CONFIG_KEY]);
  return normalizeNotifyConfig(data[NOTIFY_CONFIG_KEY]);
}

async function readClockState() {
  const data = await storageGet([CLOCK_SYNC_KEY]);
  const raw = data[CLOCK_SYNC_KEY] && typeof data[CLOCK_SYNC_KEY] === 'object' ? data[CLOCK_SYNC_KEY] : {};
  return {
    offsetMs: normalizeClockOffsetMs(raw.offsetMs),
    syncedAt: typeof raw.syncedAt === 'string' ? raw.syncedAt : null,
    source: typeof raw.source === 'string' ? raw.source : '',
  };
}

async function readSchoolOriginFromStorage() {
  const data = await storageGet([DB_STORAGE_KEY]);
  const db = data[DB_STORAGE_KEY];
  const raw = String(db?.settings?.schoolOrigin || db?.dataset?.schoolOrigin || '').trim().replace(/\/+$/, '');
  return raw && isAllowedMbUrl(`${raw}/`) ? raw : '';
}

async function sampleSchoolServerTime(origin) {
  if (typeof fetch !== 'function' || !origin) return null;
  const attempts = [
    { url: `${origin}/`, method: 'HEAD' },
    { url: `${origin}/student`, method: 'GET' },
  ];
  let host = '';
  try { host = new URL(origin).hostname; } catch { host = origin; }
  for (const attempt of attempts) {
    const started = Date.now();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller && typeof setTimeout === 'function'
      ? setTimeout(() => { try { controller.abort(); } catch { /* ignore */ } }, CLOCK_FETCH_TIMEOUT_MS)
      : null;
    try {
      const resp = await fetch(attempt.url, {
        method: attempt.method,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'follow',
        ...(controller ? { signal: controller.signal } : {}),
      });
      const ended = Date.now();
      let respDate = '';
      try { respDate = resp?.headers?.get?.('date') || ''; } catch { respDate = ''; }
      try { resp?.body?.cancel?.(); } catch { /* ignore */ }
      const offsetMs = computeHttpDateOffsetMs(respDate, started, ended);
      if (offsetMs !== null) {
        return { offsetMs, source: `ManageBac 学校服务器 (${host})` };
      }
    } catch { /* try next attempt */ } finally {
      if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
    }
  }
  return null;
}

async function samplePublicTimeSource(source) {
  if (typeof fetch !== 'function') return null;
  const started = Date.now();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller && typeof setTimeout === 'function'
    ? setTimeout(() => { try { controller.abort(); } catch { /* ignore */ } }, source.timeoutMs || CLOCK_FETCH_TIMEOUT_MS)
    : null;
  try {
    const resp = await fetch(source.url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!resp?.ok) return null;
    const json = await resp.json();
    const ended = Date.now();
    const serverMs = parseTimeApiServerMs(source.id, json);
    const offsetMs = computeClockOffsetMs(started, serverMs, ended);
    if (offsetMs === null) return null;
    return { offsetMs, source: source.label };
  } catch {
    return null;
  } finally {
    if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
  }
}

let clockSyncInFlight = null;
async function syncClock(force = false) {
  const current = await readClockState();
  const syncedMs = current.syncedAt ? Date.parse(current.syncedAt) : NaN;
  if (!force && Number.isFinite(syncedMs) && Date.now() - syncedMs < CLOCK_REFRESH_MS) {
    return { ok: true, skipped: true, clock: current };
  }
  if (clockSyncInFlight) return clockSyncInFlight;
  clockSyncInFlight = (async () => {
    let sample = null;
    const schoolOrigin = await readSchoolOriginFromStorage();
    if (schoolOrigin) sample = await sampleSchoolServerTime(schoolOrigin);
    if (!sample) {
      for (const source of PUBLIC_TIME_SOURCES) {
        sample = await samplePublicTimeSource(source);
        if (sample) break;
      }
    }
    if (!sample) return { ok: false, clock: current, reason: 'no_time_source' };
    const next = {
      offsetMs: normalizeClockOffsetMs(sample.offsetMs),
      syncedAt: new Date().toISOString(),
      source: sample.source,
      timezone: getLocalTimeZoneLabel(),
    };
    await storageSet({ [CLOCK_SYNC_KEY]: next });
    return { ok: true, synced: true, clock: next, source: sample.source };
  })();
  try {
    return await clockSyncInFlight;
  } finally {
    clockSyncInFlight = null;
  }
}

function createDesktopNotification(id, options) {
  try {
    if (!chrome.notifications?.create) return;
    const result = chrome.notifications.create(id, options);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch { /* ignore */ }
}

function truncateNotificationText(raw, max = 180) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// 通知 ID 形如 mbp:<grade|msg|class>:<时间戳>:<课程编号>，点击时据此决定跳转路由。
function notificationRouteHash(notificationId) {
  const m = /^mbp:(grade|msg|class):[^:]+(?::(.*))?$/.exec(String(notificationId || ''));
  if (!m) return '#messages';
  let target = '';
  try { target = decodeURIComponent(m[2] || ''); } catch { target = ''; }
  if (m[1] === 'class') return '#schedule';
  if (m[1] === 'grade') return target ? `#course/${encodeURIComponent(target)}` : '#home';
  return target ? `#messages/${encodeURIComponent(target)}` : '#messages';
}

function commonCourseId(items) {
  const ids = new Set((items || []).map((item) => String(item?.courseId || '')).filter(Boolean));
  return ids.size === 1 ? Array.from(ids)[0] : '';
}

function formatGradeNotificationBody(events) {
  if (events.length === 1) {
    const e = events[0];
    return truncateNotificationText(`${e.title || '成绩更新'}${e.detail ? ` — ${e.detail}` : ''}`);
  }
  const titles = events.slice(0, 2).map((e) => e.title || '成绩更新').join('；');
  return truncateNotificationText(`${events.length} 项成绩/评语更新：${titles}${events.length > 2 ? ' 等' : ''}`);
}

function formatMessageNotificationBody(messages) {
  if (messages.length === 1) {
    const m = messages[0];
    const prefix = m.courseName ? `${m.courseName} · ` : '';
    return truncateNotificationText(`${prefix}${m.title || '新消息'}${m.detail ? ` — ${m.detail}` : ''}`);
  }
  const first = messages[0];
  return truncateNotificationText(`${first.title || '新消息'} 等 ${messages.length} 条新消息`);
}

async function notifyFromSyncResult(result) {
  if (!result?.ok) return;
  const cfg = await getNotifyConfig();
  const baseline = await storageGet([NOTIFY_BASELINE_KEY]);
  // 开启提醒后的第一次同步只建立基线，不补弹历史差异。
  if (baseline[NOTIFY_BASELINE_KEY]) {
    await storageSet({ [NOTIFY_BASELINE_KEY]: false });
    return;
  }
  if (!cfg.enabled) return;
  const items = Array.isArray(result.notifications) ? result.notifications : [];
  if (!items.length) return;
  const ts = Date.now();
  const iconUrl = chrome.runtime?.getURL?.('icons/icon128.png') || '';

  if (cfg.gradeAlert) {
    const grades = items.filter((item) => item && item.kind === 'grade');
    if (grades.length) {
      const targetCourse = commonCourseId(grades);
      createDesktopNotification(`mbp:grade:${ts}:${encodeURIComponent(targetCourse)}`, {
        type: 'basic',
        iconUrl,
        title: grades.length > 1 ? `ManageBac+ · ${grades.length} 项成绩更新` : 'ManageBac+ · 成绩更新',
        message: formatGradeNotificationBody(grades),
        priority: 2,
      });
    }
  }
  if (cfg.messageAlert) {
    const messages = items.filter((item) => item && item.kind === 'message');
    if (messages.length) {
      const targetCourse = commonCourseId(messages);
      createDesktopNotification(`mbp:msg:${ts}:${encodeURIComponent(targetCourse)}`, {
        type: 'basic',
        iconUrl,
        title: messages.length > 1 ? `ManageBac+ · ${messages.length} 条新消息` : 'ManageBac+ · 新消息',
        message: formatMessageNotificationBody(messages),
        priority: 2,
      });
    }
  }
}

function pruneNotifiedReminders(map) {
  const entries = Object.entries(map || {})
    .filter(([key, value]) => key && Number.isFinite(Number(value)))
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 80);
  return Object.fromEntries(entries);
}

async function readNotifiedReminderMap() {
  const data = await storageGet([CLASS_REMINDER_NOTIFIED_KEY]);
  const raw = data[CLASS_REMINDER_NOTIFIED_KEY];
  if (!raw || typeof raw !== 'object') return {};
  const cutoff = Date.now() - 4 * 24 * 3600 * 1000;
  const kept = {};
  for (const [key, value] of Object.entries(raw)) {
    const t = Number(value);
    if (key && Number.isFinite(t) && t >= cutoff) kept[key] = t;
  }
  return pruneNotifiedReminders(kept);
}

async function clearClassReminderAlarm() {
  try {
    if (!chrome.alarms?.clear) return;
    const res = chrome.alarms.clear(CLASS_REMINDER_ALARM);
    if (res && typeof res.catch === 'function') await res.catch(() => {});
  } catch { /* ignore */ }
}

function fireClassReminder(entry, nowMs) {
  const lesson = entry.lesson || {};
  const minutesLeft = Math.max(0, Math.round((entry.classStartAt - nowMs) / 60000));
  const courseName = lesson.courseName || '下一节课';
  const room = lesson.room ? ` · ${lesson.room}` : '';
  const teacher = lesson.teacher ? `（${lesson.teacher}）` : '';
  const whenText = minutesLeft <= 0 ? '即将开始' : `还有 ${minutesLeft} 分钟`;
  const startText = lesson.start || entry.reminderTime;
  const triggerNote = entry.trigger === 'break' ? '刚下课提醒' : '课前提醒';
  createDesktopNotification(`mbp:class:${Date.now()}:`, {
    type: 'basic',
    iconUrl: chrome.runtime?.getURL?.('icons/icon128.png') || '',
    title: `ManageBac+ · 上课提醒 · ${triggerNote}`,
    message: truncateNotificationText(`${courseName}${room}${teacher} · ${startText} 上课（${whenText}）`),
    priority: 2,
    requireInteraction: true,
  });
}

let reminderQueue = Promise.resolve();

async function runClassReminderTick() {
  if (!chrome.alarms?.create) return null;
  const cfg = await getNotifyConfig();
  if (!cfg.enabled || !cfg.classReminder) {
    await clearClassReminderAlarm();
    await storageSet({ [NEXT_CLASS_REMINDER_KEY]: null });
    return null;
  }
  const clock = await readClockState();
  const nowMs = Date.now() + clock.offsetMs;
  const nowDate = new Date(nowMs);
  const [dbData, notified] = await Promise.all([
    storageGet([DB_STORAGE_KEY]),
    readNotifiedReminderMap(),
  ]);
  const db = dbData[DB_STORAGE_KEY];
  const entries = upcomingClassReminders(
    db?.dataset?.timetable || {},
    db?.settings?.bellSchedule || [],
    { classMode: cfg.classMode, leadMinutes: cfg.leadMinutes },
    nowDate,
    14,
  );
  let next = entries.find((entry) => !notified[entry.key]);
  let fired = 0;
  while (next && next.reminderAt <= nowMs + CLASS_REMINDER_MIN_LEAD_MS && fired < 10) {
    fireClassReminder(next, nowMs);
    notified[next.key] = nowMs;
    fired += 1;
    next = entries.find((entry) => !notified[entry.key]);
  }
  if (fired > 0) {
    await storageSet({ [CLASS_REMINDER_NOTIFIED_KEY]: pruneNotifiedReminders(notified) });
  }
  if (!next) {
    await clearClassReminderAlarm();
    await storageSet({ [NEXT_CLASS_REMINDER_KEY]: null });
    return null;
  }
  const delayMs = Math.max(1000, next.reminderAt - nowMs);
  try {
    await chrome.alarms.create(CLASS_REMINDER_ALARM, { when: Date.now() + delayMs });
  } catch { /* ignore */ }
  const nextInfo = {
    key: next.key,
    reminderAt: next.reminderAt,
    classStartAt: next.classStartAt,
    reminderTime: next.reminderTime,
    trigger: next.trigger,
    courseId: next.lesson.courseId || '',
    courseName: next.lesson.courseName || '',
    room: next.lesson.room || '',
    start: next.lesson.start || '',
    end: next.lesson.end || '',
    period: next.lesson.period ?? '',
  };
  await storageSet({ [NEXT_CLASS_REMINDER_KEY]: nextInfo });
  return nextInfo;
}

function scheduleClassReminder() {
  const task = reminderQueue.then(() => runClassReminderTick()).catch(() => null);
  reminderQueue = task.catch(() => null);
  return task;
}

async function ensureNotificationAlarms() {
  if (!chrome.alarms?.create) return;
  try {
    const existing = await chrome.alarms.get?.(CLOCK_SYNC_ALARM);
    if (existing?.periodInMinutes !== CLOCK_SYNC_PERIOD_MINUTES) {
      await chrome.alarms.create(CLOCK_SYNC_ALARM, { periodInMinutes: CLOCK_SYNC_PERIOD_MINUTES });
    }
  } catch { /* ignore */ }
  syncClock(false).then(() => scheduleClassReminder()).catch(() => {});
  scheduleClassReminder().catch(() => {});
}

function clampIntervalSeconds(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_AUTO_SYNC_INTERVAL_SEC;
  return Math.max(30, Math.min(3600, Math.round(n)));
}

function getInFlightLockMs(intervalSeconds) {
  return Math.min(90000, Math.max(20000, intervalSeconds * 1000 - 5000));
}

async function getAutoSyncConfig() {
  const data = await chrome.storage.local.get([
    'mbp_auto_sync_enabled',
    'mbp_auto_sync_interval_sec',
    'mbp_auto_sync_interval',
    'mbp_last_full_sync_at',
    'mbp_last_full_sync_started_at',
  ]);
  const rawSec = data.mbp_auto_sync_interval_sec !== undefined
    ? data.mbp_auto_sync_interval_sec
    : DEFAULT_AUTO_SYNC_INTERVAL_SEC;
  return {
    enabled: data.mbp_auto_sync_enabled !== false,
    intervalSeconds: clampIntervalSeconds(rawSec),
    lastFullSyncAt: data.mbp_last_full_sync_at || null,
    lastFullSyncStartedAt: Number(data.mbp_last_full_sync_started_at) || 0,
  };
}

async function ensureAutoSyncAlarm() {
  if (!chrome.alarms?.create) return;
  const cfg = await getAutoSyncConfig();
  const existing = await chrome.alarms.get(AUTO_SYNC_ALARM);
  if (!cfg.enabled) {
    if (existing) await chrome.alarms.clear(AUTO_SYNC_ALARM);
    return;
  }
  // Service Worker 唤醒时保留原定触发时间，避免下一次同步不断推迟。
  const periodInMinutes = Math.max(1, cfg.intervalSeconds / 60);
  if (existing?.periodInMinutes !== periodInMinutes) {
    await chrome.alarms.create(AUTO_SYNC_ALARM, { periodInMinutes });
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isAllowedMbUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && /\.managebac\.(?:cn|com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

function withSweepHash(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!u.hash.includes('mbp_bg_sweep=1')) {
      u.hash = 'mbp_bg_sweep=1';
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 1500) {
  if (typeof fetch !== 'function') return null;
  const canAbort = typeof AbortController === 'function' && typeof setTimeout === 'function';
  const controller = canAbort ? new AbortController() : null;
  const timer = controller ? setTimeout(() => {
    try { controller.abort(); } catch { /* ignore */ }
  }, timeoutMs) : null;
  try {
    return await fetch(url, controller ? { ...options, signal: controller.signal } : options);
  } catch {
    return null;
  } finally {
    if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
  }
}

async function checkServerHealth() {
  const r = await fetchWithTimeout(`${WEB_API}/api/health`, { cache: 'no-store' }, 800);
  if (!r || !r.ok) return { online: false };
  try {
    return { online: true, ...(await r.json()) };
  } catch {
    return { online: false };
  }
}

async function openWorkbench(hash = '') {
  const baseUrl = chrome.runtime.getURL('workbench/index.html');
  const normalizedHash = hash ? (hash.startsWith('#') ? hash : `#${hash}`) : '';
  const targetUrl = `${baseUrl}${normalizedHash}`;
  try {
    const tabs = await chrome.tabs.query({ url: `${baseUrl}*` });
    if (Array.isArray(tabs) && tabs.length > 0) {
      const first = tabs[0];
      await chrome.tabs.update(first.id, { url: targetUrl, active: true });
      if (first.windowId !== undefined && chrome.windows?.update) {
        await chrome.windows.update(first.windowId, { focused: true }).catch(() => {});
      }
      return { ok: true, reused: true, tabId: first.id };
    }
  } catch {
    // Fallback to opening a new workbench tab.
  }
  const tab = await chrome.tabs.create({ url: targetUrl });
  return { ok: true, reused: false, tabId: tab?.id };
}

async function pushSync(payload, silent = false) {
  const nowIso = new Date().toISOString();
  // 消息摘要仅写入 mbp_db_v1，不在扩展本地缓存中保留第二份 payload。
  const result = await withExtStore('sync', (s) => s.ingestSync(payload || {}));

  const resPatch = {
    mbp_last_sync_at: nowIso,
    mbp_last_result: result,
  };
  if (result?.lastSyncReport) {
    resPatch.mbp_last_sync_report = result.lastSyncReport;
  } else if (payload?.syncReport && payload.syncReport.mode !== 'current_page') {
    resPatch.mbp_last_sync_report = payload.syncReport;
  }
  await chrome.storage.local.set(resPatch).catch(() => {});

  if (Number.isInteger(result?.unreadCount) || result?.newEventsCount > 0) {
    const count = result.unreadCount ?? result.newEventsCount;
    await chrome.action?.setBadgeText?.({ text: count ? String(count) : '' });
    await chrome.action?.setBadgeBackgroundColor?.({ color: '#C84332' });
  }
  // 自动同步与手动同步都可触发桌面提醒（silent 只影响采集器进度提示）。
  await notifyFromSyncResult(result).catch(() => {});
  scheduleClassReminder().catch(() => {});

  // 可选本地服务镜像：离线或超时静默忽略，永不影响纯扩展同步成功。
  let serverOnline = false;
  const mirrorRes = await fetchWithTimeout(`${WEB_API}/api/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  }, 1500);
  serverOnline = Boolean(mirrorRes && mirrorRes.ok);

  return { ok: true, storageMode: 'extension', serverOnline, ...result };
}

// 闹钟、各标签页定时器和手动按钮共用同一次全量同步。
let fullSync = null;
function triggerActiveSync(silent = false, preferredId = null) {
  if (fullSync && !silent) {
    // 手动请求与自动冷却检查同时到达时，仍应真正执行一次。
    return fullSync.then((result) => result.skipped === 'cooldown'
      ? triggerActiveSync(false, preferredId) : result);
  }
  if (!fullSync) {
    fullSync = runSync(silent, preferredId).finally(() => { fullSync = null; });
  }
  return fullSync;
}

async function runSync(silent, preferredId) {
  const cfg = await getAutoSyncConfig();
  if (silent) {
    const last = new Date(cfg.lastFullSyncAt || 0).getTime();
    const cooldown = cfg.intervalSeconds * 1000 - 5000;
    if (!cfg.enabled || Date.now() - last < cooldown
      || Date.now() - cfg.lastFullSyncStartedAt < getInFlightLockMs(cfg.intervalSeconds)) {
      return { ok: true, skipped: 'cooldown' };
    }
  }
  const tabs = await chrome.tabs.query({ url: MB_URL_PATTERNS });
  const targets = tabs.filter((t) => t.id !== bgSweepTabId && !t.discarded
    && isAllowedMbUrl(t.url) && /^\/student(?:\/|$)/.test(new URL(t.url).pathname)
    && !t.url.includes('mbp_bg_sweep=1'));
  if (!targets.length) {
    return { ok: false, reason: 'no_mb_tab', hint: '请先在浏览器打开并登录你的 ManageBac 学生工作区（如 bnds.managebac.cn）' };
  }
  const priority = (tab) => tab.id === preferredId ? 2 : Number(Boolean(tab.active));
  targets.sort((a, b) => priority(b) - priority(a));
  const startedAt = Date.now();
  await chrome.storage.local.set({ mbp_last_full_sync_started_at: startedAt });
  let success = false;
  try {
    for (const target of targets) {
      try {
        const result = await chrome.tabs.sendMessage(target.id, { type: 'RUN_FULL_SYNC', silent });
        if (result) {
          success = result.ok && !result.skipped;
          return result;
        }
      } catch { /* 更新插件后，旧页面可能还未刷新 */ }
    }
    return { ok: false, reason: 'reload_mb_tab', hint: '请刷新 ManageBac 标签页后重试' };
  } finally {
    // 周期从开始时计算。按完成时计算会让一次超过 5 秒的抓取跳过下个周期。
    await chrome.storage.local.set({
      mbp_last_full_sync_started_at: 0,
      ...(success ? { mbp_last_full_sync_at: new Date(startedAt).toISOString() } : {}),
    });
  }
}

async function sweepCourseInTab(tabId, course) {
  const targetId = String(course.id || '');
  const deadline = Date.now() + SWEEP_TIMEOUT_MS;
  let best = null;

  while (Date.now() < deadline) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_CURRENT_RENDERED_PAGE' });
      if (res?.ok && String(res.classId || '') === targetId) {
        const score = (res.categories?.length || 0) * 10
          + (res.overallPercent != null || res.overallLetter ? 5 : 0)
          + (res.tasks?.length || 0);
        const bestScore = best
          ? (best.categories?.length || 0) * 10
            + (best.overallPercent != null || best.overallLetter ? 5 : 0)
            + (best.tasks?.length || 0)
          : -1;
        if (score >= bestScore) best = res;
        if (res.categories?.length || res.overallLetter) {
          break;
        }
      }
    } catch {
      // 页面跳转或 content script 尚未注入完成，等待下一轮轮询
    }
    await sleep(SWEEP_POLL_INTERVAL_MS);
  }

  const hasCat = Array.isArray(best?.categories) && best.categories.length > 0;
  const hasOverall = best?.overallPercent != null || Boolean(best?.overallLetter);
  return {
    id: targetId,
    overallPercent: best?.overallPercent ?? null,
    overallLetter: best?.overallLetter || '',
    categories: hasCat ? best.categories : [],
    completionStats: best?.completionStats || null,
    tasks: Array.isArray(best?.tasks) ? best.tasks : [],
    semester: best?.semester || '',
    method: (hasCat || hasOverall) ? (best?.method || 'background_tab') : 'none',
    note: hasCat
      ? '后台标签页补全成功'
      : (hasOverall ? '后台标签页仅读取到 Overall' : '后台标签页等待超时，未发现分类均分'),
  };
}

async function sweepCoursesInBgTab(rawCourses) {
  if (bgSweepInProgress) {
    return { ok: false, reason: 'sweep_in_progress', results: [], warnings: ['已有后台补全任务正在进行'] };
  }
  const courses = (Array.isArray(rawCourses) ? rawCourses : [])
    .filter((c) => c && /^\d+$/.test(c.id) && isAllowedMbUrl(c.url)
      && ['core_tasks', 'tasks', 'assessments'].some((route) =>
        new URL(c.url).pathname === `/student/classes/${c.id}/${route}`));
  if (courses.length === 0) {
    return { ok: true, results: [], warnings: [], sweptCount: 0, recoveredCount: 0 };
  }

  bgSweepInProgress = true;
  const results = [];
  const warnings = [];
  let recoveredCount = 0;

  try {
    const firstUrl = withSweepHash(courses[0].url);
    const tab = await chrome.tabs.create({ url: firstUrl, active: false });
    bgSweepTabId = tab.id;

    for (let i = 0; i < courses.length; i++) {
      const course = courses[i];
      if (i > 0) {
        try {
          await chrome.tabs.update(bgSweepTabId, { url: withSweepHash(course.url) });
        } catch (err) {
          warnings.push(`${course.name || course.id}: 后台导航失败 (${err?.message || 'error'})`);
          continue;
        }
      }
      const res = await sweepCourseInTab(bgSweepTabId, course);
      results.push(res);
      if (res.categories.length > 0 || res.overallPercent !== null || res.overallLetter) {
        recoveredCount += 1;
      } else {
        warnings.push(`${course.name || course.id}: 后台标签页超时未提取到分类均分`);
      }
    }

    return { ok: true, results, warnings, sweptCount: courses.length, recoveredCount };
  } catch (err) {
    return {
      ok: false,
      reason: String(err?.message || err),
      results,
      warnings: warnings.concat([`后台补全异常: ${String(err?.message || err)}`]),
      sweptCount: courses.length,
      recoveredCount,
    };
  } finally {
    if (bgSweepTabId !== null) {
      try {
        await chrome.tabs.remove(bgSweepTabId);
      } catch { /* ignore */ }
    }
    bgSweepTabId = null;
    bgSweepInProgress = false;
  }
}

chrome.runtime.onInstalled?.addListener(() => {
  ensureAutoSyncAlarm().catch(() => {});
  ensureNotificationAlarms().catch(() => {});
});
chrome.runtime.onStartup?.addListener(() => {
  ensureAutoSyncAlarm().catch(() => {});
  ensureNotificationAlarms().catch(() => {});
});
ensureAutoSyncAlarm().catch(() => {});
ensureNotificationAlarms().catch(() => {});

chrome.alarms?.onAlarm?.addListener(async (alarm) => {
  if (alarm?.name === AUTO_SYNC_ALARM && !bgSweepInProgress) {
    await triggerActiveSync(true);
  } else if (alarm?.name === CLASS_REMINDER_ALARM) {
    await scheduleClassReminder();
  } else if (alarm?.name === CLOCK_SYNC_ALARM) {
    try { await syncClock(true); } catch { /* ignore */ }
    await scheduleClassReminder();
  }
});

chrome.notifications?.onClicked?.addListener((notificationId) => {
  openWorkbench(notificationRouteHash(notificationId)).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'PUSH_SYNC':
        // 阻止后台补全临时标签页触发递归或重复推送
        if (bgSweepInProgress && sender?.tab?.id && sender.tab.id === bgSweepTabId) {
          sendResponse({ ok: true, skipped: 'bg_sweep_tab' });
          return;
        }
        sendResponse(await pushSync(msg.payload, Boolean(msg.silent)));
        return;
      case 'SWEEP_COURSES_IN_BG_TAB':
        sendResponse(await sweepCoursesInBgTab(msg.courses));
        return;
      case 'PUSH_DIAGNOSTIC': {
        const report = msg.report || {};
        const diagnostic = await withExtStore('diagnostic', (s) => s.saveDiagnostic(report));
        await fetchWithTimeout(`${WEB_API}/api/diagnostic`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(report),
        }, 1500);
        sendResponse({ ok: true, storageMode: 'extension', diagnostic });
        return;
      }
      case 'WORKBENCH_API': {
        const pathname = msg.pathname || msg.path || '/';
        const apiRes = await withExtStore(pathname, async (store, setReason) => {
          const res = await dispatchApiRequest(store, {
            method: msg.method || 'GET',
            pathname,
            body: msg.body || {},
            version: VERSION,
          });
          if (res?.eventReason) {
            extDirty = true;
            setReason(res.eventReason);
          }
          return res;
        });
        if (String(msg.method || 'GET').toUpperCase() !== 'GET') {
          scheduleClassReminder().catch(() => {});
        }
        sendResponse({
          ok: apiRes.status < 400,
          status: apiRes.status,
          data: apiRes.data,
          eventReason: apiRes.eventReason,
        });
        return;
      }
      case 'OPEN_WORKBENCH':
        sendResponse(await openWorkbench(msg.hash || ''));
        return;
      case 'TRIGGER_SYNC':
        sendResponse(await triggerActiveSync(Boolean(msg.silent), sender.tab?.id));
        return;
      case 'GET_AUTO_SYNC_CONFIG': {
        const cfg = await getAutoSyncConfig();
        sendResponse({ ok: true, enabled: cfg.enabled, intervalSeconds: cfg.intervalSeconds });
        return;
      }
      case 'SET_AUTO_SYNC': {
        const patch = {};
        if (msg.enabled !== undefined) patch.mbp_auto_sync_enabled = Boolean(msg.enabled);
        if (msg.intervalSeconds !== undefined) patch.mbp_auto_sync_interval_sec = clampIntervalSeconds(msg.intervalSeconds);
        await chrome.storage.local.set(patch);
        await ensureAutoSyncAlarm();
        const cfg = await getAutoSyncConfig();
        const tabs = await chrome.tabs.query({ url: MB_URL_PATTERNS });
        for (const t of tabs) {
          if (t.id === bgSweepTabId) continue;
          chrome.tabs.sendMessage(t.id, {
            type: 'AUTO_SYNC_CONFIG_UPDATED',
            enabled: cfg.enabled,
            intervalSeconds: cfg.intervalSeconds,
          }).catch(() => {});
        }
        sendResponse({
          ok: true,
          enabled: cfg.enabled,
          intervalSeconds: cfg.intervalSeconds,
          lastFullSyncAt: cfg.lastFullSyncAt,
        });
        return;
      }
      case 'GET_NOTIFY_CONFIG': {
        const [cfg, clock, extra] = await Promise.all([
          getNotifyConfig(),
          readClockState(),
          storageGet([NEXT_CLASS_REMINDER_KEY]),
        ]);
        sendResponse({
          ok: true,
          config: cfg,
          clock: {
            ...clock,
            timezone: getLocalTimeZoneLabel(),
            trueNowMs: Date.now() + clock.offsetMs,
          },
          nextReminder: extra[NEXT_CLASS_REMINDER_KEY] || null,
        });
        return;
      }
      case 'SET_NOTIFY_CONFIG': {
        const before = await getNotifyConfig();
        const next = normalizeNotifyConfig({
          ...before,
          ...(msg.config && typeof msg.config === 'object' ? msg.config : {}),
        });
        await storageSet({ [NOTIFY_CONFIG_KEY]: next });
        if (!before.enabled && next.enabled) {
          await storageSet({ [NOTIFY_BASELINE_KEY]: true });
        }
        if (!next.enabled) await clearClassReminderAlarm();
        const nextReminder = await scheduleClassReminder();
        sendResponse({ ok: true, config: next, nextReminder });
        return;
      }
      case 'SYNC_CLOCK': {
        const result = await syncClock(true);
        const nextReminder = await scheduleClassReminder();
        sendResponse({
          ok: Boolean(result.ok),
          reason: result.reason || '',
          clock: {
            ...result.clock,
            timezone: getLocalTimeZoneLabel(),
            trueNowMs: Date.now() + (result.clock?.offsetMs || 0),
          },
          nextReminder,
        });
        return;
      }
      case 'GET_POPUP_STATE': {
        const [extHealth, serverHealth, local, cfg] = await Promise.all([
          withExtStore('popup', (s) => dispatchApiRequest(s, {
            method: 'GET',
            pathname: '/api/health',
            body: {},
            version: VERSION,
          })),
          checkServerHealth(),
          chrome.storage.local.get(['mbp_last_result', 'mbp_last_sync_report', 'mbp_last_sync_at']),
          getAutoSyncConfig(),
        ]);
        const extData = extHealth?.data || {};
        if (Number.isInteger(extData.unreadCount)) {
          await chrome.action?.setBadgeText?.({ text: extData.unreadCount ? String(extData.unreadCount) : '' });
          await chrome.action?.setBadgeBackgroundColor?.({ color: '#C84332' });
        }
        const prevLast = local?.mbp_last_result || {};
        const mergedLastResult = {
          ...prevLast,
          weightedGpa: 'weightedGpa' in extData ? extData.weightedGpa : (prevLast.weightedGpa ?? null),
          unweightedGpa: 'unweightedGpa' in extData ? extData.unweightedGpa : (prevLast.unweightedGpa ?? null),
          courseCount: extData.courseCount ?? prevLast.courseCount ?? 0,
          taskCount: extData.taskCount ?? prevLast.taskCount ?? 0,
          ...(Number.isInteger(extData.unreadCount) ? { unreadCount: extData.unreadCount } : {}),
          ...(extData.lastSyncReport ? { lastSyncReport: extData.lastSyncReport } : {}),
        };
        sendResponse({
          ok: true,
          storageMode: 'extension',
          extHealth,
          serverHealth,
          health: {
            online: true,
            serverOnline: Boolean(serverHealth?.online),
            ...extData,
            unreadCount: 'unreadCount' in extData ? extData.unreadCount : null,
            unweightedGpa: 'unweightedGpa' in extData ? extData.unweightedGpa : null,
            weightedGpa: 'weightedGpa' in extData ? extData.weightedGpa : null,
          },
          local: {
            ...local,
            mbp_last_result: mergedLastResult,
          },
          autoSync: {
            enabled: cfg.enabled,
            intervalSeconds: cfg.intervalSeconds,
            lastFullSyncAt: cfg.lastFullSyncAt,
          },
        });
        return;
      }
      default:
        sendResponse({ ok: false });
    }
  })().catch((err) => sendResponse({ ok: false, reason: String(err?.message || err) }));
  return true;
});

export { triggerActiveSync, isAllowedMbUrl, syncClock, scheduleClassReminder, notificationRouteHash };
