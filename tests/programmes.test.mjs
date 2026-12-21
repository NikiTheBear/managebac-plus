import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { getProfileById, GPA_RULE_TEMPLATES } from '../profiles/index.js';
import { LocalStore } from '../server/store.mjs';
import { createAppServer } from '../server/index.mjs';
import { evaluateCourse, evaluatePortfolio } from '../shared/grading.js';
import { taskCollections, taskKind } from '../shared/tasks.js';

const ib = getProfileById('ibdp-newui');
const al = getProfileById('alevel-classic');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-programmes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Extension supports both ManageBac cn and com hosts', () => {
  const manifest = JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8'));
  assert.ok(manifest.host_permissions.includes('https://*.managebac.com/*'));
  assert.ok(manifest.content_scripts.some(s => s.matches.includes('https://*.managebac.com/*')));
  const api = {};
  vm.runInNewContext(`${fs.readFileSync('extension/background.js', 'utf8')}
    api.allowed = isAllowedMbUrl;`, {
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      notifications: { onClicked: { addListener() {} } },
    },
    api, URL, console,
  });
  assert.equal(api.allowed('https://demo.managebac.com/student/home'), true);
  assert.equal(api.allowed('https://bnds.managebac.cn/student/home'), true);
  assert.equal(api.allowed('https://demo.managebac.com.evil.test/student/home'), false);
  assert.equal(api.allowed('http://demo.managebac.com/student/home'), false);
});

test('Programme markers, unmarked subjects and shared BNDS courses', () => {
  for (const [profile, name, track] of [
    [ib, 'IBDP Mathematics AA HL – IB11MA01 (Grade 11)', 'ib_hl'],
    [ib, 'DP2 Economics (Standard Level)', 'ib_sl'],
    [ib, 'Chemistry - IB12CHL01', 'ib_hl'],
    [ib, 'French B', 'ib_dp'],
    [ib, '中文 - CNCC00CHI01', 'cncc'],
    [ib, 'IB TOK', 'ib_core'],
    [ib, 'Extended Essay', 'ib_core'],
    [ib, 'CAS', 'ib_core'],
    [al, 'A-Level Physics', 'alevel'],
    [al, 'A2 Mathematics', 'alevel'],
    [al, 'AS Chemistry', 'as'],
    [al, 'Biology - AS11BI02', 'as'],
    [al, 'IGCSE English as a Second Language', 'igcse'],
    [al, 'Media Studies', 'alevel'],
    [al, 'Pre-AP English - DD11ENG01', 'preap'],
    [al, 'AP Statistics', 'ap'],
  ]) {
    assert.equal(profile.status, 'active');
    const info = profile.classifyCourse(name);
    assert.equal(info.track, track, name);
    assert.equal(info.includeInGpa, track !== 'ib_core', name);
  }
});

test('IB level-only results preserve real grades, ignore stale simulations and exclude core and ungraded subjects', () => {
  const settings = { gpaRules: GPA_RULE_TEMPLATES.ibdp_7 };
  const subjects = [
    { id: 'hl', name: 'Math HL', overallLetter: '6/7', credits: 2 },
    { id: 'sl', name: 'Physics SL', overallGrade: 5 },
    { id: 'en', name: 'English B', overallPercent: 73 },
    { id: 'missing', name: 'History HL' },
    { id: 'cas', name: 'CAS', overallPercent: 100, includeInGpa: true },
    { id: 'ee', name: 'EE', overallLetter: '7' },
    { id: 'tok', name: 'Theory of Knowledge', overallLetter: 'A' },
  ];
  const port = evaluatePortfolio(subjects, settings, { hl: { finalExamPercent: 100 } });
  assert.equal(port.totalCredits, 4);
  assert.equal(port.primaryGpa, 5.75);
  assert.equal(port.results[0].currentPercent, null);
  assert.equal(port.results[0].reqForTarget, null);
  assert.equal(port.results[0].canSimulate, false);
  assert.equal(port.results[0].currentBand.label, '6');
  assert.equal(port.results[0].weightedPoint, 6);
  assert.equal(port.results[3].unweightedPoint, null);
  assert.deepEqual(port.results.slice(4).map(r => r.includeInGpa), [false, false, false]);
  assert.equal(evaluateCourse({ ...subjects[1], overallPercent: 93 }, settings).currentBand.label, '5');
  assert.equal(evaluateCourse({ name: 'Math HL', overallLetter: '8' }, settings).unweightedPoint, null);
});

