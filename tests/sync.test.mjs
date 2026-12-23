import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { FileBackedStore } from './test-store.mjs';
import { classifyTaskBucket } from '../shared/diff.js';
import { evaluatePortfolio } from '../shared/grading.js';
import { buildWeekTimetable, resolveClassNow, summarizeAttendance } from '../shared/schedule.js';

function temporaryStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new FileBackedStore(dir);
}

const origin = 'https://demo.managebac.cn';
const location = new URL('/student/home', origin);

test('同步的未提交任务只在截止后标为逾期', () => {
  const upload = { status: 'missing', dueDate: '2026-12-23T11:00:00Z' };
  assert.equal(classifyTaskBucket(upload, {}, new Date('2026-12-21T11:00:00Z')), 'week');
  assert.equal(classifyTaskBucket(upload, {}, new Date('2026-12-24T11:00:00Z')), 'overdue');
  assert.equal(classifyTaskBucket({ status: 'missing' }), 'overdue');
});

// 使用已打包的采集器。所有网页、课程和分数均为本测试构造。
function collector(context = {}) {
  const src = fs.readFileSync('extension/content.js', 'utf8');
  const end = src.indexOf('chrome.runtime.onMessage.addListener');
  assert.ok(end > 0);
  const api = {};
  vm.runInNewContext(`${src.slice(0, end)}
    Object.assign(api, { parseSidebarClasses, parseTimetable, syncFullAccount, collectCurrentPage,
      parseMarkAndPercent, parseTaskCategoryAverages, extractCategoriesFromJsonData,
      pushCurrentPageLive, extractScheduleFromJsonData, finalizeTimetable, linkTimetableCourses });
  })();`, {
    api, location, URL, AbortSignal, console, setTimeout: (fn) => fn(), ...context,
  });
  return api;
}

const element = (textContent = '', attrs = {}) => ({
  textContent, getAttribute: (name) => attrs[name] ?? null,
  querySelectorAll: () => [], querySelector: () => null,
});
const anchor = (href, text) => element(text, { href });
const row = (...cells) => ({ cells: cells.map((c) => typeof c === 'string' ? element(c) : c) });
const table = (...rows) => ({ ...element(), rows });
function page({ tables = [], links = [], json = [], frames = [], next = [], grades = [] } = {}) {
  return {
    ...element(), getElementById: () => null,
    querySelectorAll(selector) {
      if (selector === 'table') return tables;
      if (selector.startsWith('[data-overall-grade]')) return grades;
      if (selector.startsWith('a[href*="/student/classes/"]')) return links;
      if (selector.startsWith('turbo-frame[src],')) return [...frames, ...next];
      if (selector === 'a[href*="timetables/weekly"]') return links.filter((a) => a.getAttribute('href').includes('/weekly'));
      if (selector === 'script[type="application/json"]') return json.map((v) => element(JSON.stringify(v)));
      return [];
    },
  };
}

test('课程等级兼容单行、相邻节点和内嵌数据，忽略完成率、任务分数和其他班级', () => {
  const { parseMarkAndPercent, parseTaskCategoryAverages, extractCategoriesFromJsonData } = collector();
  for (const [text, grade, percent] of [
    ['A*', 'A*', null], ['A＊ (94%)', 'A*', 94], ['B+ (83.25%)', 'B+', 83.25],
    ['U', 'U', null], ['6', '6', null], ['6 / 7', '6', null], ['6 (78%)', '6', 78],
    ['76%', '', 76], ['5%', '', 5], ['6/10', '', null], ['N/A', '', null],
  ]) {
    assert.deepEqual({ ...parseMarkAndPercent(text) }, { letter: grade, percent }, text);
  }
  const rows = [
    element('Overall Task Completion 93%'), element('Overall Attendance 83%'),
    { ...element('Overall Grade 3'), closest: () => element('Task') },
    { ...element('Overall Grade'), nextElementSibling: element('6 / 7') },
  ];
  const result = parseTaskCategoryAverages(page({ grades: rows }));
  assert.equal(result.overallLetter, '6');
  assert.equal(result.overallPercent, null);
  assert.equal(result.categories.length, 0);
  assert.equal(parseTaskCategoryAverages(page({ grades: [element('Overall GradeA*')] })).overallLetter, 'A*');
  assert.equal(parseTaskCategoryAverages(page({ grades: [element('总评：6 (78%)')] })).overallPercent, 78);
  const payload = { classes: [{ overall_grade: 'A' }], task: { overallGrade: 'B' }, results: { overallGrade: 7 } };
  assert.equal(extractCategoriesFromJsonData(payload).overallLetter, '7');
  assert.equal(extractCategoriesFromJsonData({ tasks: [{ overall_grade: 6 }] }).overallLetter, '');
  assert.equal(extractCategoriesFromJsonData({ overall_percent: 0 }).overallPercent, 0);
  const detail = collector({
    location: new URL('/student/classes/31/assessments/42', origin),
    document: page({
      links: [anchor('/student/classes/31', 'History SL')],
      grades: [element('Overall Grade 7')], json: [{ overallGrade: 7 }],
    }),
  });
  assert.equal(detail.collectCurrentPage().courses[0].overallLetter, '');
});

