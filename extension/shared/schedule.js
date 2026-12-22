/**
 * 课表解析与下节课倒计时模块
 */
import { roundTo } from './grading.js';

const WD_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = (n) => String(n).padStart(2, '0');

export function toDayKey(d) {
  const dt = d instanceof Date ? d : new Date(d);
  if (!Number.isFinite(dt.getTime())) return '';
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function toShortDate(d) {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function addLocalDays(d, offset) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
}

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

export { parseRichTimetableSlot } from './timetable.js';

function makeAttachTime(bellSchedule = []) {
  const list = Array.isArray(bellSchedule) ? bellSchedule : [];
  return (s) => {
    const hasExplicitStart = Boolean(s.start);
    const hasPeriod = s.period !== null && s.period !== undefined && String(s.period).trim() !== '';
    let bell = null;
    if (hasExplicitStart) {
      bell = list.find((b) => b && b.start === s.start) || null;
    } else if (hasPeriod) {
      bell = list.find((b) => b && String(b.period) === String(s.period)) || null;
    }
    const start = s.start || bell?.start || '';
    const end = s.end || bell?.end || '';
    const period = bell && hasExplicitStart ? String(bell.period) : (s.period ?? '');
    return { ...s, period, start, end, startMin: toMin(start), endMin: toMin(end) };
  };
}

function resolveDayClasses(timetable, date, attachTime) {
  const datedEvents = Array.isArray(timetable?.datedEvents) ? timetable.datedEvents : [];
  const isRotating = datedEvents.length > 0;
  if (isRotating) {
    const dayKey = toDayKey(date);
    return datedEvents
      .filter((s) => s && s.date === dayKey)
      .map(attachTime)
      .sort((a, b) => (a.startMin ?? 9999) - (b.startMin ?? 9999));
  }
  const slots = Array.isArray(timetable?.slots) ? timetable.slots : [];
  const wd = date.getDay();
  return slots
    .filter((s) => s && Number(s.weekday) === wd)
    .map(attachTime)
    .sort((a, b) => (a.startMin ?? 9999) - (b.startMin ?? 9999));
}

export function resolveClassNow(timetable = {}, bellSchedule = [], now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const datedEvents = Array.isArray(timetable?.datedEvents) ? timetable.datedEvents : [];
  const slots = Array.isArray(timetable?.slots) ? timetable.slots : [];
  const isRotating = datedEvents.length > 0;
  const hasAny = isRotating || slots.length > 0;
  const attachTime = makeAttachTime(bellSchedule);

  const todayWd = nowDate.getDay();
  const todayDayKey = toDayKey(nowDate);
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();

  const today = resolveDayClasses(timetable, nowDate, attachTime);
  const todayDayLabel = today.find((s) => s.dayLabel)?.dayLabel || '';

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

  if (!next && hasAny) {
    const maxLookahead = isRotating ? 14 : 7;
    for (let off = 1; off <= maxLookahead; off++) {
      const d = addLocalDays(nowDate, off);
      const daySlots = resolveDayClasses(timetable, d, attachTime).filter((s) => s.startMin !== null);
      if (daySlots.length > 0) {
        const first = daySlots[0];
        const wd = d.getDay();
        const dayPrefix = off === 1 ? '明天' : (off <= 6 ? WD_ZH[wd] : `${toShortDate(d)} ${WD_ZH[wd]}`);
        next = {
          ...first,
          countdown: `${dayPrefix} ${first.start}`,
          isToday: false,
        };
        break;
      }
    }
  }

  let tomorrowDate = addLocalDays(nowDate, 1);
  let tomorrow = [];
  let tomorrowOff = 1;
  if (hasAny) {
    for (let off = 1; off <= 7; off++) {
      const d = addLocalDays(nowDate, off);
      const classes = resolveDayClasses(timetable, d, attachTime);
      if (classes.length > 0) {
        tomorrowDate = d;
        tomorrow = classes;
        tomorrowOff = off;
        break;
      }
    }
  }
  const tomorrowDayKey = toDayKey(tomorrowDate);
  const tomorrowDayLabel = tomorrow.find((s) => s.dayLabel)?.dayLabel || '';
  const tomorrowPrefix = tomorrowOff === 1 ? '明天' : '下个上课日';
  const tomorrowHeading = `${tomorrowPrefix} · ${WD_ZH[tomorrowDate.getDay()]} ${toShortDate(tomorrowDate)}`;

  return {
    today,
    current,
    next,
    weekdayZh: WD_ZH[todayWd],
    isRotating,
    todayDayKey,
    todayDayLabel,
    tomorrow,
    tomorrowDayKey,
    tomorrowDayLabel,
    tomorrowHeading,
  };
}

export const DEFAULT_CLASS_REMINDER_LEAD_MINUTES = 5;
// 午休等长间隔不算“刚下课”，回退为课前 N 分钟提醒。
export const MAX_NATURAL_BREAK_MINUTES = 30;

function formatMinutesOfDay(totalMin) {
  const mins = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
}

function localDateTime(date, minutesOfDay) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, minutesOfDay, 0, 0);
}

