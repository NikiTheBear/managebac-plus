/**
 * ManageBac+ Collector Service Worker (MV3)
 * 职责极简：
 *   1. 转发 content.js 采集的真实 BNDS 数据到本地 Web 服务 (http://127.0.0.1:4321/api/sync)
 *   2. 维护扩展本地轻量缓存（即使网页服务未启动也能在弹窗查看状态）
 *   3. 检测到新成绩/新任务变动时发送桌面通知并更新角标
 */

const WEB_API = 'http://127.0.0.1:4321';

async function checkServerHealth() {
  try {
    const r = await fetch(`${WEB_API}/api/health`, { cache: 'no-store' });
    if (!r.ok) return { online: false };
    return { online: true, ...(await r.json()) };
  } catch {
    return { online: false };
  }
}

async function pushSync(payload, silent = false) {
  await chrome.storage.local.set({ mbp_last_payload: payload, mbp_last_sync_at: new Date().toISOString() });
  try {
    const r = await fetch(`${WEB_API}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) return { ok: false, serverOnline: false, reason: `http_${r.status}` };
    const data = await r.json();
    await chrome.storage.local.set({ mbp_last_result: data });

    if (data.newEventsCount > 0) {
      await chrome.action.setBadgeText({ text: String(data.newEventsCount) });
      await chrome.action.setBadgeBackgroundColor({ color: '#0D9488' });
      if (!silent && chrome.notifications?.create) {
        chrome.notifications.create(`sync_${Date.now()}`, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('icons/icon128.png'),
          title: 'ManageBac+ 检测到新变动',
          message: `新增 ${data.newEventsCount} 条成绩或作业动态，点击查看网页看板。`,
        });
      }
    }
    return { ok: true, serverOnline: true, ...data };
  } catch {
    return { ok: false, serverOnline: false, reason: 'server_offline' };
  }
}

async function triggerActiveSync() {
  const tabs = await chrome.tabs.query({ url: 'https://*.managebac.cn/*' });
  if (tabs.length === 0) {
    return { ok: false, reason: 'no_mb_tab', hint: '请先在浏览器打开并登录 bnds.managebac.cn' };
  }
  const target = tabs.find((t) => t.active) || tabs[0];
  try {
    return await chrome.tabs.sendMessage(target.id, { type: 'RUN_FULL_SYNC' });
  } catch {
    return { ok: false, reason: 'reload_mb_tab', hint: '请先刷新一下 ManageBac 标签页再同步' };
  }
}

chrome.notifications.onClicked.addListener(() => {
  chrome.tabs.create({ url: WEB_API });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'PUSH_SYNC':
        sendResponse(await pushSync(msg.payload, Boolean(msg.silent)));
        return;
      case 'PUSH_DIAGNOSTIC': {
        await fetch(`${WEB_API}/api/diagnostic`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msg.report || {}),
        }).catch(() => {});
        sendResponse({ ok: true });
        return;
      }
      case 'TRIGGER_SYNC':
        sendResponse(await triggerActiveSync());
        return;
      case 'GET_POPUP_STATE': {
        const [health, local] = await Promise.all([
          checkServerHealth(),
          chrome.storage.local.get(['mbp_last_result', 'mbp_last_sync_at']),
        ]);
        sendResponse({ health, local });
        return;
      }
      default:
        sendResponse({ ok: false });
    }
  })().catch((err) => sendResponse({ ok: false, reason: String(err?.message || err) }));
  return true;
});
