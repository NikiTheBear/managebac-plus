import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { BNDS_AP_NEWUI_PROFILE } from '../profiles/bnds-ap-newui.js';
import { GPA_RULE_TEMPLATES, PROFILES } from '../profiles/index.js';
import {
  classifyCategoryGroup,
  computeWeightedPoint,
  effectiveBandThreshold,
  evaluateCourse,
  evaluatePortfolio,
  getSortedBands,
  isRulesConfigured,
  normalizeCategories,
  roundWithMode,
  scoreToBand,
  shouldExcludeCourse,
} from '../shared/grading.js';
import { classifyTaskBucket, diffSnapshots, isNotAssessed } from '../shared/diff.js';
import { buildWeekTimetable, parseRichTimetableSlot, resolveClassNow } from '../shared/schedule.js';
import { exportTasksToIcs, parseIcsToTimetable } from '../shared/ical.js';
import { createSamplePreviewDataset } from '../shared/sample-data.js';
import { createAppServer } from '../server/index.mjs';
import { LocalStore, toLocalDayKey } from '../server/store.mjs';
import { StoreCore, createDefaultDb, dispatchApiRequest, normalizeGpaRules } from '../shared/store-core.js';
import { buildTaskGradeHistory } from '../shared/trends.js';
import { buildLaunchdPlist, buildWindowsStartupVbs, isMacTccProtectedDir } from '../scripts/autostart.mjs';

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

test('Major / Minor category groups are recognised for AP, A-Level and IB and saved in snapshots', () => {
  assert.equal(classifyCategoryGroup('Labs or Assessments (Majors)'), 'major');
  assert.equal(classifyCategoryGroup('Homework & Classwork (Minors)'), 'minor');
  assert.equal(classifyCategoryGroup('Final Exam'), '');

  const course = {
    id: 'group_test',
    name: 'AP Test Course',
    track: 'ap',
    overallPercent: 94,
    categories: [
      { id: 'tests', name: 'Tests (Majors)', weight: 50, average: 80 },
      { id: 'hw', name: 'Homework (Minors)', weight: 50, average: 90 },
    ],
  };
  const bndsResult = evaluateCourse(course, {
    profileId: 'bnds-ap-newui',
    gpaRules: GPA_RULE_TEMPLATES.bnds_ref_43,
    courseOverrides: {},
  }, {});
  assert.equal(bndsResult.categoryGroups.major.percent, 80);
  assert.equal(bndsResult.categoryGroups.minor.percent, 90);

  for (const profileId of ['alevel-classic', 'ibdp-newui']) {
    const profile = PROFILES.find((p) => p.id === profileId);
    const result = evaluateCourse({ ...course, track: profileId === 'ibdp-newui' ? 'ib_hl' : 'alevel' }, {
      profileId,
      gpaRules: profile.defaultGpaRules,
    }, {});
    assert.equal(result.categoryGroups.major.percent, 80);
    assert.equal(result.categoryGroups.minor.percent, 90);
  }

  const store = new StoreCore();
  store.db.settings = {
    ...store.db.settings,
    profileId: 'bnds-ap-newui',
    gpaRules: GPA_RULE_TEMPLATES.bnds_ref_43,
    courseOverrides: {},
  };
  store.db.dataset = { ...store.db.dataset, source: 'live', courses: [course] };
  store.recalculateLatestSnapshot();
  const snapshot = store.db.snapshots.at(-1);
  assert.equal(snapshot.courseGroups.group_test.major.percent, 80);
  assert.equal(snapshot.courseGroups.group_test.major.unweightedGpa, 3.5);
  assert.equal(snapshot.courseGroups.group_test.minor.percent, 90);
  assert.equal(snapshot.courseGroups.group_test.minor.unweightedGpa, 4);
});

