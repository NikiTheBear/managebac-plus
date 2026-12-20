const WEB_URL = 'http://127.0.0.1:4321';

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

async function refresh() {
  const res = await send({ type: 'GET_POPUP_STATE' });
  const pill = document.getElementById('status-pill');
  const online = Boolean(res?.health?.online);
  pill.textContent = online ? '网页已连接' : '网页未启动';
  pill.className = `pill ${online ? 'online' : 'offline'}`;

  const last = res?.local?.mbp_last_result || {};
  const report = res?.local?.mbp_last_sync_report || last.syncReport || null;
  const totalCourses = res?.health?.courseCount ?? report?.totalCourses ?? last.courseCount ?? 0;

  document.getElementById('gpa-w').textContent = last.weightedGpa != null ? Number(last.weightedGpa).toFixed(2) : '—';
  document.getElementById('gpa-u').textContent = last.unweightedGpa != null ? Number(last.unweightedGpa).toFixed(2) : '—';
  document.getElementById('course-cnt').textContent = String(totalCourses);

  const metaEl = document.getElementById('sync-meta');
  if (report) {
    const catCnt = report.coursesWithCategories ?? 0;
    const totCnt = report.totalCourses ?? totalCourses;
    const taskCnt = report.totalTasks ?? last.taskCount ?? 0;
    const parts = [`含分类均分 ${catCnt}/${totCnt} 科`, `${taskCnt} 个任务`];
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
    if (sel) sel.value = String(res.autoSync.intervalMinutes || 15);
  }

  if (!online) {
    showMsg('网页服务未启动（已显示本地缓存）。在终端运行 npm start 即可连接 http://127.0.0.1:4321。');
  }
}

document.getElementById('auto-sync-enabled')?.addEventListener('change', async (e) => {
  await send({ type: 'SET_AUTO_SYNC', enabled: e.target.checked });
  showMsg(e.target.checked ? '已开启自动同步（打开 MB 或定时静默同步）' : '已暂停自动同步');
});

document.getElementById('auto-sync-interval')?.addEventListener('change', async (e) => {
  const mins = Number(e.target.value) || 15;
  await send({ type: 'SET_AUTO_SYNC', intervalMinutes: mins });
  showMsg(`自动同步周期已设为每 ${mins} 分钟`);
});

document.getElementById('btn-sync').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = '同步中...';
  const res = await send({ type: 'TRIGGER_SYNC' });
  btn.disabled = false;
  btn.textContent = '一键同步全部课程';
  if (res.ok) {
    const catInfo = res.coursesWithCategories != null ? `（${res.coursesWithCategories} 门含分类均分）` : '';
    showMsg(`同步完成：${res.courseCount || 0} 门课${catInfo}、${res.taskCount || 0} 个任务。`);
  } else if (res.reason === 'server_offline') {
    showMsg('已抓到数据并缓存在本地！启动 npm start 后再点一次即可推送进网页数据库。');
  } else {
    showMsg(res.hint || '请先打开并登录 bnds.managebac.cn');
  }
  await refresh();
});

document.getElementById('btn-open').addEventListener('click', () => {
  chrome.tabs.create({ url: WEB_URL });
});

document.getElementById('btn-gpa').addEventListener('click', () => {
  chrome.tabs.create({ url: `${WEB_URL}/#gpa-rules` });
});

refresh();
