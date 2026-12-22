/**
 * ManageBac+ 精确评分与多分类期末反推引擎
 * 核心支持：
 *   - 完整 `gpaRules` Schema（additive / table 两种加权模式、round / truncate、精度控制、不及格不加权、上限钳位、正则排课）
 *   - 平滑兼容旧版 `gradingScale`（`adaptLegacyScale`）
 *   - 空白填空模板状态检测（`isRulesConfigured`）
 *   - ManageBac New UI「Task Category Averages」直接计算 + 单一缺失权重自动补全
 *   - 假设作业（`hypotheticalTasks`）分类均分融合与多未考分类期末反推
 */

import { courseTrack } from './courses.js';

const DEFAULT_TRACK_META = {
  ap:    { label: 'AP',    defaultCredits: 1.0, includeInGpa: true, color: '#0D9488' },
  preap: { label: 'PreAP', defaultCredits: 1.0, includeInGpa: true, color: '#2563EB' },
  dd:    { label: 'DD',    defaultCredits: 1.0, includeInGpa: true, color: '#7C3AED' },
  cncc:  { label: 'CNCC',  defaultCredits: 1.0, includeInGpa: true, color: '#64748B' },
};

export function toNum(val, fallback = null) {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val === 'string' && val.trim() === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function roundWithMode(val, digits = 2, mode = 'round') {
  const n = toNum(val, null);
  if (n === null) return null;
  const d = Math.max(0, Math.floor(toNum(digits, 2)));
  const f = 10 ** d;
  const scaled = mode === 'truncate'
    ? Math.trunc(n * f + Math.sign(n) * 1e-9)
    : Math.round(n * f);
  const res = scaled / f;
  return res === 0 ? 0 : res;
}

export function roundTo(val, digits = 2) {
  return roundWithMode(val, digits, 'round');
}

export function isFinalCategory(name = '') {
  return /\b(final|exam)\b|期末/i.test(String(name || ''));
}

/**
 * Some schools expose their assessment weight groups as "Majors" / "Minors"
 * (or "Major Tests" / "Minor Quizzes") in ManageBac category names. Keep the
 * detection profile-agnostic so AP, A-Level and IB workbooks share one rule.
 */
export function classifyCategoryGroup(name = '') {
  const raw = String(name || '').trim();
  if (!raw) return '';
  const words = raw.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  if (/(^| )(?:minor|minors)( |$)/.test(words) || /辅修|小测|次要评估/.test(raw)) return 'minor';
  if (/(^| )(?:major|majors)( |$)/.test(words) || /主修|大考|主要评估/.test(raw)) return 'major';
  return '';
}

function groupFromCategoryRecord(category = {}) {
  const explicitRaw = category.gpaGroup
    ?? category.categoryGroup
    ?? category.assessmentGroup
    ?? category.group
    ?? '';
  const explicit = classifyCategoryGroup(explicitRaw);
  if (explicit) return explicit;
  if (category.isMinor === true || category.is_minor === true) return 'minor';
  if (category.isMajor === true) return 'major';
  if (category.isMajor === false) return 'minor';
  return classifyCategoryGroup(category.name);
}

function summarizeCategoryGroups(categories = [], precision = 2, rounding = 'round') {
  const out = {
    major: { percent: null, weight: 0, count: 0 },
    minor: { percent: null, weight: 0, count: 0 },
  };
  for (const group of ['major', 'minor']) {
    const scored = categories.filter((c) => (
      c && c.group === group && c.hasScore && c.average !== null && c.weight > 0
    ));
    const weight = scored.reduce((sum, c) => sum + c.weight, 0);
    if (weight <= 0) continue;
    const percent = scored.reduce((sum, c) => sum + c.average * c.weight, 0) / weight;
    out[group] = {
      percent: roundWithMode(percent, precision, rounding),
      weight: roundWithMode(weight, precision, rounding),
      count: scored.length,
    };
  }
  return out;
}

function normalizeTrackMap(rawTracks, legacyBonuses) {
  const out = {};
  const keys = new Set([
    ...(Object.keys(rawTracks || {}).length ? [] : Object.keys(DEFAULT_TRACK_META)),
    ...Object.keys(rawTracks || {}),
    ...Object.keys(legacyBonuses || {}),
  ]);
  for (const key of keys) {
    const meta = DEFAULT_TRACK_META[key] || { label: key.toUpperCase(), defaultCredits: 1.0, includeInGpa: true, color: '#64748B' };
    const src = rawTracks?.[key];
    if (src && typeof src === 'object') {
      out[key] = {
        label: src.label || meta.label,
        bonus: src.bonus === null ? null : toNum(src.bonus, legacyBonuses?.[key] !== undefined ? toNum(legacyBonuses[key], null) : 0),
        defaultCredits: toNum(src.defaultCredits, meta.defaultCredits) || 1.0,
        includeInGpa: src.includeInGpa !== undefined ? Boolean(src.includeInGpa) : meta.includeInGpa,
        color: src.color || meta.color,
      };
    } else if (legacyBonuses && key in legacyBonuses) {
      out[key] = {
        label: meta.label,
        bonus: legacyBonuses[key] === null ? null : toNum(legacyBonuses[key], 0),
        defaultCredits: meta.defaultCredits,
        includeInGpa: meta.includeInGpa,
        color: meta.color,
      };
    } else {
      out[key] = {
        label: meta.label,
        bonus: 0,
        defaultCredits: meta.defaultCredits,
        includeInGpa: meta.includeInGpa,
        color: meta.color,
      };
    }
  }
  return out;
}

function normalizeBand(b) {
  if (!b || typeof b !== 'object') return null;
  const minPercent = toNum(b.minPercent !== undefined ? b.minPercent : b.min, null);
  const unweightedGpa = toNum(b.unweightedGpa !== undefined ? b.unweightedGpa : b.gpa, null);
  const weightedByTrack = b.weightedByTrack && typeof b.weightedByTrack === 'object'
    ? { ...b.weightedByTrack }
    : null;
  return {
    label: String(b.label || '').trim(),
    minPercent,
    min: minPercent,
    unweightedGpa,
    gpa: unweightedGpa,
    color: b.color || '#64748B',
    weightedByTrack,
  };
}

function normalizeTrackScales(rawScales) {
  const out = {};
  if (!rawScales || typeof rawScales !== 'object' || Array.isArray(rawScales)) return out;
  for (const [track, rawScale] of Object.entries(rawScales)) {
    if (!rawScale || typeof rawScale !== 'object') continue;
    const bands = Array.isArray(rawScale.bands) ? rawScale.bands.map(normalizeBand).filter(Boolean) : [];
    if (bands.length === 0) continue;
    out[track] = {
      name: String(rawScale.name || '').trim(),
      maxGpa: toNum(rawScale.maxGpa, null),
      roundToIntegerAtHalf: rawScale.roundToIntegerAtHalf === undefined || rawScale.roundToIntegerAtHalf === null
        ? null
        : Boolean(rawScale.roundToIntegerAtHalf),
      bands,
    };
  }
  return out;
}

/**
 * 将 `settings`（含新版 `gpaRules` 或旧版 `gradingScale`）、或直接传入的规则对象归一化为 `gpaRules`。
 */
export function adaptLegacyScale(settingsOrRules) {
  if (!settingsOrRules || typeof settingsOrRules !== 'object') return null;

  let raw = settingsOrRules;
  if (settingsOrRules.gpaRules && typeof settingsOrRules.gpaRules === 'object' && Array.isArray(settingsOrRules.gpaRules.bands)) {
    raw = settingsOrRules.gpaRules;
  } else if (settingsOrRules.gradingScale && typeof settingsOrRules.gradingScale === 'object' && Array.isArray(settingsOrRules.gradingScale.bands)) {
    raw = settingsOrRules.gradingScale;
  }

  const bands = Array.isArray(raw.bands) ? raw.bands.map(normalizeBand).filter(Boolean) : [];
  const tracks = normalizeTrackMap(raw.tracks, raw.trackBonuses);

  return {
    profileId: raw.profileId || settingsOrRules.profileId || '',
    name: raw.name || '',
    maxGpa: toNum(raw.maxGpa, null),
    rounding: raw.rounding === 'truncate' ? 'truncate' : 'round',
    roundToIntegerAtHalf: Boolean(raw.roundToIntegerAtHalf),
    precision: toNum(raw.precision, 2) === 3 ? 3 : 2,
    gpaPrecision: toNum(raw.gpaPrecision, 3) === 2 ? 2 : 3,
    weightingMode: ['none', 'additive', 'table'].includes(raw.weightingMode) ? raw.weightingMode : 'additive',
    noBonusOnFail: raw.noBonusOnFail !== false,
    capWeightedGpa: Boolean(raw.capWeightedGpa),
    defaultTargetLabel: raw.defaultTargetLabel || 'A+',
    excludePatterns: Array.isArray(raw.excludePatterns) ? [...raw.excludePatterns] : [],
    bands,
    tracks,
    trackScales: normalizeTrackScales(raw.trackScales),
  };
}

function trackScaleFor(rules, track) {
  if (!rules || !track) return null;
  return rules.trackScales?.[track] || null;
}

function sortedValidBands(bands) {
  return (Array.isArray(bands) ? bands : [])
    .filter((b) => b.minPercent !== null && b.unweightedGpa !== null)
    .sort((a, b) => b.minPercent - a.minPercent)
    .map((b) => ({ ...b }));
}

function roundHalfForTrack(rules, track) {
  const scale = trackScaleFor(rules, track);
  if (scale && scale.roundToIntegerAtHalf !== null && scale.roundToIntegerAtHalf !== undefined) {
    return Boolean(scale.roundToIntegerAtHalf);
  }
  return Boolean(rules?.roundToIntegerAtHalf);
}

/**
 * 检测 GPA 规则是否已配置（区分空白填空模板与有效评分表）
 */
export function isRulesConfigured(gpaRules) {
  const rules = adaptLegacyScale(gpaRules);
  if (!rules || rules.bands.length === 0) {
    return { configured: false, missingCount: 0, validBandsCount: 0 };
  }
  let validBandsCount = 0;
  let missingCount = 0;
  for (const b of rules.bands) {
    if (b.minPercent !== null && b.unweightedGpa !== null) {
      validBandsCount += 1;
    } else {
      missingCount += 1;
    }
  }
  for (const scale of Object.values(rules.trackScales || {})) {
    for (const b of scale?.bands || []) {
      if (b.minPercent === null || b.unweightedGpa === null) missingCount += 1;
    }
  }
  return {
    configured: validBandsCount > 0 && missingCount === 0,
    missingCount,
    validBandsCount,
  };
}

export function effectiveBandThreshold(minPercent, gpaRules, track = '') {
  const m = toNum(minPercent, null);
  if (m === null) return null;
  const rules = adaptLegacyScale(gpaRules);
  if (roundHalfForTrack(rules, track) && m > 0) {
    return roundTo(m - 0.5, 2);
  }
  return m;
}

export function getSortedBands(gpaRules, track = '') {
  const rules = adaptLegacyScale(gpaRules);
  if (!rules) return [];
  const scale = trackScaleFor(rules, track);
  if (scale) {
    const scaleBands = sortedValidBands(scale.bands);
    if (scaleBands.length > 0) return scaleBands;
  }
  return sortedValidBands(rules.bands);
}

export function scoreToBand(percent, gpaRules, track = '') {
  const p = toNum(percent, null);
  const emptyBand = { label: '—', minPercent: null, min: null, unweightedGpa: null, gpa: null, color: '#94A3B8', weightedByTrack: null };
  if (p === null) return emptyBand;
  const rules = adaptLegacyScale(gpaRules);
  const bands = getSortedBands(rules, track);
  if (bands.length === 0) return emptyBand;
  const evalPct = roundHalfForTrack(rules, track) ? Math.floor(p + 0.5 + 1e-9) : p;
  for (const b of bands) {
    if (evalPct >= b.minPercent - 1e-6) return { ...b };
  }
  return { ...bands[bands.length - 1] };
}

export function bandByLabel(label, gpaRules, track = '') {
  if (!label) return null;
  const target = String(label).trim().toUpperCase();
  return getSortedBands(gpaRules, track).find((b) => b.label.toUpperCase() === target) || null;
}

export function nextBandAbove(percent, gpaRules, track = '') {
  const p = toNum(percent, null);
  if (p === null) return null;
  const rules = adaptLegacyScale(gpaRules);
  const asc = getSortedBands(rules, track).reverse();
  for (const b of asc) {
    const threshold = effectiveBandThreshold(b.minPercent, rules, track);
    if (threshold !== null && threshold > p + 0.005) return b;
  }
  return null;
}

/**
 * 计算单档位在指定轨道下的加权绩点（weightingMode === 'none' 时恒等于未加权绩点）
 */
export function computeWeightedPoint(band, track, gpaRules, customBonus = null) {
  if (!band) return null;
  const unweighted = toNum(band.unweightedGpa !== undefined ? band.unweightedGpa : band.gpa, null);
  if (unweighted === null) return null;

  const rules = adaptLegacyScale(gpaRules);
  const mode = rules?.weightingMode || 'additive';
  const noBonusOnFail = rules?.noBonusOnFail !== false;
  const capWeightedGpa = Boolean(rules?.capWeightedGpa);
  const scale = trackScaleFor(rules, track);
  const maxGpa = toNum(scale?.maxGpa, toNum(rules?.maxGpa, null));
  const gpaPrecision = toNum(rules?.gpaPrecision, 3);
  const rounding = rules?.rounding || 'round';

  if (mode === 'none') {
    return roundWithMode(unweighted, gpaPrecision, rounding);
  }

  let point;
  if (mode === 'table') {
    const tableVal = toNum(band.weightedByTrack?.[track], null);
    point = tableVal !== null ? tableVal : unweighted;
  } else {
    if (noBonusOnFail && unweighted === 0) return 0;
    const bonus = customBonus !== null && customBonus !== undefined
      ? toNum(customBonus, 0)
      : toNum(rules?.tracks?.[track]?.bonus, 0);
    point = unweighted + bonus;
  }

  if (capWeightedGpa && maxGpa !== null) {
    point = Math.min(point, maxGpa);
  }
  return roundWithMode(point, gpaPrecision, rounding);
}

function matchesExcludePatterns(course, rules) {
  if (!course || !Array.isArray(rules?.excludePatterns) || rules.excludePatterns.length === 0) {
    return false;
  }
  const haystack = `${course.name || ''} ${course.rawName || ''}`.trim();
  if (!haystack) return false;
  for (const pat of rules.excludePatterns) {
    if (typeof pat !== 'string' || !pat.trim()) continue;
    try {
      const re = new RegExp(pat, 'i');
      if (re.test(haystack)) return true;
    } catch {
      // 忽略无效正则，避免用户编辑出错导致崩溃
    }
  }
  return false;
}

export function shouldExcludeCourse(course, gpaRules) {
  const rules = adaptLegacyScale(gpaRules);
  if (!course || !rules) return false;
  if (matchesExcludePatterns(course, rules)) return true;
  const track = courseTrack(course, rules.profileId);
  if (rules.tracks?.[track]?.includeInGpa === false || (track === 'ib_core' && !rules.tracks?.[track])) return true;
  return false;
}

/**
 * 归一化课程分类表：
 *  - 若仅有一个分类缺少 weight，自动用 100 - sum(known) 补全（如被省略号截断的 `Labs or Assessments (Major...`）
 *  - 标记 `isFinal`、`hasScore`、`inferredWeight`
 */
export function normalizeCategories(rawCategories = [], overrideCategories = null) {
  const source = Array.isArray(overrideCategories) && overrideCategories.length > 0
    ? overrideCategories
    : (Array.isArray(rawCategories) ? rawCategories : []);

  const cats = source.map((c, idx) => ({
    id: c.id || `cat_${idx}`,
    name: String(c.name || `Category ${idx + 1}`).trim(),
    weight: toNum(c.weight, null),
    average: toNum(c.average, null),
    letter: c.letter || '',
    taskCount: toNum(c.taskCount, null),
    isFinal: c.isFinal !== undefined ? Boolean(c.isFinal) : isFinalCategory(c.name),
    group: groupFromCategoryRecord(c),
    inferredWeight: false,
  }));

  const missingIdx = cats.map((c, i) => (c.weight === null || c.weight <= 0 ? i : -1)).filter((i) => i >= 0);
  const knownSum = cats.reduce((s, c) => s + (c.weight > 0 ? c.weight : 0), 0);

  if (missingIdx.length === 1 && knownSum > 0 && knownSum < 100) {
    cats[missingIdx[0]].weight = roundTo(100 - knownSum, 2);
    cats[missingIdx[0]].inferredWeight = true;
  }

  return cats.map((c) => ({
    ...c,
    weight: c.weight !== null && c.weight > 0 ? c.weight : 0,
    hasScore: c.average !== null,
  }));
}

/**
 * 计算单门课程当前状态（优先使用 ManageBac 直接算好的 Task Category Averages）
 */
export function evaluateCourse(course, settings = {}, simulation = {}) {
  const rules = adaptLegacyScale(settings);
  const rulesStatus = isRulesConfigured(rules);
  const rounding = rules?.rounding || 'round';
  const precision = toNum(rules?.precision, 2);
  const gpaPrecision = toNum(rules?.gpaPrecision, 3);

  const override = settings.courseOverrides?.[course.id] || {};
  const cats = normalizeCategories(course.categories, override.categories);

  const isUnweightedMode = rules?.weightingMode === 'none';
  const track = override.track || courseTrack(course, rules?.profileId);
  const trackCfg = rules?.tracks?.[track] || {};
  const credits = toNum(override.credits, toNum(course.credits, toNum(trackCfg.defaultCredits, 1))) || 1;
  const defaultBonus = isUnweightedMode ? 0 : toNum(trackCfg.bonus, toNum(course.defaultBonus, 0));
  const customBonus = isUnweightedMode
    ? 0
    : (override.bonus !== undefined && override.bonus !== null && override.bonus !== ''
      ? toNum(override.bonus, null)
      : null);
  const bonus = customBonus !== null ? customBonus : defaultBonus;

  const excludedByPattern = matchesExcludePatterns(course, rules);
  const trackIncludeInGpa = trackCfg.includeInGpa ?? (track !== 'ib_core');
  const includeInGpa = override.includeInGpa !== undefined
    ? Boolean(override.includeInGpa)
    : (course.includeInGpa !== false || course.track === 'ib_core') && !excludedByPattern && trackIncludeInGpa;
  const trackBands = getSortedBands(rules, track);
  const defaultTrackTarget = bandByLabel(rules?.defaultTargetLabel, rules, track)?.label
    || trackBands[0]?.label
    || rules?.defaultTargetLabel
    || 'A+';
  const targetLabel = bandByLabel(override.targetLabel, rules, track)?.label || defaultTrackTarget;

  // 处理假设作业（simulation.hypotheticalTasks）
  const hypotheticalTasks = Array.isArray(simulation.hypotheticalTasks)
    ? simulation.hypotheticalTasks.filter((t) => t && toNum(t.score, null) !== null && toNum(t.maxScore, 0) > 0)
    : [];
  const hypByCat = new Map();
  for (const t of hypotheticalTasks) {
    const cid = t.categoryId;
    if (!hypByCat.has(cid)) hypByCat.set(cid, []);
    hypByCat.get(cid).push(t);
  }

  // 应用分类模拟值（simulation.categoryOverrides: { [catId]: number }）与假设作业融合
  const catSim = simulation.categoryOverrides || {};
  let earnedWeight = 0;
  let earnedPoints = 0;
  let simEarnedWeight = 0;
  let simEarnedPoints = 0;
  let totalWeight = 0;
  let hasAnyHypOrOverride = false;

  const detailedCategories = cats.map((c) => {
    totalWeight += c.weight;
    const simVal = toNum(catSim[c.id], null);
    const catHyp = hypByCat.get(c.id) || [];
    const hypotheticalCount = catHyp.length;

    let blendedAverage = null;
    if (hypotheticalCount > 0) {
      hasAnyHypOrOverride = true;
      let hypWeightSum = 0;
      let hypWeightedPts = 0;
      for (const t of catHyp) {
        const wRaw = toNum(t.weightInCategory, 1);
        const w = wRaw !== null && wRaw > 0 ? wRaw : 1;
        const pct = (toNum(t.score, 0) / toNum(t.maxScore, 100)) * 100;
        hypWeightedPts += pct * w;
        hypWeightSum += w;
      }
      if (c.hasScore) {
        const baseWeight = toNum(c.taskCount, null) > 0 ? toNum(c.taskCount, null) : 3;
        blendedAverage = roundWithMode((c.average * baseWeight + hypWeightedPts) / (baseWeight + hypWeightSum), precision, rounding);
      } else {
        blendedAverage = roundWithMode(hypWeightedPts / hypWeightSum, precision, rounding);
      }
    }

    if (simVal !== null) {
      hasAnyHypOrOverride = true;
    }

    const effectiveAverage = simVal !== null
      ? simVal
      : (blendedAverage !== null ? blendedAverage : c.average);

    if (c.hasScore) {
      earnedWeight += c.weight;
      earnedPoints += c.average * (c.weight / 100);
    }
    if (effectiveAverage !== null) {
      simEarnedWeight += c.weight;
      simEarnedPoints += effectiveAverage * (c.weight / 100);
    }

    return {
      ...c,
      simulatedAverage: simVal,
      hypotheticalCount,
      effectiveAverage,
      band: scoreToBand(effectiveAverage, rules, track),
    };
  });

  const computedCurrent = earnedWeight > 0 ? roundWithMode((earnedPoints / earnedWeight) * 100, precision, rounding) : null;
  const computedEffective = simEarnedWeight > 0 ? roundWithMode((simEarnedPoints / simEarnedWeight) * 100, precision, rounding) : null;
  const officialPercent = toNum(course.overallPercent, null);
  const currentPercent = computedCurrent !== null ? computedCurrent : officialPercent;
  // A reported grade is a label, never an inferred percentage. Keep AP's
  // existing percentage-based rounding when both fields are supplied.
  const officialLetter = String(course.overallLetter || course.overallGrade || '').trim()
    .replace(/^([1-7])\s*\/\s*7$/, '$1').replace(/＊/g, '*');
  const programmeGrades = ['ibdp-newui', 'alevel-classic'].includes(rules?.profileId);
  const manualBand = bandByLabel(override.gradeLabel, rules, track);
  const reportedBand = (programmeGrades || currentPercent === null) ? bandByLabel(officialLetter, rules, track) : null;
  const directBand = manualBand || reportedBand;
  const gradeSource = manualBand ? 'manual' : reportedBand ? 'reported' : currentPercent !== null ? 'percent' : '';
  const canSimulate = currentPercent !== null;
  const matchesOfficial = computedCurrent !== null && officialPercent !== null
    ? Math.abs(computedCurrent - officialPercent) <= 0.15
    : null;

  // 若用户没有在 MB 抓到分类均分，但有 overallPercent，构造默认 80/20 回退
  const hasCategories = detailedCategories.length > 0 && totalWeight > 0;
  const effectiveWeightTotal = hasCategories ? totalWeight : 100;
  const remainingWeight = hasCategories
    ? Math.max(0, roundWithMode(effectiveWeightTotal - earnedWeight, precision, rounding))
    : 20;

  // 选定作为反推目标的「期末考」分类
  const ungradedCats = detailedCategories.filter((c) => !c.hasScore && c.weight > 0);
  const finalCat = detailedCategories.find((c) => c.isFinal && c.weight > 0)
    || ungradedCats[ungradedCats.length - 1]
    || null;
  const finalWeight = toNum(
    simulation.finalWeight,
    finalCat ? finalCat.weight : (remainingWeight > 0 ? remainingWeight : 20),
  );

  // 未出分且不是期末的其它分类（如 Quizzes 5% + Participation 5%）
  const otherUngradedCats = hasCategories
    ? ungradedCats.filter((c) => !finalCat || c.id !== finalCat.id)
    : [];

  // 计算「除期末外」全部贡献：已出分（含模拟/假设作业）+ 其他未出分按假设均分（默认为当前均分）
  const defaultOtherAssume = toNum(simulation.otherAssumePercent, currentPercent ?? 90);
  let preFinalContribution = 0;
  let preFinalWeight = 0;

  if (hasCategories && finalCat && !finalCat.hasScore) {
    for (const c of detailedCategories) {
      if (c.id === finalCat.id) continue;
      if (c.effectiveAverage !== null) {
        preFinalContribution += c.effectiveAverage * (c.weight / 100);
      } else {
        preFinalContribution += defaultOtherAssume * (c.weight / 100);
      }
      preFinalWeight += c.weight;
    }
    const targetScale = effectiveWeightTotal > 0 ? 100 / effectiveWeightTotal : 1;
    preFinalContribution *= targetScale;
    preFinalWeight *= targetScale;
  } else {
    const fw = Math.min(99, Math.max(1, finalWeight || 20));
    preFinalWeight = 100 - fw;
    const basePct = hasAnyHypOrOverride && computedEffective !== null ? computedEffective : (currentPercent ?? 0);
    preFinalContribution = basePct * (preFinalWeight / 100);
  }

  const normalizedFinalWeight = hasCategories && effectiveWeightTotal > 0
    ? roundWithMode(((finalCat && !finalCat.hasScore ? finalCat.weight : finalWeight) / effectiveWeightTotal) * 100, precision, rounding)
    : roundWithMode(finalWeight || 20, precision, rounding);

  // 预测最终总评（若用户在滑块里设定了 finalExamPercent）
  const simulatedFinal = canSimulate ? toNum(simulation.finalExamPercent, null) : null;
  let effectivePercent = currentPercent;
  if (simulatedFinal !== null) {
    effectivePercent = roundWithMode(preFinalContribution + simulatedFinal * (normalizedFinalWeight / 100), precision, rounding);
  } else if (canSimulate && hasAnyHypOrOverride && computedEffective !== null) {
    effectivePercent = computedEffective;
  }

  const currentBand = directBand || scoreToBand(currentPercent, rules, track);
  const hasSimulation = simulatedFinal !== null || (canSimulate && hasAnyHypOrOverride && computedEffective !== null);
  const effectiveBand = hasSimulation ? scoreToBand(effectivePercent, rules, track) : currentBand;
  const unweightedPoint = effectiveBand.unweightedGpa !== null
    ? roundWithMode(effectiveBand.unweightedGpa, gpaPrecision, rounding)
    : null;
  const weightedPoint = computeWeightedPoint(effectiveBand, track, rules, customBonus);
  const effectiveBonus = weightedPoint !== null && unweightedPoint !== null
    ? roundWithMode(weightedPoint - unweightedPoint, gpaPrecision, rounding)
    : null;

  // 为所有等级计算「期末至少要考多少分」反推矩阵（支持 .5 四舍五入实际过线）
  const targetMatrix = (canSimulate ? getSortedBands(rules, track) : [])
    .filter((b) => b.minPercent > 0)
    .map((band) => {
      const effThreshold = effectiveBandThreshold(band.minPercent, rules, track);
      const req = solveRequiredFinal({
        targetPercent: effThreshold,
        preFinalContribution,
        finalWeight: normalizedFinalWeight,
        currentPercent,
        precision,
        rounding,
      });
      return {
        label: band.label,
        min: band.minPercent,
        minPercent: band.minPercent,
        effectiveThreshold: effThreshold,
        gpa: band.unweightedGpa,
        unweightedGpa: band.unweightedGpa,
        weightedByTrack: band.weightedByTrack,
        color: band.color,
        ...req,
      };
    });

  const sortedBands = getSortedBands(rules, track);
  const targetBand = bandByLabel(targetLabel, rules, track) || sortedBands[0] || null;
  const reqForTarget = canSimulate && targetBand
    ? solveRequiredFinal({
      targetPercent: effectiveBandThreshold(targetBand.minPercent, rules, track),
      preFinalContribution,
      finalWeight: normalizedFinalWeight,
      currentPercent,
      precision,
      rounding,
    })
    : null;

  const nextBand = directBand && directBand.label !== scoreToBand(currentPercent, rules, track).label
    ? null : nextBandAbove(currentPercent, rules, track);
  const gapToNext = nextBand && currentPercent !== null
    ? roundWithMode(effectiveBandThreshold(nextBand.minPercent, rules, track) - currentPercent, precision, rounding)
    : null;

  return {
    course,
    track,
    credits,
    bonus,
    isUnweightedMode,
    includeInGpa,
    targetLabel,
    categories: detailedCategories,
    categoryGroups: summarizeCategoryGroups(detailedCategories, precision, rounding),
    hasCategories,
    earnedWeight: roundWithMode(earnedWeight, precision, rounding),
    remainingWeight,
    totalWeight: roundWithMode(effectiveWeightTotal, precision, rounding),
    currentPercent,
    officialPercent,
    officialLetter,
    gradeSource,
    canSimulate,
    hasSimulation,
    matchesOfficial,
    currentBand,
    effectivePercent,
    effectiveBand,
    weightedPoint,
    unweightedPoint,
    effectiveBonus,
    excludedByPattern,
    rulesConfigured: rulesStatus.configured,
    hypotheticalTasks,
    finalCategoryId: finalCat?.id || null,
    finalCategoryName: finalCat?.name || 'Final Exam',
    finalWeight: normalizedFinalWeight,
    otherUngradedCats,
    defaultOtherAssume: roundWithMode(defaultOtherAssume, precision, rounding),
    preFinalContribution: roundWithMode(preFinalContribution, precision, rounding),
    preFinalWeight: roundWithMode(preFinalWeight, precision, rounding),
    simulatedFinal,
    targetMatrix,
    targetBand,
    reqForTarget,
    nextBand,
    gapToNext,
  };
}

export function solveRequiredFinal({
  targetPercent,
  preFinalContribution,
  finalWeight,
  currentPercent = null,
  precision = 2,
  rounding = 'round',
}) {
  const t = toNum(targetPercent, null);
  const w = toNum(finalWeight, null);
  if (t === null || w === null || w <= 0 || w > 100) {
    return { requiredPercent: null, status: 'invalid', projectedIfZero: null, projectedIfHundred: null, delta: null };
  }
  const wf = w / 100;
  const raw = (t - preFinalContribution) / wf;
  const requiredPercent = roundWithMode(raw, precision, rounding);
  const projectedIfZero = roundWithMode(preFinalContribution, precision, rounding);
  const projectedIfHundred = roundWithMode(preFinalContribution + 100 * wf, precision, rounding);
  const delta = currentPercent !== null ? roundWithMode(raw - currentPercent, precision, rounding) : null;

  let status = 'achievable';
  if (raw <= 0) status = 'secured';
  else if (raw > 100) status = 'unreachable';
  else if (raw >= 92) status = 'stretch';

  return { requiredPercent, status, projectedIfZero, projectedIfHundred, delta };
}

export function evaluatePortfolio(courses = [], settings = {}, simulations = {}) {
  const rules = adaptLegacyScale(settings);
  const rulesStatus = isRulesConfigured(rules);
  const rounding = rules?.rounding || 'round';
  const gpaPrecision = toNum(rules?.gpaPrecision, 3);
  const targetGpa = toNum(settings.targetGpa, 4.0);
  const results = courses.map((course) => evaluateCourse(course, settings, simulations[course.id] || {}));

  let unweightedSum = 0;
  let weightedSum = 0;
  let totalCredits = 0;

  for (const r of results) {
    if (!r.includeInGpa || r.unweightedPoint === null) continue;
    unweightedSum += r.unweightedPoint * r.credits;
    weightedSum += (r.weightedPoint ?? r.unweightedPoint) * r.credits;
    totalCredits += r.credits;
  }

  const isUnweightedMode = rules?.weightingMode === 'none';
  const unweightedGpa = totalCredits > 0 ? roundWithMode(unweightedSum / totalCredits, gpaPrecision, rounding) : null;
  const weightedGpa = isUnweightedMode
    ? unweightedGpa
    : (totalCredits > 0 ? roundWithMode(weightedSum / totalCredits, gpaPrecision, rounding) : null);
  const primaryGpa = isUnweightedMode
    ? unweightedGpa
    : (settings.useWeightedGpa !== false ? weightedGpa : unweightedGpa);
  const gpaGap = primaryGpa !== null && targetGpa !== null ? roundWithMode(targetGpa - primaryGpa, gpaPrecision, rounding) : null;

  // 找出最划算冲刺的科目（距上一档边界最近 & 理论可达）
  const opportunities = results
    .filter((r) => r.includeInGpa && r.nextBand && r.gapToNext !== null)
    .map((r) => {
      const req = solveRequiredFinal({
        targetPercent: effectiveBandThreshold(r.nextBand.minPercent, rules, r.track),
        preFinalContribution: r.preFinalContribution,
        finalWeight: r.finalWeight,
        currentPercent: r.currentPercent,
        precision: rules?.precision ?? 2,
        rounding,
      });
      const currentPt = r.currentBand.unweightedGpa ?? 0;
      const gain = totalCredits > 0
        ? roundWithMode(((r.nextBand.unweightedGpa - currentPt) * r.credits) / totalCredits, gpaPrecision, rounding)
        : 0;
      return {
        courseId: r.course.id,
        courseName: r.course.name,
        track: r.track,
        currentPercent: r.currentPercent,
        currentLabel: r.currentBand.label,
        nextLabel: r.nextBand.label,
        gapPercent: r.gapToNext,
        gpaGain: gain,
        requiredFinal: req.requiredPercent,
        status: req.status,
      };
    })
    .filter((o) => o.status !== 'unreachable')
    .sort((a, b) => a.gapPercent - b.gapPercent);

  return {
    results,
    totalCredits: roundTo(totalCredits, 2),
    unweightedGpa,
    weightedGpa,
    primaryGpa,
    isUnweightedMode,
    targetGpa,
    gpaGap,
    opportunities,
    rulesStatus,
  };
}