test('Graded task dates reconstruct multi-day course and Major / Minor history', () => {
  const settings = {
    profileId: 'bnds-ap-newui',
    gpaRules: GPA_RULE_TEMPLATES.bnds_ref_43,
    courseOverrides: {},
  };
  const course = {
    id: 'trend_course',
    name: 'Trend Course',
    track: 'ap',
    categories: [
      { id: 'tests', name: 'Tests (Majors)', weight: 50, average: 90 },
      { id: 'hw', name: 'Homework (Minors)', weight: 50, average: 80 },
    ],
  };
  const result = evaluateCourse(course, settings, {});
  const history = buildTaskGradeHistory([result], [
    { id: 't1', courseId: 'trend_course', categoryName: 'Tests (Majors)', score: 80, maxScore: 100, dueDate: '2026-10-01' },
    { id: 't2', courseId: 'trend_course', categoryName: 'Homework (Minors)', score: 40, maxScore: 50, dueDate: '2026-10-05' },
    { id: 't3', courseId: 'trend_course', categoryName: 'Tests (Majors)', score: 100, maxScore: 100, dueDate: '2026-10-10' },
    { id: 't4', courseId: 'trend_course', categoryName: 'Tests (Majors)', gradeLabel: 'A', dueDate: '2026-10-15' },
    { id: 't5', courseId: 'trend_course', categoryName: 'Tests (Majors)', score: 0, maxScore: 100, status: 'upcoming', statusText: 'Not Assessed Yet', dueDate: '2026-10-20' },
    { id: 't6', courseId: 'trend_course', categoryName: 'Tests (Majors)', score: 0, maxScore: 100, status: 'missing', statusText: 'Missing', dueDate: '2026-10-21' },
    { id: 't7', courseId: 'trend_course', categoryName: 'Tests (Majors)', score: 0, maxScore: 100, status: 'submitted', statusText: 'Not Assessed Yet', dueDate: '2026-10-22' },
  ], settings);
  const points = history.trend_course.points;
  assert.deepEqual(points.map((point) => point.dayKey), ['2026-10-01', '2026-10-05', '2026-10-10', '2026-10-15']);
  assert.equal(points[0].percent, 80);
  assert.equal(points[1].percent, 80);
  assert.equal(points[2].percent, 85);
  assert.equal(points[3].percent, 85);
  assert.equal(points[2].major.percent, 90);
  assert.equal(points[2].minor.percent, 80);
  assert.equal(points[2].major.weightedGpa, 4);

  const ibProfile = PROFILES.find((profile) => profile.id === 'ibdp-newui');
  const ibSettings = { profileId: ibProfile.id, gpaRules: ibProfile.defaultGpaRules };
  const ibCourse = {
    id: 'ib_course',
    name: 'IB Chemistry HL',
    track: 'ib_hl',
    categories: [{ id: 'tests', name: 'Tests (Majors)', weight: 100, average: 72 }],
  };
  const ibResult = evaluateCourse(ibCourse, ibSettings, {});
  const ibHistory = buildTaskGradeHistory([ibResult], [
    { id: 'ib1', courseId: 'ib_course', categoryName: 'Tests (Majors)', gradeLabel: '5', dueDate: '2026-10-01' },
    { id: 'ib2', courseId: 'ib_course', categoryName: 'Tests (Majors)', gradeLabel: '6', dueDate: '2026-11-01' },
  ], ibSettings);
  const ibPoints = ibHistory.ib_course.points;
  assert.equal(ibPoints.length, 2);
  assert.equal(ibPoints[0].major.percent, 66);
  assert.equal(ibPoints[1].major.percent, 72);

  const mixedCourse = {
    id: 'mixed_course',
    name: 'Mixed Category Course',
    track: 'ap',
    categories: [
      { id: 'major', name: 'Tests (Majors)', weight: 50, average: 90 },
      { id: 'minor', name: 'Homework (Minors)', weight: 50, average: 70 },
    ],
  };
  const mixedResult = evaluateCourse(mixedCourse, settings, {});
  const mixedHistory = buildTaskGradeHistory([mixedResult], [
    { id: 'mixed1', courseId: 'mixed_course', categoryName: 'Tests (Majors)', score: 80, maxScore: 100, status: 'graded', dueDate: '2026-10-01' },
  ], settings);
  const mixedPoint = mixedHistory.mixed_course.points[0];
  assert.equal(mixedPoint.percent, 80);
  assert.equal(mixedPoint.major.percent, 90);
  assert.equal(mixedPoint.minor.percent, 70);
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

test('CNCC 2026–2027 scale uses official thresholds, A*–F labels and independent GPA values', () => {
  const rules = GPA_RULE_TEMPLATES.bnds_ref_43;
  assert.equal(rules.trackScales.cncc.roundToIntegerAtHalf, false);
  const expected = [
    [100, 'A*', 4.3], [94.5, 'A*', 4.3], [94.49, 'A', 4.15], [89.5, 'A', 4.15],
    [89.49, 'A-', 4.0], [84.5, 'A-', 4.0], [84.49, 'B', 3.0], [69.5, 'B', 3.0],
    [69.49, 'C', 2.0], [59.5, 'C', 2.0], [59.49, 'F', 0], [0, 'F', 0],
  ];
  for (const [percent, label, gpa] of expected) {
    const band = scoreToBand(percent, rules, 'cncc');
    assert.equal(band.label, label, String(percent));
    assert.equal(band.unweightedGpa, gpa, String(percent));
  }
  assert.deepEqual(
    getSortedBands(rules, 'cncc').map((b) => [b.label, b.minPercent, b.unweightedGpa]),
    [['A*', 94.5, 4.3], ['A', 89.5, 4.15], ['A-', 84.5, 4.0], ['B', 69.5, 3.0], ['C', 59.5, 2.0], ['F', 0, 0]],
  );
  // CNCC boundaries are exact halves; do not subtract the AP .5 rounding offset.
  assert.equal(effectiveBandThreshold(94.5, rules, 'cncc'), 94.5);
  assert.equal(effectiveBandThreshold(95, rules, 'ap'), 94.5);
  // AP / PreAP / DD keep the shared 4.3 scale.
  assert.equal(scoreToBand(94.5, rules, 'ap').label, 'A+');
  assert.equal(scoreToBand(94.5, rules, 'ap').unweightedGpa, 4.3);
  assert.equal(scoreToBand(89.5, rules, 'ap').unweightedGpa, 4.0);
  assert.equal(scoreToBand(84.5, rules, 'ap').unweightedGpa, 3.75);
  // Templates without a track scale (e.g. US 4.0) still fall back to the shared table.
  assert.equal(scoreToBand(95, GPA_RULE_TEMPLATES.us_40, 'cncc').unweightedGpa, 4.0);
  assert.equal(scoreToBand(95, GPA_RULE_TEMPLATES.us_40, 'cncc').label, 'A');
});

test('CNCC courses use the 2026–2027 CNCC scale for percent, letter, targets and snapshots', () => {
  const settings = {
    profileId: 'bnds-ap-newui',
    gpaRules: structuredClone(GPA_RULE_TEMPLATES.bnds_ref_43),
    courseOverrides: {},
  };

  const byPercent = evaluateCourse({
    id: 'cncc-1', name: 'Chinese', code: 'CNCC00CHI01', track: 'cncc', overallPercent: 91.5,
    categories: [
      { id: 'tests', name: 'Tests (Majors)', weight: 60, average: 91.5 },
      { id: 'final', name: 'Final Exam (Majors)', weight: 40, average: null },
    ],
  }, settings, {});
  assert.equal(byPercent.currentBand.label, 'A');
  assert.equal(byPercent.unweightedPoint, 4.15);
  assert.equal(byPercent.weightedPoint, 4.15);
  assert.equal(byPercent.targetLabel, 'A*');
  assert.deepEqual(
    byPercent.targetMatrix.map((row) => [row.label, row.minPercent, row.effectiveThreshold]),
    [['A*', 94.5, 94.5], ['A', 89.5, 89.5], ['A-', 84.5, 84.5], ['B', 69.5, 69.5], ['C', 59.5, 59.5]],
  );
  // 91.5 × 60% = 54.9 → A*: (94.5 − 54.9) / 0.4 = 99; A: (89.5 − 54.9) / 0.4 = 86.5
  assert.equal(byPercent.reqForTarget.requiredPercent, 99);
  assert.equal(byPercent.targetMatrix.find((row) => row.label === 'A').requiredPercent, 86.5);

  const byLetter = evaluateCourse({ id: 'cncc-2', name: 'History', track: 'cncc', overallLetter: 'A*' }, settings, {});
  assert.equal(byLetter.currentBand.label, 'A*');
  assert.equal(byLetter.unweightedPoint, 4.3);
  assert.equal(byLetter.gradeSource, 'reported');

  const byManual = evaluateCourse({
    id: 'cncc-3', name: 'Politics', track: 'cncc', overallLetter: 'B',
  }, { ...settings, courseOverrides: { 'cncc-3': { gradeLabel: 'C' } } }, {});
  assert.equal(byManual.gradeSource, 'manual');
  assert.equal(byManual.currentBand.label, 'C');
  assert.equal(byManual.unweightedPoint, 2);

  const store = new StoreCore();
  store.db.settings = { ...store.db.settings, ...settings };
  store.db.dataset = {
    ...store.db.dataset,
    source: 'live',
    courses: [{
      id: 'cncc-4', name: 'Geography', code: 'CNCC00GEO01', track: 'cncc',
      categories: [
        { id: 'major', name: 'Tests (Majors)', weight: 50, average: 92 },
        { id: 'minor', name: 'Homework (Minors)', weight: 50, average: 85 },
      ],
    }],
  };
  store.recalculateLatestSnapshot();
  const snapshot = store.db.snapshots.at(-1);
  assert.equal(snapshot.courseGroups['cncc-4'].major.label, 'A');
  assert.equal(snapshot.courseGroups['cncc-4'].major.unweightedGpa, 4.15);
  assert.equal(snapshot.courseGroups['cncc-4'].minor.label, 'A-');
  assert.equal(snapshot.courseGroups['cncc-4'].minor.unweightedGpa, 4);
  // Overall 88.5% (92 × 50% + 85 × 50%) → A- (4.0) on the CNCC scale.
  assert.equal(snapshot.unweightedGpa, 4);
});

test('CNCC track scale persists in gpaRules, upgrades legacy saved rules and respects edits', () => {
  const base = GPA_RULE_TEMPLATES.bnds_ref_43;
  const legacy = structuredClone(base);
  delete legacy.trackScales;
  const upgraded = normalizeGpaRules(legacy, base);
  assert.equal(upgraded.trackScales.cncc.roundToIntegerAtHalf, false);
  assert.deepEqual(upgraded.trackScales.cncc.bands.map((b) => b.label), ['A*', 'A', 'A-', 'B', 'C', 'F']);

  const edited = structuredClone(base);
  edited.trackScales.cncc.bands.find((b) => b.label === 'A').unweightedGpa = 4.2;
  const saved = normalizeGpaRules(edited, base);
  assert.equal(saved.trackScales.cncc.bands.find((b) => b.label === 'A').unweightedGpa, 4.2);
  assert.equal(
    evaluateCourse({ id: 'x', name: 'Chinese', track: 'cncc', overallPercent: 92 }, { gpaRules: saved }, {}).unweightedPoint,
    4.2,
  );
  assert.deepEqual(normalizeGpaRules({ ...base, trackScales: {} }, base).trackScales, {});
  // Switching to another template (e.g. US 4.0) must not inherit via the BNDS fallback.
  assert.deepEqual(normalizeGpaRules(GPA_RULE_TEMPLATES.us_40, base).trackScales, {});
  const legacyUs = structuredClone(GPA_RULE_TEMPLATES.us_40);
  delete legacyUs.trackScales;
  assert.deepEqual(normalizeGpaRules(legacyUs, base).trackScales, {});

  const legacyDb = createDefaultDb();
  legacyDb.settings.gpaRules = legacy;
  legacyDb.dataset = {
    ...legacyDb.dataset,
    source: 'live',
    courses: [{ id: 'cncc-old', name: 'Chinese', code: 'CNCC00CHI01', track: 'cncc', overallPercent: 91.5 }],
  };
  const loaded = new StoreCore({ initialDb: legacyDb });
  assert.ok(loaded.db.settings.gpaRules.trackScales?.cncc);
  loaded.recalculateLatestSnapshot();
  assert.equal(loaded.db.snapshots.at(-1).unweightedGpa, 4.15);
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
  const fixedNow = new Date('2026-12-20T12:00:00Z');
  assert.equal(isNotAssessed(prev.tasks[0]), true);
  // Future "Not Assessed Yet" (even if marked submitted) stays active in DDL radar
  assert.equal(classifyTaskBucket(prev.tasks[0], {}, fixedNow), 'today');
  assert.equal(
    classifyTaskBucket({ ...prev.tasks[0], dueDate: '2026-12-25T15:00:00Z' }, {}, fixedNow),
    'week',
  );
  // Past "Not Assessed Yet" marked submitted stays done
  assert.equal(
    classifyTaskBucket({ ...prev.tasks[0], dueDate: '2026-12-10T15:00:00Z' }, {}, fixedNow),
    'done',
  );

  const evs = diffSnapshots(prev, next, fixedNow);
  const types = new Set(evs.map((e) => e.type));
  assert.ok(types.has('course_overall_changed'));
  assert.ok(types.has('category_graded'));
  assert.ok(types.has('new_grade'));
  assert.ok(types.has('new_comment'));
  assert.ok(types.has('task_status_changed'));
  assert.ok(types.has('new_task'));
  assert.equal(evs.find((e) => e.type === 'course_overall_changed').category, 'grade');
  assert.equal(evs.find((e) => e.type === 'new_task').category, 'ddl');

  // Bulk new_task flood (>8) and noisy Not Assessed Yet status flips are suppressed
  const manyTasks = Array.from({ length: 12 }, (_, i) => ({
    id: `bulk-${i}`,
    title: `Task ${i}`,
    courseId: '1',
    status: 'upcoming',
    dueDate: '2026-12-28T00:00:00Z',
  }));
  const floodEvs = diffSnapshots(
    { courses: prev.courses, tasks: [{ id: 'na1', title: 'Essay', courseId: '1', status: 'submitted', statusText: 'Not Assessed Yet', dueDate: '2026-12-28T00:00:00Z' }] },
    { courses: prev.courses, tasks: [{ id: 'na1', title: 'Essay', courseId: '1', status: 'upcoming', statusText: 'Not Assessed Yet', dueDate: '2026-12-28T00:00:00Z' }, ...manyTasks] },
    fixedNow,
  );
  assert.equal(floodEvs.filter((e) => e.type === 'new_task').length, 0);
  assert.equal(floodEvs.filter((e) => e.type === 'task_status_changed').length, 0);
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
    for (let i = 0; i < children.length; i++) {
      children[i].parentElement = el;
      children[i].previousElementSibling = i > 0 ? children[i - 1] : null;
    }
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
    assert.equal(h.version, JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8')).version);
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

test('v0.4.0 parser: spaceless Dec21/Sep30 badges, skips Submit Coursework, keeps future Not Assessed Yet upcoming', () => {
  const bundled = fs.readFileSync(path.resolve('extension/content.js'), 'utf8');
  const marker = '/* ==================== 极简克制的页内胶囊按钮 ==================== */';
  const idx = bundled.indexOf(marker);
  assert.ok(idx > 0);
  const scriptSrc = `${bundled.slice(0, idx)}\nthis.__parseBadge = parseMonthDayBadge;\nthis.__parseTasks = parseCoreTasks;\n})();`;

  const makeNode = ({ tag = 'DIV', text = '', href = '', cls = '', children = [] }) => {
    const node = {
      tagName: tag,
      className: cls,
      textContent: text,
      children,
      parentElement: null,
      getAttribute: (k) => (k === 'href' ? href : ''),
      matches: (sel) => {
        if (sel.includes('a[href')) return tag === 'A' && href.includes('/core_tasks/');
        return false;
      },
      closest: (sel) => {
        let cur = node;
        while (cur) {
          if (sel.includes('core-task') && /task-card/.test(cur.className || '')) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll: (sel) => {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        if (sel.includes('a[href*="/core_tasks/"]')) {
          return out.filter((n) => n.tagName === 'A' && n.getAttribute('href').includes('/core_tasks/'));
        }
        if (sel.includes('badge') || sel.includes('pill') || sel.includes('tag') || sel.includes('chip')) {
          return out.filter((n) => /(badge|pill|tag|chip)/i.test(n.className || ''));
        }
        if (sel.includes('status') || sel.includes('grade') || sel.includes('score')) {
          return out.filter((n) => /(status|grade|score|mark)/i.test(n.className || ''));
        }
        if (sel === 'h1, h2, h3, h4, h5, h6') {
          return out.filter((n) => /^H[1-6]$/.test(n.tagName));
        }
        return [];
      },
      querySelector: (sel) => node.querySelectorAll(sel)[0] || null,
    };
    for (const ch of children) ch.parentElement = node;
    return node;
  };

  const futureBadge = 'Dec25';
  const card1 = makeNode({
    cls: 'task-card',
    children: [
      makeNode({ tag: 'SPAN', cls: 'badge', text: futureBadge }),
      makeNode({ tag: 'SPAN', cls: 'tag', text: 'Quizzes' }),
      makeNode({ tag: 'A', href: '/student/classes/10000101/core_tasks/5001', text: 'Unit Quiz 4' }),
      makeNode({ tag: 'SPAN', cls: 'status', text: 'Not Assessed Yet' }),
      makeNode({ tag: 'A', href: '/student/classes/10000101/core_tasks/5001', text: 'Submit Coursework' }),
    ],
  });
  const cardDup = makeNode({
    cls: 'task-card',
    children: [
      makeNode({ tag: 'SPAN', cls: 'badge', text: 'Dec25' }),
      makeNode({ tag: 'A', href: '/student/classes/10000101/core_tasks/5002', text: 'Unit Quiz 4' }),
      makeNode({ tag: 'SPAN', cls: 'status', text: 'Not Assessed Yet' }),
    ],
  });
  const mockDoc = makeNode({ tag: 'BODY', children: [card1, cardDup] });

  // 任务徽章使用学校所在的本地日历日。当地 23:59 转成 UTC 后可能已经是次日。
  class BadgeDate extends Date {
    static now() { return new Date(2026, 11, 21, 10).getTime(); }
    constructor(...args) { super(...(args.length ? args : [BadgeDate.now()])); }
  }
  const ctx = {
    console, URL, Date: BadgeDate, RegExp, Map, Set, Array, Object, String, Number, Math, JSON,
    location: { origin: 'https://bnds.managebac.cn', pathname: '/student/classes/10000101/core_tasks', href: 'https://bnds.managebac.cn/student/classes/10000101/core_tasks', hash: '' },
    document: mockDoc,
    chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: () => {} } },
  };
  vm.runInNewContext(scriptSrc, ctx);

  const dec21 = ctx.__parseBadge('Dec21');
  const sep30 = ctx.__parseBadge('Sep30');
  assert.equal(toLocalDayKey(dec21), '2026-12-21');
  assert.equal(toLocalDayKey(sep30), '2026-09-30');
  assert.equal(ctx.__parseBadge('Dec99'), null);

  const tasks = ctx.__parseTasks(mockDoc, 'https://bnds.managebac.cn', '10000101');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, 'Unit Quiz 4');
  assert.equal(tasks[0].categoryName, 'Quizzes');
  assert.equal(tasks[0].status, 'upcoming');
  assert.equal(toLocalDayKey(tasks[0].dueDate), '2026-12-25');
});

test('v0.4.0 LocalStore: daily snapshot dedupe, unweighted unification & self-healing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-heal-'));
  const dbPath = path.join(tmpDir, 'db.json');
  try {
    const now = new Date();
    const todayKey = toLocalDayKey(now);
    const futureDate = new Date(now.getTime() + 3 * 86400000);
    const futureMonthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const futureBadge = `${futureMonthNames[futureDate.getMonth()]}${futureDate.getDate()}`;
    const earlierToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0).toISOString();
    const laterToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 11, 30, 0).toISOString();

    const dirtyDb = {
      version: 2,
      profileId: 'bnds-ap-newui',
      dataset: {
        source: 'live',
        syncedAt: laterToday,
        courses: [
          {
            id: 'c1',
            name: 'AP Chemistry 10',
            track: 'ap',
            includeInGpa: true,
            overallPercent: 95.5,
            overallLetter: 'A+',
            categories: [{ id: 'cat1', name: 'Tests', weight: 100, average: 95.5 }],
          },
          {
            id: 'c2',
            name: 'Self Study',
            track: 'cncc',
            includeInGpa: true,
            overallPercent: null,
            categories: [],
          },
          {
            id: 'c3',
            name: 'Grade 10 SS',
            track: 'cncc',
            includeInGpa: true,
            overallPercent: null,
            categories: [],
          },
        ],
        tasks: [
          {
            id: 'junk1',
            courseId: 'c1',
            title: 'Submit Coursework',
            status: 'submitted',
            dueDate: null,
            categoryName: '',
          },
          {
            id: 't1',
            courseId: 'c1',
            title: 'Upcoming Lab',
            status: 'submitted',
            statusText: 'Not Assessed Yet',
            dueDate: null,
            categoryName: futureBadge,
          },
        ],
        timetable: [],
      },
      snapshots: [
        { at: earlierToday, weightedGpa: 4.9, unweightedGpa: 4.3, courseOveralls: { c1: 95.0 } },
        { at: laterToday, weightedGpa: 4.8, unweightedGpa: 4.3, courseOveralls: { c1: 95.5 } },
      ],
      events: [
        ...Array.from({ length: 18 }, (_, i) => ({
          id: `nt-${i}`,
          type: 'new_task',
          at: earlierToday,
          title: `Historical Task ${i}`,
        })),
        {
          id: 'gr-1',
          type: 'course_overall_changed',
          at: laterToday,
          courseId: 'c1',
          courseName: 'AP Chemistry 10',
          from: 95.0,
          to: 95.5,
        },
      ],
      localDone: {},
      manualTasks: [],
      settings: {
        theme: 'light',
        useWeightedGpa: false,
        gpaRulesCompleted: true,
        gpaRules: structuredClone(GPA_RULE_TEMPLATES.bnds_ref_43),
        courseOverrides: {},
      },
    };
    fs.writeFileSync(dbPath, JSON.stringify(dirtyDb, null, 2));

    const store = new LocalStore(tmpDir);
    const st = store.getState();

    // Daily snapshot dedupe + unweighted unification
    assert.equal(st.snapshots.length, 1);
    assert.equal(toLocalDayKey(st.snapshots[0].at), todayKey);
    assert.equal(st.snapshots[0].weightedGpa, st.snapshots[0].unweightedGpa);

    // Junk task dropped, badge moved to dueDate & cleared from categoryName, future Not Assessed Yet -> upcoming
    assert.equal(st.dataset.tasks.length, 1);
    assert.equal(st.dataset.tasks[0].id, 't1');
    assert.equal(st.dataset.tasks[0].categoryName, '');
    assert.ok(st.dataset.tasks[0].dueDate);
    assert.equal(st.dataset.tasks[0].status, 'upcoming');

    // Non-academic courses excluded
    const selfStudy = st.dataset.courses.find((c) => c.id === 'c2');
    const gradeSs = st.dataset.courses.find((c) => c.id === 'c3');
    assert.equal(selfStudy.nonAcademic, true);
    assert.equal(selfStudy.includeInGpa, false);
    assert.equal(gradeSs.nonAcademic, true);
    assert.equal(gradeSs.includeInGpa, false);

    // Bulk new_task spam pruned while grade event preserved & tagged
    assert.equal(st.events.length, 1);
    assert.equal(st.events[0].type, 'course_overall_changed');
    assert.equal(st.events[0].category, 'grade');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.0 iCal rotating timetable parser, resolveClassNow tomorrow & buildWeekTimetable', () => {
  const sampleCourses = [
    { id: 'c_chem', name: 'AP Chemistry 10', code: 'AP00CHE01' },
    { id: 'c_math', name: 'AP Calculus BC 10', code: 'AP00CBC01' },
    { id: 'c_phys', name: 'AP Physics I', code: 'AP00PHY01' },
  ];
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'DTSTART;VALUE=DATE:20261221',
    'DTEND;VALUE=DATE:20261222',
    'SUMMARY:Winter Assembly (All Day)',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART;TZID=Asia/Shanghai:20261221T080000',
    'DTEND;TZID=Asia/Shanghai:20261221T092000',
    'SUMMARY:AP Chemistry 10 - Day 1',
    'LOCATION:Science Wing 302',
    'DESCRIPTION:Teacher: Dr. Demo',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART;TZID=Asia/Shanghai:20261222T094000',
    'DTEND;TZID=Asia/Shanghai:20261222T110000',
    'SUMMARY:AP Calculus BC 10',
    ' - Day 2',
    'LOCATION:Math Hall 205',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART;TZID=Asia/Shanghai:20261228T080000',
    'DTEND;TZID=Asia/Shanghai:20261228T092000',
    'SUMMARY:AP Physics I - Day 5',
    'LOCATION:Lab 101',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const tt = parseIcsToTimetable(ics, sampleCourses);
  assert.equal(tt.mode, 'dated');
  assert.equal(tt.datedEvents.length, 3);
  assert.equal(tt.stats.totalEvents, 4);
  assert.equal(tt.stats.timedClasses, 3);
  assert.equal(tt.datedEvents[0].courseId, 'c_chem');
  assert.equal(tt.datedEvents[0].room, 'Science Wing 302');
  assert.equal(tt.datedEvents[0].dayLabel, 'Day 1');
  // Folded line unfolded cleanly
  assert.ok(tt.datedEvents[1].courseName.includes('Calculus BC'));
  assert.equal(tt.datedEvents[1].courseId, 'c_math');
  assert.equal(tt.datedEvents[1].dayLabel, 'Day 2');

  const monMorning = new Date(2026, 11, 21, 8, 25, 0);
  const nowRes = resolveClassNow(tt, BNDS_AP_NEWUI_PROFILE.bellSchedule, monMorning);
  assert.equal(nowRes.isRotating, true);
  assert.equal(nowRes.todayDayKey, '2026-12-21');
  assert.equal(nowRes.todayDayLabel, 'Day 1');
  assert.equal(nowRes.current?.courseName, tt.datedEvents[0].courseName);
  assert.equal(nowRes.tomorrowDayKey, '2026-12-22');
  assert.equal(nowRes.tomorrow.length, 1);
  assert.equal(nowRes.tomorrow[0].room, 'Math Hall 205');

  const week0 = buildWeekTimetable(tt, BNDS_AP_NEWUI_PROFILE.bellSchedule, monMorning, 0);
  assert.equal(week0.isRotating, true);
  assert.equal(week0.days.length, 5);
  assert.equal(week0.days[0].items.length, 1);
  assert.equal(week0.days[1].items.length, 1);
  const week1 = buildWeekTimetable(tt, BNDS_AP_NEWUI_PROFILE.bellSchedule, monMorning, 1);
  assert.equal(week1.days[0].items[0].courseId, 'c_phys');
  assert.equal(week1.days[0].dayLabel, 'Day 5');
});

