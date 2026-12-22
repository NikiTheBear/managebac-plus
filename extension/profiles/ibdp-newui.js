import { withProgrammeRules } from './programme.js';

export const IBDP_NEWUI_PROFILE = withProgrammeRules({
  id: 'ibdp-newui',
  name: 'IBDP · 1–7 分制 + CAS/EE/TOK',
  shortName: 'IBDP (New UI)',
  status: 'active',
  region: 'managebac.cn / managebac.com',
  uiGeneration: 'New UI (My Workspace)',
  curriculum: 'IB Diploma Programme',
  description: '区分 HL、SL 与未标级别的 DP 课程，按学分计算 1–7 分均值。CAS、EE、TOK 默认不计入。',
  defaultOrigin: 'https://bnds.managebac.cn',
  hostPatterns: ['https://*.managebac.cn/*', 'https://*.managebac.com/*'],
  features: {
    taskCategoryAverages: true,
    multiCategoryFinalCalc: true,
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
}, { ib_hl: '#0D9488', ib_sl: '#2563EB', ib_dp: '#7C3AED', ib_core: '#64748B' });
