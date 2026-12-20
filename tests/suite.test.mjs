import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { BNDS_AP_NEWUI_PROFILE } from '../profiles/bnds-ap-newui.js';
import { GPA_RULE_TEMPLATES, PROFILES } from '../profiles/index.js';
import {
  computeWeightedPoint,
  evaluateCourse,
  evaluatePortfolio,
  isRulesConfigured,
  normalizeCategories,
  roundWithMode,
  scoreToBand,
  shouldExcludeCourse,
} from '../shared/grading.js';
import { classifyTaskBucket, diffSnapshots, isNotAssessed } from '../shared/diff.js';
import { resolveClassNow } from '../shared/schedule.js';
import { exportTasksToIcs } from '../shared/ical.js';
import { createSamplePreviewDataset } from '../shared/sample-data.js';
import { createAppServer } from '../server/index.mjs';

test('BNDS profile classifies AP / PreAP / DD / CNCC / PE accurately', () => {
  const chem = BNDS_AP_NEWUI_PROFILE.classifyCourse('AP AP Chemistry 10 - AP00CHE01 (Grade 10)');
  assert.equal(chem.displayName, 'AP Chemistry 10');
  assert.equal(chem.code, 'AP00CHE01');
  assert.equal(chem.gradeLevel, 'G10');
  assert.equal(chem.track, 'ap');
  assert.equal(chem.includeInGpa, true);

  const eng = BNDS_AP_NEWUI_PROFILE.classifyCourse('PreAP English - DD00ENG01 (Grade 10)');
  assert.equal(eng.track, 'preap');
  assert.equal(eng.code, 'DD00ENG01');

  const preApSpace = BNDS_AP_NEWUI_PROFILE.classifyCourse('Pre AP History - DD00HIS01 (Grade 10)');
  assert.equal(preApSpace.track, 'preap');

  const art = BNDS_AP_NEWUI_PROFILE.classifyCourse('Visual Art 10 - DD00VA01 (Grade 10)');
  assert.equal(art.track, 'dd');

  const chi = BNDS_AP_NEWUI_PROFILE.classifyCourse('Chinese - CNCC00CHI01 (Grade 10)');
  assert.equal(chi.track, 'cncc');

  const pe = BNDS_AP_NEWUI_PROFILE.classifyCourse('PE - CNCC00PE01 (Grade 10)');
  assert.equal(pe.track, 'cncc');
  assert.equal(pe.includeInGpa, false);
});

test('GPA rule templates: official BNDS unweighted 4.3 (.5 rounding), additive, table, blank_custom, excludePatterns', () => {
  const blankStatus = isRulesConfigured(GPA_RULE_TEMPLATES.blank_custom);
  assert.equal(blankStatus.configured, false);
  assert.equal(blankStatus.validBandsCount, 0);
  assert.equal(scoreToBand(92, GPA_RULE_TEMPLATES.blank_custom).label, '—');

  assert.equal(roundWithMode(94.999, 2, 'truncate'), 94.99);
  assert.equal(roundWithMode(94.999, 2, 'round'), 95);

  // Official BNDS unweighted 4.3 with .5 half-up integer rounding
  const bnds = GPA_RULE_TEMPLATES.bnds_ref_43;
  assert.equal(bnds.weightingMode, 'none');
  assert.equal(bnds.roundToIntegerAtHalf, true);
  assert.equal(scoreToBand(94.5, bnds).label, 'A+');
  assert.equal(scoreToBand(94.5, bnds).unweightedGpa, 4.3);
  assert.equal(scoreToBand(94.4, bnds).label, 'A');
  assert.equal(scoreToBand(89.5, bnds).label, 'A');
  assert.equal(scoreToBand(84.5, bnds).label, 'A-');
  assert.equal(scoreToBand(84.5, bnds).unweightedGpa, 3.75);
  assert.equal(scoreToBand(79.5, bnds).label, 'B');
  assert.equal(scoreToBand(79.5, bnds).unweightedGpa, 3.5);
  assert.equal(scoreToBand(69.5, bnds).label, 'C');
  assert.equal(scoreToBand(69.5, bnds).unweightedGpa, 3.0);
  assert.equal(scoreToBand(59.5, bnds).label, 'D');
  assert.equal(scoreToBand(59.5, bnds).unweightedGpa, 2.0);
  assert.equal(scoreToBand(59.4, bnds).label, 'F');
  assert.equal(scoreToBand(59.4, bnds).unweightedGpa, 0.0);
  assert.equal(computeWeightedPoint(scoreToBand(96, bnds), 'ap', bnds), 4.3);

  // Additive mode (us_40) + noBonusOnFail + capWeightedGpa
  const addRules = {
    ...structuredClone(GPA_RULE_TEMPLATES.us_40),
    noBonusOnFail: true,
    capWeightedGpa: false,
  };
  const aPlus = scoreToBand(98, addRules);
  const fBand = scoreToBand(50, addRules);
  assert.equal(computeWeightedPoint(aPlus, 'ap', addRules), 5.0);
  assert.equal(computeWeightedPoint(fBand, 'ap', addRules), 0);

  const cappedRules = { ...addRules, capWeightedGpa: true, maxGpa: 4.0 };
  assert.equal(computeWeightedPoint(aPlus, 'ap', cappedRules), 4.0);

  const tblRules = structuredClone(GPA_RULE_TEMPLATES.table_example);
  const tblBand = scoreToBand(96, tblRules);
  assert.equal(computeWeightedPoint(tblBand, 'ap', tblRules), tblBand.weightedByTrack.ap);
  assert.notEqual(
    computeWeightedPoint(tblBand, 'ap', tblRules),
    computeWeightedPoint(tblBand, 'cncc', tblRules),
  );

  const exRules = { ...addRules, excludePatterns: ['\\bPE\\b', '[invalid'] };
  assert.equal(shouldExcludeCourse({ name: 'PE - Fitness', track: 'cncc' }, exRules), true);
  assert.equal(shouldExcludeCourse({ name: 'AP Chemistry 10', track: 'ap' }, exRules), false);
});