test('v0.5.0 HTTP timetable endpoints: POST /api/timetable/import-ics & PUT /api/timetable emit SSE', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-tt-api-'));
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
      if (sseText.includes('"reason":"timetable_edit"')) break;
    }
  })().catch(() => {});

  try {
    await new Promise((r) => setTimeout(r, 60));

    const badImport = await fetch(`${base}/api/timetable/import-ics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ icsText: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' }),
    });
    assert.equal(badImport.status, 400);

    const sampleIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'DTSTART;TZID=Asia/Shanghai:20261221T080000',
      'DTEND;TZID=Asia/Shanghai:20261221T092000',
      'SUMMARY:AP Chemistry 10 - Day 1',
      'LOCATION:Lab 201',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const goodImport = await (await fetch(`${base}/api/timetable/import-ics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ icsText: sampleIcs }),
    })).json();
    assert.equal(goodImport.ok, true);
    assert.equal(goodImport.timetable.datedEvents.length, 1);

    const manualRes = await (await fetch(`${base}/api/timetable`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'weekly',
        slots: [
          { weekday: 1, period: '1', start: '08:00', end: '09:20', courseName: 'AP Physics I', room: 'Room 401' },
        ],
      }),
    })).json();
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.timetable.source, 'manual');
    assert.equal(manualRes.timetable.slots.length, 1);

    const st = await (await fetch(`${base}/api/state`)).json();
    assert.equal(st.dataset.timetable.source, 'manual');
    assert.equal(st.dataset.timetable.slots[0].room, 'Room 401');

    await Promise.race([ssePromise, new Promise((r) => setTimeout(r, 500))]);
    assert.ok(sseText.includes('"reason":"timetable_import"'));
    assert.ok(sseText.includes('"reason":"timetable_edit"'));
  } finally {
    sseAbort.abort();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.0 parser: cross-matches courseCategories weight, detects dropbox, respects Completed heading', () => {
  const bundled = fs.readFileSync(path.resolve('extension/content.js'), 'utf8');
  const marker = '/* ==================== 极简克制的页内胶囊按钮 ==================== */';
  const idx = bundled.indexOf(marker);
  assert.ok(idx > 0);
  const scriptSrc = `${bundled.slice(0, idx)}\nthis.__parseTasks = parseCoreTasks;\n})();`;

  const makeEl = ({ tag = 'DIV', text = '', href = '', cls = '', children = [] }) => {
    const el = {
      tagName: tag,
      className: cls,
      textContent: text,
      children,
      parentElement: null,
      getAttribute: (k) => (k === 'href' ? href : ''),
      matches: (sel) => {
        if (sel.includes('a[href')) return tag === 'A' && href.includes('/core_tasks/');
        return false;
      },
      closest: (sel) => {
        let cur = el;
        while (cur) {
          if (/^H[1-6]$/.test(cur.tagName) && sel.includes('h1')) return cur;
          if (cur.tagName === 'A' && sel.includes('a')) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll: (sel) => {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        if (sel.includes('a[href*="/core_tasks/"]')) {
          return out.filter((n) => n.tagName === 'A' && n.getAttribute('href').includes('/core_tasks/'));
        }
        if (sel.includes('badge') || sel.includes('pill') || sel.includes('tag') || sel.includes('chip')) {
          return out.filter((n) => /(badge|pill|tag|chip)/i.test(n.className || ''));
        }
        if (sel.includes('status') || sel.includes('grade') || sel.includes('score')) {
          return out.filter((n) => /(status|grade|score|mark)/i.test(n.className || ''));
        }
        if (sel.includes('description') || sel.includes('notes') || sel.includes(', p')) {
          return out.filter((n) => /(description|notes)/i.test(n.className || '') || n.tagName === 'P');
        }
        if (sel === 'span, small, div, a') {
          return out.filter((n) => ['SPAN', 'SMALL', 'DIV', 'A'].includes(n.tagName));
        }
        if (sel === 'h1, h2, h3, h4') {
          return out.filter((n) => /^H[1-4]$/.test(n.tagName));
        }
        return [];
      },
      querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
    };
    for (let i = 0; i < children.length; i++) {
      children[i].parentElement = el;
      children[i].previousElementSibling = i > 0 ? children[i - 1] : null;
    }
    return el;
  };

  const courseCats = [
    { name: 'Homework & Classwork (20%)', weight: 20, average: 95 },
    { name: 'Tests (Majors) (30%)', weight: 30, average: 92 },
  ];

  const upcomingCard = makeEl({
    cls: 'task-card',
    text: 'Homework & Classwork Dec25 Unit Practice 7 Submit Coursework Not Assessed Yet',
    children: [
      makeEl({ tag: 'SPAN', cls: 'badge', text: 'Dec25' }),
      makeEl({ tag: 'SPAN', cls: 'chip', text: 'Homework & Classwork' }),
      makeEl({ tag: 'A', href: '/student/classes/10000101/core_tasks/7001', text: 'Unit Practice 7' }),
      makeEl({ tag: 'P', cls: 'description', text: 'Complete problems 1 to 10 and upload PDF.' }),
      makeEl({ tag: 'SPAN', cls: 'status', text: 'Not Assessed Yet' }),
      makeEl({ tag: 'A', href: '/student/classes/10000101/core_tasks/7001', text: 'Submit Coursework' }),
    ],
  });
  const upcomingSection = makeEl({
    cls: 'task-section',
    children: [makeEl({ tag: 'H3', text: 'Upcoming' }), upcomingCard],
  });

  const pastCard = makeEl({
    cls: 'task-card',
    text: 'Tests (Majors) Dec10 Chapter 3 Test Not Assessed Yet',
    children: [
      makeEl({ tag: 'SPAN', cls: 'badge', text: 'Dec10' }),
      makeEl({ tag: 'SPAN', cls: 'chip', text: 'Tests' }),
      makeEl({ tag: 'A', href: '/student/classes/10000101/core_tasks/7002', text: 'Chapter 3 Test' }),
      makeEl({ tag: 'SPAN', cls: 'status', text: 'Not Assessed Yet' }),
    ],
  });
  const completedSection = makeEl({
    cls: 'task-section',
    children: [makeEl({ tag: 'H3', text: 'Completed' }), pastCard],
  });

  const mockDoc = makeEl({ tag: 'BODY', children: [upcomingSection, completedSection] });
  const ctx = {
    console, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Math, JSON,
    location: { origin: 'https://bnds.managebac.cn', pathname: '/student/classes/10000101/core_tasks', href: '', hash: '' },
    document: mockDoc,
    chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: () => {} } },
  };
  vm.runInNewContext(scriptSrc, ctx);

  const tasks = ctx.__parseTasks(mockDoc, 'https://bnds.managebac.cn', '10000101', 'AP Chemistry 10', courseCats);
  assert.equal(tasks.length, 2);
  const up = tasks.find((t) => t.id === 'mb_7001');
  const past = tasks.find((t) => t.id === 'mb_7002');
  assert.equal(up.categoryName, 'Homework & Classwork');
  assert.equal(up.categoryWeight, 20);
  assert.equal(up.submissionType, 'dropbox');
  assert.equal(up.sectionHint, 'upcoming');
  assert.ok(up.description.includes('upload PDF'));
  assert.equal(past.sectionHint, 'completed');
  assert.equal(past.status, 'submitted');
  assert.equal(past.categoryWeight, 30);
});

