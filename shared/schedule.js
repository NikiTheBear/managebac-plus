/**
 * 课表解析与下节课倒计时模块
 */
import { roundTo } from './grading.js';

const WD_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function toMin(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function fmtDelta(mins) {
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m} 分钟后`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r > 0 ? `${h}小时${r}分后` : `${h}小时后`;
}

export function resolveClassNow(timetable = {}, bellSchedule = [], now = new Date()) {
  const slots = timetable?.slots || [];
  const todayWd = now.getDay();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const attachTime = (s) => {
    const bell = bellSchedule.find((b) => String(b.period) === String(s.period));
    const start = s.start || bell?.start || '';
    const end = s.end || bell?.end || '';
    return { ...s, start, end, startMin: toMin(start), endMin: toMin(end) };
  };

  const today = slots
    .filter((s) => Number(s.weekday) === todayWd)
    .map(attachTime)
    .sort((a, b) => (a.startMin ?? 9999) - (b.startMin ?? 9999));

  let current = null;
  let next = null;
  for (const s of today) {
    if (s.startMin === null || s.endMin === null) continue;
    if (nowMin >= s.startMin && nowMin < s.endMin) {
      const pct = Math.min(100, Math.max(0, Math.round(((nowMin - s.startMin) / (s.endMin - s.startMin)) * 100)));
      current = { ...s, minutesLeft: s.endMin - nowMin, progress: pct };
    } else if (s.startMin > nowMin && !next) {
      next = { ...s, minutesUntil: s.startMin - nowMin, countdown: fmtDelta(s.startMin - nowMin), isToday: true };
    }
  }

  if (!next && slots.length > 0) {
    for (let off = 1; off <= 7; off++) {
      const wd = new Date(now.getTime() + off * 86400000).getDay();
      const daySlots = slots
        .filter((s) => Number(s.weekday) === wd)
        .map(attachTime)
        .filter((s) => s.startMin !== null)
        .sort((a, b) => a.startMin - b.startMin);
      if (daySlots.length > 0) {
        const first = daySlots[0];
        next = {
          ...first,
          countdown: `${off === 1 ? '明天' : WD_ZH[wd]} ${first.start}`,
          isToday: false,
        };
        break;
      }
    }
  }

  return { today, current, next, weekdayZh: WD_ZH[todayWd] };
}

export function summarizeAttendance(att = {}, threshold = 92) {
  const present = Number(att.present) || 0;
  const absent = Number(att.absent) || 0;
  const late = Number(att.late) || 0;
  const excused = Number(att.excused) || 0;
  const total = present + absent + late + excused;
  const rate = att.overallRate !== null && att.overallRate !== undefined
    ? Number(att.overallRate)
    : (total > 0 ? roundTo(((present + excused) / total) * 100, 1) : null);
  return {
    present,
    absent,
    late,
    excused,
    rate,
    isWarning: rate !== null && rate < threshold,
    byCourse: att.byCourse || [],
  };
}
