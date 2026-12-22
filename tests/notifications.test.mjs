import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { BNDS_AP_NEWUI_PROFILE } from '../profiles/bnds-ap-newui.js';
import { MAX_NATURAL_BREAK_MINUTES, upcomingClassReminders } from '../shared/schedule.js';
import {
  computeClockOffsetMs,
  computeHttpDateOffsetMs,
  normalizeClockOffsetMs,
  parseTimeApiServerMs,
} from '../shared/clock.js';

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

test('class reminders: break mode, before N minutes, lunch fallback, rotating dates', () => {
  const bell = BNDS_AP_NEWUI_PROFILE.bellSchedule;
  const weekly = {
    slots: [
      { weekday: 1, period: '1', courseName: 'Math', room: 'A101' },
      { weekday: 1, period: '2', courseName: 'Physics', room: 'B302' },
      { weekday: 1, period: '4', courseName: 'Chemistry' },
      { weekday: 1, period: '5', courseName: 'History' },
    ],
  };
  // 2026-12-21 is Monday (local time).
  const mondayMorning = new Date(2026, 11, 21, 7, 30, 0);
  const entries = upcomingClassReminders(weekly, bell, { classMode: 'break', leadMinutes: 5 }, mondayMorning, 1);
  assert.equal(entries.length, 4);

  // First class of the day has no preceding class: fall back to "before 5 minutes".
  assert.equal(entries[0].lesson.courseName, 'Math');
  assert.equal(entries[0].trigger, 'before');
  assert.equal(entries[0].reminderTime, '07:55');
  assert.equal(entries[0].reminderAt, new Date(2026, 11, 21, 7, 55, 0).getTime());
  assert.equal(entries[0].classStartAt, new Date(2026, 11, 21, 8, 0, 0).getTime());

  // Period 2 starts 08:55 right after period 1 ends 08:45 -> "刚下课" reminder at 08:45.
  assert.equal(entries[1].lesson.courseName, 'Physics');
  assert.equal(entries[1].trigger, 'break');
  assert.equal(entries[1].reminderTime, '08:45');
  assert.equal(entries[1].reminderAt, new Date(2026, 11, 21, 8, 45, 0).getTime());
  assert.equal(entries[1].lesson.room, 'B302');

  // Gaps longer than MAX_NATURAL_BREAK_MINUTES (lunch) fall back to start - lead.
  assert.equal(entries[2].lesson.courseName, 'Chemistry');
  assert.equal(entries[2].trigger, 'before');
  assert.equal(entries[2].reminderTime, '10:40');
  assert.equal(entries[3].lesson.courseName, 'History');
  assert.equal(entries[3].trigger, 'before');
  assert.equal(entries[3].reminderTime, '12:30');
  assert.ok(MAX_NATURAL_BREAK_MINUTES >= 10 && MAX_NATURAL_BREAK_MINUTES < 65);

  const before = upcomingClassReminders(weekly, bell, { classMode: 'before', leadMinutes: 10 }, mondayMorning, 1);
  assert.deepEqual(before.map((e) => e.reminderTime), ['07:50', '08:45', '10:35', '12:25']);
  assert.ok(before.every((e) => e.trigger === 'before'));

  // During period 1, the already-started class is skipped and period 2 is next.
  const duringClass = upcomingClassReminders(weekly, bell, { classMode: 'break', leadMinutes: 5 }, new Date(2026, 11, 21, 8, 10, 0), 1);
  assert.equal(duringClass[0].lesson.courseName, 'Physics');
  assert.equal(duringClass[0].reminderTime, '08:45');

  // Rotating dated events keep their explicit date.
  const rotating = {
    datedEvents: [{ date: '2026-12-22', start: '08:00', end: '08:45', courseName: 'Rotating' }],
  };
  const datedEntries = upcomingClassReminders(
    rotating,
    [],
    { classMode: 'before', leadMinutes: 10 },
    new Date(2026, 11, 21, 20, 0, 0),
    2,
  );
  assert.equal(datedEntries.length, 1);
  assert.equal(datedEntries[0].dayKey, '2026-12-22');
  assert.equal(datedEntries[0].reminderTime, '07:50');
  assert.equal(datedEntries[0].classStartAt, new Date(2026, 11, 22, 8, 0, 0).getTime());

  // No timetable -> nothing to schedule.
  assert.deepEqual(upcomingClassReminders({ slots: [], datedEvents: [] }, bell, {}, mondayMorning), []);
});