test('v0.5.0 LocalStore: heals stale (>7d) past unassessed tasks to submitted & preserves future upcoming', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-stale-'));
  const dbPath = path.join(tmpDir, 'db.json');
  try {
    const now = new Date();
    const staleIso = new Date(now.getTime() - 15 * 86400000).toISOString();
    const futureIso = new Date(now.getTime() + 3 * 86400000).toISOString();
    const db = {
      version: 2,
      profileId: 'bnds-ap-newui',
      dataset: {
        source: 'live',
        syncedAt: now.toISOString(),
        courses: [
          {
            id: 'c1',
            name: 'AP Chemistry 10',
            track: 'ap',
            includeInGpa: true,
            overallPercent: 95,
            categories: [{ id: 'hw', name: 'Homework & Classwork', weight: 20, average: 95 }],
          },
        ],
        tasks: [
          {
            id: 'old1',
            courseId: 'c1',
            title: 'Old Unit Review',
            status: 'upcoming',
            statusText: '',
            dueDate: staleIso,
            categoryName: 'Homework & Classwork',
          },
          {
            id: 'fut1',
            courseId: 'c1',
            title: 'Upcoming Lab Report',
            status: 'upcoming',
            statusText: 'Not Assessed Yet',
            dueDate: futureIso,
            categoryName: 'Homework & Classwork',
          },
        ],
        timetable: { slots: [] },
      },
      snapshots: [],
      events: [],
      localDone: {},
      manualTasks: [],
      settings: {
        theme: 'light',
        useWeightedGpa: false,
        gpaRulesCompleted: true,
        gpaRules: structuredClone(GPA_RULE_TEMPLATES.bnds_ref_43),
        courseOverrides: {},
      },
    };
    fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));

    const store = new LocalStore(tmpDir);
    const st = store.getState();
    const oldTask = st.dataset.tasks.find((t) => t.id === 'old1');
    const futTask = st.dataset.tasks.find((t) => t.id === 'fut1');
    assert.equal(oldTask.status, 'submitted');
    assert.equal(oldTask.statusText, '往期任务');
    assert.equal(oldTask.categoryWeight, 20);
    assert.equal(futTask.status, 'upcoming');
    assert.equal(futTask.categoryWeight, 20);
    assert.ok(Array.isArray(st.dataset.timetable.datedEvents));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.1 anti-calendar: parseTimetable rejects mini-calendar table and returns empty slots/datedEvents', () => {
  const bundled = fs.readFileSync(path.resolve('extension/content.js'), 'utf8');
  const marker = '/* ==================== 极简克制的页内胶囊按钮 ==================== */';
  const idx = bundled.indexOf(marker);
  assert.ok(idx > 0);
  const scriptSrc = `${bundled.slice(0, idx)}\nthis.__parseTt = parseTimetable;\n})();`;

  const makeEl = ({ tag = 'DIV', text = '', cls = '', children = [] }) => {
    const el = {
      tagName: tag,
      className: cls,
      textContent: text || children.map((c) => c.textContent).join(' '),
      children,
      parentElement: null,
      getAttribute: () => '',
      matches: () => false,
      closest: () => null,
      querySelectorAll: (sel) => {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        if (sel.includes('table')) return out.filter((n) => n.tagName === 'TABLE');
        if (sel === 'thead tr') {
          const th = out.find((n) => n.tagName === 'THEAD');
          return th ? (th.children || []).filter((n) => n.tagName === 'TR') : [];
        }
        if (sel === 'tbody tr') {
          const tb = out.find((n) => n.tagName === 'TBODY');
          return tb ? (tb.children || []).filter((n) => n.tagName === 'TR') : [];
        }
        if (sel === 'tr') return out.filter((n) => n.tagName === 'TR');
        if (sel === 'th, td') return (el.children || []).filter((n) => n.tagName === 'TH' || n.tagName === 'TD');
        return [];
      },
      querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
    };
    for (const ch of children) ch.parentElement = el;
    return el;
  };

  const ths = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => makeEl({ tag: 'TH', text: d }));
  const makeRow = (vals) => makeEl({ tag: 'TR', children: vals.map((v) => makeEl({ tag: 'TD', text: String(v) })) });
  const miniCal = makeEl({
    tag: 'TABLE',
    children: [
      makeEl({ tag: 'THEAD', children: [makeEl({ tag: 'TR', children: ths })] }),
      makeEl({
        tag: 'TBODY',
        children: [
          makeRow([30, 1, 2, 3, 4, 5, 6]),
          makeRow([7, 8, 9, 10, 11, 12, 13]),
          makeRow([14, 15, 16, 17, 18, 19, 20]),
          makeRow([21, 22, 23, 24, 25, 26, 27]),
        ],
      }),
    ],
  });
  const doc = makeEl({ tag: 'BODY', children: [miniCal] });

  const ctx = {
    console, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Math, JSON,
    location: { origin: 'https://bnds.managebac.cn', pathname: '/student/calendar', href: '', hash: '' },
    document: doc,
    chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: () => {} } },
  };
  vm.runInNewContext(scriptSrc, ctx);
  const parsed = ctx.__parseTt(doc);
  assert.deepEqual(parsed.slots, []);
  assert.deepEqual(parsed.datedEvents, []);
});