test('A-Level A*–U, percentage fallback, track weights and per-course overrides', () => {
  const rules = structuredClone(GPA_RULE_TEMPLATES.alevel_40);
  const subjects = [
    { id: 'a', name: 'A Level Physics', overallLetter: 'A*' },
    { id: 'b', name: 'AS Biology', overallLetter: 'B' },
    { id: 'c', name: 'Economics', overallPercent: 82 },
    { id: 'd', name: 'Biology - AL11BIO02', overallLetter: 'U' },
  ];
  const options = { gpaRules: rules };
  const portfolio = evaluatePortfolio(subjects, options);
  assert.equal(portfolio.totalCredits, 4);
  assert.equal(portfolio.primaryGpa, 2.775);
  assert.deepEqual(portfolio.results.map(r => r.unweightedPoint), [4, 3.3, 3.8, 0]);
  rules.weightingMode = 'additive';
  rules.tracks.as.bonus = 0.4;
  rules.tracks.as.defaultCredits = 2;
  assert.equal(evaluateCourse(subjects[1], options).credits, 2);
  assert.equal(evaluateCourse(subjects[1], options).weightedPoint, 3.7);
  rules.weightingMode = 'table';
  rules.bands[2].weightedByTrack.as = 3.6;
  assert.equal(evaluateCourse(subjects[1], options).weightedPoint, 3.6);
  rules.tracks.as.includeInGpa = false;
  assert.equal(evaluateCourse({ ...subjects[1], includeInGpa: true }, options).includeInGpa, false);
  options.courseOverrides = { b: { includeInGpa: true, gradeLabel: 'A', track: 'alevel' } };
  const manual = evaluateCourse(subjects[1], options);
  assert.equal(manual.includeInGpa, true);
  assert.equal(manual.gradeSource, 'manual');
  assert.equal(manual.unweightedPoint, 3.8);
  assert.equal(manual.track, 'alevel');
});

test('Programme changes reclassify cached CNCC placeholders, preserve overrides and survive a partial sync and restart', t => {
  const dir = tempDir(t);
  const store = new LocalStore(dir);
  store.ingestSync({ courses: [
    { id: '11', name: 'Chemistry', track: 'cncc', overallLetter: '6' },
    { id: '12', name: 'Mathematics', rawName: 'Mathematics HL - IB11MA01', track: 'cncc', overallLetter: '7' },
    { id: '13', name: '中文', code: 'CNCC11CHI01', track: 'cncc' },
  ] });
  store.updateSettings({ courseOverrides: { 11: { credits: 2 }, 12: { includeInGpa: false } } });
  store.updateSettings({ profileId: ib.id });
  assert.equal(store.db.dataset.profileId, ib.id);
  assert.deepEqual(store.db.dataset.courses.map(c => c.track), ['ib_dp', 'ib_hl', 'cncc']);
  assert.equal(store.db.snapshots.at(-1).unweightedGpa, 6);
  store.ingestSync({ courses: [{ id: '11', name: 'Chemistry', track: 'cncc', overallLetter: '', overallPercent: null }] });
  const reloaded = new LocalStore(dir);
  assert.equal(reloaded.db.settings.profileId, ib.id);
  assert.deepEqual(Object.keys(reloaded.getGpaRules().tracks), ['ib_hl', 'ib_sl', 'ib_dp', 'ib_core']);
  assert.equal(reloaded.db.dataset.courses[0].overallLetter, '6');
  assert.equal(reloaded.db.settings.courseOverrides['11'].credits, 2);
  reloaded.setGpaRules(al.defaultGpaRules);
  assert.equal(reloaded.db.dataset.courses[0].track, 'alevel');
  assert.equal(reloaded.db.settings.profileId, al.id);
  assert.equal(reloaded.db.settings.courseOverrides['12'].includeInGpa, false);
  reloaded.setGpaRules(GPA_RULE_TEMPLATES.bnds_ref_43);
  assert.equal(reloaded.db.dataset.courses[0].track, 'cncc');
  assert.equal(reloaded.db.settings.gpaRules.maxGpa, 4.3);
});

