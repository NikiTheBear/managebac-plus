// 同步脚本和本地服务共用相同的时间、节次、课程名称解析规则。
const pad2 = (n) => String(n).padStart(2, '0');

// 同一门课一天可能有连堂，只有节次、没有时间时也要分开保存。
export function timetableItemKey(item) {
  const time = item.start || `period-${item.period ?? ''}`;
  return `${item.date || item.weekday}|${time}|${item.courseId || item.courseCode || item.courseName.toLowerCase()}`;
}

// 编辑器只能显示一周。优先使用当前周，避免用最远一周的残缺数据填充。
export function slotsForWeek(events, reference = new Date()) {
  const monday = (date) => {
    const d = new Date(date);
    d.setDate(d.getDate() - (d.getDay() + 6) % 7);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const target = monday(reference);
  const weeks = new Map();
  for (const { date, ...slot } of events) {
    const key = monday(`${date}T12:00:00`);
    if (!Number.isFinite(key)) continue;
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(slot);
  }
  const nearest = Array.from(weeks.keys()).sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || b - a)[0];
  return weeks.get(nearest) || [];
}
const TIME_RANGE_RE = /(\d{1,2}):(\d{2})(?:\s*(am|pm))?\s*(?:[-–—~]|\bto\b)\s*(\d{1,2}):(\d{2})(?:\s*(am|pm))?/i;
const TIME_RANGE_STRIP_RE = /(\d{1,2}:\d{2}(?:\s*(?:am|pm))?\s*(?:[-–—~]|\bto\b)\s*\d{1,2}:\d{2}(?:\s*(?:am|pm))?)(?:\s+\d(?=\s+\S))?/gi;
// "Grade 10 SS - SS001 Grade 10" 的第一个 Grade 属于课名。
const GRADE_MARKER_RE = /\(\s*(?:Grade|Year)\s*\d+\s*\)|\bGrade\s*\d+\b(?!\s+SS\b)/i;
const COURSE_CODE_RE = /\s*[-–—]\s*((?:[A-Z]{2,8}|A2)\d+[A-Z0-9]*)\b/i;
const NAMED_ROOM_RE = /\b((?:\d+(?:st|nd|rd|th)\s+Floor\s+)?(?:Reading\s+Room|Library|Gym(?:nasium)?|Lab(?:\s+[A-Za-z0-9-]+)?|Room\s+[A-Za-z0-9-]+|Studio(?:\s+[A-Za-z0-9-]+)?|Auditorium|Hall(?:\s+[A-Za-z0-9-]+)?|Field|Court|Theater|Theatre|Pool|Commons|Lounge|Cafeteria|Track))\s*$/i;
const NUM_ROOM_RE = /(?:^|\s+|,\s*)([A-Za-z]?\d{2,4}[A-Za-z]?)\s*$/;
const NON_CLASS_MARKER_RE = /^(?:morning\s+)?(?:assembly|homeroom|advisory|tutor|registration|check[\s-]*in)$/i;
// 已点名的课节会在教室和邮箱后附上考勤徽标，有时还带括号备注。
const ATTENDANCE_SUFFIX_RE = /(?:^|\s+)(?:P\s+Present|E[A-Z]?\s+Excused|A\s+Absent|L\s+Late|T\s+Tardy|U[A-Z]?\s+Unexcused)(?:\s*\(.*\))?\s*$/i;

function cleanWs(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function trimEdgePunct(s) {
  return String(s ?? '').replace(/^[\s\-–—|,]+|[\s\-–—|,]+$/g, '').trim();
}

function parseTeacherAndRoom(raw) {
  const text = trimEdgePunct(raw.replace(ATTENDANCE_SUFFIX_RE, ''));
  const match = NAMED_ROOM_RE.exec(text) || NUM_ROOM_RE.exec(text);
  return match
    ? { teacher: trimEdgePunct(text.slice(0, match.index)), room: cleanWs(match[1]) }
    : { teacher: text, room: '' };
}

export function to24HourTime(hStr, mStr, apStr = '') {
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

export function extractTimeRangeFromText(raw) {
  const m = TIME_RANGE_RE.exec(cleanWs(raw));
  if (!m) return { start: '', end: '', matched: false };
  const ap1 = m[3] || '';
  const ap2 = m[6] || '';
  const h1 = Number(m[1]);
  const h2 = Number(m[4]);
  const inferredAp1 = (!ap1 && ap2.toLowerCase() === 'pm' && h1 < 12 && h2 < 12 && h1 <= h2) ? 'pm' : ap1;
  const start = to24HourTime(m[1], m[2], inferredAp1);
  const end = to24HourTime(m[4], m[5], ap2);
  if (!start || !end || end <= start) return { start: '', end: '', matched: false };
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
    .replace(ATTENDANCE_SUFFIX_RE, ' ')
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

  const code = COURSE_CODE_RE.exec(working);
  const gradeMatch = GRADE_MARKER_RE.exec(working);
  if (gradeMatch) {
    const beforeRaw = working.slice(0, gradeMatch.index);
    const beforeClean = cleanCourseTitle(beforeRaw);
    if (beforeClean) {
      courseName = beforeClean;
      const after = working.slice(gradeMatch.index + gradeMatch[0].length);
      ({ room: extractedRoom, teacher: extractedTeacher } = parseTeacherAndRoom(after));
    } else {
      courseName = cleanCourseTitle(working);
    }
  } else if (code) {
    // Daily Timetable 不含年级，课程编号后直接跟教室。
    courseName = cleanCourseTitle(working.slice(0, code.index));
    const after = trimEdgePunct(working.slice(code.index + code[0].length));
    extractedRoom = NAMED_ROOM_RE.exec(after)?.[1] || NUM_ROOM_RE.exec(after)?.[1] || '';
  } else {
    courseName = cleanCourseTitle(working);
  }

  // 兼容旧版已把教室与考勤一起存入 teacher 的数据。保留手填的独立字段。
  const existingTeacher = cleanWs(slot.teacher);
  const existing = ATTENDANCE_SUFFIX_RE.test(existingTeacher)
    ? parseTeacherAndRoom(existingTeacher) : { teacher: existingTeacher };
  const room = cleanWs(slot.room).replace(ATTENDANCE_SUFFIX_RE, '') || existing.room || extractedRoom;
  const teacher = existing.teacher || extractedTeacher;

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
    ...(code ? { courseCode: code[1].toUpperCase() } : {}),
    room,
    teacher,
  };
}