export function classReminderKey(dayKey, lesson, triggerMinute) {
  const identity = lesson.courseId || lesson.courseCode || lesson.courseName || '';
  return `${dayKey}|${lesson.startMin}|${identity}|${triggerMinute}`;
}

/**
 * 列出从 now 起（含当天未开始的课）未来若干天内每节课的提醒时刻。
 * mode = 'before'：上课前 leadMinutes 分钟；
 * mode = 'break'：取当天上一节课的 end（自然课间），当天第一节或间隔超过
 * MAX_NATURAL_BREAK_MINUTES 时回退为上课前 leadMinutes 分钟。
 */
export function upcomingClassReminders(timetable = {}, bellSchedule = [], options = {}, now = new Date(), lookaheadDays = 14) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  if (!Number.isFinite(nowMs)) return [];
  const rawLead = Number(options.leadMinutes);
  const lead = Number.isFinite(rawLead)
    ? Math.max(1, Math.min(60, Math.round(rawLead)))
    : DEFAULT_CLASS_REMINDER_LEAD_MINUTES;
  const classMode = options.classMode === 'before' ? 'before' : 'break';
  const days = Math.max(1, Math.min(31, Number(lookaheadDays) || 14));
  const hasDated = Array.isArray(timetable?.datedEvents) && timetable.datedEvents.length > 0;
  const hasSlots = Array.isArray(timetable?.slots) && timetable.slots.length > 0;
  if (!hasDated && !hasSlots) return [];
  const attachTime = makeAttachTime(Array.isArray(bellSchedule) ? bellSchedule : []);
  const out = [];

  for (let off = 0; off <= days; off++) {
    const dayDate = addLocalDays(nowDate, off);
    const dayKey = toDayKey(dayDate);
    const classes = resolveDayClasses(timetable, dayDate, attachTime)
      .filter((s) => s && s.startMin !== null && s.startMin >= 0 && s.startMin < 24 * 60);
    for (let i = 0; i < classes.length; i++) {
      const lesson = classes[i];
      const classStartAt = localDateTime(dayDate, lesson.startMin).getTime();
      if (classStartAt <= nowMs) continue;
      const prev = i > 0 ? classes[i - 1] : null;
      const naturalBreak = classMode === 'break' && prev && prev.endMin !== null
        && prev.endMin <= lesson.startMin
        && (lesson.startMin - prev.endMin) <= MAX_NATURAL_BREAK_MINUTES;
      const triggerMin = naturalBreak ? prev.endMin : lesson.startMin - lead;
      const reminderAt = localDateTime(dayDate, triggerMin).getTime();
      out.push({
        key: classReminderKey(dayKey, lesson, triggerMin),
        dayKey,
        mode: classMode,
        trigger: naturalBreak ? 'break' : 'before',
        reminderMin: triggerMin,
        reminderTime: formatMinutesOfDay(triggerMin),
        reminderAt,
        classStartAt,
        lesson,
      });
    }
  }

  out.sort((a, b) => a.reminderAt - b.reminderAt || a.classStartAt - b.classStartAt);
  return out;
}

export function buildWeekTimetable(timetable = {}, bellSchedule = [], now = new Date(), weekOffset = 0) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const datedEvents = Array.isArray(timetable?.datedEvents) ? timetable.datedEvents : [];
  const isRotating = datedEvents.length > 0;
  const attachTime = makeAttachTime(bellSchedule);
  const todayKey = toDayKey(nowDate);

  const dow = nowDate.getDay();
  const baseToMonday = dow === 6 ? 2 : (dow === 0 ? 1 : 1 - dow);
  const shiftDays = baseToMonday + (Number(weekOffset) || 0) * 7;
  const monday = addLocalDays(nowDate, shiftDays);
  const friday = addLocalDays(monday, 4);
  const rangeLabel = `${toShortDate(monday)} – ${toShortDate(friday)}`;

  const days = [];
  for (let i = 0; i < 5; i++) {
    const d = addLocalDays(monday, i);
    const dayKey = toDayKey(d);
    const classes = resolveDayClasses(timetable, d, attachTime);
    const items = classes.map((s) => ({
      courseName: s.courseName || '',
      courseId: s.courseId || '',
      start: s.start || '',
      end: s.end || '',
      period: s.period ?? '',
      room: s.room || '',
      teacher: s.teacher || '',
      dayLabel: s.dayLabel || '',
    }));
    days.push({
      dayKey,
      weekday: d.getDay(),
      weekdayZh: WD_ZH[d.getDay()],
      shortDate: toShortDate(d),
      isToday: dayKey === todayKey,
      dayLabel: items.find((item) => item.dayLabel)?.dayLabel || '',
      items,
    });
  }

  return { rangeLabel, isRotating, days };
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
