/**
 * iCalendar (.ics) 导出与解析
 */
const pad2 = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');

function toUtc(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}00Z`;
}

export function exportTasksToIcs(tasks = [], calName = 'ManageBac+ Deadlines') {
  const nowStamp = toUtc(new Date().toISOString());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ManageBac+//BNDS//CN',
    `X-WR-CALNAME:${esc(calName)}`,
  ];
  for (const t of tasks) {
    if (!t.dueDate) continue;
    const end = toUtc(t.dueDate);
    const startDt = new Date(new Date(t.dueDate).getTime() - 30 * 60000);
    const start = toUtc(startDt.toISOString());
    if (!start || !end) continue;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${esc(t.id || Math.random().toString(36).slice(2))}@mbplus`,
      `DTSTAMP:${nowStamp}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${esc(`[${t.courseName || 'MB'}] ${t.title}`)}`,
      ...(t.url ? [`URL:${t.url}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function unesc(s) {
  return String(s || '').replace(/\\([nN,;\\])/g, (_, ch) => {
    if (ch === 'n' || ch === 'N') return '\n';
    return ch;
  });
}

function cleanText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function normMatch(s) {
  return cleanText(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function toDateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function toHHMM(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function mondayKeyForDateKey(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return '';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const diff = (dt.getDay() + 6) % 7;
  const mon = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - diff);
  return toDateKey(mon);
}

function parseIcsPropLine(line) {
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const head = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const parts = head.split(';');
  const name = parts[0].trim().toUpperCase();
  const params = {};
  for (let i = 1; i < parts.length; i++) {
    const eqIdx = parts[i].indexOf('=');
    if (eqIdx > 0) {
      const k = parts[i].slice(0, eqIdx).trim().toUpperCase();
      const v = parts[i].slice(eqIdx + 1).trim().replace(/^"|"$/g, '');
      params[k] = v;
    }
  }
  return { name, params, value };
}

function parseIcsDateTime(prop) {
  if (!prop || !prop.value) return { date: null, isAllDay: false };
  const valType = String(prop.params?.VALUE || '').toUpperCase();
  const raw = prop.value.trim();
  if (valType === 'DATE' || /^\d{8}$/.test(raw)) {
    return { date: null, isAllDay: true };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(raw);
  if (!m) return { date: null, isAllDay: false };
  const yr = Number(m[1]);
  const mon = Number(m[2]);
  const day = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = Number(m[6] || 0);
  if (mon < 1 || mon > 12 || day < 1 || day > 31 || hh > 23 || mm > 59 || ss > 59) {
    return { date: null, isAllDay: false };
  }
  const isUtc = Boolean(m[7]);
  const dt = isUtc
    ? new Date(Date.UTC(yr, mon - 1, day, hh, mm, ss))
    : new Date(yr, mon - 1, day, hh, mm, ss);
  if (!Number.isFinite(dt.getTime())) return { date: null, isAllDay: false };
  return { date: dt, isAllDay: false };
}

function matchCourseId(courseName, courses = []) {
  if (!courseName || !Array.isArray(courses) || courses.length === 0) return '';
  const targetNorm = normMatch(courseName);
  if (!targetNorm) return '';

  let bestId = '';
  let bestScore = 0;

  for (const c of courses) {
    if (!c || !c.id) continue;
    const candidates = [c.name, c.rawName, c.code].filter(Boolean);
    for (let i = 0; i < candidates.length; i++) {
      const candNorm = normMatch(candidates[i]);
      if (!candNorm) continue;
      let score = 0;
      if (candNorm === targetNorm) {
        score = 1000 + candNorm.length;
      } else if (i === 2 && candNorm.length >= 2) {
        const re = new RegExp(`(?:^| )${candNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`);
        if (re.test(targetNorm)) score = 600 + candNorm.length;
      } else if (candNorm.length >= 4 && targetNorm.includes(candNorm)) {
        score = 400 + candNorm.length;
      } else if (targetNorm.length >= 4 && candNorm.includes(targetNorm)) {
        score = 300 + targetNorm.length;
      }
      if (score > bestScore) {
        bestScore = score;
        bestId = String(c.id);
      }
    }
  }
  return bestId;
}

function extractDayLabel(text) {
  const m = /\b(day\s*(?:1[0-4]|[1-9]|[a-h]))\b/i.exec(String(text || ''));
  if (!m) return '';
  const suffix = m[1].replace(/^day\s*/i, '').toUpperCase();
  return `Day ${suffix}`;
}

function extractRoom(locationRaw, summaryRaw, descRaw) {
  const loc = cleanText(locationRaw);
  if (loc) return loc;
  const re = /(?:room|rm\.?|教室)\s*[:#：]?\s*([A-Za-z0-9-]+(?:\s+[A-Za-z0-9-]+)?)/i;
  for (const src of [summaryRaw, descRaw]) {
    const m = re.exec(String(src || ''));
    if (m && m[1]) {
      return cleanText(m[1].split(/[;,|\n)]/)[0]);
    }
  }
  return '';
}

function extractTeacher(descRaw) {
  const m = /(?:teacher|instructor|faculty|老师|教师)\s*[:：]\s*([^\n,;|]+)/i.exec(String(descRaw || ''));
  return m ? cleanText(m[1]) : '';
}

function extractPeriod(summaryRaw, descRaw) {
  const re = /\bperiod\s*(\d{1,2})\b/i;
  for (const src of [descRaw, summaryRaw]) {
    const m = re.exec(String(src || ''));
    if (m) return m[1];
  }
  return '';
}

function cleanCourseTitle(summaryRaw) {
  let s = cleanText(summaryRaw);
  if (!s) return '';
  s = s
    .replace(/^\s*\[day\s*(?:1[0-4]|[1-9]|[a-h])\]\s*[-–—:|·]?\s*/i, '')
    .replace(/^\s*\(day\s*(?:1[0-4]|[1-9]|[a-h])\)\s*[-–—:|·]?\s*/i, '')
    .replace(/^\s*day\s*(?:1[0-4]|[1-9]|[a-h])\s*[-–—:|·]\s*/i, '')
    .replace(/\s*[-–—:|·]\s*day\s*(?:1[0-4]|[1-9]|[a-h])\s*$/i, '')
    .replace(/\s*[\[(]day\s*(?:1[0-4]|[1-9]|[a-h])[\])]\s*$/i, '')
    .replace(/\s*[\[(]\s*(?:room|rm\.?)\s*[:#]?\s*[A-Za-z0-9-]+(?:\s+[A-Za-z0-9-]+)?\s*[\])]\s*$/i, '');
  return cleanText(s) || cleanText(summaryRaw);
}

/**
 * 解析 iCalendar (.ics) 课表文本为标准 timetable 结构（datedEvents + 推断 weekly slots）
 */
export function parseIcsToTimetable(icsText, courses = []) {
  const updatedAt = new Date().toISOString();
  if (typeof icsText !== 'string' || !icsText.trim()) {
    return {
      mode: 'weekly',
      source: 'ics',
      updatedAt,
      slots: [],
      datedEvents: [],
      stats: { totalEvents: 0, timedClasses: 0 },
    };
  }

  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  let inEvent = false;
  let cur = null;
  let totalEvents = 0;
  const rawDated = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^BEGIN:VEVENT$/i.test(trimmed)) {
      inEvent = true;
      totalEvents += 1;
      cur = {};
      continue;
    }
    if (/^END:VEVENT$/i.test(trimmed)) {
      if (inEvent && cur) {
        const startInfo = parseIcsDateTime(cur.DTSTART);
        const endInfo = parseIcsDateTime(cur.DTEND);
        if (!startInfo.isAllDay && !endInfo.isAllDay && startInfo.date && endInfo.date) {
          const durationMin = Math.round((endInfo.date.getTime() - startInfo.date.getTime()) / 60000);
          if (durationMin >= 15 && durationMin <= 240) {
            const summary = unesc(cur.SUMMARY?.value || '');
            const location = unesc(cur.LOCATION?.value || '');
            const description = unesc(cur.DESCRIPTION?.value || '');
            const courseName = cleanCourseTitle(summary);
            if (courseName) {
              rawDated.push({
                date: toDateKey(startInfo.date),
                weekday: startInfo.date.getDay(),
                start: toHHMM(startInfo.date),
                end: toHHMM(endInfo.date),
                period: extractPeriod(summary, description),
                courseName,
                courseId: matchCourseId(courseName, courses),
                room: extractRoom(location, summary, description),
                teacher: extractTeacher(description),
                dayLabel: extractDayLabel(summary) || extractDayLabel(description),
              });
            }
          }
        }
      }
      inEvent = false;
      cur = null;
      continue;
    }
    if (!inEvent || !cur || !line) continue;
    const prop = parseIcsPropLine(line);
    if (!prop) continue;
    if (prop.name === 'SUMMARY' || prop.name === 'LOCATION' || prop.name === 'DESCRIPTION' || prop.name === 'DTSTART' || prop.name === 'DTEND') {
      cur[prop.name] = prop;
    }
  }

  rawDated.sort((a, b) => (
    a.date.localeCompare(b.date)
    || a.start.localeCompare(b.start)
    || a.courseName.localeCompare(b.courseName)
  ));

  const datedEvents = [];
  const seenDated = new Set();
  for (const ev of rawDated) {
    const k = `${ev.date}|${ev.start}|${ev.end}|${ev.courseName}`;
    if (seenDated.has(k)) continue;
    seenDated.add(k);
    datedEvents.push(ev);
  }

  const weekdayEvents = datedEvents.filter((ev) => ev.weekday >= 1 && ev.weekday <= 5);
  const slotSource = weekdayEvents.length > 0 ? weekdayEvents : datedEvents;
  let latestWeekKey = '';
  for (const ev of slotSource) {
    const wk = mondayKeyForDateKey(ev.date);
    if (wk && wk > latestWeekKey) latestWeekKey = wk;
  }

  const slots = [];
  const seenSlots = new Set();
  for (const ev of slotSource) {
    if (latestWeekKey && mondayKeyForDateKey(ev.date) !== latestWeekKey) continue;
    const k = `${ev.weekday}|${ev.start}|${ev.courseName}`;
    if (seenSlots.has(k)) continue;
    seenSlots.add(k);
    slots.push({
      weekday: ev.weekday,
      period: ev.period,
      start: ev.start,
      end: ev.end,
      courseName: ev.courseName,
      courseId: ev.courseId,
      room: ev.room,
      teacher: ev.teacher,
      dayLabel: ev.dayLabel,
    });
  }
  slots.sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start) || a.courseName.localeCompare(b.courseName));

  return {
    mode: datedEvents.length > 0 ? 'dated' : 'weekly',
    source: 'ics',
    updatedAt,
    slots,
    datedEvents,
    stats: { totalEvents, timedClasses: datedEvents.length },
  };
}