test('v0.5.1 LocalStore: healDbInPlace purges numeric mini-calendar timetable slots while keeping valid slots', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-tt-heal-'));
  const dbPath = path.join(tmpDir, 'db.json');
  try {
    const db = {
      version: 2,
      profileId: 'bnds-ap-newui',
      dataset: {
        source: 'live',
        syncedAt: new Date().toISOString(),
        courses: [],
        tasks: [],
        timetable: {
          mode: 'weekly',
          source: 'sync',
          slots: [
            { weekday: 2, period: '30', start: '', end: '', courseName: '1', room: '' },
            { weekday: 3, period: '30', start: '', end: '', courseName: '2', room: '' },
            { weekday: 5, period: '7', start: '', end: '', courseName: '12', room: '' },
            { weekday: 1, period: '1', start: '08:00', end: '08:45', courseName: 'AP Chemistry 10', room: 'Lab 201' },
          ],
          datedEvents: [],
        },
      },
      snapshots: [],
      events: [],
      localDone: {},
      manualTasks: [],
      settings: {
        theme: 'light',
        useWeightedGpa: false,
        gpaRulesCompleted: true,
        gpaRules: structuredClone(GPA_RULE_TEMPLATES.bnds_ref_43),
        courseOverrides: {},
      },
    };
    fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));

    const store = new LocalStore(tmpDir);
    const st = store.getState();
    assert.equal(st.dataset.timetable.slots.length, 1);
    assert.equal(st.dataset.timetable.slots[0].courseName, 'AP Chemistry 10');
    assert.equal(st.dataset.timetable.slots[0].room, 'Lab 201');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.2 parseRichTimetableSlot: parses 12h AM/PM, strips email & stray digit, extracts room/teacher & aligns periods', () => {
  const bell = BNDS_AP_NEWUI_PROFILE.bellSchedule;
  const s1 = parseRichTimetableSlot({
    weekday: 1,
    period: '2',
    start: '',
    end: '',
    courseName: '9:50 AM - 10:35 AM 1 PreAP English - DD00ENG01 Grade 10 Dr. Demo 420 - demo@example.edu',
  }, bell);
  assert.equal(s1.start, '09:50');
  assert.equal(s1.end, '10:35');
  assert.equal(s1.period, '3');
  assert.equal(s1.courseName, 'PreAP English');
  assert.equal(s1.room, '420');
  assert.equal(s1.teacher, 'Dr. Demo');
  assert.equal(s1.courseName.includes('@'), false);

  const s2 = parseRichTimetableSlot({
    weekday: 1,
    period: '8',
    start: '',
    end: '',
    courseName: '2:35 PM - 3:20 PM Self Study - SS01 Grade 12 Ms. Sample 6th Floor Reading Room - sample@example.edu',
  }, bell);
  assert.equal(s2.start, '14:35');
  assert.equal(s2.end, '15:20');
  assert.equal(s2.period, '7');
  assert.equal(s2.courseName, 'Self Study');
  assert.equal(s2.room, '6th Floor Reading Room');
  assert.equal(s2.teacher, 'Ms. Sample');

  const s3 = parseRichTimetableSlot({
    weekday: 1,
    period: '9',
    start: '',
    end: '',
    courseName: '3:30 PM - 4:15 PM 1 Geography - CNCC00GEO01 Grade 10 Teacher Name | 示例老师 314 - t@example.edu',
  }, bell);
  assert.equal(s3.start, '15:30');
  assert.equal(s3.end, '16:15');
  assert.equal(s3.period, '8');
  assert.equal(s3.courseName, 'Geography');
  assert.equal(s3.room, '314');
  assert.ok(s3.teacher.includes('Teacher Name'));
  assert.equal(s3.teacher.includes('@'), false);

  const s4 = parseRichTimetableSlot({
    weekday: 1,
    period: '1',
    start: '',
    end: '',
    courseName: 'Morning Assembly',
  }, bell);
  assert.equal(s4.start, '');
  assert.equal(s4.period, '');
});

