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

const TIME_RANGE_RE = /(\d{1,2}):(\d{2})(?:\s*(am|pm))?\s*(?:[-–—~]|\bto\b)\s*(\d{1,2}):(\d{2})(?:\s*(am|pm))?/i;
const TIME_RANGE_STRIP_RE = /(\d{1,2}:\d{2}(?:\s*(?:am|pm))?\s*(?:[-–—~]|\bto\b)\s*\d{1,2}:\d{2}(?:\s*(?:am|pm))?)(?:\s+\d(?=\s+\S))?/gi;
const GRADE_MARKER_RE = /\(\s*Grade\s*\d+\s*\)|\bGrade\s*\d+\b/i;
const NAMED_ROOM_RE = /\b((?:\d+(?:st|nd|rd|th)\s+Floor\s+)?(?:Reading\s+Room|Library|Gym(?:nasium)?|Lab(?:\s+[A-Za-z0-9-]+)?|Room\s+[A-Za-z0-9-]+|Studio(?:\s+[A-Za-z0-9-]+)?|Auditorium|Hall(?:\s+[A-Za-z0-9-]+)?|Field|Court|Theater|Theatre|Pool|Commons|Lounge|Cafeteria|Track))\s*$/i;
const NUM_ROOM_RE = /(?:^|\s+|,\s*)([A-Za-z]?\d{2,4}[A-Za-z]?)\s*$/;
const NON_CLASS_MARKER_RE = /^(?:morning\s+)?(?:assembly|homeroom|advisory|tutor|registration|check[\s-]*in)$/i;

function cleanWs(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function trimEdgePunct(s) {
  return String(s ?? '').replace(/^[\s\-–—|,]+|[\s\-–—|,]+$/g, '').trim();
}

function to24HourTime(hStr, mStr, apStr = '') {
  let hh = Number(hStr);
  const mm = Number(mStr);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || mm < 0 || mm > 59) return '';
  const ap = String(apStr || '').toLowerCase();
  if (ap === 'pm') {
    if (hh < 1 || hh > 12) return '';
    if (hh < 12) hh += 12;
  } else if (ap === 'am') {
    if (hh < 1 || hh > 12) return '';
    if (hh === 12) hh = 0;
  } else if (hh < 0 || hh > 23) {
    return '';
  }
  return `${pad2(hh)}:${pad2(mm)}`;
}

function extractTimeRangeFromText(raw) {
  const m = TIME_RANGE_RE.exec(cleanWs(raw));
  if (!m) return { start: '', end: '', matched: false };
  const ap1 = m[3] || '';
  const ap2 = m[6] || '';
  const h1 = Number(m[1]);
  const h2 = Number(m[4]);
  const inferredAp1 = (!ap1 && ap2.toLowerCase() === 'pm' && h1 < 12 && h2 < 12 && h1 <= h2) ? 'pm' : ap1;
  const start = to24HourTime(m[1], m[2], inferredAp1);
  const end = to24HourTime(m[4], m[5], ap2);
  if (!start || !end) return { start: '', end: '', matched: false };
  return { start, end, matched: true };
}

function cleanCourseTitle(raw) {
  const base = trimEdgePunct(cleanWs(raw));
  if (!base) return '';
  const stripped = base.replace(/\s*[-–—]\s*[A-Z0-9]{3,16}$/, '').trim();
  const chosen = stripped || base;
  return chosen.replace(/\bAP\s+AP\s+/gi, 'AP ').replace(/\s+/g, ' ').trim();
}

export function parseRichTimetableSlot(slot, bellSchedule = []) {
  if (!slot || typeof slot !== 'object') return slot;
  const bells = Array.isArray(bellSchedule) ? bellSchedule : [];
  const rawText = cleanWs(slot.rawText || slot.courseName || '');
  const range = extractTimeRangeFromText(rawText);

  let start = cleanWs(slot.start);
  let end = cleanWs(slot.end);
  if (!start && range.start) start = range.start;
  if (!end && range.end) end = range.end;

  let working = rawText
    .replace(TIME_RANGE_STRIP_RE, ' ')
    .replace(/\s*[-–—|,]*\s*[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\s*$/g, ' ')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!range.matched && start) {
    working = working.replace(/^\d\s+(?=[A-Za-z\u4e00-\u9fff])/, '').trim();
  }

  let courseName = '';
  let extractedRoom = '';
  let extractedTeacher = '';

  const gradeMatch = GRADE_MARKER_RE.exec(working);
  if (gradeMatch) {
    const beforeRaw = working.slice(0, gradeMatch.index);
    const beforeClean = cleanCourseTitle(beforeRaw);
    if (beforeClean) {
      courseName = beforeClean;
      const after = trimEdgePunct(working.slice(gradeMatch.index + gradeMatch[0].length));
      if (after) {
        const namedMatch = NAMED_ROOM_RE.exec(after);
        if (namedMatch) {
          extractedRoom = cleanWs(namedMatch[1]);
          extractedTeacher = trimEdgePunct(after.slice(0, namedMatch.index));
        } else {
          const numMatch = NUM_ROOM_RE.exec(after);
          if (numMatch) {
            extractedRoom = cleanWs(numMatch[1]);
            extractedTeacher = trimEdgePunct(after.slice(0, numMatch.index));
          } else {
            extractedTeacher = after;
          }
        }
      }
    } else {
      courseName = cleanCourseTitle(working);
    }
  } else {
    courseName = cleanCourseTitle(working);
  }

  const existingRoom = cleanWs(slot.room);
  const existingTeacher = cleanWs(slot.teacher);
  const room = existingRoom || extractedRoom;
  const teacher = existingTeacher || extractedTeacher;

  let period = slot.period ?? '';
  if (start) {
    const matchedBell = bells.find((b) => b && b.start === start);
    if (matchedBell && matchedBell.period !== undefined && matchedBell.period !== null && String(matchedBell.period).trim() !== '') {
      period = String(matchedBell.period);
    }
  } else if (!end && NON_CLASS_MARKER_RE.test(courseName)) {
    period = '';
  }

  return {
    ...slot,
    start,
    end,
    period,
    courseName,
    room,
    teacher,
  };
}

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