test('clock helpers: round-trip offset, HTTP Date second midpoint, public time payloads', () => {
  assert.equal(computeClockOffsetMs(1000, 5000, 1600), 3700);
  assert.equal(computeClockOffsetMs(1000, null, 1600), null);
  assert.equal(normalizeClockOffsetMs('abc'), 0);
  assert.equal(normalizeClockOffsetMs(9e15), 24 * 60 * 60 * 1000);

  const started = Date.UTC(2026, 11, 21, 0, 0, 10);
  const ended = started + 200;
  // HTTP Date headers truncate to whole seconds; +500ms estimates the middle of that second.
  assert.equal(computeHttpDateOffsetMs('Mon, 21 Dec 2026 00:00:10 GMT', started, ended), 400);
  assert.equal(computeHttpDateOffsetMs('not a date', started, ended), null);

  assert.equal(parseTimeApiServerMs('taobao', { data: { t: '1700000000000' } }), 1700000000000);
  assert.equal(parseTimeApiServerMs('worldtimeapi.org', { unixtime: 1700000000 }), 1700000000500);
  assert.equal(
    parseTimeApiServerMs('timeapi.io', { dateTime: '2026-12-21T00:00:00.000' }),
    Date.UTC(2026, 11, 21, 0, 0, 0),
  );
  assert.equal(parseTimeApiServerMs('unknown', { unixtime: 1 }), null);
});

function loadBackground({ storageData = {}, fakeNow = null, fetchImpl = () => Promise.reject(new Error('offline')) } = {}) {
  const bgSrc = fs.readFileSync('extension/background.js', 'utf8');
  const data = storageData;
  const messages = [];
  const notificationsCreated = [];
  const createdTabs = [];
  const alarmsCreated = [];
  const alarmsCleared = [];
  const alarmMap = new Map();
  let onMessageListener = null;
  let onAlarmListener = null;
  let onClickedListener = null;
  let currentNow = fakeNow;

  class TestDate extends Date {
    constructor(...args) {
      if (args.length === 0 && currentNow !== null) super(currentNow);
      else super(...args);
    }
    static now() {
      return currentNow !== null ? currentNow : Date.now();
    }
  }

  const chrome = {
    runtime: {
      id: 'test-id',
      onMessage: { addListener: (fn) => { onMessageListener = fn; } },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      getURL: (p) => `chrome-extension://test-id/${p}`,
    },
    notifications: {
      onClicked: { addListener: (fn) => { onClickedListener = fn; } },
      create: (id, options) => {
        notificationsCreated.push({ id, options });
        return Promise.resolve(id);
      },
    },
    action: {
      setBadgeText: async (info) => { messages.push({ badge: info.text }); },
      setBadgeBackgroundColor: async () => {},
    },
    alarms: {
      get: async (name) => alarmMap.get(name) || null,
      create: async (name, info) => {
        alarmsCreated.push({ name, ...info });
        alarmMap.set(name, info);
      },
      clear: async (name) => {
        alarmsCleared.push(name);
        return alarmMap.delete(name);
      },
      onAlarm: { addListener: (fn) => { onAlarmListener = fn; } },
    },
    tabs: {
      query: async () => [],
      create: async (opts) => {
        const tab = { id: createdTabs.length + 1, ...opts };
        createdTabs.push(tab);
        return tab;
      },
      update: async (id, opts) => ({ id, ...opts }),
      sendMessage: async () => ({ ok: true }),
    },
    storage: {
      local: {
        get: async (keys) => {
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) if (k in data) out[k] = data[k];
            return out;
          }
          if (typeof keys === 'string') return keys in data ? { [keys]: data[keys] } : {};
          return { ...data };
        },
        set: async (patch) => { Object.assign(data, patch); },
      },
    },
  };

  const ctx = {
    chrome,
    URL,
    Date: TestDate,
    Math,
    JSON,
    Promise,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    RegExp,
    Error,
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: (...args) => fetchImpl(...args),
  };
  vm.runInNewContext(`${bgSrc}\napi.trigger = triggerActiveSync;`, { ...ctx, api: {} });

  const sendMsg = (msg) => new Promise((resolve) => onMessageListener(msg, {}, resolve));
  return {
    data,
    sendMsg,
    notificationsCreated,
    createdTabs,
    alarmsCreated,
    alarmsCleared,
    alarmMap,
    setNow: (ms) => { currentNow = ms; },
    fireAlarm: (name) => onAlarmListener({ name }),
    fireClick: (id) => onClickedListener(id),
  };
}