test('Changing scales keeps yesterday’s points intact and a fresh grade supersedes a stale percentage', t => {
  const dir = tempDir(t);
  const store = new LocalStore(dir);
  store.ingestSync({ courses: [{ id: '20', name: 'Economics', overallPercent: 84 }] });
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  store.db.snapshots = [{ at: yesterday.toISOString(), weightedGpa: 4.1, unweightedGpa: 3.8 }];
  store.updateSettings({ profileId: ib.id });
  const snapshots = store.db.snapshots;
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].profileId, 'bnds-ap-newui');
  assert.equal(snapshots[0].weightedGpa, 4.1);
  assert.equal(snapshots[1].profileId, ib.id);
  assert.equal(snapshots[1].unweightedGpa, 6);
  store.ingestSync({ courses: [{ id: '20', overallGrade: 5 }] });
  const reloaded = new LocalStore(dir);
  assert.equal(reloaded.db.dataset.courses[0].overallPercent, null);
  assert.equal(reloaded.db.snapshots.at(-1).unweightedGpa, 5);
  assert.deepEqual(reloaded.db.snapshots.at(-1).coursePercents, {});
  assert.equal(reloaded.db.snapshots[0].weightedGpa, 4.1);
  reloaded.ingestSync({ courses: [{ id: '20', overallPercent: 90 }] });
  assert.equal(reloaded.db.snapshots.at(-1).unweightedGpa, 7);
});

test('Saving a programme and per-course corrections updates the popup and dashboard in one request', async t => {
  const server = createAppServer({ dataDir: tempDir(t) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const send = (route, method, body) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + route,
    { method, body: JSON.stringify(body) });
  await send('sync', 'POST', { courses: [{ id: '1', name: 'History HL' }] });
  const saved = await send('settings', 'PATCH', { gpaRules: ib.defaultGpaRules, courseOverrides: { 1: { gradeLabel: '7' } } });
  assert.equal((await saved.json()).settings.gpaRulesCompleted, true);
  assert.equal((await (await send('health')).json()).unweightedGpa, 7);
  assert.equal((await send('settings', 'PATCH', { profileId: 'myp-criteria' })).status, 400);
  const state = await (await send('state')).json();
  assert.equal(state.settings.profileId, ib.id);
  assert.equal(state.dataset.courses[0].track, 'ib_hl');
  assert.equal(state.snapshots.at(-1).weightedGpa, 7);
});

test('Summary cards share due-date ordering, 48-hour cutoffs, Generic fallback and completion rules', () => {
  const now = new Date(2026, 11, 21, 12);
  const task = (id, hours, typeTag, status = 'upcoming') => ({
    id, typeTag, status, dueDate: hours === null ? null : new Date(now.getTime() + hours * 3600000).toISOString(),
  });
  const tasks = [
    task('later', 200, 'Summative'), task('today', 4, 'Generic'), task('due', 48, 'formative'),
    task('late', -3, 'Task', 'missing'), task('week', 168, 'Summative'), task('undated', null, ''),
    task('graded', -50, 'Generic', 'graded'), task('local', 3, 'Summative'), task('sent', 6, 'Formative', 'submitted'),
    { ...task('date', 0, 'Quiz'), dueDate: '2026-12-21' },
  ];
  const options = { now, localDone: { local: true } };
  const { lists } = taskCollections(tasks, options);
  const ids = entries => entries.map(t => t.id);
  assert.deepEqual(ids(lists.all), ['late', 'today', 'date', 'due', 'week', 'later', 'undated']);
  assert.deepEqual(ids(lists.soon48), ['late', 'today', 'date', 'due']);
  assert.deepEqual(ids(lists.summative), ['week', 'later']);
  assert.deepEqual(ids(lists.formative), ['due']);
  assert.deepEqual(ids(lists.generic), ['late', 'today', 'date', 'undated']);
  assert.deepEqual(ids(lists.done), ['sent', 'local', 'graded']);
  assert.equal(taskKind({ typeTag: 'GENERIC' }), 'generic');
  const week = taskCollections(tasks, { ...options, weekOnly: true }).lists;
  assert.deepEqual(ids(week.all), ['today', 'date', 'due', 'week']);
  assert.deepEqual(ids(week.summative), ['week']);
  assert.deepEqual(ids(week.generic), ['today', 'date']);
});
