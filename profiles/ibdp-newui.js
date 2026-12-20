/**
 * Profile Blueprint: IBDP (ManageBac New UI)
 * 面向全球 IB Diploma Programme 学生（1–7 分制 + CAS / EE / TOK）。
 */
export const IBDP_NEWUI_PROFILE = {
  id: 'ibdp-newui',
  name: 'IBDP · 1–7 分制 + CAS/EE/TOK',
  shortName: 'IBDP (New UI)',
  status: 'planned',
  region: 'managebac.cn / managebac.com',
  uiGeneration: 'New UI (My Workspace)',
  curriculum: 'IB Diploma Programme',
  description: '规划中：专注 HL/SL 1–7 分预测、IA/EE/TOK 关键里程碑与 CAS 7 大 Learning Outcomes 覆盖矩阵。欢迎通过 PR 补充你学校的脱敏 DOM 样本。',
  defaultOrigin: 'https://www.managebac.com',
  hostPatterns: ['https://*.managebac.cn/*', 'https://*.managebac.com/*'],
  features: {
    taskCategoryAverages: false,
    multiCategoryFinalCalc: false,
    ibCore: true,
    mypCriteria: false,
    examsPlanner: true,
  },
  gradingScale: {
    name: 'IBDP 1–7',
    maxGpa: 7,
    defaultTargetLabel: '7',
    bands: [
      { label: '7', min: 85, gpa: 7, color: '#059669' },
      { label: '6', min: 72, gpa: 6, color: '#0D9488' },
      { label: '5', min: 60, gpa: 5, color: '#2563EB' },
      { label: '4', min: 48, gpa: 4, color: '#D97706' },
      { label: '3', min: 36, gpa: 3, color: '#EA580C' },
      { label: '2', min: 24, gpa: 2, color: '#E11D48' },
      { label: '1', min: 0, gpa: 1, color: '#DC2626' },
    ],
    trackBonuses: { ib_hl: 0, ib_sl: 0 },
  },
};
