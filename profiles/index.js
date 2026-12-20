/**
 * ManageBac+ 多 Profile 注册表
 * 让不同学校、不同课程体系的同学按自己的 ManageBac 类型选用对应的优化插件 + 网页配置。
 */

import { BNDS_AP_NEWUI_PROFILE, GPA_RULE_TEMPLATES } from './bnds-ap-newui.js';
import { IBDP_NEWUI_PROFILE } from './ibdp-newui.js';
import { MYP_CRITERIA_PROFILE } from './myp-criteria.js';
import { ALEVEL_CLASSIC_PROFILE } from './alevel-classic.js';

export { GPA_RULE_TEMPLATES };

export const PROFILES = [
  BNDS_AP_NEWUI_PROFILE,
  IBDP_NEWUI_PROFILE,
  MYP_CRITERIA_PROFILE,
  ALEVEL_CLASSIC_PROFILE,
];

export const DEFAULT_PROFILE_ID = 'bnds-ap-newui';

export function getProfileById(id) {
  return PROFILES.find((p) => p.id === id) || BNDS_AP_NEWUI_PROFILE;
}
