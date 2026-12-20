import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BNDS_AP_NEWUI_PROFILE } from '../profiles/bnds-ap-newui.js';
import { PROFILES } from '../profiles/index.js';
import { evaluateCourse, evaluatePortfolio, normalizeCategories } from '../shared/grading.js';
import { diffSnapshots } from '../shared/diff.js';
import { resolveClassNow } from '../shared/schedule.js';
import { exportTasksToIcs } from '../shared/ical.js';
import { createSamplePreviewDataset } from '../shared/sample-data.js';
import { LocalStore } from '../server/store.mjs';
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

  const art = BNDS_AP_NEWUI_PROFILE.classifyCourse('Visual Art 10 - DD00VA01 (Grade 10)');
  assert.equal(art.track, 'dd');

  const chi = BNDS_AP_NEWUI_PROFILE.classifyCourse('Chinese - CNCC00CHI01 (Grade 10)');
  assert.equal(chi.track, 'cncc');

  const pe = BNDS_AP_NEWUI_PROFILE.classifyCourse('PE - CNCC00PE01 (Grade 10)');
  assert.equal(pe.track, 'cncc');
  assert.equal(pe.includeInGpa, false);
});

test('AP Chemistry Task Category Averages infers missing weight and matches official average', () => {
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

  // (96*20 + 91*30 + 96.5*20) / 70 = 6580 / 70 = 94.00%
  const ev = evaluateCourse(
    { id: '10000101', name: 'AP Chemistry 10', track: 'ap', overallPercent: 94.0, overallLetter: 'A', categories: cats },
    { gradingScale: BNDS_AP_NEWUI_PROFILE.gradingScale },
    {},
  );
  assert.equal(ev.earnedWeight, 70);
  assert.equal(ev.currentPercent, 94.0);
  assert.equal(ev.matchesOfficial, true);
  assert.equal(ev.finalCategoryName, 'Final Exam');
  assert.equal(ev.finalWeight, 20);
  assert.equal(ev.otherUngradedCats.length, 2); // Quizzes + Participation
  // With Quizzes & Participation assumed at 94%, reaching A+ (95%) requires 99% on final (stretch!)
  const reqAPlus = ev.targetMatrix.find((m) => m.label === 'A+');
  assert.equal(reqAPlus.requiredPercent, 99);
  assert.equal(reqAPlus.status, 'stretch');
});

test('evaluatePortfolio excludes PE from GPA and computes weighted > unweighted', () => {
  const sample = createSamplePreviewDataset();
  const port = evaluatePortfolio(sample.courses, {
    gradingScale: BNDS_AP_NEWUI_PROFILE.gradingScale,
    useWeightedGpa: true,
    targetGpa: 4.3,
  });
  assert.equal(port.totalCredits, 8); // 9 courses minus PE
  assert.ok(port.weightedGpa > port.unweightedGpa);
  assert.ok(port.opportunities.length > 0);
});

test('diffSnapshots detects overall change, newly graded category and new task', () => {
  const prev = {
    courses: [{ id: '1', name: 'AP Chem', overallPercent: 97.0, categories: [{ name: 'Quizzes', weight: 5, average: null }] }],
    tasks: [{ id: 't1', title: 'Lab 1', courseId: '1', score: null, maxScore: 20, dueDate: '2026-12-21T00:00:00Z' }],
  };
  const next = {
    courses: [{ id: '1', name: 'AP Chem', overallPercent: 94.0, categories: [{ name: 'Quizzes', weight: 5, average: 95 }] }],
    tasks: [
      { id: 't1', title: 'Lab 1', courseId: '1', score: 19, maxScore: 20, dueDate: '2026-12-21T00:00:00Z' },
      { id: 't2', title: 'Review', courseId: '1', score: null, maxScore: 100, dueDate: '2026-12-30T00:00:00Z' },
    ],
  };
  const evs = diffSnapshots(prev, next);
  const types = new Set(evs.map((e) => e.type));
  assert.ok(types.has('course_overall_changed'));
  assert.ok(types.has('category_graded'));
  assert.ok(types.has('new_grade'));
  assert.ok(types.has('new_task'));
});

test('LocalStore and HTTP server API work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-test-'));
  const server = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const h = await (await fetch(`${base}/api/health`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.source, 'empty');

    const syncRes = await (await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(createSamplePreviewDataset()),
    })).json();
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.courseCount, 9);

    const st = await (await fetch(`${base}/api/state`)).json();
    assert.equal(st.dataset.source, 'live');
    assert.equal(st.snapshots.length, 1);
    assert.equal(st.profiles.length, PROFILES.length);

    const ics = await (await fetch(`${base}/api/export.ics`)).text();
    assert.ok(ics.includes('BEGIN:VCALENDAR'));

    const homeHtml = await (await fetch(`${base}/`)).text();
    assert.ok(homeHtml.includes('ManageBac+'));
  } finally {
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
