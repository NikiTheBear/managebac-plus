/**
 * ManageBac+ 精确评分与多分类期末反推引擎
 * 核心支持 ManageBac New UI 的「Task Category Averages」直接计算：
 *   - 自动补全缺失的单一分类权重（如 CSS 省略号截断导致的单个未解析权重）
 *   - 与 ManageBac 官方 reported Overall 核对误差
 *   - 对 Final Exam / Quizzes / Participation 等多个未出分分类做联动假设与精确反推
 */

export function toNum(val, fallback = null) {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function roundTo(val, digits = 2) {
  if (!Number.isFinite(val)) return null;
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

export function isFinalCategory(name = '') {
  return /\b(final|exam|期末)\b/i.test(String(name || ''));
}

export function getSortedBands(scale) {
  const bands = Array.isArray(scale?.bands) ? scale.bands : [];
  return [...bands].sort((a, b) => b.min - a.min);
}

export function scoreToBand(percent, scale) {
  const p = toNum(percent, null);
  if (p === null) return { label: '—', min: null, gpa: null, color: '#94A3B8' };
  const bands = getSortedBands(scale);
  for (const b of bands) {
    if (p >= b.min - 1e-6) return { ...b };
  }
  return bands.length > 0 ? { ...bands[bands.length - 1] } : { label: 'F', min: 0, gpa: 0, color: '#DC2626' };
}

export function bandByLabel(label, scale) {
  if (!label) return null;
  const target = String(label).trim().toUpperCase();
  return getSortedBands(scale).find((b) => b.label.toUpperCase() === target) || null;
}

export function nextBandAbove(percent, scale) {
  const p = toNum(percent, null);
  if (p === null) return null;
  const asc = getSortedBands(scale).reverse();
  for (const b of asc) {
    if (b.min > p + 0.005) return b;
  }
  return null;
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
    isFinal: c.isFinal !== undefined ? Boolean(c.isFinal) : isFinalCategory(c.name),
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
  const scale = settings.gradingScale;
  const override = settings.courseOverrides?.[course.id] || {};
  const cats = normalizeCategories(course.categories, override.categories);

  const track = override.track || course.track || 'cncc';
  const credits = toNum(override.credits, toNum(course.credits, 1)) || 1;
  const defaultBonus = scale?.trackBonuses?.[track] ?? course.defaultBonus ?? 0;
  const bonus = toNum(override.bonus, defaultBonus);
  const includeInGpa = override.includeInGpa !== undefined
    ? Boolean(override.includeInGpa)
    : (course.includeInGpa !== false);
  const targetLabel = override.targetLabel || scale?.defaultTargetLabel || 'A+';

  // 应用分类模拟值（simulation.categoryOverrides: { [catId]: number }）
  const catSim = simulation.categoryOverrides || {};
  let earnedWeight = 0;
  let earnedPoints = 0;
  let totalWeight = 0;

  const detailedCategories = cats.map((c) => {
    totalWeight += c.weight;
    const simVal = toNum(catSim[c.id], null);
    if (c.hasScore) {
      earnedWeight += c.weight;
      earnedPoints += c.average * (c.weight / 100);
    }
    return {
      ...c,
      simulatedAverage: simVal,
      band: scoreToBand(c.average, scale),
    };
  });

  const computedCurrent = earnedWeight > 0 ? roundTo((earnedPoints / earnedWeight) * 100, 2) : null;
  const officialPercent = toNum(course.overallPercent, null);
  const currentPercent = computedCurrent !== null ? computedCurrent : officialPercent;
  const matchesOfficial = computedCurrent !== null && officialPercent !== null
    ? Math.abs(computedCurrent - officialPercent) <= 0.15
    : null;

  // 若用户没有在 MB 抓到分类均分，但有 overallPercent，构造默认 80/20 回退
  const hasCategories = detailedCategories.length > 0 && totalWeight > 0;
  const effectiveWeightTotal = hasCategories ? totalWeight : 100;
  const remainingWeight = hasCategories
    ? Math.max(0, roundTo(effectiveWeightTotal - earnedWeight, 2))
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

  // 计算「除期末外」全部贡献：已出分 + 其他未出分按假设均分（默认为当前均分）
  const defaultOtherAssume = toNum(simulation.otherAssumePercent, currentPercent ?? 90);
  let preFinalContribution = 0;
  let preFinalWeight = 0;

  if (hasCategories && finalCat && !finalCat.hasScore) {
    for (const c of detailedCategories) {
      if (c.id === finalCat.id) continue;
      if (c.hasScore) {
        const val = toNum(catSim[c.id], c.average);
        preFinalContribution += val * (c.weight / 100);
      } else {
        const val = toNum(catSim[c.id], defaultOtherAssume);
        preFinalContribution += val * (c.weight / 100);
      }
      preFinalWeight += c.weight;
    }
    // 归一化到 (100 - finalWeight)
    const targetScale = effectiveWeightTotal > 0 ? 100 / effectiveWeightTotal : 1;
    preFinalContribution *= targetScale;
    preFinalWeight *= targetScale;
  } else {
    const fw = Math.min(99, Math.max(1, finalWeight || 20));
    preFinalWeight = 100 - fw;
    preFinalContribution = (currentPercent ?? 0) * (preFinalWeight / 100);
  }

  const normalizedFinalWeight = hasCategories && effectiveWeightTotal > 0
    ? roundTo(((finalCat && !finalCat.hasScore ? finalCat.weight : finalWeight) / effectiveWeightTotal) * 100, 2)
    : roundTo(finalWeight || 20, 2);

  // 预测最终总评（若用户在滑块里设定了 overrideFinalExamPercent）
  const simulatedFinal = toNum(simulation.finalExamPercent, null);
  const effectivePercent = simulatedFinal !== null
    ? roundTo(preFinalContribution + simulatedFinal * (normalizedFinalWeight / 100), 2)
    : currentPercent;

  const currentBand = scoreToBand(currentPercent, scale);
  const effectiveBand = scoreToBand(effectivePercent, scale);
  const weightedPoint = effectiveBand.gpa !== null ? roundTo(effectiveBand.gpa + bonus, 3) : null;

  // 为所有等级计算「期末至少要考多少分」反推矩阵
  const targetMatrix = getSortedBands(scale)
    .filter((b) => b.min > 0)
    .map((band) => {
      const req = solveRequiredFinal({
        targetPercent: band.min,
        preFinalContribution,
        finalWeight: normalizedFinalWeight,
        currentPercent,
      });
      return {
        label: band.label,
        min: band.min,
        gpa: band.gpa,
        color: band.color,
        ...req,
      };
    });

  const targetBand = bandByLabel(targetLabel, scale) || getSortedBands(scale)[0];
  const reqForTarget = targetBand
    ? solveRequiredFinal({
      targetPercent: targetBand.min,
      preFinalContribution,
      finalWeight: normalizedFinalWeight,
      currentPercent,
    })
    : null;

  const nextBand = nextBandAbove(currentPercent, scale);
  const gapToNext = nextBand && currentPercent !== null ? roundTo(nextBand.min - currentPercent, 2) : null;

  return {
    course,
    track,
    credits,
    bonus,
    includeInGpa,
    targetLabel,
    categories: detailedCategories,
    hasCategories,
    earnedWeight: roundTo(earnedWeight, 2),
    remainingWeight,
    totalWeight: roundTo(effectiveWeightTotal, 2),
    currentPercent,
    officialPercent,
    officialLetter: course.overallLetter || '',
    matchesOfficial,
    currentBand,
    effectivePercent,
    effectiveBand,
    weightedPoint,
    finalCategoryId: finalCat?.id || null,
    finalCategoryName: finalCat?.name || 'Final Exam',
    finalWeight: normalizedFinalWeight,
    otherUngradedCats,
    defaultOtherAssume: roundTo(defaultOtherAssume, 2),
    preFinalContribution: roundTo(preFinalContribution, 2),
    preFinalWeight: roundTo(preFinalWeight, 2),
    simulatedFinal,
    targetMatrix,
    targetBand,
    reqForTarget,
    nextBand,
    gapToNext,
  };
}

export function solveRequiredFinal({ targetPercent, preFinalContribution, finalWeight, currentPercent = null }) {
  const t = toNum(targetPercent, null);
  const w = toNum(finalWeight, null);
  if (t === null || w === null || w <= 0 || w > 100) {
    return { requiredPercent: null, status: 'invalid', projectedIfZero: null, projectedIfHundred: null, delta: null };
  }
  const wf = w / 100;
  const raw = (t - preFinalContribution) / wf;
  const requiredPercent = roundTo(raw, 2);
  const projectedIfZero = roundTo(preFinalContribution, 2);
  const projectedIfHundred = roundTo(preFinalContribution + 100 * wf, 2);
  const delta = currentPercent !== null ? roundTo(raw - currentPercent, 2) : null;

  let status = 'achievable';
  if (raw <= 0) status = 'secured';
  else if (raw > 100) status = 'unreachable';
  else if (raw >= 92) status = 'stretch';

  return { requiredPercent, status, projectedIfZero, projectedIfHundred, delta };
}

export function evaluatePortfolio(courses = [], settings = {}, simulations = {}) {
  const scale = settings.gradingScale;
  const targetGpa = toNum(settings.targetGpa, 4.0);
  const results = courses.map((course) => evaluateCourse(course, settings, simulations[course.id] || {}));

  let unweightedSum = 0;
  let weightedSum = 0;
  let totalCredits = 0;

  for (const r of results) {
    if (!r.includeInGpa || r.effectiveBand.gpa === null) continue;
    unweightedSum += r.effectiveBand.gpa * r.credits;
    weightedSum += (r.weightedPoint ?? r.effectiveBand.gpa) * r.credits;
    totalCredits += r.credits;
  }

  const unweightedGpa = totalCredits > 0 ? roundTo(unweightedSum / totalCredits, 3) : null;
  const weightedGpa = totalCredits > 0 ? roundTo(weightedSum / totalCredits, 3) : null;
  const primaryGpa = settings.useWeightedGpa !== false ? weightedGpa : unweightedGpa;
  const gpaGap = primaryGpa !== null && targetGpa !== null ? roundTo(targetGpa - primaryGpa, 3) : null;

  // 找出最划算冲刺的科目（距上一档边界最近 & 理论可达）
  const opportunities = results
    .filter((r) => r.includeInGpa && r.nextBand && r.gapToNext !== null)
    .map((r) => {
      const req = solveRequiredFinal({
        targetPercent: r.nextBand.min,
        preFinalContribution: r.preFinalContribution,
        finalWeight: r.finalWeight,
        currentPercent: r.currentPercent,
      });
      const gain = totalCredits > 0 ? roundTo(((r.nextBand.gpa - (r.currentBand.gpa ?? 0)) * r.credits) / totalCredits, 3) : 0;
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
    targetGpa,
    gpaGap,
    opportunities,
  };
}