test('background: grade/message notifications, dedupe, config gating, baseline and click routing', async () => {
  const env = loadBackground();
  await settle();

  const base = {
    schoolOrigin: 'https://demo.managebac.cn',
    courses: [{ id: '101', name: 'AP Physics', track: 'ap', includeInGpa: true, overallPercent: 90 }],
    tasks: [{ id: 't1', courseId: '101', title: 'Lab 1', status: 'graded', score: 80, maxScore: 100, dueDate: '2026-12-01' }],
    messages: [{ url: '/student/classes/101/discussions/1', title: '旧公告', detail: 'hello', unread: true }],
    syncReport: { mode: 'fetch', totalCourses: 1, totalTasks: 1 },
  };

  // Initial sync switches from empty to live and must not notify.
  const first = await env.sendMsg({ type: 'PUSH_SYNC', silent: true, payload: base });
  assert.equal(first.ok, true);
  assert.equal(env.notificationsCreated.length, 0);

  const changed = {
    ...base,
    courses: [{ ...base.courses[0], overallPercent: 94 }],
    tasks: [{ ...base.tasks[0], score: 90 }],
    messages: [...base.messages, { url: '/student/classes/101/discussions/2', title: '实验提醒', detail: '带护目镜', unread: true }],
  };
  // Automatic syncs pass silent: true, and still notify.
  const second = await env.sendMsg({ type: 'PUSH_SYNC', silent: true, payload: changed });
  assert.equal(second.ok, true);
  assert.equal(env.notificationsCreated.length, 2);

  const gradeNotif = env.notificationsCreated.find((n) => n.id.startsWith('mbp:grade:'));
  const msgNotif = env.notificationsCreated.find((n) => n.id.startsWith('mbp:msg:'));
  assert.ok(gradeNotif);
  assert.ok(msgNotif);
  assert.match(gradeNotif.options.title, /成绩更新/);
  assert.match(gradeNotif.options.message, /Lab 1/);
  assert.equal(gradeNotif.id.split(':')[3], '101');
  assert.match(msgNotif.options.title, /新消息/);
  assert.match(msgNotif.options.message, /实验提醒/);
  assert.equal(msgNotif.id.split(':')[3], '101');

  // Re-sending unchanged data must not duplicate notifications.
  await env.sendMsg({ type: 'PUSH_SYNC', silent: true, payload: changed });
  assert.equal(env.notificationsCreated.length, 2);

  // Clicking routes to the matching workbench page.
  env.fireClick(gradeNotif.id);
  env.fireClick(msgNotif.id);
  env.fireClick('mbp:class:123:');
  env.fireClick('sync_legacy');
  await settle();
  const urls = env.createdTabs.map((tab) => tab.url);
  assert.ok(urls.some((u) => u.endsWith('/workbench/index.html#course/101')));
  assert.ok(urls.some((u) => u.endsWith('/workbench/index.html#messages/101')));
  assert.ok(urls.some((u) => u.endsWith('/workbench/index.html#schedule')));
  assert.ok(urls.some((u) => u.endsWith('/workbench/index.html#messages')));

  // Disabling notifications suppresses alerts while data keeps updating.
  await env.sendMsg({ type: 'SET_NOTIFY_CONFIG', config: { enabled: false } });
  env.notificationsCreated.length = 0;
  const muted = {
    ...changed,
    tasks: [{ ...base.tasks[0], score: 95 }],
    messages: [...changed.messages, { url: '/student/classes/101/discussions/3', title: '静音期消息', unread: true }],
  };
  await env.sendMsg({ type: 'PUSH_SYNC', silent: true, payload: muted });
  assert.equal(env.notificationsCreated.length, 0);

  // Re-enabling establishes a baseline: the first sync afterwards is silent, the next change notifies.
  await env.sendMsg({ type: 'SET_NOTIFY_CONFIG', config: { enabled: true } });
  const baselineSync = {
    ...muted,
    tasks: [{ ...base.tasks[0], score: 96 }],
    messages: [...muted.messages, { url: '/student/classes/101/discussions/4', title: '基线期消息', unread: true }],
  };
  await env.sendMsg({ type: 'PUSH_SYNC', silent: true, payload: baselineSync });
  assert.equal(env.notificationsCreated.length, 0);
  const afterBaseline = {
    ...baselineSync,
    tasks: [{ ...base.tasks[0], score: 97 }],
  };
  await env.sendMsg({ type: 'PUSH_SYNC', silent: true, payload: afterBaseline });
  assert.equal(env.notificationsCreated.length, 1);
  assert.match(env.notificationsCreated[0].id, /^mbp:grade:/);

  // Per-channel toggles: disable grades, message alerts still work.
  await env.sendMsg({ type: 'SET_NOTIFY_CONFIG', config: { gradeAlert: false, messageAlert: true } });
  env.notificationsCreated.length = 0;
  const messageOnly = {
    ...afterBaseline,
    tasks: [{ ...base.tasks[0], score: 99 }],
    messages: [...afterBaseline.messages, { url: '/student/classes/101/discussions/5', title: '只提醒消息', unread: true }],
  };
  await env.sendMsg({ type: 'PUSH_SYNC', silent: true, payload: messageOnly });
  assert.equal(env.notificationsCreated.length, 1);
  assert.match(env.notificationsCreated[0].id, /^mbp:msg:/);
});