test('Task Category Averages infers missing weight, matches official average, and blends hypotheticalTasks', () => {
  const cats = normalizeCategories([
    { id: 'labs', name: 'Labs or Assessments (Major...', weight: null, average: 96.0, letter: 'A+' },
    { id: 'tests', name: 'Tests (Majors)', weight: 30, average: 91.0, letter: 'A' },
    { id: 'final', name: 'Final Exam', weight: 20, average: null, letter: '' },
    { id: 'hw', name: 'Homework & Classwork', weight: 20, average: 96.5, letter: 'A+' },
    { id: 'quiz', name: 'Quizzes', weight: 5, average: null, letter: '' },
    { id: 'part', name: 'Participation', weight: 5, average: null, letter: '' },
  ]);
  assert.equal(cats[0].weight, 20);
  assert.equal(cats[0].inferredWeight, true);

  const ev = evaluateCourse(
    { id: '10000101', name: 'AP Chemistry 10', track: 'ap', overallPercent: 94.0, overallLetter: 'A', categories: cats },
    { gpaRules: GPA_RULE_TEMPLATES.bnds_ref_43 },
    {},
  );
  assert.equal(ev.earnedWeight, 70);
  assert.equal(ev.currentPercent, 94.0);
  assert.equal(ev.matchesOfficial, true);
  assert.equal(ev.finalCategoryName, 'Final Exam');
  assert.equal(ev.finalWeight, 20);
  assert.equal(ev.otherUngradedCats.length, 2);
  // With .5 rounding, A+ threshold is 94.5%: (94.5 - 94.0*0.8) / 0.2 = 96.5%
  const reqAPlus = ev.targetMatrix.find((m) => m.label === 'A+');
  assert.equal(reqAPlus.effectiveThreshold, 94.5);
  assert.equal(reqAPlus.requiredPercent, 96.5);
  assert.equal(reqAPlus.status, 'stretch');

  const evHypo = evaluateCourse(
    { id: '10000101', name: 'AP Chemistry 10', track: 'ap', overallPercent: 94.0, overallLetter: 'A', categories: cats },
    { gpaRules: GPA_RULE_TEMPLATES.bnds_ref_43 },
    { hypotheticalTasks: [{ title: 'Pop Quiz', categoryId: 'quiz', score: 10, maxScore: 10, weightInCategory: 1 }] },
  );
  const quizCat = evHypo.categories.find((c) => c.id === 'quiz');
  assert.equal(quizCat.hypotheticalCount, 1);
  assert.equal(quizCat.effectiveAverage, 100);
  assert.ok(evHypo.reqForTarget.requiredPercent < reqAPlus.requiredPercent);
});

test('evaluatePortfolio excludes PE from GPA and respects unweighted mode vs weighted mode', () => {
  const sample = createSamplePreviewDataset();
  const portBnds = evaluatePortfolio(sample.courses, {
    gpaRules: GPA_RULE_TEMPLATES.bnds_ref_43,
    useWeightedGpa: false,
    targetGpa: 4.3,
  });
  assert.equal(portBnds.totalCredits, 8);
  assert.equal(portBnds.isUnweightedMode, true);
  assert.equal(portBnds.weightedGpa, portBnds.unweightedGpa);
  assert.ok(portBnds.opportunities.length > 0);
  assert.equal(portBnds.rulesStatus.configured, true);

  const portUs = evaluatePortfolio(sample.courses, {
    gpaRules: GPA_RULE_TEMPLATES.us_40,
    useWeightedGpa: true,
    targetGpa: 4.3,
  });
  assert.ok(portUs.weightedGpa > portUs.unweightedGpa);
});