test('仅有总评等级的学生课程可直接同步并参与 GPA，不需要后台打开其他标签页', async t => {
  const store = temporaryStore(t);
  store.updateSettings({ profileId: 'ibdp-newui' });
  const document = page({ links: [
    anchor('/student/classes/31/assessments/', 'Physics HL'),
    anchor('/student/classes/31', 'Physics HL - IB11PHY (Year 11)'),
    anchor('/student/classes/32/tasks', 'French B SL'),
    anchor('/student/classes/33', 'Math AA HL'),
  ] });
  const pages = new Map([
    ['/student/classes/31/assessments', page({ grades: [element('Overall Grade 6/7')] })],
    ['/student/classes/32/tasks', page({ json: [{ overall_grade: 5 }] })],
    ['/student/classes/33/core_tasks', page({ grades: [element('', { 'data-overall-grade': '7' })] })],
  ]);
  const messages = [];
  const api = collector({
    document, DOMParser: class { parseFromString(doc) { return doc; } },
    async fetch(url) {
      const doc = pages.get(url.slice(origin.length));
      return { ok: Boolean(doc), url, text: async () => doc };
    },
    chrome: { runtime: { sendMessage(msg, cb) {
      messages.push(msg.type);
      cb(store.ingestSync(structuredClone(msg.payload)));
    } } },
  });
  const result = await api.syncFullAccount();
  assert.ok(result.ok, result.hint);
  assert.deepEqual(messages, ['PUSH_SYNC']);
  assert.equal(result.syncReport.coursesWithOverall, 3);
  assert.equal(result.coursesWithCategories, 0);
  assert.deepEqual(store.db.dataset.courses.map(c => c.overallLetter), ['6', '5', '7']);
  assert.equal(store.db.dataset.courses[0].code, 'IB11PHY');
  assert.equal(store.db.snapshots.at(-1).unweightedGpa, 6);
});

test('课程列表只接收同源选课，保留短科名、中文和同名不同班，忽略校级目录及任务', () => {
  const links = [
    anchor('/student/classes/10', 'PE'),
    anchor('/student/classes/11/core_tasks?term=1', '语文'),
    anchor('/student/classes/11', '语文 - CNCC00YW (Grade 10)'),
    anchor('/student/classes/12', 'Grade 10 SS - SS001 (Grade 10)'),
    anchor('/student/classes/13', 'Grade 10 SS - SS002 (Grade 10)'),
    anchor('/student/classes/12/core_tasks/99', 'Lab Report'),
    anchor('/student/classes/13/calendar', 'Calendar'),
    anchor('/student/classes/14/tasks/32', 'Test 2'),
    anchor('https://other.managebac.cn/student/classes/15', 'Art'),
  ];
  const { parseSidebarClasses } = collector();
  const courses = parseSidebarClasses(page({ links }), origin);
  assert.deepEqual(Array.from(courses, (c) => c.name), ['PE', '语文', 'Grade 10 SS', 'Grade 10 SS']);
  assert.equal(courses[0].includeInGpa, false);
  assert.equal(courses[1].code, 'CNCC00YW');
  assert.equal(parseSidebarClasses(page({ links }), origin, origin + '/student/classes/all').length, 0);
});