test('background: class reminder alarm uses timetable + clock, fires once, reschedules, and disables cleanly', async () => {
  const monday0844 = new Date(2026, 11, 21, 8, 44, 0).getTime();
  const db = {
    dataset: {
      source: 'live',
      timetable: {
        mode: 'weekly',
        source: 'sync',
        slots: [
          { weekday: 1, period: '1', courseName: 'Math', courseId: '101', room: 'A101' },
          { weekday: 1, period: '2', courseName: 'Physics', courseId: '102', room: 'B302' },
        ],
        datedEvents: [],
      },
    },
    settings: {
      schoolOrigin: 'https://demo.managebac.cn',
      bellSchedule: [
        { period: '1', label: '第 1 节', start: '08:00', end: '08:45' },
        { period: '2', label: '第 2 节', start: '08:55', end: '09:40' },
      ],
    },
  };
  const env = loadBackground({
    storageData: { mbp_db_v1: db },
    fakeNow: monday0844,
  });
  await settle(60);
  env.alarmsCreated.length = 0;
  env.alarmsCleared.length = 0;

  const saved = await env.sendMsg({ type: 'SET_NOTIFY_CONFIG', config: { classMode: 'break', leadMinutes: 5 } });
  assert.equal(saved.ok, true);
  assert.equal(saved.nextReminder.courseName, 'Physics');
  assert.equal(saved.nextReminder.trigger, 'break');
  assert.equal(saved.nextReminder.reminderTime, '08:45');
  assert.equal(saved.nextReminder.room, 'B302');
  assert.equal(saved.nextReminder.reminderAt, new Date(2026, 11, 21, 8, 45, 0).getTime());

  const classAlarms = env.alarmsCreated.filter((a) => a.name === 'mbp_class_reminder');
  assert.equal(classAlarms.at(-1).when, monday0844 + 60 * 1000);
  assert.equal(env.notificationsCreated.length, 0);

  // Alarm fires at 08:45: Physics starts 08:55 -> 10 minutes left.
  env.setNow(new Date(2026, 11, 21, 8, 45, 0).getTime());
  env.fireAlarm('mbp_class_reminder');
  await settle();
  assert.equal(env.notificationsCreated.length, 1);
  const notif = env.notificationsCreated[0];
  assert.match(notif.id, /^mbp:class:/);
  assert.match(notif.options.title, /上课提醒/);
  assert.match(notif.options.title, /刚下课提醒/);
  assert.match(notif.options.message, /Physics/);
  assert.match(notif.options.message, /B302/);
  assert.match(notif.options.message, /还有 10 分钟/);

  const nextAlarm = env.alarmsCreated.filter((a) => a.name === 'mbp_class_reminder').at(-1);
  assert.ok(nextAlarm.when > new Date(2026, 11, 21, 8, 45, 0).getTime());
  const notified = env.data.mbp_class_reminder_notified;
  assert.equal(Object.keys(notified).length, 1);

  // Another tick shortly after must not fire a duplicate for the same class.
  env.setNow(new Date(2026, 11, 21, 8, 45, 10).getTime());
  env.fireAlarm('mbp_class_reminder');
  await settle();
  assert.equal(env.notificationsCreated.length, 1);

  // Switching to "before N" changes the trigger label on the next schedule.
  const beforeCfg = await env.sendMsg({ type: 'SET_NOTIFY_CONFIG', config: { classMode: 'before', leadMinutes: 10 } });
  assert.equal(beforeCfg.nextReminder.trigger, 'before');
  assert.equal(beforeCfg.nextReminder.reminderTime, '07:50');

  // Turning class reminders off clears the alarm and cached next reminder.
  env.alarmsCleared.length = 0;
  const disabled = await env.sendMsg({ type: 'SET_NOTIFY_CONFIG', config: { classReminder: false } });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.nextReminder, null);
  assert.ok(env.alarmsCleared.includes('mbp_class_reminder'));
  assert.equal(env.data.mbp_next_class_reminder, null);
});

