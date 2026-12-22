/**
 * 历史快照对比（Diff Engine）
 * 追踪：新作业、DDL 变更、新成绩、改分、分类均分变动、总评变动、新评语
 */
import { roundTo, toNum } from './grading.js';

export function isNotAssessed(task) {
  if (!task) return false;
  if (task.status === 'not_assessed') return true;
  const text = `${task.rawStatus || ''} ${task.statusText || ''}`.trim();
  return /not\s+assessed(\s+yet)?/i.test(text);
}

export function parseDueMs(dueDate) {
  if (!dueDate) return NaN;
  const raw = String(dueDate).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 23, 59, 0).getTime();
  }
  return new Date(raw).getTime();
}

function taskPct(t) {
  const s = toNum(t?.score, null);
  const m = toNum(t?.maxScore, 100);
  if (s === null || m === null || m <= 0) return null;
  return roundTo((s / m) * 100, 1);
}

export function diffSnapshots(prev, next, nowIso = new Date().toISOString()) {
  if (!prev || !next) return [];
  if ((prev.courses || []).length === 0 && (prev.tasks || []).length === 0) return [];

  const events = [];
  const statusEvents = [];
  const prevCourses = new Map((prev.courses || []).map((c) => [c.id, c]));
  const prevTasks = new Map((prev.tasks || []).map((t) => [t.id, t]));
  const parsedNow = new Date(nowIso).getTime();
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const addedTasks = (next.tasks || []).filter((t) => !prevTasks.has(t.id));
  const emitNewTasks = addedTasks.length <= 8;

  for (const c of next.courses || []) {
    const old = prevCourses.get(c.id);
    if (!old) continue;
    const oldPct = toNum(old.overallPercent, null);
    const newPct = toNum(c.overallPercent, null);
    if (oldPct !== null && newPct !== null && Math.abs(oldPct - newPct) >= 0.05) {
      const up = newPct > oldPct;
      events.push({
        id: `course_pct:${c.id}:${newPct}`,
        type: 'course_overall_changed',
        category: 'grade',
        severity: up ? 'positive' : 'warning',
        title: `${c.name} 总评${up ? '上升' : '变动'}`,
        detail: `${oldPct.toFixed(2)}% → ${newPct.toFixed(2)}%（${up ? '+' : ''}${roundTo(newPct - oldPct, 2)}%）`,
        courseId: c.id,
        createdAt: nowIso,
        read: false,
      });
    }

    const oldCats = new Map((old.categories || []).map((x) => [x.name, x]));
    for (const cat of c.categories || []) {
      const oc = oldCats.get(cat.name);
      if (!oc) continue;
      const oAvg = toNum(oc.average, null);
      const nAvg = toNum(cat.average, null);
      if (oAvg === null && nAvg !== null) {
        events.push({
          id: `cat_new:${c.id}:${cat.name}:${nAvg}`,
          type: 'category_graded',
          category: 'grade',
          severity: 'positive',
          title: `${c.name} · ${cat.name} 已出分`,
          detail: `当前分类均分 ${nAvg.toFixed(2)}%（权重 ${cat.weight ?? '?'}%）`,
          courseId: c.id,
          createdAt: nowIso,
          read: false,
        });
      }
    }
  }

  for (const t of next.tasks || []) {
    const old = prevTasks.get(t.id);
    if (!old) {
      if (emitNewTasks) {
        const dueMs = parseDueMs(t.dueDate);
        const isNotStale = !Number.isFinite(dueMs) || dueMs >= nowMs - 86400000;
        if (isNotStale) {
          events.push({
            id: `task_new:${t.id}`,
            type: 'new_task',
            category: 'ddl',
            severity: 'info',
            title: `新任务：${t.title}`,
            detail: `${t.courseName || ''}${t.dueDate ? ` · 截止 ${formatEventDue(t)}` : ''}`,
            courseId: t.courseId,
            taskId: t.id,
            url: t.url || '',
            createdAt: nowIso,
            read: false,
          });
        }
      }
      continue;
    }

    if ((old.dueDate || '') !== (t.dueDate || '') && t.dueDate) {
      events.push({
        id: `task_due:${t.id}:${t.dueDate}`,
        type: 'due_changed',
        category: 'ddl',
        severity: 'warning',
        title: `DDL 变更：${t.title}`,
        detail: `${formatEventDue(old)} → ${formatEventDue(t)}`,
        courseId: t.courseId,
        taskId: t.id,
        url: t.url || '',
        createdAt: nowIso,
        read: false,
      });
    }

    const op = taskPct(old);
    const np = taskPct(t);
    if (op === null && np !== null) {
      events.push({
        id: `task_grade:${t.id}:${np}`,
        type: 'new_grade',
        category: 'grade',
        severity: np >= 90 ? 'positive' : (np < 80 ? 'warning' : 'info'),
        title: `新成绩：${t.title} (${np}%)`,
        detail: `${t.courseName || ''} · ${t.score}/${t.maxScore}`,
        courseId: t.courseId,
        taskId: t.id,
        url: t.url || '',
        createdAt: nowIso,
        read: false,
      });
    } else if (op !== null && np !== null && Math.abs(op - np) >= 0.05) {
      events.push({
        id: `task_chg:${t.id}:${op}_${np}`,
        type: 'grade_changed',
        category: 'grade',
        severity: np > op ? 'positive' : 'warning',
        title: `改分：${t.title} (${op}% → ${np}%)`,
        detail: `${t.courseName || ''}`,
        courseId: t.courseId,
        taskId: t.id,
        url: t.url || '',
        createdAt: nowIso,
        read: false,
      });
    }

    const oldComment = String(old.teacherComment || '').trim();
    const newComment = String(t.teacherComment || '').trim();
    if (newComment && newComment !== oldComment) {
      events.push({
        id: `task_comment:${t.id}:${nowIso}`,
        type: 'new_comment',
        category: 'grade',
        severity: 'info',
        title: oldComment ? `评语更新：${t.title}` : `新评语：${t.title}`,
        detail: newComment.slice(0, 1500),
        courseId: t.courseId,
        taskId: t.id,
        url: t.url || '',
        createdAt: nowIso,
        read: false,
      });
    }

    const oldStatus = String(old.status || '').trim();
    const newStatus = String(t.status || '').trim();
    const oldStatusText = String(old.statusText || '').trim();
    const newStatusText = String(t.statusText || '').trim();
    const statusChanged = oldStatus !== newStatus && (oldStatus || newStatus);
    const statusTextChanged = Boolean(oldStatusText && newStatusText && oldStatusText.toLowerCase() !== newStatusText.toLowerCase())
      || isNotAssessed(old) !== isNotAssessed(t);
    const isNoisyNotAssessedFlip = isNotAssessed(old) && isNotAssessed(t)
      && ((oldStatus === 'submitted' && newStatus === 'upcoming') || (oldStatus === 'upcoming' && newStatus === 'submitted'));

    if ((statusChanged || statusTextChanged) && !isNoisyNotAssessedFlip) {
      const oldLabel = oldStatusText || oldStatus || '未知';
      const newLabel = newStatusText || newStatus || '未知';
      const severity = newStatus === 'missing'
        ? 'warning'
        : (newStatus === 'graded' || newStatus === 'submitted' ? 'positive' : 'info');
      statusEvents.push({
        id: `task_status:${t.id}:${oldStatus || oldStatusText}_${newStatus || newStatusText}`,
        type: 'task_status_changed',
        category: 'ddl',
        severity,
        title: `状态变更：${t.title}`,
        detail: `${t.courseName ? `${t.courseName} · ` : ''}${oldLabel} → ${newLabel}`,
        courseId: t.courseId,
        taskId: t.id,
        url: t.url || '',
        createdAt: nowIso,
        read: false,
      });
    }
  }

  if (statusEvents.length <= 10) {
    events.push(...statusEvents);
  }

  return events;
}

