/**
 * Profile: BNDS · AP / PreAP / CNCC (ManageBac New UI)
 * 面向北京十一学校国际部（bnds.managebac.cn）新版 My Workspace 布局定制。
 *
 * 真实结构特征：
 *  - 左侧菜单：My Workspace / Portfolio / Exams Planner / Year Group Manager / Classes
 *  - 课程命名示例（脱敏占位）：
 *      AP Chemistry 10 - AP00CHE01 (Grade 10)
 *      PreAP English - DD00ENG01 (Grade 10)
 *      Visual Art 10 - DD00VA01 (Grade 10)
 *      Chinese - CNCC00CHI01 (Grade 10)
 *      PE - CNCC00PE01 (Grade 10)
 *  - 课程任务页：/student/classes/:id/core_tasks
 *  - 右侧 Details 面板：Task Category Averages（含 Overall + 各分类权重与均分）
 */

/**
 * 四套内置 GPA 规则模板（均可通过「设置」可视化编辑，也可从零按学校手册填空）
 */
export const GPA_RULE_TEMPLATES = {
  bnds_ref_43: {
    name: 'BNDS 官方规则 (4.3 制 · 无加权 · .5 四舍五入)',
    maxGpa: 4.3,
    rounding: 'round',
    roundToIntegerAtHalf: true,
    precision: 2,
    gpaPrecision: 3,
    weightingMode: 'none',
    noBonusOnFail: true,
    capWeightedGpa: false,
    defaultTargetLabel: 'A+',
    excludePatterns: ['\\bPE\\b', '体育', 'Advisory', 'Homeroom', 'Self\\s*Study', 'Grade\\s*\\d+\\s*SS', 'Study\\s*Hall'],
    bands: [
      { label: 'A+', minPercent: 95, unweightedGpa: 4.3,  color: '#059669', weightedByTrack: { ap: 4.3,  preap: 4.3,  dd: 4.3,  cncc: 4.3  } },
      { label: 'A',  minPercent: 90, unweightedGpa: 4.0,  color: '#0D9488', weightedByTrack: { ap: 4.0,  preap: 4.0,  dd: 4.0,  cncc: 4.0  } },
      { label: 'A-', minPercent: 85, unweightedGpa: 3.75, color: '#0284C7', weightedByTrack: { ap: 3.75, preap: 3.75, dd: 3.75, cncc: 3.75 } },
      { label: 'B',  minPercent: 80, unweightedGpa: 3.5,  color: '#2563EB', weightedByTrack: { ap: 3.5,  preap: 3.5,  dd: 3.5,  cncc: 3.5  } },
      { label: 'C',  minPercent: 70, unweightedGpa: 3.0,  color: '#D97706', weightedByTrack: { ap: 3.0,  preap: 3.0,  dd: 3.0,  cncc: 3.0  } },
      { label: 'D',  minPercent: 60, unweightedGpa: 2.0,  color: '#EA580C', weightedByTrack: { ap: 2.0,  preap: 2.0,  dd: 2.0,  cncc: 2.0  } },
      { label: 'F',  minPercent: 0,  unweightedGpa: 0.0,  color: '#DC2626', weightedByTrack: { ap: 0.0,  preap: 0.0,  dd: 0.0,  cncc: 0.0  } },
    ],
    tracks: {
      ap:    { label: 'AP',    bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#0D9488' },
      preap: { label: 'PreAP', bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#2563EB' },
      dd:    { label: 'DD',    bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#7C3AED' },
      cncc:  { label: 'CNCC',  bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#64748B' },
    },
  },
  us_40: {
    name: '美高标准 4.0',
    maxGpa: 4.0,
    rounding: 'round',
    roundToIntegerAtHalf: false,
    precision: 2,
    gpaPrecision: 3,
    weightingMode: 'additive',
    noBonusOnFail: true,
    capWeightedGpa: false,
    defaultTargetLabel: 'A',
    excludePatterns: ['\\bPE\\b', '体育', 'Advisory', 'Homeroom', 'Self\\s*Study', 'Grade\\s*\\d+\\s*SS', 'Study\\s*Hall'],
    bands: [
      { label: 'A+', minPercent: 97, unweightedGpa: 4.0, color: '#059669', weightedByTrack: { ap: 5.0, preap: 4.5, dd: 4.0, cncc: 4.0 } },
      { label: 'A',  minPercent: 93, unweightedGpa: 4.0, color: '#0D9488', weightedByTrack: { ap: 5.0, preap: 4.5, dd: 4.0, cncc: 4.0 } },
      { label: 'A-', minPercent: 90, unweightedGpa: 3.7, color: '#0284C7', weightedByTrack: { ap: 4.7, preap: 4.2, dd: 3.7, cncc: 3.7 } },
      { label: 'B+', minPercent: 87, unweightedGpa: 3.3, color: '#2563EB', weightedByTrack: { ap: 4.3, preap: 3.8, dd: 3.3, cncc: 3.3 } },
      { label: 'B',  minPercent: 83, unweightedGpa: 3.0, color: '#4F46E5', weightedByTrack: { ap: 4.0, preap: 3.5, dd: 3.0, cncc: 3.0 } },
      { label: 'B-', minPercent: 80, unweightedGpa: 2.7, color: '#7C3AED', weightedByTrack: { ap: 3.7, preap: 3.2, dd: 2.7, cncc: 2.7 } },
      { label: 'C+', minPercent: 77, unweightedGpa: 2.3, color: '#D97706', weightedByTrack: { ap: 3.3, preap: 2.8, dd: 2.3, cncc: 2.3 } },
      { label: 'C',  minPercent: 73, unweightedGpa: 2.0, color: '#EA580C', weightedByTrack: { ap: 3.0, preap: 2.5, dd: 2.0, cncc: 2.0 } },
      { label: 'C-', minPercent: 70, unweightedGpa: 1.7, color: '#E11D48', weightedByTrack: { ap: 2.7, preap: 2.2, dd: 1.7, cncc: 1.7 } },
      { label: 'D',  minPercent: 60, unweightedGpa: 1.0, color: '#B45309', weightedByTrack: { ap: 2.0, preap: 1.5, dd: 1.0, cncc: 1.0 } },
      { label: 'F',  minPercent: 0,  unweightedGpa: 0.0, color: '#DC2626', weightedByTrack: { ap: 0.0, preap: 0.0, dd: 0.0, cncc: 0.0 } },
    ],
    tracks: {
      ap:    { label: 'AP',    bonus: 1.0, defaultCredits: 1.0, includeInGpa: true, color: '#0D9488' },
      preap: { label: 'PreAP', bonus: 0.5, defaultCredits: 1.0, includeInGpa: true, color: '#2563EB' },
      dd:    { label: 'DD',    bonus: 0,   defaultCredits: 1.0, includeInGpa: true, color: '#7C3AED' },
      cncc:  { label: 'CNCC',  bonus: 0,   defaultCredits: 1.0, includeInGpa: true, color: '#64748B' },
    },
  },
  table_example: {
    name: '独立加权表范例',
    maxGpa: 5.0,
    rounding: 'round',
    roundToIntegerAtHalf: false,
    precision: 2,
    gpaPrecision: 3,
    weightingMode: 'table',
    noBonusOnFail: true,
    capWeightedGpa: false,
    defaultTargetLabel: 'A+',
    excludePatterns: ['\\bPE\\b', '体育', 'Advisory', 'Homeroom', 'Self\\s*Study', 'Grade\\s*\\d+\\s*SS', 'Study\\s*Hall'],
    bands: [
      { label: 'A+', minPercent: 95, unweightedGpa: 4.0, color: '#059669', weightedByTrack: { ap: 5.0, preap: 4.5,  dd: 4.0, cncc: 4.0 } },
      { label: 'A',  minPercent: 90, unweightedGpa: 4.0, color: '#0D9488', weightedByTrack: { ap: 4.8, preap: 4.3,  dd: 4.0, cncc: 4.0 } },
      { label: 'A-', minPercent: 86, unweightedGpa: 3.7, color: '#0284C7', weightedByTrack: { ap: 4.4, preap: 4.0,  dd: 3.7, cncc: 3.7 } },
      { label: 'B+', minPercent: 82, unweightedGpa: 3.3, color: '#2563EB', weightedByTrack: { ap: 3.9, preap: 3.6,  dd: 3.3, cncc: 3.3 } },
      { label: 'B',  minPercent: 78, unweightedGpa: 3.0, color: '#4F46E5', weightedByTrack: { ap: 3.5, preap: 3.25, dd: 3.0, cncc: 3.0 } },
      { label: 'B-', minPercent: 74, unweightedGpa: 2.7, color: '#7C3AED', weightedByTrack: { ap: 3.1, preap: 2.9,  dd: 2.7, cncc: 2.7 } },
      { label: 'C+', minPercent: 70, unweightedGpa: 2.3, color: '#D97706', weightedByTrack: { ap: 2.6, preap: 2.45, dd: 2.3, cncc: 2.3 } },
      { label: 'C',  minPercent: 66, unweightedGpa: 2.0, color: '#EA580C', weightedByTrack: { ap: 2.2, preap: 2.1,  dd: 2.0, cncc: 2.0 } },
      { label: 'C-', minPercent: 60, unweightedGpa: 1.7, color: '#E11D48', weightedByTrack: { ap: 1.8, preap: 1.75, dd: 1.7, cncc: 1.7 } },
      { label: 'F',  minPercent: 0,  unweightedGpa: 0.0, color: '#DC2626', weightedByTrack: { ap: 0.0, preap: 0.0,  dd: 0.0, cncc: 0.0 } },
    ],
    tracks: {
      ap:    { label: 'AP',    bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#0D9488' },
      preap: { label: 'PreAP', bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#2563EB' },
      dd:    { label: 'DD',    bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#7C3AED' },
      cncc:  { label: 'CNCC',  bonus: 0, defaultCredits: 1.0, includeInGpa: true, color: '#64748B' },
    },
  },
  blank_custom: {
    name: '空白填空模板（按官方手册填）',
    maxGpa: null,
    rounding: 'round',
    roundToIntegerAtHalf: false,
    precision: 2,
    gpaPrecision: 3,
    weightingMode: 'additive',
    noBonusOnFail: true,
    capWeightedGpa: false,
    defaultTargetLabel: 'A+',
    excludePatterns: ['\\bPE\\b', '体育', 'Advisory', 'Homeroom', 'Self\\s*Study', 'Grade\\s*\\d+\\s*SS', 'Study\\s*Hall'],
    bands: [
      { label: 'A+', minPercent: null, unweightedGpa: null, color: '#059669', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'A',  minPercent: null, unweightedGpa: null, color: '#0D9488', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'A-', minPercent: null, unweightedGpa: null, color: '#0284C7', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'B+', minPercent: null, unweightedGpa: null, color: '#2563EB', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'B',  minPercent: null, unweightedGpa: null, color: '#4F46E5', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'B-', minPercent: null, unweightedGpa: null, color: '#7C3AED', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'C+', minPercent: null, unweightedGpa: null, color: '#D97706', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'C',  minPercent: null, unweightedGpa: null, color: '#EA580C', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'C-', minPercent: null, unweightedGpa: null, color: '#E11D48', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
      { label: 'F',  minPercent: null, unweightedGpa: null, color: '#DC2626', weightedByTrack: { ap: null, preap: null, dd: null, cncc: null } },
    ],
    tracks: {
      ap:    { label: 'AP',    bonus: null, defaultCredits: 1.0, includeInGpa: true, color: '#0D9488' },
      preap: { label: 'PreAP', bonus: null, defaultCredits: 1.0, includeInGpa: true, color: '#2563EB' },
      dd:    { label: 'DD',    bonus: null, defaultCredits: 1.0, includeInGpa: true, color: '#7C3AED' },
      cncc:  { label: 'CNCC',  bonus: null, defaultCredits: 1.0, includeInGpa: true, color: '#64748B' },
    },
  },
};

function toLegacyGradingScale(rules) {
  return {
    name: rules.name,
    maxGpa: rules.maxGpa,
    defaultTargetLabel: rules.defaultTargetLabel,
    bands: rules.bands.map((b) => ({
      label: b.label,
      min: b.minPercent,
      gpa: b.unweightedGpa,
      color: b.color,
    })),
    trackBonuses: Object.fromEntries(
      Object.entries(rules.tracks || {}).map(([k, v]) => [k, v.bonus ?? 0]),
    ),
  };
}

export const BNDS_AP_NEWUI_PROFILE = {
  id: 'bnds-ap-newui',
  name: 'BNDS · AP / PreAP / CNCC',
  shortName: 'BNDS AP (New UI)',
  status: 'active',
  region: 'managebac.cn',
  uiGeneration: 'New UI (My Workspace)',
  curriculum: 'AP / Dual Diploma / CNCC',
  description: '精准适配 bnds.managebac.cn 新版界面，直接读取左侧课程列表与右侧 Task Category Averages 分类加权均分，支持多未考分类（Final Exam / Quizzes / Participation）联动反推期末最低分与总 GPA。',
  defaultOrigin: 'https://bnds.managebac.cn',
  hostPatterns: ['https://*.managebac.cn/*'],
  routes: {
    workspace: '/student/home',
    tasks: '/student/tasks_and_deadlines',
    examsPlanner: '/student/exams_planner',
    classes: '/student/classes',
    classCoreTasks: (id) => `/student/classes/${id}/core_tasks`,
    classUnits: (id) => `/student/classes/${id}/units`,
    classOverview: (id) => `/student/classes/${id}`,
    timetable: '/student/timetables',
    weeklyTimetable: '/student/timetables/weekly',
    attendance: '/student/attendance',
  },
  features: {
    taskCategoryAverages: true,
    multiCategoryFinalCalc: true,
    ibCore: false,
    mypCriteria: false,
    examsPlanner: true,
  },
  /**
   * 常见 BNDS 课程轨道分类与默认加权规则（均可在网页端随时修改）
   */
  classifyCourse(rawName = '') {
    const clean = String(rawName || '').replace(/\s+/g, ' ').trim();
    // 提取 "AP Chemistry 10 - AP00CHE01 (Grade 10)"
    const codeMatch = /\s*-\s*([A-Z]{2,6}\d+[A-Z0-9]*)/i.exec(clean);
    const gradeMatch = /\(Grade\s*(\d+)\)/i.exec(clean);
    const code = codeMatch ? codeMatch[1].toUpperCase() : '';
    const gradeLevel = gradeMatch ? `G${gradeMatch[1]}` : '';

    // 去除重复前缀 "AP AP Chemistry 10" -> "AP Chemistry 10"
    let displayName = clean
      .replace(/\s*-\s*[A-Z]{2,6}\d+[A-Z0-9]*/i, '')
      .replace(/\s*\(Grade\s*\d+\)\s*/i, '')
      .replace(/^([A-Za-z]+)\s+\1\s+/i, '$1 ')
      .trim();

    if (!displayName) displayName = clean;

    let track = 'cncc';
    let trackLabel = 'CNCC';
    let defaultBonus = 0;
    let includeInGpa = true;

    if (/Pre[- ]?AP/i.test(displayName)) {
      track = 'preap';
      trackLabel = 'PreAP';
      defaultBonus = 0;
    } else if (/^AP/i.test(code) || /\bAP\s+/i.test(displayName)) {
      track = 'ap';
      trackLabel = 'AP';
      defaultBonus = 0;
    } else if (/^DD/i.test(code)) {
      track = 'dd';
      trackLabel = 'DD';
      defaultBonus = 0;
    } else if (/^CNCC/i.test(code)) {
      track = 'cncc';
      trackLabel = 'CNCC';
      defaultBonus = 0;
    }

    // 体育与自习课默认保留显示但标记为可一键切换是否进 GPA
    if (/\bPE\b|Physical Education|体育|Self\s*Study|Grade\s*\d+\s*SS|Study\s*Hall/i.test(displayName)) {
      includeInGpa = false;
    }

    return {
      displayName,
      code,
      gradeLevel,
      track,
      trackLabel,
      defaultBonus,
      includeInGpa,
    };
  },
  /**
   * 默认 GPA 规则（BNDS 4.3 参考模板，用户可在「设置」中切换预设或按官方手册逐格编辑）
   */
  defaultGpaRules: GPA_RULE_TEMPLATES.bnds_ref_43,
  /**
   * 旧版 gradingScale 兼容别名（与 defaultGpaRules 保持一致）
   */
  gradingScale: toLegacyGradingScale(GPA_RULE_TEMPLATES.bnds_ref_43),
  bellSchedule: [
    { period: '1', label: '第 1 节', start: '08:00', end: '08:45' },
    { period: '2', label: '第 2 节', start: '08:55', end: '09:40' },
    { period: '3', label: '第 3 节', start: '09:50', end: '10:35' },
    { period: '4', label: '第 4 节', start: '10:45', end: '11:30' },
    { period: '5', label: '第 5 节', start: '12:35', end: '13:20' },
    { period: '6', label: '第 6 节', start: '13:30', end: '14:15' },
    { period: '7', label: '第 7 节', start: '14:35', end: '15:20' },
    { period: '8', label: '第 8 节', start: '15:30', end: '16:15' },
  ],
  trackPalette: {
    ap: '#0D9488',
    preap: '#2563EB',
    dd: '#7C3AED',
    cncc: '#64748B',
  },
};