test('background: clock sync prefers the ManageBac server Date header and falls back to a public time API', async () => {
  const fakeNow = Date.UTC(2026, 11, 21, 0, 0, 10);
  const db = {
    dataset: { source: 'live', timetable: { slots: [], datedEvents: [] } },
    settings: { schoolOrigin: 'https://demo.managebac.cn', bellSchedule: [] },
  };
  const calls = [];
  const env = loadBackground({
    storageData: { mbp_db_v1: db },
    fakeNow,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).startsWith('https://demo.managebac.cn/')) {
        return {
          ok: true,
          headers: { get: (name) => (name.toLowerCase() === 'date' ? 'Mon, 21 Dec 2026 00:00:10 GMT' : null) },
          body: { cancel: () => {} },
        };
      }
      throw new Error('unexpected url');
    },
  });
  await settle(60);
  const synced = await env.sendMsg({ type: 'SYNC_CLOCK' });
  assert.equal(synced.ok, true);
  assert.match(synced.clock.source, /ManageBac 学校服务器/);
  assert.ok(Math.abs(synced.clock.offsetMs) <= 1500, `offset=${synced.clock.offsetMs}`);
  assert.ok(env.data.mbp_clock_sync?.syncedAt);
  assert.ok(calls.some((u) => u.startsWith('https://demo.managebac.cn/')));

  // School server unavailable -> fall back to timeapi.io JSON.
  const fallback = loadBackground({
    storageData: {},
    fakeNow,
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.includes('timeapi.io')) {
        return { ok: true, json: async () => ({ dateTime: '2026-12-21T00:00:10.000' }) };
      }
      throw new Error('blocked');
    },
  });
  await settle(60);
  const res = await fallback.sendMsg({ type: 'SYNC_CLOCK' });
  assert.equal(res.ok, true);
  assert.match(res.clock.source, /timeapi\.io/);
  assert.ok(Math.abs(res.clock.offsetMs) <= 1500, `offset=${res.clock.offsetMs}`);
});
