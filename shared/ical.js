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
