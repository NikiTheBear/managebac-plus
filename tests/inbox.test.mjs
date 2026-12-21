import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createAppServer } from '../server/index.mjs';
import { LocalStore } from '../server/store.mjs';
import { buildInbox, filterInbox, mergeMessages, schoolLink } from '../shared/inbox.js';
import { diffSnapshots, classifyTaskBucket, parseDueMs } from '../shared/diff.js';
import { TRACK_LABELS, courseTrack } from '../shared/courses.js';
import { taskCollections, taskKind, getTimelineBucket } from '../shared/tasks.js';
import * as grading from '../shared/grading.js';
import { createSamplePreviewDataset } from '../shared/sample-data.js';

const origin = 'https://demo.managebac.cn';
const now = '2026-10-01T00:00:00.000Z';
const courses = [{ id: '1', name: 'Math', code: 'MA111' }, { id: '2', name: 'Math', code: 'MA112' }];
const link = n => `${origin}/student/notifications/${n}`;
const notice = { title: 'Updated Task', detail: 'Quiz in MA111', url: link(22), unread: true };
const pm = { title: 'Private message', detail: '关于实验报告', url: link(23), unread: false };
const post = { title: '习题课', detail: '请带作业本', url: `${origin}/student/classes/2/discussions/30` };

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-messages-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('原站列表按链接去重，清理参数，只保留本校和已选课程的预览', () => {
  const data = { schoolOrigin: origin, courses };
  const inputs = [
    notice, { ...notice, url: link(22) + '?session=irrelevant#html' }, pm, post,
    { ...notice, url: 'https://different.managebac.cn/student/notifications/2' },
    { ...notice, url: 'javascript:void(0)' }, { ...notice, url: '/student/notifications/preferences' },
    { ...post, url: '/student/classes/3/discussions/123' },
    { ...notice, url: '/student/notifications/42/mark_as_read' },
  ];
  assert.equal(mergeMessages(data, inputs, now), 0);
  assert.deepEqual(data.messages.map(m => m.kind), ['notice', 'private', 'announcement']);
  assert.deepEqual(data.messages.map(m => m.courseId), ['1', '', '2']);
  assert.equal(data.messages[0].url, link(22));
  assert.equal(schoolLink(origin, '//other.example/student/notifications/1'), '');
  assert.equal(schoolLink('https://demo.managebac.cn.example', '/student/notifications'), '');
  assert.equal(schoolLink(origin, '/student/notifications'), origin + '/student/notifications');
  assert.equal(mergeMessages(data, [{ ...notice, url: link(55), detail: 'Math' }], now), 1);
  assert.equal(data.messages.find(m => m.url === link(55)).courseId, '');
});

test('滚动同步和本地服务重启保留已读、收藏、站内消息和历史评语', t => {
  const dir = tempDir(t);
  const store = new LocalStore(dir);
  store.loadSamplePreview();
  const task = { id: 't1', courseId: '2', title: '测验', teacherComment: '核对有效数字', status: 'graded' };
  store.ingestSync({ schoolOrigin: origin, courses, tasks: [task], messages: [notice, pm, post] });
  const first = buildInbox(store.getState());
  assert.equal(first.length, 4);
  assert.equal(filterInbox(first, { mode: 'unread' }).length, 1);
  const comment = first.find(i => i.kind === 'feedback');
  const message = first.find(i => i.kind === 'notice');
  store.updateInbox([message.id], { read: true, starred: true });
  store.updateInbox([comment.id], { read: false, starred: true });
  store.ingestSync({ schoolOrigin: origin, messages: [notice] });
  store.ingestSync({ schoolOrigin: origin, tasks: [task], messages: [] });
  const restarted = new LocalStore(dir);
  const items = buildInbox(restarted.getState());
  assert.equal(items.length, 4);
  assert.equal(filterInbox(items, { mode: 'starred' }).length, 2);
  assert.deepEqual(filterInbox(items, { mode: 'unread' }).map(m => m.id), [comment.id]);
  assert.equal(filterInbox(items, { kind: 'feedback', course: '2', query: 'math 有效' }).length, 1);
  assert.equal(filterInbox(items, { kind: 'feedback', course: '1' }).length, 0);
  assert.equal(filterInbox(items, { kind: 'private', query: '实验' }).length, 1);
  assert.equal(filterInbox(items, { kind: 'announcement', query: '习题课' }).length, 1);
  const update = restarted.ingestSync({ tasks: [{ ...task, teacherComment: '请再检查最后一题。'.repeat(20) }] });
  assert.equal(update.newEventsCount, 1);
  const feedback = buildInbox(restarted.getState()).filter(m => m.kind === 'feedback');
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0].detail, '请再检查最后一题。'.repeat(20));
  assert.equal(feedback[0].read, false);
  restarted.ingestSync({ schoolOrigin: 'https://another.managebac.cn' });
  assert.equal(restarted.db.dataset.messages.length, 0);
});

