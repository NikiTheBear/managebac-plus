/**
 * ManageBac+ Collector Service Worker (MV3)
 * 职责：
 *   1. 转发 content.js 采集的真实 ManageBac 数据到本地 Web 服务 (http://127.0.0.1:4321/api/sync)
 *   2. 维护扩展本地轻量缓存（mbp_last_result / mbp_last_sync_report），离线时弹窗也可查看
 *   3. 后台复用单个隐藏标签页补全缺失 Task Category Averages 的课程（SWEEP_COURSES_IN_BG_TAB）
 *   4. 检测到新成绩/新任务变动时发送桌面通知并更新角标
 */

const WEB_API = 'http://127.0.0.1:4321';
const SWEEP_TIMEOUT_MS = 5000;
const SWEEP_POLL_INTERVAL_MS = 350;
const AUTO_SYNC_ALARM = 'mbp_auto_sync';
const DEFAULT_AUTO_SYNC_INTERVAL_SEC = 60;

let bgSweepInProgress = false;
let bgSweepTabId = null;

function clampIntervalSeconds(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_AUTO_SYNC_INTERVAL_SEC;
  return Math.max(30, Math.min(3600, Math.round(n)));
}

function getInFlightLockMs(intervalSeconds) {
  return Math.min(90000, Math.max(20000, intervalSeconds * 1000 - 5000));
}

async function getAutoSyncConfig() {
  const data = await chrome.storage.local.get([
    'mbp_auto_sync_enabled',
    'mbp_auto_sync_interval_sec',
    'mbp_auto_sync_interval',
    'mbp_last_full_sync_at',
    'mbp_last_full_sync_started_at',
  ]);
  const rawSec = data.mbp_auto_sync_interval_sec !== undefined
    ? data.mbp_auto_sync_interval_sec
    : DEFAULT_AUTO_SYNC_INTERVAL_SEC;
  return {
    enabled: data.mbp_auto_sync_enabled !== false,
    intervalSeconds: clampIntervalSeconds(rawSec),
    lastFullSyncAt: data.mbp_last_full_sync_at || null,
    lastFullSyncStartedAt: Number(data.mbp_last_full_sync_started_at) || 0,
  };
}

