/**
 * Profile Blueprint: IBMYP Criteria (A / B / C / D 1–8)
 */
export const MYP_CRITERIA_PROFILE = {
  id: 'myp-criteria',
  name: 'IBMYP · Criteria A–D 标准分制',
  shortName: 'IBMYP (Criteria)',
  status: 'planned',
  region: 'managebac.cn / managebac.com',
  uiGeneration: 'New UI / Classic UI',
  curriculum: 'IB Middle Years Programme',
  description: '规划中：支持 Criterion A/B/C/D 趋势分析、Best-fit 等级估算、SA 与 Personal Project 追踪。',
  defaultOrigin: 'https://www.managebac.com',
  hostPatterns: ['https://*.managebac.cn/*', 'https://*.managebac.com/*'],
  features: {
    taskCategoryAverages: false,
    multiCategoryFinalCalc: false,
    ibCore: false,
    mypCriteria: true,
    examsPlanner: false,
  },
  gradingScale: {
    name: 'MYP 1–7',
    maxGpa: 7,
    defaultTargetLabel: '7',
    bands: [
      { label: '7', min: 28, gpa: 7, color: '#059669' },
      { label: '6', min: 24, gpa: 6, color: '#0D9488' },
      { label: '5', min: 19, gpa: 5, color: '#2563EB' },
      { label: '4', min: 15, gpa: 4, color: '#D97706' },
      { label: '3', min: 10, gpa: 3, color: '#EA580C' },
      { label: '2', min: 6, gpa: 2, color: '#E11D48' },
      { label: '1', min: 1, gpa: 1, color: '#DC2626' },
    ],
    trackBonuses: {},
  },
};
