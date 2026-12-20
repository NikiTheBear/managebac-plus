/**
 * Profile Blueprint: A-Level / IGCSE (Classic & New UI)
 */
export const ALEVEL_CLASSIC_PROFILE = {
  id: 'alevel-classic',
  name: 'A-Level / IGCSE · A*–U / 9–1',
  shortName: 'A-Level / IGCSE',
  status: 'planned',
  region: 'managebac.cn / managebac.com',
  uiGeneration: 'Classic / New UI',
  curriculum: 'Cambridge / Edexcel A-Level & IGCSE',
  description: '规划中：按 Paper / Component 权重核算 Mock 与 PUM 预测等级。',
  defaultOrigin: 'https://www.managebac.com',
  hostPatterns: ['https://*.managebac.cn/*', 'https://*.managebac.com/*'],
  features: {
    taskCategoryAverages: true,
    multiCategoryFinalCalc: true,
    ibCore: false,
    mypCriteria: false,
    examsPlanner: true,
  },
  gradingScale: {
    name: 'A-Level A*–U',
    maxGpa: 4.0,
    defaultTargetLabel: 'A*',
    bands: [
      { label: 'A*', min: 90, gpa: 4.0, color: '#059669' },
      { label: 'A', min: 80, gpa: 3.8, color: '#0D9488' },
      { label: 'B', min: 70, gpa: 3.3, color: '#2563EB' },
      { label: 'C', min: 60, gpa: 2.7, color: '#D97706' },
      { label: 'D', min: 50, gpa: 2.0, color: '#EA580C' },
      { label: 'E', min: 40, gpa: 1.0, color: '#E11D48' },
      { label: 'U', min: 0, gpa: 0.0, color: '#DC2626' },
    ],
    trackBonuses: {},
  },
};
