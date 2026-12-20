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
    timetable: '/student/timetable',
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

    if (/^AP/i.test(code) || /\bAP\s+/i.test(displayName)) {
      track = 'ap';
      trackLabel = 'AP';
      defaultBonus = 0.5;
    } else if (/^DD/i.test(code) || /Pre-?AP/i.test(displayName)) {
      track = /Pre-?AP/i.test(displayName) ? 'preap' : 'dd';
      trackLabel = /Pre-?AP/i.test(displayName) ? 'PreAP' : 'DD';
      defaultBonus = /Pre-?AP/i.test(displayName) ? 0.25 : 0;
    } else if (/^CNCC/i.test(code)) {
      track = 'cncc';
      trackLabel = 'CNCC';
      defaultBonus = 0;
    }

    // 体育默认保留显示但标记为可一键切换是否进 GPA
    if (/\bPE\b|Physical Education|体育/i.test(displayName)) {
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
   * 评分表预设（默认设为常用 BNDS 4.3 参考区间，
   * 用户可在「设置」里 1 秒按学校官方手册调整边界和加权分）
   */
  gradingScale: {
    name: 'BNDS 4.3 (参考 · 含 A+)',
    maxGpa: 4.3,
    defaultTargetLabel: 'A+',
    bands: [
      { label: 'A+', min: 95, gpa: 4.3, color: '#059669' },
      { label: 'A', min: 90, gpa: 4.0, color: '#0D9488' },
      { label: 'A-', min: 86, gpa: 3.7, color: '#0284C7' },
      { label: 'B+', min: 82, gpa: 3.3, color: '#2563EB' },
      { label: 'B', min: 78, gpa: 3.0, color: '#4F46E5' },
      { label: 'B-', min: 74, gpa: 2.7, color: '#7C3AED' },
      { label: 'C+', min: 70, gpa: 2.3, color: '#D97706' },
      { label: 'C', min: 66, gpa: 2.0, color: '#EA580C' },
      { label: 'C-', min: 60, gpa: 1.7, color: '#E11D48' },
      { label: 'F', min: 0, gpa: 0.0, color: '#DC2626' },
    ],
    trackBonuses: {
      ap: 0.5,
      preap: 0.25,
      dd: 0,
      cncc: 0,
    },
  },
  bellSchedule: [
    { period: '1', label: '第 1 节', start: '08:00', end: '08:45' },
    { period: '2', label: '第 2 节', start: '08:55', end: '09:40' },
    { period: '3', label: '第 3 节', start: '10:00', end: '10:45' },
    { period: '4', label: '第 4 节', start: '10:55', end: '11:40' },
    { period: '5', label: '第 5 节', start: '13:10', end: '13:55' },
    { period: '6', label: '第 6 节', start: '14:05', end: '14:50' },
    { period: '7', label: '第 7 节', start: '15:05', end: '15:50' },
    { period: '8', label: '第 8 节', start: '16:00', end: '16:45' },
  ],
  trackPalette: {
    ap: '#0D9488',
    preap: '#2563EB',
    dd: '#7C3AED',
    cncc: '#64748B',
  },
};