test('先浏览侧栏，再同步成绩，未出分和 0 分都不会导致课程消失', (t) => {
  const store = temporaryStore(t);
  const courses = [{ id: '1', name: 'Biology', categories: [] }, { id: '2', name: '中文', categories: [] }];
  store.ingestSync({ courses, syncReport: { mode: 'current_page' } });
  assert.ok(store.db.dataset.courses.every((c) => !c.nonAcademic));
  assert.equal(evaluatePortfolio(store.db.dataset.courses, store.db.settings).totalCredits, 0);
  store.ingestSync({ courses: [{ id: 1, name: 'Biology', overallPercent: 0 }], syncReport: { mode: 'fetch', totalCourses: 2 } });
  store.ingestSync({ courses, syncReport: { mode: 'current_page', totalCourses: 1 } });
  assert.equal(store.db.dataset.courses.length, 2);
  assert.equal(store.db.dataset.courses[0].overallPercent, 0);
  assert.equal(evaluatePortfolio(store.db.dataset.courses, store.db.settings).totalCredits, 1);
  assert.equal(store.db.lastSyncReport.totalCourses, 2);
  assert.equal(store.db.lastSyncReport.mode, 'fetch');
});

test('重启修复旧版误标，保留体育、自习和手动 GPA 选择', (t) => {
  const store = temporaryStore(t);
  store.db.dataset.source = 'live';
  store.db.dataset.courses = ['Art', 'Technology', 'PE', 'Grade 10 SS', 'Math'].map((name, i) => ({
    id: String(i), name, overallPercent: i === 1 ? null : 90, nonAcademic: true, includeInGpa: false,
  }));
  store.db.settings.courseOverrides = { 4: { includeInGpa: false }, 3: { includeInGpa: true } };
  store.save();
  const db = new FileBackedStore(store.dataDir).db;
  assert.deepEqual(db.dataset.courses.filter((c) => c.nonAcademic).map((c) => c.name), ['Grade 10 SS']);
  const portfolio = evaluatePortfolio(db.dataset.courses, db.settings);
  assert.deepEqual(portfolio.results.map((r) => r.includeInGpa), [true, true, false, true, false]);
  assert.equal(portfolio.totalCredits, 2);
});

test('BNDS 周表跨年、午休、相邻标签、同名班级与连堂节次', (t) => {
  const { parseTimetable, linkTimetableCourses } = collector();
  const multi = element('12:35 PM-1:20 PM2Grade 10 SS-SS001Grade 10Example501A');
  multi.childNodes = ['12:35 PM', '-', '1:20 PM', '2', 'Grade 10 SS', '- SS001', 'Grade 10', 'Example', '501A', '- demo@example.edu']
    .map((textContent) => ({ nodeType: 3, textContent }));
  const doc = page({ tables: [table(
    row('Period', 'Dec 31, Thu', 'Jan 1, Fri'),
    row('Homeroom', 'Homeroom', 'Homeroom'),
    row('1', '中文', 'PE'),
    row('2', '中文', ''),
    row('5', 'Lunch', 'Lunch'),
    row('6', multi, '12:35 PM - 1:20 PM Grade 10 SS - SS002 Grade 10 Name 302'),
    row('7', '1:30 PM - 2:15 PM Math - AP00MAT01 Grade 10 Demo 310', ''),
  )] });
  const tt = parseTimetable(doc, origin + '/student/timetables/weekly?start_date=2026-12-28');
  linkTimetableCourses(tt, [{ id: 'a', name: 'Grade 10 SS', code: 'SS001' }, { id: 'b', name: 'Grade 10 SS', code: 'SS002' }]);
  assert.equal(tt.mode, 'dated');
  assert.deepEqual([...tt.coveredDates], ['2026-12-31', '2027-01-01']);
  assert.equal(tt.datedEvents.length, 8);
  assert.equal(tt.datedEvents.filter((s) => s.courseName === '中文').length, 2);
  const study = tt.datedEvents.find((s) => s.courseId === 'a');
  assert.equal(study.room, '501A');
  assert.equal(study.teacher, 'Example');
  assert.equal(study.start, '12:35');
  assert.equal(study.end, '13:20');
  assert.equal(tt.datedEvents.find((s) => s.courseId === 'b').weekday, 5);
  const store = temporaryStore(t);
  store.ingestSync({ timetable: tt });
  const { dataset, settings } = store.db;
  const result = resolveClassNow(dataset.timetable, settings.bellSchedule, new Date(2026, 11, 31, 12, 40));
  assert.equal(result.current.period, '5');
  assert.equal(result.current.courseId, 'a');
  assert.equal(result.next.courseName, 'Math');
  assert.equal(result.today.length, 5);
  assert.equal(buildWeekTimetable(dataset.timetable, settings.bellSchedule, new Date(2026, 11, 31)).days[4].items.length, 3);
});

