import { withProgrammeRules } from './programme.js';

export const ALEVEL_CLASSIC_PROFILE = withProgrammeRules({
  id: 'alevel-classic',
  name: 'A-Level / AS / IGCSE · A*–U',
  shortName: 'A-Level',
  status: 'active',
  region: 'managebac.cn / managebac.com',
  uiGeneration: '学生工作区',
  curriculum: 'Cambridge / Edexcel A-Level & IGCSE',
  description: '识别 A-Level、AS 和 IGCSE 课程。按 A*–U 等级或百分比估算 4.0 制绩点，可按校规修改。',
  defaultOrigin: 'https://bnds.managebac.cn',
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
}, { alevel: '#0D9488', as: '#2563EB', igcse: '#7C3AED' });