function formatEventDue(task) {
  if (!task.dueDate) return '未定';
  if (/^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)) return task.dueDate;
  const d = new Date(task.dueDate);
  if (!Number.isFinite(d.getTime())) return '未定';
  const pad = n => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return task.dueTimeExplicit === false ? day : `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function classifyTaskBucket(task, localDoneMap = {}, now = new Date()) {
  if (!task) return 'later';
  if (localDoneMap?.[task.id] || task.status === 'graded' || task.status === 'completed') return 'done';
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const dueMs = parseDueMs(task.dueDate);
  const hasDueDate = Number.isFinite(dueMs);
  // 上传入口会在截止前显示 Not submitted。以有效截止时间区分待交和逾期。
  if (task.status === 'missing' && (!hasDueDate || dueMs <= nowMs)) return 'overdue';

  if (task.status === 'submitted' && !(hasDueDate && dueMs > nowMs && isNotAssessed(task))) {
    return 'done';
  }
  if (task.status === 'upcoming' && task.sectionHint === 'completed' && hasDueDate && dueMs < nowMs) {
    return 'done';
  }

  if (!hasDueDate) return 'later';
  const diffMs = dueMs - nowMs;
  if (diffMs < 0) return 'overdue';
  if (diffMs <= 24 * 3600 * 1000) return 'today';
  if (diffMs <= 7 * 24 * 3600 * 1000) return 'week';
  return 'later';
}

export function formatCountdown(isoDate, now = new Date()) {
  if (!isoDate) return { text: '未定', level: 'muted' };
  const diffMs = parseDueMs(isoDate) - now.getTime();
  if (!Number.isFinite(diffMs)) return { text: '未定', level: 'muted' };
  const absMin = Math.round(Math.abs(diffMs) / 60000);
  const days = Math.floor(absMin / 1440);
  const hrs = Math.floor((absMin % 1440) / 60);
  const mins = absMin % 60;
  if (diffMs < 0) {
    return { text: days > 0 ? `逾期 ${days}天` : `逾期 ${hrs || mins}${hrs ? '时' : '分'}`, level: 'danger' };
  }
  if (days >= 2) return { text: `剩 ${days} 天`, level: days <= 3 ? 'warn' : 'info' };
  if (days === 1) return { text: `剩 1天${hrs}时`, level: 'warn' };
  if (hrs >= 1) return { text: `剩 ${hrs}时${mins}分`, level: 'warn' };
  return { text: `剩 ${Math.max(1, mins)} 分`, level: 'danger' };
}