test('网格和 JSON 课表保留用于区分同名课程的课程编号，跳过作业日期', () => {
  const { parseTimetable, linkTimetableCourses } = collector();
  const courses = ['SS001', 'SS002'].map((code, i) => ({ code, id: String(i + 1), name: 'Grade 10 SS' }));
  const grid = page();
  const block = element('Grade 10 SS - SS002 Grade 10 Demo 401', {
    'data-start': '2026-12-22T13:30:00', 'data-end': '2026-12-22T14:15:00',
  });
  grid.querySelectorAll = (selector) => selector.startsWith('.fc-event') ? [block] : [];
  const json = page({ json: [[
    { course: { name: 'Grade 10 SS', code: 'ss002' }, start: '1:30 PM', end: '2:15 PM', date: '2026-12-22' },
    { title: 'Not a lesson', start: '2026-12-22T08:00:00', type: 'assignment' },
  ]] });
  for (const doc of [grid, json]) {
    const tt = parseTimetable(doc);
    linkTimetableCourses(tt, courses);
    assert.equal(tt.datedEvents.length, 1);
    assert.equal(tt.datedEvents[0].courseId, '2');
    assert.equal(tt.datedEvents[0].start, '13:30');
    assert.equal(tt.slots[0].courseId, '2');
  }
});

test('过去的课节剔除考勤标记和邮箱，教室不会被拼进教师姓名', (t) => {
  const { parseTimetable } = collector();
  const tt = parseTimetable(page({ tables: [table(
    row('Period', '2026-12-14'),
    row('Homeroom', 'Homeroom P Present'),
    row('1', '8:00 AM - 8:45 AM Physics - AP00PHY01 Grade 10 Demo 301B - demo@example.edu P Present'),
    row('2', '8:55 AM - 9:40 AM PE - CNCC00PE01 Grade 10 EA Excused (School Event)'),
  )] }));
  assert.deepEqual(Array.from(tt.datedEvents, (e) => [e.courseName, e.room, e.teacher]), [
    ['Homeroom', '', ''], ['Physics', '301B', 'Demo'], ['PE', '', ''],
  ]);
  const store = temporaryStore(t);
  store.ingestSync({ timetable: { datedEvents: [
    { date: '2026-12-14', courseName: 'Physics', start: '08:00', teacher: 'Demo 301B - P Present' },
    { date: '2026-12-14', courseName: 'Homeroom P Present', room: 'P Present' },
  ] } });
  const healed = store.db.dataset.timetable.datedEvents;
  assert.equal(healed[0].courseName, 'Homeroom');
  assert.equal(healed[0].room, '');
  assert.equal(healed[1].teacher, 'Demo');
  assert.equal(healed[1].room, '301B');
  assert.deepEqual(new FileBackedStore(store.dataDir).db.dataset.timetable.datedEvents, healed);
});

test('周表覆盖范围按日期合并，首页局部结果、空响应和无效 ICS 不能冲掉完整课表', (t) => {
  const store = temporaryStore(t);
  const lesson = (date, start, courseName) => ({ date, weekday: 1, start, courseName });
  const mon = '2026-12-21';
  const next = '2026-12-28';
  const first = lesson(mon, '08:00', '语文');
  const second = lesson(mon, '08:55', 'Physics');
  const third = lesson(next, '09:50', 'Math');
  store.ingestSync({ timetable: { datedEvents: [{ ...first, room: 'A101', courseId: '1' }, second] }, syncReport: { mode: 'fetch' } });
  store.ingestSync({ timetable: { datedEvents: [third] }, timetableIcs: 'BEGIN:VEVENT\nEND:VEVENT' });
  store.ingestSync({ timetable: { slots: [{ weekday: 1, period: 1, courseName: 'Bad slot' }] }, syncReport: { mode: 'current_page' } });
  store.ingestSync({ timetable: { datedEvents: [first], coveredDates: [mon] }, syncReport: { mode: 'current_page' } });
  store.ingestSync({ timetable: { slots: [{ weekday: 1, period: '4', courseName: 'Cookie Policy' }] }, syncReport: { mode: 'fetch' } });
  store.ingestSync({ timetable: { datedEvents: [] } });
  assert.equal(store.db.dataset.timetable.datedEvents.length, 3);
  assert.equal(store.db.dataset.timetable.datedEvents[0].room, 'A101');
  assert.equal(store.db.dataset.timetable.datedEvents[0].courseId, '1');
  store.ingestSync({ timetable: { datedEvents: [second], coveredDates: [mon] } });
  assert.deepEqual(store.db.dataset.timetable.datedEvents.map((e) => e.courseName), ['Physics', 'Math']);
  assert.equal(store.db.lastSyncReport.timetable.lessons, 2);
});