async function ensureAutoSyncAlarm() {
  if (!chrome.alarms?.create) return;
  const cfg = await getAutoSyncConfig();
  const existing = await chrome.alarms.get(AUTO_SYNC_ALARM);
  if (!cfg.enabled) {
    if (existing) await chrome.alarms.clear(AUTO_SYNC_ALARM);
    return;
  }
  // Service Worker 唤醒时保留原定触发时间，避免下一次同步不断推迟。
  const periodInMinutes = Math.max(1, cfg.intervalSeconds / 60);
  if (existing?.periodInMinutes !== periodInMinutes) {
    await chrome.alarms.create(AUTO_SYNC_ALARM, { periodInMinutes });
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isAllowedMbUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && /\.managebac\.(?:cn|com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

function withSweepHash(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!u.hash.includes('mbp_bg_sweep=1')) {
      u.hash = 'mbp_bg_sweep=1';
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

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
  const nowIso = new Date().toISOString();
  const storagePatch = {
    // Message previews belong only in the local database, not a second extension cache.
    mbp_last_payload: { ...payload, messages: [] },
    mbp_last_sync_at: nowIso,
  };
  if (payload?.syncReport && payload.syncReport.mode !== 'current_page') {
    storagePatch.mbp_last_sync_report = payload.syncReport;
  }
  // 本地缓存写入失败时仍需把数据传给工作台。
  await chrome.storage.local.set(storagePatch).catch(() => {});

  try {
    const r = await fetch(`${WEB_API}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) return { ok: false, serverOnline: false, reason: `http_${r.status}` };
    const data = await r.json();
    const resPatch = { mbp_last_result: data };
    if (data?.lastSyncReport) resPatch.mbp_last_sync_report = data.lastSyncReport;
    await chrome.storage.local.set(resPatch).catch(() => {});

    if (Number.isInteger(data.unreadCount) || data.newEventsCount > 0) {
      const count = data.unreadCount ?? data.newEventsCount;
      await chrome.action.setBadgeText({ text: count ? String(count) : '' });
      await chrome.action.setBadgeBackgroundColor({ color: '#0D9488' });
      if (data.newEventsCount > 0 && !silent && chrome.notifications?.create) {
        chrome.notifications.create(`sync_${Date.now()}`, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('icons/icon128.png'),
          title: 'ManageBac+ 检测到新变动',
          message: `有 ${data.newEventsCount} 条新动态，点击打开消息中心。`,
        });
      }
    }
    return { ok: true, serverOnline: true, ...data };
  } catch {
    return { ok: false, serverOnline: false, reason: 'server_offline' };
  }
}

// 闹钟、各标签页定时器和手动按钮共用同一次全量同步。
let fullSync = null;
function triggerActiveSync(silent = false, preferredId = null) {
  if (fullSync && !silent) {
    // 手动请求与自动冷却检查同时到达时，仍应真正执行一次。
    return fullSync.then((result) => result.skipped === 'cooldown'
      ? triggerActiveSync(false, preferredId) : result);
  }
  if (!fullSync) {
    fullSync = runSync(silent, preferredId).finally(() => { fullSync = null; });
  }
  return fullSync;
}

async function runSync(silent, preferredId) {
  const cfg = await getAutoSyncConfig();
  if (silent) {
    const last = new Date(cfg.lastFullSyncAt || 0).getTime();
    const cooldown = cfg.intervalSeconds * 1000 - 5000;
    if (!cfg.enabled || Date.now() - last < cooldown
      || Date.now() - cfg.lastFullSyncStartedAt < getInFlightLockMs(cfg.intervalSeconds)) {
      return { ok: true, skipped: 'cooldown' };
    }
  }
  const tabs = await chrome.tabs.query({ url: ['https://*.managebac.cn/*', 'https://*.managebac.com/*'] });
  const targets = tabs.filter((t) => t.id !== bgSweepTabId && !t.discarded
    && isAllowedMbUrl(t.url) && /^\/student(?:\/|$)/.test(new URL(t.url).pathname)
    && !t.url.includes('mbp_bg_sweep=1'));
  if (!targets.length) {
    return { ok: false, reason: 'no_mb_tab', hint: '请先在浏览器打开并登录你的 ManageBac 学生工作区（如 bnds.managebac.cn）' };
  }
  const priority = (tab) => tab.id === preferredId ? 2 : Number(Boolean(tab.active));
  targets.sort((a, b) => priority(b) - priority(a));
  const startedAt = Date.now();
  await chrome.storage.local.set({ mbp_last_full_sync_started_at: startedAt });
  let success = false;
  try {
    for (const target of targets) {
      try {
        const result = await chrome.tabs.sendMessage(target.id, { type: 'RUN_FULL_SYNC', silent });
        if (result) {
          success = result.ok && !result.skipped;
          return result;
        }
      } catch { /* 更新插件后，旧页面可能还未刷新 */ }
    }
    return { ok: false, reason: 'reload_mb_tab', hint: '请刷新 ManageBac 标签页后重试' };
  } finally {
    // 周期从开始时计算。按完成时计算会让一次超过 5 秒的抓取跳过下个周期。
    await chrome.storage.local.set({
      mbp_last_full_sync_started_at: 0,
      ...(success ? { mbp_last_full_sync_at: new Date(startedAt).toISOString() } : {}),
    });
  }
}

async function sweepCourseInTab(tabId, course) {
  const targetId = String(course.id || '');
  const deadline = Date.now() + SWEEP_TIMEOUT_MS;
  let best = null;

  while (Date.now() < deadline) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_CURRENT_RENDERED_PAGE' });
      if (res?.ok && String(res.classId || '') === targetId) {
        const score = (res.categories?.length || 0) * 10
          + (res.overallPercent != null || res.overallLetter ? 5 : 0)
          + (res.tasks?.length || 0);
        const bestScore = best
          ? (best.categories?.length || 0) * 10
            + (best.overallPercent != null || best.overallLetter ? 5 : 0)
            + (best.tasks?.length || 0)
          : -1;
        if (score >= bestScore) best = res;
        if (res.categories?.length || res.overallLetter) {
          break;
        }
      }
    } catch {
      // 页面跳转或 content script 尚未注入完成，等待下一轮轮询
    }
    await sleep(SWEEP_POLL_INTERVAL_MS);
  }

  const hasCat = Array.isArray(best?.categories) && best.categories.length > 0;
  const hasOverall = best?.overallPercent != null || Boolean(best?.overallLetter);
  return {
    id: targetId,
    overallPercent: best?.overallPercent ?? null,
    overallLetter: best?.overallLetter || '',
    categories: hasCat ? best.categories : [],
    completionStats: best?.completionStats || null,
    tasks: Array.isArray(best?.tasks) ? best.tasks : [],
    semester: best?.semester || '',
    method: (hasCat || hasOverall) ? (best?.method || 'background_tab') : 'none',
    note: hasCat
      ? '后台标签页补全成功'
      : (hasOverall ? '后台标签页仅读取到 Overall' : '后台标签页等待超时，未发现分类均分'),
  };
}

async function sweepCoursesInBgTab(rawCourses) {
  if (bgSweepInProgress) {
    return { ok: false, reason: 'sweep_in_progress', results: [], warnings: ['已有后台补全任务正在进行'] };
  }
  const courses = (Array.isArray(rawCourses) ? rawCourses : [])
    .filter((c) => c && /^\d+$/.test(c.id) && isAllowedMbUrl(c.url)
      && ['core_tasks', 'tasks', 'assessments'].some((route) =>
        new URL(c.url).pathname === `/student/classes/${c.id}/${route}`));
  if (courses.length === 0) {
    return { ok: true, results: [], warnings: [], sweptCount: 0, recoveredCount: 0 };
  }

  bgSweepInProgress = true;
  const results = [];
  const warnings = [];
  let recoveredCount = 0;

  try {
    const firstUrl = withSweepHash(courses[0].url);
    const tab = await chrome.tabs.create({ url: firstUrl, active: false });
    bgSweepTabId = tab.id;

    for (let i = 0; i < courses.length; i++) {
      const course = courses[i];
      if (i > 0) {
        try {
          await chrome.tabs.update(bgSweepTabId, { url: withSweepHash(course.url) });
        } catch (err) {
          warnings.push(`${course.name || course.id}: 后台导航失败 (${err?.message || 'error'})`);
          continue;
        }
      }
      const res = await sweepCourseInTab(bgSweepTabId, course);
      results.push(res);
      if (res.categories.length > 0 || res.overallPercent !== null || res.overallLetter) {
        recoveredCount += 1;
      } else {
        warnings.push(`${course.name || course.id}: 后台标签页超时未提取到分类均分`);
      }
    }

    return { ok: true, results, warnings, sweptCount: courses.length, recoveredCount };
  } catch (err) {
    return {
      ok: false,
      reason: String(err?.message || err),
      results,
      warnings: warnings.concat([`后台补全异常: ${String(err?.message || err)}`]),
      sweptCount: courses.length,
      recoveredCount,
    };
  } finally {
    if (bgSweepTabId !== null) {
      try {
        await chrome.tabs.remove(bgSweepTabId);
      } catch { /* ignore */ }
    }
    bgSweepTabId = null;
    bgSweepInProgress = false;
  }
}

chrome.runtime.onInstalled?.addListener(() => { ensureAutoSyncAlarm().catch(() => {}); });
chrome.runtime.onStartup?.addListener(() => { ensureAutoSyncAlarm().catch(() => {}); });
ensureAutoSyncAlarm().catch(() => {});

chrome.alarms?.onAlarm?.addListener(async (alarm) => {
  if (alarm?.name === AUTO_SYNC_ALARM && !bgSweepInProgress) await triggerActiveSync(true);
});

chrome.notifications.onClicked.addListener(() => {
  chrome.tabs.create({ url: `${WEB_API}/#messages` });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'PUSH_SYNC':
        // 阻止后台补全临时标签页触发递归或重复推送
        if (bgSweepInProgress && sender?.tab?.id && sender.tab.id === bgSweepTabId) {
          sendResponse({ ok: true, skipped: 'bg_sweep_tab' });
          return;
        }
        sendResponse(await pushSync(msg.payload, Boolean(msg.silent)));
        return;
      case 'SWEEP_COURSES_IN_BG_TAB':
        sendResponse(await sweepCoursesInBgTab(msg.courses));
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
        sendResponse(await triggerActiveSync(Boolean(msg.silent), sender.tab?.id));
        return;
      case 'GET_AUTO_SYNC_CONFIG': {
        const cfg = await getAutoSyncConfig();
        sendResponse({ ok: true, enabled: cfg.enabled, intervalSeconds: cfg.intervalSeconds });
        return;
      }
      case 'SET_AUTO_SYNC': {
        const patch = {};
        if (msg.enabled !== undefined) patch.mbp_auto_sync_enabled = Boolean(msg.enabled);
        if (msg.intervalSeconds !== undefined) patch.mbp_auto_sync_interval_sec = clampIntervalSeconds(msg.intervalSeconds);
        await chrome.storage.local.set(patch);
        await ensureAutoSyncAlarm();
        const cfg = await getAutoSyncConfig();
        const tabs = await chrome.tabs.query({ url: ['https://*.managebac.cn/*', 'https://*.managebac.com/*'] });
        for (const t of tabs) {
          if (t.id === bgSweepTabId) continue;
          chrome.tabs.sendMessage(t.id, {
            type: 'AUTO_SYNC_CONFIG_UPDATED',
            enabled: cfg.enabled,
            intervalSeconds: cfg.intervalSeconds,
          }).catch(() => {});
        }
        sendResponse({
          ok: true,
          enabled: cfg.enabled,
          intervalSeconds: cfg.intervalSeconds,
          lastFullSyncAt: cfg.lastFullSyncAt,
        });
        return;
      }
      case 'GET_POPUP_STATE': {
        const [health, local, cfg] = await Promise.all([
          checkServerHealth(),
          chrome.storage.local.get(['mbp_last_result', 'mbp_last_sync_report', 'mbp_last_sync_at']),
          getAutoSyncConfig(),
        ]);
        if (Number.isInteger(health.unreadCount)) {
          await chrome.action.setBadgeText({ text: health.unreadCount ? String(health.unreadCount) : '' });
        }
        sendResponse({
          health,
          local,
          autoSync: {
            enabled: cfg.enabled,
            intervalSeconds: cfg.intervalSeconds,
            lastFullSyncAt: cfg.lastFullSyncAt,
          },
        });
        return;
      }
      default:
        sendResponse({ ok: false });
    }
  })().catch((err) => sendResponse({ ok: false, reason: String(err?.message || err) }));
  return true;
});
