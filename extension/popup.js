const WEB_URL = 'http://127.0.0.1:4321';

function send(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, (r) => resolve(r || { ok: false })));
}

function showMsg(text) {
  const el = document.getElementById('msg');
  el.textContent = text;
  el.classList.remove('hidden');
}

async function refresh() {
  const res = await send({ type: 'GET_POPUP_STATE' });
  const pill = document.getElementById('status-pill');
  const online = Boolean(res?.health?.online);
  pill.textContent = online ? '网页已连接' : '网页未启动';
  pill.className = `pill ${online ? 'online' : 'offline'}`;

  const last = res?.local?.mbp_last_result || {};
  document.getElementById('gpa-w').textContent = last.weightedGpa != null ? Number(last.weightedGpa).toFixed(2) : '—';
  document.getElementById('gpa-u').textContent = last.unweightedGpa != null ? Number(last.unweightedGpa).toFixed(2) : '—';
  document.getElementById('course-cnt').textContent = String(res?.health?.courseCount || last.courseCount || 0);

  if (!online) {
    showMsg('在终端运行 npm start 即可开启本地 Web 看板（http://127.0.0.1:4321）。');
  }
}

document.getElementById('btn-sync').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = '同步中...';
  const res = await send({ type: 'TRIGGER_SYNC' });
  btn.disabled = false;
  btn.textContent = '一键同步全部课程';
  if (res.ok) {
    showMsg(`同步完成：${res.courseCount || 0} 门课、${res.taskCount || 0} 个任务。`);
  } else if (res.reason === 'server_offline') {
    showMsg('已抓到数据！启动 npm start 后再点一次即可推送进网页数据库。');
  } else {
    showMsg(res.hint || '请先打开并登录 bnds.managebac.cn');
  }
  await refresh();
});

document.getElementById('btn-open').addEventListener('click', () => {
  chrome.tabs.create({ url: WEB_URL });
});

refresh();