test('手动排课在首次同步及后续同步均受保护', (t) => {
  const store = temporaryStore(t);
  store.saveManualTimetable({ slots: [{ weekday: 2, courseName: 'Manual', period: 1 }] });
  for (let i = 0; i < 2; i++) store.ingestSync({ timetable: { slots: [{ weekday: 2, courseName: 'Other', period: 2 }] } });
  assert.equal(store.db.dataset.timetable.source, 'manual');
  assert.equal(store.db.dataset.timetable.slots[0].courseName, 'Manual');
});

test('智能课表区分无课和未同步的周，打开其他周后补充数据并保留原周', (t) => {
  const store = temporaryStore(t);
  const thisWeek = buildWeekTimetable().days.map((d) => d.dayKey);
  const anotherWeek = buildWeekTimetable({}, [], new Date(), 3).days.map((d) => d.dayKey);
  const lesson = (date) => ({ date, weekday: 1, start: '08:00', end: '08:45', courseName: 'Biology' });
  store.ingestSync({ schoolOrigin: origin, timetable: { datedEvents: [lesson(thisWeek[0])], coveredDates: thisWeek } });
  const src = fs.readFileSync('web/app.js', 'utf8');
  const api = {};
  vm.runInNewContext(src.slice(src.indexOf('let appState'), src.indexOf('function render()')) + `
    dashboard.renderWeek = (state, offset) => {
      appState = state;
      ui.scheduleWeekOffset = offset;
      const view = { querySelector() { return null; } };
      renderScheduleTab(view);
      return view.innerHTML;
    };`, { buildWeekTimetable, resolveClassNow, summarizeAttendance, location, dashboard: api });
  const current = api.renderWeek(store.getState(), 0);
  assert.match(current, /1 节课/);
  assert.doesNotMatch(current, /在 ManageBac 打开这一周/);
  const future = api.renderWeek(store.getState(), 3);
  assert.match(future, /该周尚未同步/);
  assert.ok(future.includes(`${origin}/student/timetables/weekly?start_date=${anotherWeek[0]}`));
  store.ingestSync({ timetable: { datedEvents: [lesson(anotherWeek[0])] }, syncReport: { mode: 'current_page' } });
  assert.match(api.renderWeek(store.getState(), 3), /部分日期尚未同步/);
  assert.equal(store.db.dataset.timetable.datedEvents.length, 2);
  assert.equal(store.db.dataset.timetable.datedEvents[0].date, thisWeek[0]);
});

