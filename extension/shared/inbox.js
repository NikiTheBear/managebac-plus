/** One local inbox for ManageBac list previews, task comments and changes. */
export const INBOX_KINDS = {
  announcement: '班级消息',
  private: '私信',
  notice: '站内通知',
  feedback: '老师评语',
  deadline: '作业与改期',
  grade: '成绩',
  status: '提交状态',
};

const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function schoolLink(origin, path) {
  if (!/^https:\/\/[a-z0-9-]+\.managebac\.(cn|com)$/i.test(origin || '')) return '';
  try {
    const url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password || !url.pathname.startsWith('/student/')) return '';
    return url.origin + url.pathname;
  } catch {
    return '';
  }
}

function messageKind(title, path) {
  if (/\/(?:messages|conversations|inbox)\//.test(path)
    || /\b(?:private|direct|personal) message\b|^new message(?: from| received|:|$)|私信|私人消息/i.test(title)) return 'private';
  if (/\/(?:class_stream|discussions|announcements|posts)(?:\/|$)/.test(path)
    || /\b(?:announcement|discussion|class (?:message|post|stream|digest)|group message)\b|公告|班级消息|班级动态|讨论/i.test(title)) return 'announcement';
  return 'notice';
}

function matchCourse(courses, path, text) {
  const id = path.match(/^\/student\/classes\/(\d+)\//)?.[1];
  if (id) return courses.find(c => c.id === id);
  const normalized = text.toLowerCase().replace(/\s+/g, ' ');
  for (const key of ['code', 'rawName', 'name']) {
    const matches = courses.filter(c => {
      const label = cleanText(c[key], 150).toLowerCase();
      if (label.length < 2) return false;
      const at = normalized.indexOf(label);
      return at >= 0 && !/[a-z0-9]/.test(normalized[at - 1] || '')
        && !/[a-z0-9]/.test(normalized[at + label.length] || '');
    });
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return undefined;
  }
}

/** Store only text previews, never raw HTML, query tokens or arbitrary destination URLs. */
export function mergeMessages(dataset, incoming, now, addedOut = null) {
  const prior = dataset.messages || [];
  if (!Array.isArray(incoming) || !incoming.length) return 0;
  const byId = new Map(prior.map(m => [m.id, m]));
  const seen = new Set();
  let added = 0;
  for (const raw of incoming.slice(0, 400)) {
    const url = schoolLink(dataset.schoolOrigin, raw?.url);
    if (!url) continue;
    const path = new URL(url).pathname.replace(/\/$/, '');
    const isClass = /^\/student\/classes\/\d+\/(?:class_stream|discussions|announcements|posts)(?:\/\d+)?$/.test(path);
    if (!isClass && !/^\/student\/(?:notifications|messages|conversations|inbox)\/\d+$/.test(path)) continue;
    let title = cleanText(raw.title, 220);
    const detail = cleanText(raw.detail, 1500);
    if (!title) continue;
    const assignment = detail.match(/\bupdated the task\s+(.{1,160}?)\s+in\s+/i)?.[1];
    if (/^updated task$/i.test(title) && assignment) title = `作业更新 · ${assignment}`;
    const course = matchCourse(dataset.courses, path, `${raw.context || ''} ${title} ${detail}`);
    if (isClass && !course) continue;
    const listPost = isClass && !/\/\d+$/.test(path);
    if (listPost && !/^[a-z0-9_-]{1,64}$/i.test(raw.key || '')) continue;
    const id = `mb:${path}${listPost ? '#' + raw.key : ''}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const old = byId.get(id);
    const timestamp = Date.parse(raw.createdAt);
    const createdAt = Number.isFinite(timestamp) && timestamp <= Date.parse(now) + 60000
      ? new Date(timestamp).toISOString() : old?.createdAt || null;
    const read = old?.read ?? (typeof raw.unread === 'boolean' ? !raw.unread : !prior.length);
    const entry = {
      id, url, title, detail: detail || old?.detail || '', kind: messageKind(title, path),
      courseId: course?.id || old?.courseId || '', createdAt, receivedAt: old?.receivedAt || now,
      read, starred: old?.starred || false,
    };
    if (!old && !read && prior.length) {
      added++;
      if (Array.isArray(addedOut)) addedOut.push(entry);
    }
    byId.set(id, entry);
  }
  if (seen.size) {
    dataset.messages = Array.from(byId.values())
      .sort((a, b) => Number(b.starred) - Number(a.starred) || b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, 300);
    dataset.messagesSyncedAt = now;
  }
  return added;
}

function eventKind(event) {
  if (event.type === 'new_comment') return 'feedback';
  if (event.type === 'task_status_changed') return 'status';
  if (event.type === 'new_task' || event.type === 'due_changed') return 'deadline';
  return 'grade';
}

export function buildInbox({ dataset, events = [] }) {
  const courses = new Map((dataset.courses || []).map(c => [c.id, c]));
  const tasks = new Map((dataset.tasks || []).map(t => [t.id, t]));
  const comments = new Set();
  const items = (dataset.messages || []).map(m => ({ ...m, source: 'ManageBac' }));
  for (const event of events) {
    const task = tasks.get(event.taskId);
    const item = { ...event, kind: eventKind(event), source: '本地动态', url: event.url || task?.url };
    // Only the most recent change can use the current comment. Keep older revisions intact.
    if (item.kind === 'feedback' && task?.teacherComment && !comments.has(task.id)) {
      comments.add(task.id);
      item.detail = task.teacherComment;
    }
    items.push(item);
  }
  for (const task of tasks.values()) {
    if (!task.teacherComment?.trim() || comments.has(task.id)) continue;
    items.push({
      id: `comment:${task.id}`, kind: 'feedback', source: '作业评语', taskId: task.id,
      title: task.title, detail: task.teacherComment, courseId: task.courseId, url: task.url,
      read: task.commentRead ?? true, starred: task.commentStarred || false,
    });
  }
  for (const item of items) {
    item.courseName = courses.get(item.courseId)?.name || tasks.get(item.taskId)?.courseName || '';
    item.url = schoolLink(dataset.schoolOrigin, item.url);
  }
  const time = m => Date.parse(m.createdAt || m.receivedAt) || 0;
  return items.sort((a, b) => time(b) - time(a));
}

export function filterInbox(items, { kind, course, mode, query = '' } = {}) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(item => {
    if (mode === 'unread' && item.read) return false;
    if (mode === 'starred' && !item.starred) return false;
    if (kind && item.kind !== kind) return false;
    if (course && item.courseId !== course) return false;
    if (!words.length) return true;
    const text = [item.title, item.detail, item.courseName, INBOX_KINDS[item.kind]].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
}
