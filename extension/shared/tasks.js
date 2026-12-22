import { classifyTaskBucket, parseDueMs } from './diff.js';

export function taskKind(task) {
  const type = String(task.typeTag || '').toLowerCase();
  if (type.includes('summative')) return 'summative';
  if (type.includes('formative')) return 'formative';
  return 'generic';
}

export function getTimelineBucket(task, localDone, now = new Date()) {
  const bucket = classifyTaskBucket(task, localDone, now);
  if (bucket === 'today' || (bucket === 'week' && parseDueMs(task.dueDate) - now.getTime() <= 48 * 3600000)) {
    return 'soon48';
  }
  return bucket;
}

function dueTime(task) {
  const time = parseDueMs(task.dueDate);
  return Number.isFinite(time) ? time : Infinity;
}

// Each card and its list share the same array, including when a search,
// course or day filter is active. The date strip ignores only the day.
export function taskCollections(tasks, { localDone, now = new Date(), weekOnly = false } = {}) {
  const lists = { all: [], soon48: [], summative: [], formative: [], generic: [], done: [] };
  const buckets = new Map();
  for (const task of tasks) {
    const bucket = getTimelineBucket(task, localDone, now);
    buckets.set(task, bucket);
    if (bucket === 'done') {
      lists.done.push(task);
      continue;
    }
    if (weekOnly && bucket !== 'week' && bucket !== 'soon48') continue;
    lists.all.push(task);
  }
  lists.all.sort((a, b) => dueTime(a) - dueTime(b));
  lists.done.sort((a, b) => {
    const aTime = dueTime(a);
    const bTime = dueTime(b);
    if (aTime === Infinity || bTime === Infinity) return aTime - bTime;
    return bTime - aTime;
  });
  for (const task of lists.all) {
    lists[taskKind(task)].push(task);
    const bucket = buckets.get(task);
    if (bucket === 'overdue' || bucket === 'soon48') lists.soon48.push(task);
  }
  return { lists, buckets };
}