test('从只有一门课的首页全量同步，合并分页、延迟课程、完整周表和前后周', async (t) => {
  const store = temporaryStore(t);
  const calls = [];
  const weeks = '/student/timetables/weekly';
  const link = (id, name) => anchor(`/student/classes/${id}`, name);
  const pages = new Map([
    ['/student/classes', page({ links: [link(2, 'Music')], next: [anchor('?page=2', 'Next')] })],
    ['/student/classes?page=2', page({ links: [link(3, '体育')] })],
    ['/student/my_classes', page({ links: [link(4, '语文')] })],
    ['/student/timetables', page({
      tables: [table(row('Period', '2026-12-21'), row('1', 'Math'))],
      links: [anchor(weeks, 'Week')],
    })],
    [weeks, page({
      tables: [table(row('Period', '2026-12-21', '2026-12-22'), row('1', 'Math', 'Music'), row('2', '体育', '语文'))],
      links: [anchor(weeks + '?direction=future', 'Next'), anchor(weeks + '?direction=past', 'Previous')],
    })],
    [weeks + '?direction=future', page({ tables: [table(row('Period', '2026-12-28'), row('2', '语文'))] })],
    [weeks + '?direction=past', page({ tables: [table(row('Period', '2026-12-14'), row('1', 'Music'))] })],
  ]);
  const document = page({
    links: [link(1, 'Math')],
    frames: [element('', { src: '/student/my_classes' }), element('', { src: 'https://other.example/student/classes' })],
    tables: [table(row('Period', 'Monday'), row('1', 'Not a lesson'))],
  });
  const api = collector({
    document, DOMParser: class { parseFromString(doc) { return doc; } },
    async fetch(url) {
      calls.push(url);
      const doc = url.endsWith('/core_tasks')
        ? page({ json: [{ categories: [{ name: 'Lab', weight: 100, average: 90 }] }] })
        : pages.get(url.slice(origin.length));
      return { ok: Boolean(doc), url, text: async () => doc };
    },
    chrome: { runtime: { sendMessage(msg, cb) { cb(store.ingestSync(structuredClone(msg.payload))); } } },
  });
  assert.equal(api.collectCurrentPage().timetable.slots.length, 0);
  const result = await api.syncFullAccount();
  assert.ok(result.ok, result.hint);
  assert.equal(result.courseCount, 4);
  assert.equal(result.coursesWithCategories, 4);
  assert.equal(calls.filter((url) => url.endsWith('/core_tasks')).length, 4);
  assert.ok(calls.every((url) => url.startsWith(origin + '/student/')));
  const tt = store.db.dataset.timetable;
  assert.equal(tt.datedEvents.length, 6);
  assert.ok(tt.datedEvents.every((e) => e.courseId));
  assert.equal(tt.datedEvents.at(-1).date, '2026-12-28');
  await api.pushCurrentPageLive(true);
  assert.equal(store.db.dataset.timetable.datedEvents.length, 6);
  assert.equal(store.db.lastSyncReport.coursesWithCategories, 4);
});

test('多标签页同时请求时只运行一次同步，失败后可以手动重试', async () => {
  const calls = [];
  let online = false;
  const chrome = {
    runtime: { onMessage: { addListener() {} } },
    notifications: { onClicked: { addListener() {} } },
    storage: { local: { async get() { return {}; }, async set() {} } },
    tabs: {
      async query() { return [{ id: 1, url: location.href }, { id: 2, url: origin + '/login' }]; },
      async sendMessage(id) { calls.push(id); if (!online) throw Error(); return { ok: true }; },
    },
  };
  const api = {};
  vm.runInNewContext(fs.readFileSync('extension/background.js', 'utf8') + '\napi.trigger = triggerActiveSync;', { chrome, api, URL });
  const results = await Promise.all([api.trigger(true), api.trigger(true), api.trigger()]);
  assert.ok(results.every((res) => res.reason === 'reload_mb_tab'));
  assert.deepEqual(calls, [1]);
  online = true;
  assert.equal((await api.trigger()).ok, true);
  assert.deepEqual(calls, [1, 1]);
});

test('长耗时同步按启动时间计算周期，自动冷却时手动同步仍会执行', async () => {
  const cfg = { mbp_auto_sync_interval_sec: 60 };
  const start = Date.UTC(2026, 11, 21, 1);
  let now = start;
  let syncs = 0;
  let resets = 0;
  const chrome = {
    runtime: { onMessage: { addListener() {} } },
    notifications: { onClicked: { addListener() {} } },
    storage: { local: { async get() { return { ...cfg }; }, async set(patch) { Object.assign(cfg, patch); } } },
    alarms: {
      async get() { return { periodInMinutes: 1 }; },
      async create(name) { if (name === 'mbp_auto_sync') resets++; },
      async clear(name) { if (name === 'mbp_auto_sync') resets++; },
    },
    tabs: {
      async query() { return [{ id: 1, url: location.href }]; },
      async sendMessage() { syncs++; now += 16000; return { ok: true }; },
    },
  };
  const api = {};
  class TestDate extends Date { static now() { return now; } }
  vm.runInNewContext(fs.readFileSync('extension/background.js', 'utf8') + '\napi.trigger = triggerActiveSync;',
    { chrome, api, URL, Date: TestDate });
  await api.trigger(true);
  assert.equal((await api.trigger(true)).skipped, 'cooldown');
  now = start + 60000;
  await api.trigger(true);
  assert.equal(syncs, 2);
  const [automatic, manual] = await Promise.all([api.trigger(true), api.trigger(false)]);
  assert.equal(automatic.skipped, 'cooldown');
  assert.ok(manual.ok && !manual.skipped);
  assert.equal(syncs, 3);
  assert.equal(resets, 0);
});
