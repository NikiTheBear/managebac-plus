const WEB_URL = 'http://127.0.0.1:4321';
const MANAGEBAC_ORIGINS = ['https://*.managebac.cn/*', 'https://*.managebac.com/*'];
let activeManageBacOrigin = '';

// 弹窗跟随工作台的「十一配色」主题设置（浅色 / 深色 / 跟随系统）
function applyThemePreference(pref) {
  const sysDark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const dark = pref === 'dark' || (pref !== 'light' && sysDark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
try {
  chrome.storage?.local?.get?.(['mbp_db_v1'], (res) => {
    void chrome.runtime?.lastError;
    const saved = res?.mbp_db_v1?.settings?.theme;
    applyThemePreference(saved === 'dark' || saved === 'system' ? saved : 'light');
  });
} catch { /* 保持默认浅色 */ }

function requestManageBacHostAccess() {
  const origins = activeManageBacOrigin ? [`${activeManageBacOrigin}/*`] : MANAGEBAC_ORIGINS;
  return new Promise((resolve) => {
    if (!chrome.permissions?.request) {
      resolve(true);
      return;
    }
    try {
      chrome.permissions.request({ origins }, (granted) => {
        const err = chrome.runtime?.lastError;
        resolve(!err && Boolean(granted));
      });
    } catch {
      resolve(false);
    }
  });
}

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  try {
    const activeUrl = new URL(tabs?.[0]?.url || '');
    if (activeUrl.protocol === 'https:' && /(^|\.)managebac\.(?:cn|com)$/i.test(activeUrl.hostname)) {
      activeManageBacOrigin = activeUrl.origin;
    }
  } catch { /* fall back to the declared hosts */ }
});

function send(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, (r) => resolve(r || { ok: false })));
}

function showMsg(text) {
  const el = document.getElementById('msg');
  el.textContent = text;
  el.classList.remove('hidden');
}

function formatSyncTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function modeLabel(mode) {
  if (mode === 'background_tab') return '后台补全';
  if (mode === 'current_page') return '实时页';
  if (mode === 'fetch') return '快速抓取';
  return '';
}

function renderFooter(serverOnline) {
  const modeEl = document.getElementById('foot-mode');
  const serverEl = document.getElementById('foot-server');
  if (modeEl) modeEl.textContent = '数据存于本机浏览器 · 无需本地服务器';
  if (!serverEl) return;
  serverEl.textContent = '';
  if (!serverOnline) return;
  serverEl.appendChild(document.createTextNode(' · '));
  const link = document.createElement('a');
  link.id = 'link-local-server';
  link.href = '#';
  link.textContent = '本地服务 4321 ↗';
  link.className = 'foot-link';
  link.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: WEB_URL });
    window.close();
  });
  serverEl.appendChild(link);
}