test('v0.5.2 LocalStore: upgrades legacy guessed BNDS bellSchedule and heals raw AM/PM timetable blobs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-ampm-heal-'));
  const dbPath = path.join(tmpDir, 'db.json');
  try {
    const legacyBell = [
      { period: '1', label: '第 1 节', start: '08:00', end: '08:45' },
      { period: '2', label: '第 2 节', start: '08:55', end: '09:40' },
      { period: '3', label: '第 3 节', start: '10:00', end: '10:45' },
      { period: '4', label: '第 4 节', start: '10:55', end: '11:40' },
      { period: '5', label: '第 5 节', start: '13:10', end: '13:55' },
      { period: '6', label: '第 6 节', start: '14:05', end: '14:50' },
      { period: '7', label: '第 7 节', start: '15:05', end: '15:50' },
      { period: '8', label: '第 8 节', start: '16:00', end: '16:45' },
    ];
    const db = {
      version: 2,
      profileId: 'bnds-ap-newui',
      dataset: {
        source: 'live',
        syncedAt: new Date().toISOString(),
        courses: [],
        tasks: [],
        timetable: {
          mode: 'weekly',
          source: 'sync',
          slots: [
            {
              weekday: 1,
              period: '1',
              start: '',
              end: '',
              courseName: 'Morning Assembly',
              room: '',
            },
            {
              weekday: 1,
              period: '6',
              start: '',
              end: '',
              courseName: '12:35 PM - 1:20 PM AP Computer Science A - AP00CSA01 Grade 11 Dr. Demo 614 - demo@example.edu',
              room: '',
            },
          ],
          datedEvents: [],
        },
      },
      snapshots: [],
      events: [],
      localDone: {},
      manualTasks: [],
      settings: {
        profileId: 'bnds-ap-newui',
        theme: 'light',
        useWeightedGpa: false,
        gpaRulesCompleted: true,
        bellSchedule: legacyBell,
        gpaRules: structuredClone(GPA_RULE_TEMPLATES.bnds_ref_43),
        courseOverrides: {},
      },
    };
    fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));

    const store = new LocalStore(tmpDir);
    const st = store.getState();
    assert.equal(st.settings.bellSchedule[2].start, '09:50');
    assert.equal(st.settings.bellSchedule[4].start, '12:35');
    assert.equal(st.settings.bellSchedule[7].start, '15:30');
    const csa = st.dataset.timetable.slots.find((s) => s.courseName.includes('Computer Science'));
    assert.ok(csa);
    assert.equal(csa.start, '12:35');
    assert.equal(csa.end, '13:20');
    assert.equal(csa.period, '5');
    assert.equal(csa.room, '614');
    assert.equal(csa.teacher, 'Dr. Demo');
    const asm = st.dataset.timetable.slots.find((s) => s.courseName === 'Morning Assembly');
    assert.equal(asm.period, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('homeRecentHours setting defaults to 24, persists, clamps 1..720 & Home tab wiring', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-home-hours-'));
  const server = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const initial = await (await fetch(`${base}/api/state`)).json();
    assert.equal(initial.settings.homeRecentHours, 24);

    const patchRes = async (body) => (await fetch(`${base}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })).json();

    const p48 = await patchRes({ homeRecentHours: 48 });
    assert.equal(p48.ok, true);
    assert.equal(p48.settings.homeRecentHours, 48);

    const st48 = await (await fetch(`${base}/api/state`)).json();
    assert.equal(st48.settings.homeRecentHours, 48);

    const reloaded = new LocalStore(tmpDir);
    assert.equal(reloaded.getState().settings.homeRecentHours, 48);

    const pLow = await patchRes({ homeRecentHours: 0 });
    assert.equal(pLow.settings.homeRecentHours, 1);

    const pHigh = await patchRes({ homeRecentHours: 9999 });
    assert.equal(pHigh.settings.homeRecentHours, 720);

    const pBad = await patchRes({ homeRecentHours: 'abc' });
    assert.equal(pBad.settings.homeRecentHours, 720);

    const pEmpty = await patchRes({ homeRecentHours: '' });
    assert.equal(pEmpty.settings.homeRecentHours, 720);

    // Self-healing idempotency for legacy DB missing homeRecentHours
    const healDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-home-heal-'));
    try {
      const healDbPath = path.join(healDir, 'db.json');
      fs.writeFileSync(healDbPath, JSON.stringify({
        schemaVersion: 3,
        settings: { theme: 'light', gpaRulesCompleted: true, gpaRules: structuredClone(GPA_RULE_TEMPLATES.bnds_ref_43) },
        dataset: { source: 'empty', courses: [], tasks: [], timetable: { mode: 'weekly', source: '', updatedAt: null, slots: [], datedEvents: [] } },
      }));
      const h1 = new LocalStore(healDir);
      assert.equal(h1.getState().settings.homeRecentHours, 24);
      const savedOnce = JSON.parse(fs.readFileSync(healDbPath, 'utf8'));
      assert.equal(savedOnce.settings.homeRecentHours, 24);
      const mtimeBefore = fs.statSync(healDbPath).mtimeMs;
      const h2 = new LocalStore(healDir);
      assert.equal(h2.getState().settings.homeRecentHours, 24);
      assert.equal(fs.statSync(healDbPath).mtimeMs, mtimeBefore);
    } finally {
      fs.rmSync(healDir, { recursive: true, force: true });
    }

    const indexHtml = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
    assert.ok(indexHtml.includes('data-tab="home"'), 'web/index.html should contain data-tab="home"');

    const appJs = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
    const tabMetaIdx = appJs.indexOf('const TAB_META =');
    const uiIdx = appJs.indexOf('const ui =');
    assert.ok(tabMetaIdx !== -1, 'web/app.js should declare const TAB_META =');
    assert.ok(uiIdx !== -1, 'web/app.js should declare const ui =');
    assert.ok(tabMetaIdx < uiIdx, 'const TAB_META = must appear before const ui =');
    const tabMetaBlock = appJs.slice(tabMetaIdx, uiIdx);
    assert.match(tabMetaBlock, /\bhome\s*:/, 'TAB_META should contain home:');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.6.1 StoreCore & dispatchApiRequest: inbox, health, profile validation & backup import', () => {
  let saves = 0;
  const core = new StoreCore({ onSave: () => { saves += 1; } });

  const syncRes = dispatchApiRequest(core, {
    method: 'POST',
    pathname: '/api/sync',
    body: {
      schoolOrigin: 'https://demo.managebac.cn',
      courses: [
        { id: 'c1', name: 'AP Chemistry 10', track: 'ap', includeInGpa: true, overallPercent: 96, categories: [] },
      ],
      tasks: [
        { id: 't1', courseId: 'c1', title: 'Lab Safety Quiz', status: 'upcoming', dueDate: '2026-12-28T10:00:00Z' },
      ],
      messages: [
        {
          url: '/student/notifications/901',
          title: 'Schedule update',
          detail: 'Room moved for next lab.',
          unread: true,
        },
      ],
      syncReport: { mode: 'fetch', totalCourses: 1, totalTasks: 1 },
    },
    version: '0.6.1',
  });
  assert.equal(syncRes.status, 200);
  assert.equal(syncRes.eventReason, 'sync');
  assert.ok(saves >= 1);

  const healthRes = dispatchApiRequest(core, { method: 'GET', pathname: '/api/health', version: '0.6.1' });
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.data.version, '0.6.1');
  assert.equal(typeof healthRes.data.unreadCount, 'number');
  assert.equal(healthRes.data.unreadCount, 1);
  assert.equal(typeof healthRes.data.unweightedGpa, 'number');
  assert.equal(typeof healthRes.data.weightedGpa, 'number');

  // PATCH /api/inbox validation & persistence
  const badInbox = dispatchApiRequest(core, { method: 'PATCH', pathname: '/api/inbox', body: { ids: [], read: true } });
  assert.equal(badInbox.status, 400);
  assert.equal(badInbox.data.error, 'invalid_inbox_update');

  const msgId = core.getState().dataset.messages[0].id;
  const okInbox = dispatchApiRequest(core, {
    method: 'PATCH',
    pathname: '/api/inbox',
    body: { ids: [msgId], read: true, starred: true },
  });
  assert.equal(okInbox.status, 200);
  assert.equal(okInbox.eventReason, 'inbox');
  assert.equal(core.getState().dataset.messages[0].read, true);
  assert.equal(core.getState().dataset.messages[0].starred, true);
  assert.equal(dispatchApiRequest(core, { method: 'GET', pathname: '/api/health' }).data.unreadCount, 0);

  // Invalid profile returns 400
  const badProfile = dispatchApiRequest(core, {
    method: 'PATCH',
    pathname: '/api/settings',
    body: { profileId: 'does-not-exist' },
  });
  assert.equal(badProfile.status, 400);
  assert.equal(badProfile.data.error, 'invalid_profile');

  const patchRes = dispatchApiRequest(core, {
    method: 'PATCH',
    pathname: '/api/settings',
    body: { homeRecentHours: 72 },
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.data.settings.homeRecentHours, 72);

  const backupRes = dispatchApiRequest(core, { method: 'GET', pathname: '/api/backup.json' });
  assert.equal(backupRes.status, 200);
  assert.equal(backupRes.data.app, 'ManageBac+');
  assert.equal(backupRes.data.db.dataset.courses.length, 1);

  // Import wrapped backup into a brand-new StoreCore
  const restoredWrapped = new StoreCore();
  const imp1 = dispatchApiRequest(restoredWrapped, {
    method: 'POST',
    pathname: '/api/backup/import',
    body: backupRes.data,
  });
  assert.equal(imp1.status, 200);
  assert.equal(imp1.data.ok, true);
  assert.equal(imp1.data.courseCount, 1);
  assert.equal(imp1.data.taskCount, 1);
  assert.equal(restoredWrapped.getState().settings.homeRecentHours, 72);
  assert.equal(restoredWrapped.getState().dataset.messages[0].starred, true);

  // Import raw db.json shape directly
  const restoredRaw = new StoreCore();
  const imp2 = dispatchApiRequest(restoredRaw, {
    method: 'POST',
    pathname: '/api/backup/import',
    body: backupRes.data.db,
  });
  assert.equal(imp2.status, 200);
  assert.equal(imp2.data.ok, true);
  assert.equal(restoredRaw.getState().dataset.tasks[0].title, 'Lab Safety Quiz');

  // Reject invalid backup payload
  const impBad = dispatchApiRequest(restoredRaw, {
    method: 'POST',
    pathname: '/api/backup/import',
    body: { foo: 'bar' },
  });
  assert.equal(impBad.status, 400);
  assert.equal(impBad.data.ok, false);
});

test('v0.6.1 extension background.js: PUSH_SYNC badge, WORKBENCH_API inbox & OPEN_WORKBENCH offline', async () => {
  const bgSrc = fs.readFileSync(path.resolve('extension/background.js'), 'utf8');
  const storageData = {};
  const badgeUpdates = [];
  const createdTabs = [];
  let onMsgListener = null;

  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { onMsgListener = fn; } },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      getURL: (p) => `chrome-extension://test-id/${p}`,
    },
    notifications: {
      onClicked: { addListener: () => {} },
      create: () => {},
    },
    action: {
      setBadgeText: async (info) => { badgeUpdates.push(info.text); },
      setBadgeBackgroundColor: async () => {},
    },
    alarms: {
      get: async () => null,
      create: async () => {},
      clear: async () => {},
      onAlarm: { addListener: () => {} },
    },
    tabs: {
      query: async () => [],
      create: async (opts) => {
        const tab = { id: createdTabs.length + 1, ...opts };
        createdTabs.push(tab);
        return tab;
      },
      update: async (id, opts) => ({ id, ...opts }),
    },
    storage: {
      local: {
        get: async (keys) => {
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) if (k in storageData) out[k] = storageData[k];
            return out;
          }
          return { ...storageData };
        },
        set: async (patch) => {
          Object.assign(storageData, patch);
        },
      },
    },
  };

  const api = {};
  vm.runInNewContext(`${bgSrc}\napi.trigger = triggerActiveSync;`, {
    chrome,
    api,
    URL,
    Date,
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
    fetch: async () => { throw new Error('ECONNREFUSED'); },
  });

  assert.equal(typeof api.trigger, 'function');
  assert.equal(typeof onMsgListener, 'function');

  const sendMsg = (msg) => new Promise((resolve) => onMsgListener(msg, {}, resolve));

  const syncOut = await sendMsg({
    type: 'PUSH_SYNC',
    silent: true,
    payload: {
      schoolOrigin: 'https://demo.managebac.com',
      courses: [{ id: 'c1', name: 'AP Physics I', track: 'ap', includeInGpa: true, overallPercent: 94 }],
      tasks: [{ id: 't1', courseId: 'c1', title: 'Kinematics Lab', status: 'upcoming', dueDate: '2026-12-29T10:00:00Z' }],
      messages: [{ url: '/student/messages/42', title: 'Lab reminder', detail: 'Bring safety goggles.', unread: true }],
      syncReport: { mode: 'fetch', totalCourses: 1, totalTasks: 1 },
    },
  });
  assert.equal(syncOut.ok, true);
  assert.equal(syncOut.storageMode, 'extension');
  assert.equal(syncOut.serverOnline, false);
  assert.equal(syncOut.unreadCount, 1);
  assert.equal(badgeUpdates.at(-1), '1');
  assert.ok(storageData.mbp_db_v1);
  assert.ok(storageData.mbp_db_rev);
  assert.equal('mbp_last_payload' in storageData, false);

  const stateOut = await sendMsg({ type: 'WORKBENCH_API', method: 'GET', pathname: '/api/state' });
  assert.equal(stateOut.ok, true);
  assert.equal(stateOut.data.dataset.courses.length, 1);
  assert.equal(stateOut.data.dataset.courses[0].name, 'AP Physics I');
  assert.equal(stateOut.data.dataset.tasks.length, 1);

  const msgId = stateOut.data.dataset.messages[0].id;
  const readOut = await sendMsg({
    type: 'WORKBENCH_API',
    method: 'PATCH',
    pathname: '/api/inbox',
    body: { ids: [msgId], read: true, starred: true },
  });
  assert.equal(readOut.ok, true);
  assert.equal(readOut.status, 200);
  assert.equal(readOut.eventReason, 'inbox');

  const popupOut = await sendMsg({ type: 'GET_POPUP_STATE' });
  assert.equal(popupOut.ok, true);
  assert.equal(popupOut.health.unreadCount, 0);
  assert.equal(badgeUpdates.at(-1), '');

  const openOut = await sendMsg({ type: 'OPEN_WORKBENCH', hash: '#messages' });
  assert.equal(openOut.ok, true);
  assert.equal(createdTabs.at(-1).url, 'chrome-extension://test-id/workbench/index.html#messages');
});