test('diffSnapshots detects overall change, category graded, new grade, new comment and status change', () => {
  const prev = {
    courses: [{ id: '1', name: 'AP Chem', overallPercent: 97.0, categories: [{ name: 'Quizzes', weight: 5, average: null }] }],
    tasks: [
      { id: 't1', title: 'Lab 1', courseId: '1', status: 'submitted', statusText: 'Not Assessed Yet', score: null, maxScore: 20, teacherComment: '', dueDate: '2026-12-21T00:00:00Z' },
    ],
  };
  const next = {
    courses: [{ id: '1', name: 'AP Chem', overallPercent: 94.0, categories: [{ name: 'Quizzes', weight: 5, average: 95 }] }],
    tasks: [
      { id: 't1', title: 'Lab 1', courseId: '1', status: 'graded', statusText: '19/20', score: 19, maxScore: 20, teacherComment: 'Clear error analysis!', dueDate: '2026-12-21T00:00:00Z' },
      { id: 't2', title: 'Review', courseId: '1', status: 'upcoming', score: null, maxScore: 100, dueDate: '2026-12-30T00:00:00Z' },
    ],
  };
  assert.equal(isNotAssessed(prev.tasks[0]), true);
  assert.equal(classifyTaskBucket(prev.tasks[0]), 'done');

  const evs = diffSnapshots(prev, next);
  const types = new Set(evs.map((e) => e.type));
  assert.ok(types.has('course_overall_changed'));
  assert.ok(types.has('category_graded'));
  assert.ok(types.has('new_grade'));
  assert.ok(types.has('new_comment'));
  assert.ok(types.has('task_status_changed'));
  assert.ok(types.has('new_task'));
});

test('Collector parser handles non-table flex/grid Task Category Averages with standalone dash and truncated tooltip', () => {
  const bundled = fs.readFileSync(path.resolve('extension/content.js'), 'utf8');
  const makeEl = ({ tag = 'DIV', text = '', title = '', cls = '', children = [] }) => {
    const el = {
      tagName: tag,
      className: cls,
      textContent: text,
      children,
      parentElement: null,
      getAttribute: (k) => (k === 'title' ? title : ''),
      querySelectorAll: (sel) => {
        if (sel === 'tr' || sel === 'td, th') return [];
        const all = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            all.push(ch);
            walk(ch);
          }
        };
        walk(el);
        if (sel.includes('[class*="row"]') || sel === 'li') {
          return all.filter((n) => /row/i.test(n.className || '') || n.tagName === 'LI');
        }
        return all;
      },
      querySelector: () => null,
    };
    for (const ch of children) ch.parentElement = el;
    return el;
  };

  const heading = makeEl({ tag: 'H4', text: 'Task Category Averages' });
  const r0 = makeEl({
    cls: 'cat-row',
    children: [makeEl({ text: 'Overall' }), makeEl({ text: 'A+ (94.00%)' })],
  });
  const r1 = makeEl({
    cls: 'cat-row',
    children: [
      makeEl({ text: 'Labs or Assessments (Major...', title: 'Labs or Assessments (Majors) (20%)' }),
      makeEl({ text: 'A+ (96.00%)' }),
    ],
  });
  const r2 = makeEl({
    cls: 'cat-row',
    children: [makeEl({ text: 'Tests (Majors) (30%)' }), makeEl({ text: 'A- (89.50%)' })],
  });
  const r3 = makeEl({
    cls: 'cat-row',
    children: [makeEl({ text: 'Final Exam (20%)' }), makeEl({ text: '-' })],
  });
  const card = makeEl({ cls: 'details-card', children: [heading, r0, r1, r2, r3] });
  const mockDoc = {
    body: card,
    querySelectorAll: (sel) => {
      if (sel.includes('h1') || sel.includes('div')) return [card, heading, r0, r1, r2, r3];
      return [];
    },
    querySelector: () => null,
  };

  const marker = '/* ==================== 极简克制的页内胶囊按钮 ==================== */';
  const idx = bundled.indexOf(marker);
  assert.ok(idx > 0, 'Expected collector section marker');
  const scriptSrc = `${bundled.slice(0, idx)}\nthis.__parseCats = parseTaskCategoryAverages;\n})();`;
  const ctx = {
    console,
    URL,
    Date,
    RegExp,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Math,
    JSON,
    location: { origin: 'https://bnds.managebac.cn', pathname: '/student/classes/10000101/core_tasks', href: 'https://bnds.managebac.cn/student/classes/10000101/core_tasks', hash: '' },
    document: mockDoc,
    chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: () => {} } },
  };
  vm.runInNewContext(scriptSrc, ctx);
  const parsed = ctx.__parseCats(mockDoc);
  assert.equal(parsed.overallLetter, 'A+');
  assert.equal(parsed.overallPercent, 94);
  assert.equal(parsed.categories.length, 3);
  assert.equal(parsed.categories[0].name, 'Labs or Assessments (Majors)');
  assert.equal(parsed.categories[0].weight, 20);
  assert.equal(parsed.categories[0].average, 96);
  assert.equal(parsed.categories[1].letter, 'A-');
  assert.equal(parsed.categories[2].name, 'Final Exam');
  assert.equal(parsed.categories[2].weight, 20);
  assert.equal(parsed.categories[2].average, null);
});