async function refresh() {
  const res = await send({ type: 'GET_POPUP_STATE' });
  const pill = document.getElementById('status-pill');
  const serverOnline = Boolean(res?.health?.serverOnline || res?.serverHealth?.online);
  pill.textContent = serverOnline ? '扩展 + 本地服务' : '零服务器 · 就绪';
  pill.className = 'pill online';
  renderFooter(serverOnline);

  const unread = res?.health?.unreadCount;
  document.getElementById('btn-inbox').textContent = unread ? `消息中心 · ${unread} 条未读` : '消息中心';

  const last = res?.local?.mbp_last_result || {};
  const report = res?.health?.lastSyncReport || res?.local?.mbp_last_sync_report || last.lastSyncReport || null;
  const totalCourses = res?.health?.courseCount ?? report?.totalCourses ?? last.courseCount ?? 0;

  const isNone = res?.health?.weightingMode === 'none';
  const wBox = document.getElementById('stat-w-box');
  const uLbl = document.getElementById('gpa-u-label');
  const statsRow = document.getElementById('stats-row');
  if (wBox) wBox.classList.toggle('hidden', isNone);
  if (statsRow) statsRow.style.gridTemplateColumns = isNone ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)';
  if (uLbl) uLbl.textContent = isNone ? '当前 GPA' : '未加权 GPA';

  const grades = res?.health && ('unweightedGpa' in res.health || 'weightedGpa' in res.health)
    ? res.health
    : last;
  document.getElementById('gpa-w').textContent = grades.weightedGpa != null ? Number(grades.weightedGpa).toFixed(2) : '—';
  document.getElementById('gpa-u').textContent = grades.unweightedGpa != null ? Number(grades.unweightedGpa).toFixed(2) : '—';
  document.getElementById('course-cnt').textContent = String(totalCourses);

  const metaEl = document.getElementById('sync-meta');
  if (report) {
    const courses = report.perCourse || report.courses || [];
    const overall = report.coursesWithOverall ?? courses.filter((c) => c.overallPercent != null || c.overallLetter).length;
    const catCnt = report.coursesWithCategories ?? courses.filter((c) => c.categoryCount > 0).length;
    const totCnt = report.totalCourses ?? report.courseCount ?? totalCourses;
    const taskCnt = report.totalTasks ?? report.taskCount ?? last.taskCount ?? 0;
    const parts = [`${overall}/${totCnt} 科有总评`];
    if (catCnt) parts.push(`${catCnt} 科有分类均分`);
    parts.push(`${taskCnt} 个任务`);
    if (report.timetable) {
      const tt = report.timetable;
      parts.push(tt.source === 'manual' ? '使用手动课表' : tt.lessons
        ? `课表 ${tt.days} 天 / ${tt.lessons} 节` : '尚无课表');
    }
    const m = modeLabel(report.mode);
    if (m) parts.push(m);
    const t = formatSyncTime(report.syncedAt || res?.local?.mbp_last_sync_at);
    if (t) parts.push(t);
    metaEl.textContent = `上次同步：${parts.join(' · ')}`;
    metaEl.classList.remove('hidden');
  } else {
    metaEl.classList.add('hidden');
  }

  if (res?.autoSync) {
    const chk = document.getElementById('auto-sync-enabled');
    const sel = document.getElementById('auto-sync-interval');
    if (chk) chk.checked = res.autoSync.enabled !== false;
    if (sel) {
      const sec = String(res.autoSync.intervalSeconds || 60);
      if (Array.from(sel.options).some((o) => o.value === sec)) sel.value = sec;
      else sel.value = '60';
    }
  }
}

document.getElementById('auto-sync-enabled')?.addEventListener('change', async (e) => {
  await send({ type: 'SET_AUTO_SYNC', enabled: e.target.checked });
  showMsg(e.target.checked ? '已开启自动同步（打开 MB 后按周期静默同步）' : '已暂停自动同步');
});

document.getElementById('auto-sync-interval')?.addEventListener('change', async (e) => {
  const secs = Number(e.target.value) || 60;
  await send({ type: 'SET_AUTO_SYNC', intervalSeconds: secs });
  const label = secs < 60 ? `${secs} 秒` : `${Math.round(secs / 60)} 分钟`;
  showMsg(`自动同步周期已设为每 ${label}`);
});

document.getElementById('btn-sync').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = '同步中…';
  showMsg('正在读取全部课程和课表，可关闭弹窗。');
  try {
    const hostAccessGranted = await requestManageBacHostAccess();
    const result = await send({ type: 'TRIGGER_SYNC' });
    await refresh();
    if (!result.ok) {
      showMsg(result.hint || '同步未完成，请刷新 ManageBac 页面后重试。');
      return;
    }
    if (!hostAccessGranted) {
      showMsg('同步完成，但未允许扩展访问全部 ManageBac 页面；后台成绩补全可能不完整。请在扩展详情 → 网站访问权限中设为“在所有网站上”。');
      return;
    }
    const warnings = result.syncReport?.warnings || [];
    showMsg(warnings.length ? `同步有 ${warnings.length} 条提醒。${warnings[0]}`
      : `已同步 ${result.courseCount} 门课程，${result.taskCount} 个任务。`);
  } finally {
    btn.disabled = false;
    btn.textContent = '同步全部课程和课表';
  }
});

document.getElementById('btn-open').addEventListener('click', async () => {
  await send({ type: 'OPEN_WORKBENCH', hash: '' });
  window.close();
});

document.getElementById('btn-inbox').addEventListener('click', async () => {
  await send({ type: 'OPEN_WORKBENCH', hash: '#messages' });
  window.close();
});

document.getElementById('btn-gpa').addEventListener('click', async () => {
  await send({ type: 'OPEN_WORKBENCH', hash: '#gpa-rules' });
  window.close();
});

refresh();