test('同一天的截止时间调整保留时分，避免前后显示同一日期', () => {
  const task = { id: 'task1', title: '实验', courseId: '1', dueDate: '2026-09-10T10:00:00', dueTimeExplicit: true };
  const revisions = diffSnapshots({ tasks: [task] }, { tasks: [{ ...task, dueDate: '2026-09-10T11:30:00' }] });
  assert.equal(revisions[0].detail, '2026-09-10 10:00 → 2026-09-10 11:30');
});

test('消息 API 只更改指定 ID，错误请求和旧的成绩页操作不影响其他消息', async t => {
  const server = createAppServer({ dataDir: tempDir(t) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const request = async (route, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
      method, body: body ? JSON.stringify(body) : undefined, headers: { 'Content-Type': 'application/json' },
    });
    return response.json();
  };
  await request('sync', { schoolOrigin: origin, courses, messages: [notice, { ...pm, unread: true }] });
  const items = buildInbox(await request('state'));
  assert.equal((await request('health')).unreadCount, 2);
  assert.equal((await request('inbox', { read: true }, 'PATCH')).ok, false);
  assert.equal((await request('inbox', { ids: [], read: true }, 'PATCH')).ok, false);
  await request('events/read', {});
  assert.equal((await request('health')).unreadCount, 2);
  await request('inbox', { ids: [items[0].id], read: true, starred: true }, 'PATCH');
  assert.equal((await request('health')).unreadCount, 1);
  assert.equal(filterInbox(buildInbox(await request('state')), { mode: 'starred' })[0].id, items[0].id);
});

function collector(context = {}) {
  const src = fs.readFileSync('extension/content.js', 'utf8');
  const end = src.indexOf('chrome.runtime.onMessage.addListener');
  const api = {};
  vm.runInNewContext(`${src.slice(0, end)}
    Object.assign(api, { parseMessageList, fetchMessageList, discoverMessageLists, collectMessageLists });
  })();`, { api, location: new URL('/student/home', origin), URL, AbortSignal, ...context });
  return api;
}

const node = (textContent, attrs = {}, children = []) => ({
  textContent, childNodes: children, getAttribute: key => attrs[key] || null,
  querySelector: () => null, querySelectorAll: () => [], matches: () => false,
});

test('铃铛列表提取标题、摘要与新旧分组，空白覆盖链接只读同一行，不读 HTML 和按钮', () => {
  const { parseMessageList } = collector();
  const overlay = node('', { href: '/student/notifications/100' });
  const content = [node('New Message from Teacher'), node(':'), node('请检查实验'), node('View full details'),
    { tagName: 'SCRIPT', textContent: 'ignore' }, { tagName: 'BUTTON', textContent: 'ignore' }];
  overlay.parentElement = {
    ...node('list item', {}, content), tagName: 'LI', matches: () => true,
    querySelectorAll: () => [overlay], querySelector: sel => sel.includes('datetime') ? node('', { datetime: now }) : null,
  };
  const doc = { querySelectorAll: () => [
    node('New For You'), overlay, node('Invalid', { href: '/student/notifications/preferences' }),
    node('Previous Notifications'), node('Class Digest', { href: link(2) }),
    node('Other', { href: 'https://foreign.example/student/notifications/4' }),
    node('Task', { href: '/student/classes/1/core_tasks/8' }),
  ] };
  const list = parseMessageList(doc, origin);
  assert.equal(list.length, 2);
  assert.equal(list[0].title, 'New Message from Teacher');
  assert.equal(list[0].detail, '请检查实验');
  assert.equal(list[0].createdAt, now);
  assert.equal(list[0].unread, true);
  assert.equal(list[1].unread, false);
});