test('LocalStore & HTTP server v0.3.0: health, gpa-rules GET/PUT, syncReport, SSE stream, sample->live', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-test-'));
  const server = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const sseAbort = new AbortController();
  let sseText = '';
  const ssePromise = (async () => {
    const resp = await fetch(`${base}/api/stream`, { signal: sseAbort.signal });
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseText += decoder.decode(value, { stream: true });
      if (sseText.includes('"reason":"sync"')) break;
    }
  })().catch(() => {});

  try {
    await new Promise((r) => setTimeout(r, 80));

    const h = await (await fetch(`${base}/api/health`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.version, '0.3.0');
    assert.equal(h.source, 'empty');

    const initSt = await (await fetch(`${base}/api/state`)).json();
    assert.equal(initSt.settings.gpaRulesCompleted, false);

    const putBlank = await (await fetch(`${base}/api/gpa-rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(GPA_RULE_TEMPLATES.blank_custom),
    })).json();
    assert.equal(putBlank.ok, true);
    const rulesNow = await (await fetch(`${base}/api/gpa-rules`)).json();
    assert.equal(rulesNow.gpaRules.bands[0].minPercent, null);
    const afterBlankSt = await (await fetch(`${base}/api/state`)).json();
    assert.equal(afterBlankSt.settings.gpaRulesCompleted, false);

    await fetch(`${base}/api/gpa-rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(GPA_RULE_TEMPLATES.bnds_ref_43),
    });
    const afterValidSt = await (await fetch(`${base}/api/state`)).json();
    assert.equal(afterValidSt.settings.gpaRulesCompleted, true);

    await fetch(`${base}/api/sample`, { method: 'POST' });
    const payload = {
      ...createSamplePreviewDataset(),
      syncReport: {
        syncedAt: new Date().toISOString(),
        mode: 'fetch',
        totalCourses: 9,
        coursesWithCategories: 9,
        coursesWithOverall: 9,
        totalTasks: 6,
        perCourse: [],
        warnings: [],
      },
    };
    const syncRes = await (await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })).json();
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.courseCount, 9);
    assert.equal(syncRes.newEventsCount, 0);

    const st = await (await fetch(`${base}/api/state`)).json();
    assert.equal(st.dataset.source, 'live');
    assert.equal(st.settings.theme, 'light');
    assert.equal(st.snapshots.length, 1);
    assert.equal(st.profiles.length, PROFILES.length);
    assert.ok(st.gpaRuleTemplates.blank_custom);
    assert.equal(st.lastSyncReport.mode, 'fetch');

    const appJsSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
    const tabMetaPos = appJsSrc.indexOf('const TAB_META =');
    const uiPos = appJsSrc.indexOf('const ui =');
    assert.ok(tabMetaPos > 0 && uiPos > 0 && tabMetaPos < uiPos, 'TAB_META must be declared before ui to avoid TDZ ReferenceError');

    await Promise.race([ssePromise, new Promise((r) => setTimeout(r, 500))]);
    assert.ok(sseText.includes('event: state_updated'), 'SSE should emit state_updated');

    const ics = await (await fetch(`${base}/api/export.ics`)).text();
    assert.ok(ics.includes('BEGIN:VCALENDAR'));
  } finally {
    sseAbort.abort();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('schedule and iCal helpers work cleanly', () => {
  const sample = createSamplePreviewDataset();
  const mon = new Date(2026, 11, 21, 8, 15, 0);
  const res = resolveClassNow(sample.timetable, BNDS_AP_NEWUI_PROFILE.bellSchedule, mon);
  assert.equal(res.current?.courseName, 'AP Chemistry 10');
  assert.equal(res.next?.courseName, 'AP Calculus BC 10');
  assert.ok(exportTasksToIcs(sample.tasks).includes('VEVENT'));
});