test('v0.6.1 autostart helpers: launchd default logDir, TCC check & Windows VBS', () => {
  const plist = buildLaunchdPlist({
    nodeBin: '/usr/local/bin/node',
    rootDir: '/Users/demo/managebac-plus',
    host: '127.0.0.1',
    port: 4321,
  });
  assert.ok(plist.includes('<plist version="1.0">'));
  assert.ok(plist.includes('com.managebacplus.server'));
  assert.ok(plist.includes('/usr/local/bin/node'));
  assert.ok(plist.includes('<key>RunAtLoad</key>'));
  assert.ok(plist.includes('<key>KeepAlive</key>'));
  assert.ok(plist.replace(/\\/g, '/').includes('Library/Logs/managebac-plus'));
  assert.ok(plist.includes('127.0.0.1'));
  assert.ok(plist.includes('4321'));

  assert.equal(isMacTccProtectedDir('/Users/demo/Desktop/managebac-plus', '/Users/demo'), true);
  assert.equal(isMacTccProtectedDir('/Users/demo/Documents/mb', '/Users/demo'), true);
  assert.equal(isMacTccProtectedDir('/Users/demo/Downloads/mb', '/Users/demo'), true);
  assert.equal(isMacTccProtectedDir('/Users/demo/Projects/managebac-plus', '/Users/demo'), false);

  const vbs = buildWindowsStartupVbs({
    nodeBin: 'C:\\Program Files\\nodejs\\node.exe',
    rootDir: 'C:\\Users\\demo\\managebac-plus',
  });
  assert.ok(vbs.includes('WScript.Shell'));
  assert.ok(vbs.includes('node.exe'));
  assert.ok(vbs.includes('start.mjs'));
});
