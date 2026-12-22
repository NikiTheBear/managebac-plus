/**
 * Reconstruct an approximate per-course score history from graded ManageBac
 * tasks. Daily snapshots remain the official source; this module only fills
 * earlier dates so a freshly installed workbench can still show a useful trend.
 */
import { isNotAssessed, parseDueMs } from './diff.js';
import { bandByLabel, computeWeightedPoint, scoreToBand, toNum } from './grading.js';

function pad2(value) {
  return String(value).padStart(2, '0');
}

function dayKeyFromMs(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function normalizeLabel(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function clampPercent(value) {
  return Math.max(0, Math.min(100, value));
}

function roundPercent(value) {
  return Math.round(value * 100) / 100;
}

function isGradeEntered(task) {
  if (!task || isNotAssessed(task)) return false;
  const status = String(task.status || '').toLowerCase();
  if (['upcoming', 'missing', 'not_assessed', 'pending'].includes(status)) return false;
  const statusText = String(task.statusText || task.rawStatus || '').trim();
  return !/\b(?:not\s+assessed|not\s+graded|awaiting|pending|missing|overdue|not\s+submitted|unsubmitted)\b/i.test(statusText);
}

function categoryDefsFor(result) {
  return (result.categories || []).map((category, index) => ({
    index,
    key: normalizeLabel(category.name),
    weight: toNum(category.weight, 0) || 0,
    group: category.group || '',
    officialAverage: toNum(category.average, null),
  })).filter((category) => category.weight > 0).map((category, position) => ({
    ...category,
    position,
  }));
}

function matchCategory(task, defs) {
  const key = normalizeLabel(task.categoryName);
  if (!key) {
    const weight = toNum(task.categoryWeight, null);
    if (weight === null) return null;
    const matches = defs.filter((def) => Math.abs(def.weight - weight) < 1e-6);
    return matches.length === 1 ? matches[0] : null;
  }

  const exact = defs.find((def) => def.key === key);
  if (exact) return exact;

  const fuzzy = defs.filter((def) => (
    def.key
    && Math.min(def.key.length, key.length) >= 3
    && (def.key.includes(key) || key.includes(def.key))
  ));
  if (fuzzy.length === 1) return fuzzy[0];

  const weight = toNum(task.categoryWeight, null);
  if (weight !== null) {
    const byWeight = defs.filter((def) => Math.abs(def.weight - weight) < 1e-6);
    if (byWeight.length === 1) return byWeight[0];
  }
  return null;
}

function bandPoint(percent, result, settings) {
  const band = scoreToBand(percent, settings, result.track);
  return {
    percent: roundPercent(percent),
    label: band?.label || '',
    weightedGpa: band ? computeWeightedPoint(band, result.track, settings, result.bonus) : null,
    unweightedGpa: band ? toNum(band.unweightedGpa ?? band.gpa, null) : null,
  };
}

/**
 * @param {Array} results evaluatePortfolio(...).results
 * @param {Array} tasks dataset.tasks
 * @param {object} settings settings including gpaRules
 * @returns {{[courseId:string]: {points:Array<{dayKey:string, percent:number, weightedGpa:number|null, unweightedGpa:number|null, label:string, major:object|null, minor:object|null}>}}}
 */
export function buildTaskGradeHistory(results = [], tasks = [], settings = {}) {
  const resultById = new Map();
  for (const result of results || []) {
    const id = result?.course?.id;
    if (id) resultById.set(id, result);
  }

  const rowsByCourse = new Map();
  for (const task of tasks || []) {
    const courseId = task?.courseId;
    const result = courseId ? resultById.get(courseId) : null;
    if (!result || !isGradeEntered(task)) continue;
    const dueMs = parseDueMs(task.dueDate);
    if (!Number.isFinite(dueMs)) continue;
    const score = toNum(task.score, null);
    const maxScore = toNum(task.maxScore, null);
    let percent = null;
    if (score !== null && maxScore !== null && maxScore > 0) {
      percent = clampPercent((score / maxScore) * 100);
    } else if (task.gradeLabel) {
      const band = bandByLabel(task.gradeLabel, settings, result.track);
      if (band && band.minPercent !== null) percent = clampPercent(band.minPercent);
    }
    if (percent === null) continue;
    const dayKey = dayKeyFromMs(dueMs);
    if (!dayKey) continue;
    if (!rowsByCourse.has(courseId)) rowsByCourse.set(courseId, []);
    rowsByCourse.get(courseId).push({
      dueMs,
      dayKey,
      percent,
      task,
    });
  }

  const out = {};
  for (const [courseId, rows] of rowsByCourse) {
    const result = resultById.get(courseId);
    const defs = categoryDefsFor(result);
    const byDay = new Map();

    for (const row of rows.sort((a, b) => a.dueMs - b.dueMs)) {
      if (!byDay.has(row.dayKey)) byDay.set(row.dayKey, []);
      byDay.get(row.dayKey).push(row);
    }
    const dayKeys = Array.from(byDay.keys()).sort();
    if (dayKeys.length === 0) continue;

    const finalStats = defs.map(() => ({ sum: 0, count: 0 }));
    for (const row of rows) {
      const category = matchCategory(row.task, defs);
      row.category = category;
      if (!category) continue;
      const stat = finalStats[category.position];
      stat.sum += row.percent;
      stat.count += 1;
    }
    const hasCategoryHistory = finalStats.some((stat) => stat.count > 0);
    const offsets = defs.map((def, index) => {
      const stat = finalStats[index];
      if (!stat.count || def.officialAverage === null) return 0;
      return def.officialAverage - (stat.sum / stat.count);
    });

    const stats = defs.map(() => ({ sum: 0, count: 0 }));
    let unassignedSum = 0;
    let unassignedCount = 0;
    const rawPoints = [];
    for (const dayKey of dayKeys) {
      for (const row of byDay.get(dayKey)) {
        if (row.category) {
          const stat = stats[row.category.position];
          stat.sum += row.percent;
          stat.count += 1;
        } else {
          unassignedSum += row.percent;
          unassignedCount += 1;
        }
      }

      let totalWeight = 0;
      let totalValue = 0;
      const groupTotals = {
        major: { weight: 0, value: 0 },
        minor: { weight: 0, value: 0 },
      };
      for (let i = 0; i < defs.length; i++) {
        const stat = stats[i];
        let average = null;
        if (stat.count > 0) {
          average = clampPercent(stat.sum / stat.count + offsets[i]);
        } else if (hasCategoryHistory && defs[i].officialAverage !== null) {
          average = defs[i].officialAverage;
        }
        if (average === null) continue;
        totalWeight += defs[i].weight;
        totalValue += average * defs[i].weight;
        if (defs[i].group === 'major' || defs[i].group === 'minor') {
          groupTotals[defs[i].group].weight += defs[i].weight;
          groupTotals[defs[i].group].value += average * defs[i].weight;
        }
      }

      const overall = totalWeight > 0
        ? totalValue / totalWeight
        : (unassignedCount > 0 ? unassignedSum / unassignedCount : null);
      if (overall === null) continue;
      rawPoints.push({
        dayKey,
        overall,
        major: groupTotals.major.weight > 0 ? groupTotals.major.value / groupTotals.major.weight : null,
        minor: groupTotals.minor.weight > 0 ? groupTotals.minor.value / groupTotals.minor.weight : null,
      });
    }

    if (rawPoints.length === 0) continue;

    if (!hasCategoryHistory) {
      const currentOverall = toNum(result.currentPercent, toNum(result.officialPercent, null));
      if (currentOverall !== null) {
        const latestOverall = rawPoints[rawPoints.length - 1].overall;
        const offset = currentOverall - latestOverall;
        for (const point of rawPoints) point.overall = clampPercent(point.overall + offset);
      }
    }

    const points = rawPoints.map((point) => {
      const overallPoint = bandPoint(point.overall, result, settings);
      return {
        dayKey: point.dayKey,
        percent: overallPoint.percent,
        label: overallPoint.label,
        weightedGpa: overallPoint.weightedGpa,
        unweightedGpa: overallPoint.unweightedGpa,
        major: point.major === null ? null : bandPoint(point.major, result, settings),
        minor: point.minor === null ? null : bandPoint(point.minor, result, settings),
        estimated: true,
      };
    });

    out[courseId] = { points };
  }

  return out;
}