test('只请求本校列表，不访问单条消息、已读操作或未选课程的讨论', async () => {
  const calls = [];
  const doc = { querySelectorAll: sel => sel.includes('a[href$=') ? [
    node('Notifications', { href: '/student/notifications' }), node('Classes', { href: '/student/classes/2/discussions' }),
    node('Other', { href: '/student/classes/1/discussions' }),
  ] : sel.startsWith('h1,') ? [
    node('通知', { href: link(25) }), node('实验课公告', { href: post.url }),
  ] : [] };
  const api = collector({
    DOMParser: class { parseFromString() { return doc; } },
    fetch: async (url, options) => {
      calls.push([url, options.redirect, options.mode]);
      return { ok: true, text: async () => '' };
    },
  });
  const urls = api.discoverMessageLists(doc, origin, '2');
  assert.deepEqual([...urls], [origin + '/student/notifications', origin + '/student/classes/2/discussions']);
  for (const href of [link(25), post.url, '/student/notifications?mark=all', '/student/messages/32', 'https://other.example/student/notifications']) {
    assert.equal((await api.fetchMessageList(href, origin)).length, 0);
  }
  const all = await api.collectMessageLists(urls, origin, true);
  assert.ok(all.some(m => m.url === post.url));
  assert.deepEqual(calls, [...urls].map(url => [url, 'error', 'same-origin']));
  await api.collectMessageLists(urls, origin, true);
  assert.equal(calls.length, 3);
});

test('科目卡片进入可刷新的独立路由，不在总览重复展示单科计算器', t => {
  const src = fs.readFileSync('web/app.js', 'utf8');
  const api = {};
  const dataset = createSamplePreviewDataset();
  dataset.courses.push({ id: 'a/b 中文', name: '未知 <课程>', categories: [] });
  const state = { dataset, settings: new LocalStore(tempDir(t)).db.settings, simulations: {}, events: [] };
  vm.runInNewContext(`${src.slice(src.indexOf('let appState'), src.indexOf('function render()'))}
    appState = state;
    harness.render = (hash) => {
      Object.assign(ui, parseRoute(hash));
      const stub = { addEventListener() {}, value: '90' };
      const el = { querySelectorAll() { return []; }, querySelector() { return stub; } };
      if (ui.tab === 'course') renderCoursePage(el); else renderGpaTab(el);
      return el.innerHTML;
    };
    harness.route = parseRoute;
  `, { ...grading, harness: api, state, location: { hash: '#gpa' }, buildInbox, schoolLink,
    classifyTaskBucket, parseDueMs, taskCollections, taskKind, getTimelineBucket, TRACK_LABELS, courseTrack, resolveClassNow: () => null });
  const home = api.render('#gpa');
  assert.match(home, /href="#course\/10000101"/);
  assert.match(home, /href="#course\/a%2Fb%20%E4%B8%AD%E6%96%87"/);
  assert.doesNotMatch(home, /id="deep-workbench"/);
  const detail = api.render('#course/10000101');
  assert.match(detail, /id="deep-workbench"/);
  assert.match(detail, /id="sim-slider"/);
  assert.match(detail, /href="#messages\/10000101"/);
  assert.doesNotMatch(detail, /id="sprint-simulator"/);
  assert.match(api.render('#course/a%2Fb%20%E4%B8%AD%E6%96%87'), /暂时没有总评/);
  assert.match(api.render('#course/%xy'), /未找到这门课/);
  assert.equal(api.route('#messages/2').inboxCourse, '2');
  assert.equal(api.route('#constructor').tab, 'gpa');
});
