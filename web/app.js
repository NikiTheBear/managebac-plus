/**
 * ManageBac+ v0.3.0 独立本地 Web 工作台
 * 零框架、零构建依赖，直接从本地 API (/api/state + SSE /api/stream) 同步状态并调用 /shared/* 引擎。
 */
import { classifyTaskBucket, formatCountdown, isNotAssessed } from '/shared/diff.js';
import {
  evaluatePortfolio,
  isRulesConfigured,
  roundTo,
  roundWithMode,
  scoreToBand,
  solveRequiredFinal,
  toNum,
} from '/shared/grading.js';
import { resolveClassNow, summarizeAttendance } from '/shared/schedule.js';

let appState = null;
let sseSource = null;

const TAB_META = {
  gpa: ['GPA 与反推', '精准总评核对、多分类期末反推与假设新增作业模拟'],
  tasks: ['作业与 DDL', '14 天压力热力条、跨科筛选，支持看板 / 列表 / 月历与 .ics 导出'],
  history: ['变动与趋势', '持久化本地历史快照，追踪总 GPA、单科走势与全部变动日志'],
  'gpa-rules': ['GPA 规则配置', '零代码配置任意学校评分规则，实时沙盒试算并支持 JSON 导入导出分享'],
  schedule: ['课表与诊断', '今日课程时间轴、真实同步健康面板、脱敏 DOM 诊断与 Profiles'],
};

const ui = {
  tab: normalizeTab((location.hash || '#gpa').replace('#', '')),
  selectedCourseId: null,
  customTargetPct: {},
  taskView: 'kanban',
  taskCourse: 'all',
  taskType: 'all',
  taskStatus: 'all',
  taskQuery: '',
  calOffset: 0,
  historyMode: 'gpa',
  historyCourseId: null,
  eventFilter: 'all',
  rulesDraft: null,
  rulesTargetGpa: null,
  rulesUseWeighted: true,
  rulesDirty: false,
  activeTplKey: null,
  sseConnected: false,
  ssePendingUpdate: false,
};

const TRACK_KEYS = ['ap', 'preap', 'dd', 'cncc'];
const TRACK_LABELS = { ap: 'AP', preap: 'PreAP', dd: 'DD', cncc: 'CNCC' };

const EVENT_TYPE_LABELS = {
  all: '全部',
  new_task: '新作业',
  due_changed: 'DDL 变更',
  new_grade: '新出分',
  grade_changed: '改分',
  category_graded: '分类均分',
  course_overall_changed: '总评变动',
  new_comment: '老师评语',
  task_status_changed: '状态变化',
};

const TPL_META = [
  { key: 'blank_custom', title: '空白填空模板', desc: '全部留空，严格按学校手册逐项填写' },
  { key: 'bnds_ref_43', title: 'BNDS 官方 4.3 (无加权 · .5进位)', desc: 'A+ 95=4.3 / A 90=4.0 / A- 85=3.75 / B 80=3.5 / C 70=3.0 / D 60=2.0' },
  { key: 'us_40', title: '美高标准 4.0', desc: 'AP +1.0 / PreAP +0.5 · 经典 4.0' },
  { key: 'table_example', title: '独立加权表范例', desc: '每档位独立配置各轨道加权绩点' },
];

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const safeUrl = (u) => {
  try {
    const p = new URL(String(u || ''));
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.toString() : '';
  } catch {
    return '';
  }
};

function deepClone(v) {
  return JSON.parse(JSON.stringify(v));
}

function normalizeTab(raw) {
  if (raw in TAB_META) return raw;
  if (raw === 'overview' || raw === 'courses') return 'gpa';
  if (raw === 'profiles') return 'schedule';
  return 'gpa';
}

function nullableInputNum(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function fmtInputVal(v) {
  return v === null || v === undefined ? '' : String(v);
}

function fmtPct(val, rules, suffix = '%') {
  const n = toNum(val, null);
  if (n === null) return '—';
  const digits = rules?.precision === 3 ? 3 : 2;
  const mode = rules?.rounding === 'truncate' ? 'truncate' : 'round';
  return `${roundWithMode(n, digits, mode).toFixed(digits)}${suffix}`;
}

function fmtGpa(val, rules) {
  const n = toNum(val, null);
  if (n === null) return '—';
  const digits = rules?.gpaPrecision === 2 ? 2 : 3;
  const mode = rules?.rounding === 'truncate' ? 'truncate' : 'round';
  return roundWithMode(n, digits, mode).toFixed(digits);
}

function fmtDeltaGpa(delta, rules) {
  const n = toNum(delta, null);
  if (n === null) return '';
  const digits = rules?.gpaPrecision === 2 ? 2 : 3;
  const rounded = roundWithMode(n, digits, rules?.rounding === 'truncate' ? 'truncate' : 'round');
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}`;
}

function statusBadge(status) {
  if (status === 'secured') return ['pill-positive', '已稳拿'];
  if (status === 'achievable') return ['pill-accent', '可达成'];
  if (status === 'stretch') return ['pill-warn', '需冲刺'];
  if (status === 'unreachable') return ['pill-danger', '超 100%'];
  return ['', '—'];
}

function fmtReq(req, rules) {
  if (!req || req.requiredPercent === null || req.requiredPercent === undefined) return '—';
  if (req.status === 'secured') return '≤ 0%';
  return fmtPct(req.requiredPercent, rules);
}

function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function api(path, options = {}) {
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await r.json().catch(() => ({ ok: false, error: `http_${r.status}` }));
  if (!r.ok && data.ok !== false) return { ok: false, error: `http_${r.status}` };
  return data;
}

function syncRulesDraftFromState() {
  if (!appState?.settings) return;
  ui.rulesDraft = deepClone(appState.settings.gpaRules || { name: '自定义规则', bands: [], tracks: {} });
  ui.rulesTargetGpa = toNum(appState.settings.targetGpa, 4.0);
  ui.rulesUseWeighted = appState.settings.useWeightedGpa !== false;
  ui.rulesDirty = false;
  ui.activeTplKey = null;
}

async function loadState({ forceResetDraft = false, silent = false } = {}) {
  const next = await api('/api/state');
  if (!next || next.ok === false) {
    if (!silent) toast('读取本地服务失败，请确认服务已启动');
    return;
  }
  const activeId = document.activeElement?.id;
  const caretPos = activeId === 't-q' ? document.activeElement.selectionStart : null;

  appState = next;
  ui.ssePendingUpdate = false;
  if (forceResetDraft || !ui.rulesDraft || !ui.rulesDirty) {
    syncRulesDraftFromState();
  }
  render();

  if (activeId === 't-q') {
    const qEl = document.getElementById('t-q');
    if (qEl) {
      qEl.focus();
      if (caretPos !== null) qEl.setSelectionRange(caretPos, caretPos);
    }
  }
}

async function patchSettings(patch) {
  const res = await api('/api/settings', { method: 'PATCH', body: patch });
  if (res.ok) {
    appState.settings = res.settings;
    if (!ui.rulesDirty && patch.gpaRules) syncRulesDraftFromState();
    render();
    return true;
  }
  toast(`保存设置失败：${res.error || '未知错误'}`);
  return false;
}

async function saveSims() {
  const res = await api('/api/simulations', { method: 'PATCH', body: appState.simulations });
  if (!res.ok) toast('保存模拟状态失败');
}

function goTab(tab) {
  ui.tab = normalizeTab(tab);
  location.hash = `#${ui.tab}`;
  if (ui.tab === 'gpa-rules' && !ui.rulesDraft) syncRulesDraftFromState();
  render();
}

/* ==================== SSE 实时推送 ==================== */
function updateSseIndicator() {
  const dot = document.getElementById('sse-dot');
  const lbl = document.getElementById('sse-label');
  if (!dot || !lbl) return;
  dot.classList.toggle('on', ui.sseConnected);
  lbl.textContent = ui.sseConnected ? '实时同步通道已连接' : '实时通道重连中…';
}

function connectSse() {
  if (sseSource) {
    try { sseSource.close(); } catch { /* ignore */ }
  }
  try {
    sseSource = new EventSource('/api/stream');
    sseSource.addEventListener('open', () => {
      ui.sseConnected = true;
      updateSseIndicator();
    });
    sseSource.addEventListener('error', () => {
      ui.sseConnected = false;
      updateSseIndicator();
    });
    sseSource.addEventListener('state_updated', () => {
      if (ui.tab === 'gpa-rules' && ui.rulesDirty) {
        ui.ssePendingUpdate = true;
        renderBanners();
        return;
      }
      loadState({ silent: true });
    });
  } catch {
    ui.sseConnected = false;
    updateSseIndicator();
  }
}

function isGpaSetupCompleted(settings) {
  return Boolean(settings?.gpaRulesCompleted && isRulesConfigured(settings?.gpaRules).configured);
}

/* ==================== 壳层与横幅 ==================== */
function renderBanners() {
  if (!appState) return;
  const { settings, dataset } = appState;
  const sourceBanner = document.getElementById('source-banner');
  const rulesBanner = document.getElementById('rules-banner');
  const sseBanner = document.getElementById('sse-banner');

  if (dataset.source === 'sample') {
    sourceBanner.classList.remove('hidden');
    sourceBanner.innerHTML = `
      <span>当前为 <strong>合成样例预览</strong>（非真实账号数据，仅供体验界面与反推）。在 <code>bnds.managebac.cn</code> 点击 <strong>MB+ → 同步全部课程</strong> 即可自动切换为真实数据。</span>
      <div class="row">
        <button class="btn btn-xs" id="banner-clear" type="button">清空样例</button>
      </div>
    `;
    sourceBanner.querySelector('#banner-clear')?.addEventListener('click', async () => {
      await api('/api/reset', { method: 'POST' });
      toast('已清空预览样例');
      loadState({ forceResetDraft: true });
    });
  } else {
    sourceBanner.classList.add('hidden');
  }

  const rulesStatus = isRulesConfigured(settings.gpaRules);
  const setupCompleted = isGpaSetupCompleted(settings);
  const rulesDot = document.getElementById('nav-rules-dot');
  if (rulesDot) rulesDot.classList.toggle('hidden', setupCompleted && !ui.rulesDirty);

  if (!rulesStatus.configured && ui.tab !== 'gpa-rules') {
    rulesBanner.classList.remove('hidden');
    rulesBanner.innerHTML = `
      <span>当前 GPA 规则尚未填写完整（缺少 <strong>${rulesStatus.missingCount}</strong> 项边界或绩点）。百分比均分与期末分数反推仍可正常使用；补全规则后立即解锁 GPA 计算。</span>
      <button class="btn btn-xs btn-primary" id="banner-go-rules" type="button">去配置 GPA 规则</button>
    `;
    rulesBanner.querySelector('#banner-go-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  } else if (!setupCompleted && ui.tab !== 'gpa-rules') {
    rulesBanner.classList.remove('hidden');
    rulesBanner.innerHTML = `
      <span>首次使用请确认一次你的学校 GPA 规则，点击「保存并完成配置」后配置入口会自动隐藏（双击左上角 <code>M+</code> 或按 <code>⌘⇧G</code> 可随时唤出）。</span>
      <button class="btn btn-xs btn-primary" id="banner-go-rules" type="button">去配置 GPA 规则</button>
    `;
    rulesBanner.querySelector('#banner-go-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  } else {
    rulesBanner.classList.add('hidden');
  }

  if (ui.ssePendingUpdate) {
    sseBanner.classList.remove('hidden');
    sseBanner.innerHTML = `
      <span>后台已收到新的本地数据变更。为避免覆盖你正在编辑的 GPA 规则草稿，页面暂未自动重载。</span>
      <button class="btn btn-xs btn-accent" id="banner-apply-sse" type="button">加载最新数据（保留草稿）</button>
    `;
    sseBanner.querySelector('#banner-apply-sse')?.addEventListener('click', async () => {
      await loadState({ forceResetDraft: false });
      toast('已更新课程/任务数据，当前规则草稿已保留');
    });
  } else {
    sseBanner.classList.add('hidden');
  }
}

function renderShell() {
  const { settings, dataset, events } = appState;
  document.documentElement.dataset.theme = settings.theme || 'light';
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  const navRulesBtn = document.getElementById('nav-gpa-rules');
  if (navRulesBtn) {
    navRulesBtn.classList.toggle('hidden', isGpaSetupCompleted(settings) && ui.tab !== 'gpa-rules');
  }

  const [title, sub] = TAB_META[ui.tab] || TAB_META.gpa;
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-sub').textContent = sub;

  const profileTag = document.getElementById('profile-tag');
  const activeProfile = (appState.profiles || []).find((p) => p.id === settings.profileId);
  if (profileTag && activeProfile) profileTag.textContent = activeProfile.shortName || activeProfile.name;

  const dot = document.getElementById('source-dot');
  const lbl = document.getElementById('source-label');
  const st = document.getElementById('sync-time');

  if (dataset.source === 'live') {
    dot.className = 'status-dot live';
    lbl.textContent = '真实同步数据';
    st.textContent = dataset.syncedAt
      ? new Date(dataset.syncedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '已连接';
  } else if (dataset.source === 'sample') {
    dot.className = 'status-dot sample';
    lbl.textContent = '样例预览模式';
    st.textContent = '非真实账号数据';
  } else {
    dot.className = 'status-dot';
    lbl.textContent = '等待首次同步';
    st.textContent = '请通过扩展同步';
  }

  const urgentDdl = (dataset.tasks || []).filter((t) => ['overdue', 'today'].includes(classifyTaskBucket(t, settings.localDone))).length;
  const ddlBadge = document.getElementById('nav-ddl-count');
  ddlBadge.textContent = String(urgentDdl);
  ddlBadge.classList.toggle('hidden', urgentDdl === 0);

  const hasUnread = (events || []).some((e) => !e.read);
  document.getElementById('nav-event-dot').classList.toggle('hidden', !hasUnread);

  updateSseIndicator();
  renderBanners();
}

function renderEmptyOnboarding(el) {
  el.innerHTML = `
    <div class="empty-hero">
      <div class="empty-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
      </div>
      <h2>连接 ManageBac，自动解锁 GPA 与反推</h2>
      <p>所有课程成绩、任务与快照仅保存在本机 <code>data/db.json</code>。不上传云端，不内置任何真实账号信息。</p>
      <div class="steps">
        <div class="step-box">
          <div class="step-n">STEP 01</div>
          <div class="step-t">加载本地扩展</div>
          <div class="step-d">在 <code>chrome://extensions</code> 开启开发者模式，加载项目中的 <code>extension/</code> 文件夹</div>
        </div>
        <div class="step-box">
          <div class="step-n">STEP 02</div>
          <div class="step-t">打开 BNDS 页面</div>
          <div class="step-d">登录 <code>bnds.managebac.cn</code> 任意工作台或课程页面</div>
        </div>
        <div class="step-box">
          <div class="step-n">STEP 03</div>
          <div class="step-t">点击一键同步</div>
          <div class="step-d">点击右下角 <code>MB+</code> → 同步全部课程，本页将通过实时通道自动更新</div>
        </div>
      </div>
      <div class="row" style="justify-content:center;">
        <button class="btn btn-primary" id="btn-ob-rules" type="button">配置 GPA 规则</button>
        <button class="btn" id="btn-ob-sample" type="button">载入样例预览 (非真实数据)</button>
      </div>
    </div>
  `;
  el.querySelector('#btn-ob-rules')?.addEventListener('click', () => goTab('gpa-rules'));
  el.querySelector('#btn-ob-sample')?.addEventListener('click', async () => {
    await api('/api/sample', { method: 'POST' });
    toast('已载入合成样例预览（非真实数据）');
    loadState();
  });
}

/* ==================== TAB 1: GPA 与反推 (#gpa) ==================== */
function renderGpaTab(el) {
  const { settings, dataset, simulations } = appState;
  if ((dataset.courses || []).length === 0) return renderEmptyOnboarding(el);

  const rules = settings.gpaRules;
  const portfolio = evaluatePortfolio(dataset.courses, settings, simulations);
  const rulesOk = Boolean(portfolio.rulesStatus?.configured);

  if (!ui.selectedCourseId || !portfolio.results.some((r) => r.course.id === ui.selectedCourseId)) {
    ui.selectedCourseId = portfolio.results[0]?.course.id;
  }
  const active = portfolio.results.find((r) => r.course.id === ui.selectedCourseId);
  const cid = active.course.id;
  const sim = simulations[cid] || {};
  const sliderVal = sim.finalExamPercent !== undefined && sim.finalExamPercent !== null ? sim.finalExamPercent : 92;

  const matchedCount = portfolio.results.filter((r) => r.matchesOfficial === true).length;
  const checkedCount = portfolio.results.filter((r) => r.matchesOfficial !== null).length;
  const mismatchCount = portfolio.results.filter((r) => r.matchesOfficial === false).length;

  const groups = [
    { key: 'ap', label: 'AP', items: portfolio.results.filter((r) => r.track === 'ap') },
    { key: 'preap_dd', label: 'PreAP · DD', items: portfolio.results.filter((r) => r.track === 'preap' || r.track === 'dd') },
    { key: 'cncc', label: 'CNCC', items: portfolio.results.filter((r) => r.track === 'cncc') },
    { key: 'other', label: '其他', items: portfolio.results.filter((r) => !TRACK_KEYS.includes(r.track)) },
  ].filter((g) => g.items.length > 0);

  const customTarget = ui.customTargetPct[cid] !== undefined
    ? ui.customTargetPct[cid]
    : (active.targetBand?.minPercent ?? 90);
  const customReq = solveRequiredFinal({
    targetPercent: customTarget,
    preFinalContribution: active.preFinalContribution,
    finalWeight: active.finalWeight,
    currentPercent: active.currentPercent,
    precision: rules?.precision ?? 2,
    rounding: rules?.rounding || 'round',
  });
  const [customSCls, customSTxt] = statusBadge(customReq.status);

  const hypTasks = Array.isArray(sim.hypotheticalTasks) ? sim.hypotheticalTasks : [];
  const baseNoHypPort = hypTasks.length > 0
    ? evaluatePortfolio(dataset.courses, settings, {
      ...simulations,
      [cid]: { ...sim, hypotheticalTasks: [] },
    })
    : null;
  const hypCourseDelta = baseNoHypPort
    ? (() => {
      const baseRes = baseNoHypPort.results.find((r) => r.course.id === cid);
      if (!baseRes || baseRes.effectivePercent === null || active.effectivePercent === null) return null;
      return active.effectivePercent - baseRes.effectivePercent;
    })()
    : null;
  const hypGpaDelta = baseNoHypPort && rulesOk && portfolio.primaryGpa !== null && baseNoHypPort.primaryGpa !== null
    ? portfolio.primaryGpa - baseNoHypPort.primaryGpa
    : null;
  const hasOverride = Boolean(settings.courseOverrides?.[cid] && Object.keys(settings.courseOverrides[cid]).length > 0);

  const avgPctIncluded = (() => {
    const vals = portfolio.results
      .filter((r) => r.includeInGpa && r.effectivePercent !== null)
      .map((r) => r.effectivePercent);
    return vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
  })();

  el.innerHTML = `
    <div class="stack">
      <!-- Top KPI Strip -->
      <div class="kpi-row">
        ${portfolio.isUnweightedMode ? `
        <div class="kpi">
          <div class="kpi-l">
            <span>当前 GPA</span>
            <span class="pill pill-accent">无加权</span>
          </div>
          <div class="kpi-v">${rulesOk ? fmtGpa(portfolio.unweightedGpa, rules) : '—'}</div>
          <div class="kpi-sub">${rulesOk ? `${portfolio.totalCredits} 学分 · 满绩 ${rules?.maxGpa ?? '—'}${rules?.roundToIntegerAtHalf ? ' · .5 进位' : ''}` : '规则未完整，暂仅显示百分比'}</div>
        </div>
        <div class="kpi">
          <div class="kpi-l"><span>平均百分制</span></div>
          <div class="kpi-v">${avgPctIncluded !== null ? fmtPct(avgPctIncluded, rules) : '—'}</div>
          <div class="kpi-sub">已计入 ${portfolio.results.filter((r) => r.includeInGpa).length} 门课程均分</div>
        </div>
        ` : `
        <div class="kpi">
          <div class="kpi-l">
            <span>加权 GPA</span>
            ${settings.useWeightedGpa !== false ? '<span class="pill pill-accent">主显</span>' : ''}
          </div>
          <div class="kpi-v">${rulesOk ? fmtGpa(portfolio.weightedGpa, rules) : '—'}</div>
          <div class="kpi-sub">${rulesOk ? `${portfolio.totalCredits} 学分 · ${rules.weightingMode === 'table' ? '独立加权表' : '累加加分制'}` : '规则未完整，暂仅显示百分比'}</div>
        </div>
        <div class="kpi">
          <div class="kpi-l">
            <span>未加权 GPA</span>
            ${settings.useWeightedGpa === false ? '<span class="pill pill-accent">主显</span>' : ''}
          </div>
          <div class="kpi-v">${rulesOk ? fmtGpa(portfolio.unweightedGpa, rules) : '—'}</div>
          <div class="kpi-sub">满绩 ${rules?.maxGpa ?? '未设'} · ${rules?.rounding === 'truncate' ? '截断' : '四舍五入'}</div>
        </div>
        `}
        <div class="kpi">
          <div class="kpi-l"><span>目标 GPA 差距</span><span class="muted">目标 ${fmtInputVal(portfolio.targetGpa)}</span></div>
          <div class="kpi-v">${rulesOk && portfolio.gpaGap !== null ? (portfolio.gpaGap <= 0 ? '已达标' : `-${fmtGpa(Math.abs(portfolio.gpaGap), rules)}`) : '—'}</div>
          <div class="kpi-sub">${rulesOk ? (portfolio.gpaGap !== null && portfolio.gpaGap <= 0 ? '高于或等于当前目标' : `主显 GPA ${fmtGpa(portfolio.primaryGpa, rules)}`) : '配置 GPA 规则后自动对比'}</div>
        </div>
        <div class="kpi">
          <div class="kpi-l"><span>已同步课程 & 核对</span></div>
          <div class="kpi-v sm">${portfolio.results.length} 门课程</div>
          <div class="kpi-sub" style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <span>${checkedCount > 0 ? (mismatchCount === 0 ? `✓ ${matchedCount}/${checkedCount} 与 MB 一致` : `${mismatchCount} 门存在权重误差`) : '等待官方总评对照'}</span>
            ${isGpaSetupCompleted(settings) ? '' : '<button class="btn btn-xs" id="kpi-edit-rules" type="button">编辑 GPA 规则</button>'}
          </div>
        </div>
      </div>

      <!-- Course Cards Grouped by Track -->
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">全部课程总览（按轨道分组）</h2>
            <div class="muted">${esc(dataset.semester || '当前学期')} · 点击任意卡片聚焦下方单科深度反推工作台</div>
          </div>
        </div>
        <div class="stack">
          ${groups.map((g) => `
            <div class="track-group">
              <div class="track-group-head">
                <span>${esc(g.label)}</span>
                <span class="pill">${g.items.length}</span>
              </div>
              <div class="course-grid">
                ${g.items.map((r) => {
                  const [sCls, sTxt] = statusBadge(r.reqForTarget?.status);
                  const pct = r.effectivePercent;
                  const bandColor = r.effectiveBand?.color || '#64748b';
                  const isSel = r.course.id === cid;
                  return `
                    <div class="course-card ${isSel ? 'selected' : ''} ${r.includeInGpa ? '' : 'excluded'}" data-pick-course="${esc(r.course.id)}">
                      <div class="cc-top">
                        <div style="min-width:0;">
                          <div class="cc-name">${esc(r.course.name)}</div>
                          <div class="cc-code">${esc(r.course.code || '')}${r.credits ? ` · ${r.credits} 学分` : ''}</div>
                        </div>
                        <span class="pill track-${esc(r.track)}">${esc(TRACK_LABELS[r.track] || r.track)}</span>
                      </div>
                      <div class="cc-score-row">
                        <div class="cc-score">${fmtPct(pct, rules)}</div>
                        <span class="pill" style="background:${bandColor}1e;color:${bandColor}">${esc(r.effectiveBand?.label || '—')}</span>
                      </div>
                      <div class="progress"><i style="width:${Math.max(0, Math.min(100, pct || 0))}%;background:${bandColor}"></i></div>
                      <div class="cc-foot">
                        <span>${r.includeInGpa ? `${esc(r.finalCategoryName)} 占 ${r.finalWeight}%` : '不计入 GPA'}</span>
                        ${r.includeInGpa && r.reqForTarget && r.reqForTarget.requiredPercent !== null
                          ? `<span class="pill ${sCls}">${esc(r.targetLabel || '目标')} 需 ${fmtReq(r.reqForTarget, rules)}</span>`
                          : `<span class="pill">${sTxt}</span>`}
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      <!-- Single-Course Deep Workbench -->
      <div class="card" id="deep-workbench">
        <div class="card-head" style="align-items:flex-start;">
          <div>
            <div class="row">
              <h2 style="margin:0;font-size:20px;letter-spacing:-0.02em;">${esc(active.course.name)}</h2>
              <span class="pill track-${esc(active.track)}">${esc(TRACK_LABELS[active.track] || active.track)}</span>
              ${active.course.code ? `<span class="muted mono">${esc(active.course.code)}</span>` : ''}
              ${active.matchesOfficial === true ? '<span class="pill pill-positive">✓ 与 MB 官方总评一致</span>' : ''}
              ${active.matchesOfficial === false ? `<span class="pill pill-warn">MB 官方 ${fmtPct(active.officialPercent, rules)}（请核对权重）</span>` : ''}
            </div>
            <div class="muted" style="margin-top:5px;">
              已出分权重 ${active.earnedWeight}% / ${active.totalWeight}% · 反推目标分类：<strong>${esc(active.finalCategoryName)} (${active.finalWeight}%)</strong>
              ${active.simulatedFinal !== null ? ` · <span style="color:var(--accent-ink);">已锁定模拟期末 ${fmtPct(active.simulatedFinal, rules)}</span>` : ''}
            </div>
          </div>
          <div class="workbench-head-controls">
            <label class="inline-field">
              <input type="checkbox" id="co-include" ${active.includeInGpa ? 'checked' : ''} /> 计入 GPA
            </label>
            <label class="inline-field">学分
              <input type="number" id="co-credits" step="0.5" min="0.25" max="10" value="${active.credits}" style="width:60px;" />
            </label>
            ${rules?.weightingMode !== 'table' && rules?.weightingMode !== 'none' ? `
              <label class="inline-field">加权 +
                <input type="number" id="co-bonus" step="0.05" min="0" max="2" value="${active.bonus}" style="width:60px;" />
              </label>
            ` : ''}
            <label class="inline-field">目标
              <select id="co-target">
                ${(rules?.bands || []).filter((b) => b.label).map((b) => `
                  <option value="${esc(b.label)}" ${active.targetLabel === b.label ? 'selected' : ''}>${esc(b.label)}${b.minPercent !== null ? ` (≥${b.minPercent}%)` : ''}</option>
                `).join('')}
              </select>
            </label>
            ${hasOverride ? '<button class="btn btn-xs" id="co-reset" type="button">还原覆盖</button>' : ''}
          </div>
        </div>

        <div class="grid-calc">
          <!-- Left: Task Category Averages + Inline Editor + Hypothetical Task Simulator -->
          <div class="stack">
            <div>
              <div class="row-between" style="margin-bottom:8px;">
                <strong style="font-size:13.5px;">Task Category Averages</strong>
                ${active.otherUngradedCats.length > 0 ? `
                  <div class="row">
                    <button class="btn btn-xs" id="btn-assume-cur" type="button">未考项按均分 (${active.currentPercent !== null ? active.currentPercent.toFixed(1) : 90}%)</button>
                    <button class="btn btn-xs" id="btn-assume-100" type="button">按 100%</button>
                  </div>
                ` : ''}
              </div>
              <div class="table-wrap">
                <table class="tbl">
                  <thead>
                    <tr>
                      <th>分类</th>
                      <th class="num">权重</th>
                      <th class="num">当前均分</th>
                      <th class="num">假设分</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr class="hl-row">
                      <td><strong>Overall</strong></td>
                      <td class="num">100%</td>
                      <td class="num"><strong>${fmtPct(active.currentPercent, rules)}</strong> ${active.currentBand?.label ? `<span class="muted">${esc(active.currentBand.label)}</span>` : ''}</td>
                      <td class="num"><span class="muted">预测</span> <strong>${fmtPct(active.effectivePercent, rules)}</strong></td>
                    </tr>
                    ${active.categories.map((cat) => {
                      const isFinalRow = cat.id === active.finalCategoryId && !cat.hasScore;
                      const catDisplayAvg = cat.effectiveAverage !== undefined && cat.effectiveAverage !== null
                        ? cat.effectiveAverage
                        : cat.average;
                      const hasHypImpact = (cat.hypotheticalCount || 0) > 0;
                      return `
                        <tr>
                          <td>
                            <span>${esc(cat.name)}</span>
                            ${cat.inferredWeight ? ' <span class="pill" title="权重由 100% - 其余权重自动补全">推算权重</span>' : ''}
                            ${isFinalRow ? ' <span class="pill pill-accent">反推目标</span>' : ''}
                            ${hasHypImpact ? ` <span class="pill pill-info">含 ${cat.hypotheticalCount} 条假设</span>` : ''}
                          </td>
                          <td class="num">${cat.weight}%</td>
                          <td class="num">
                            ${cat.hasScore
                              ? `<strong>${fmtPct(catDisplayAvg, rules)}</strong> ${hasHypImpact ? `<span class="muted">原 ${fmtPct(cat.average, rules)}</span>` : `<span class="muted">${esc(cat.letter || cat.band?.label || '')}</span>`}`
                              : (catDisplayAvg !== null && catDisplayAvg !== undefined
                                ? `<strong>${fmtPct(catDisplayAvg, rules)}</strong> <span class="pill pill-info">假设</span>`
                                : '<span class="muted">未出分</span>')}
                          </td>
                          <td class="num">
                            ${isFinalRow
                              ? '<span class="muted">见右侧滑块</span>'
                              : (!cat.hasScore
                                ? `<input type="number" min="0" max="100" step="0.5" data-cat-sim="${esc(cat.id)}" value="${sim.categoryOverrides?.[cat.id] ?? active.defaultOtherAssume}" style="width:72px;text-align:right;" />`
                                : '<span class="muted">已定分</span>')}
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>

              <details style="margin-top:10px;">
                <summary class="muted" style="cursor:pointer;">展开编辑本课分类权重（若 MB 存在省略号截断）</summary>
                <div class="stack-sm" style="margin-top:8px;">
                  ${active.categories.map((c, idx) => `
                    <div style="display:grid;grid-template-columns:1fr 78px auto;gap:7px;align-items:center;">
                      <input type="text" data-ec-idx="${idx}" data-ec-field="name" data-ec-id="${esc(c.id)}" value="${esc(c.name)}" />
                      <input type="number" step="0.5" min="0" max="100" data-ec-idx="${idx}" data-ec-field="weight" value="${c.weight}" />
                      <label class="inline-field"><input type="checkbox" data-ec-idx="${idx}" data-ec-field="isFinal" ${c.isFinal ? 'checked' : ''} /> 期末</label>
                    </div>
                  `).join('')}
                  <div><button class="btn btn-xs btn-primary" id="btn-save-ec" type="button">保存权重并重新核对</button></div>
                </div>
              </details>
            </div>

            <!-- Hypothetical Task Simulator -->
            <div class="hypo-panel">
              <div class="row-between">
                <strong style="font-size:13px;">+ 假设新增测验 / 作业模拟器</strong>
                <span class="muted">
                  ${hypTasks.length > 0 && hypCourseDelta !== null
                    ? `课程 ${hypCourseDelta >= 0 ? '+' : ''}${hypCourseDelta.toFixed(2)}%${hypGpaDelta !== null ? ` · 总 GPA ${fmtDeltaGpa(hypGpaDelta, rules)}` : ''}`
                    : '实时融合进分类均分与总 GPA'}
                </span>
              </div>
              <form class="hypo-form" id="hypo-form">
                <select id="hypo-cat" aria-label="选择分类">
                  ${active.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${c.weight}%)</option>`).join('')}
                </select>
                <input type="text" id="hypo-title" placeholder="例如 Unit 6 Quiz" />
                <input type="number" id="hypo-score" placeholder="得分" step="0.5" min="0" required />
                <input type="number" id="hypo-max" placeholder="满分" step="0.5" min="0.5" value="100" required />
                <button class="btn btn-xs btn-primary" type="submit">添加</button>
              </form>
              ${hypTasks.length === 0
                ? '<div class="muted" style="margin-top:8px;">尚未添加假设作业。输入得分/满分可查看对分类均分、本课总评与总 GPA 的实时影响。</div>'
                : hypTasks.map((ht, idx) => {
                  const catName = active.categories.find((c) => c.id === ht.categoryId)?.name || ht.categoryId || '未分类';
                  const htPct = ht.maxScore > 0 ? roundTo((ht.score / ht.maxScore) * 100, 1) : 0;
                  return `
                    <div class="hypo-item">
                      <div style="min-width:0;flex:1;">
                        <strong>${esc(ht.title || '假设任务')}</strong>
                        <span class="muted"> · ${esc(catName)} · ${ht.score}/${ht.maxScore} (${htPct}%)</span>
                      </div>
                      <button class="btn btn-xs btn-danger" data-del-hypo="${idx}" type="button">删除</button>
                    </div>
                  `;
                }).join('')}
            </div>
          </div>

          <!-- Right: Final Exam Slider + Target Grade Matrix + Custom Target % -->
          <div class="stack">
            <div class="sim-panel">
              <div class="row-between">
                <strong style="font-size:13.5px;">期末考试滑块模拟（${esc(active.finalCategoryName)} 占 ${active.finalWeight}%）</strong>
                <strong id="sim-exam-lbl" style="font-size:17px;" class="tabnum">${sliderVal}%</strong>
              </div>
              <input type="range" id="sim-slider" min="0" max="100" step="0.5" value="${sliderVal}" aria-label="期末模拟分数" />
              <div class="sim-metrics" id="sim-metrics"></div>
              <div class="row-between" style="margin-top:11px;">
                <span class="muted">除期末外已累积贡献：<strong>${fmtPct(active.preFinalContribution, rules, '')}</strong> / ${active.preFinalWeight}%</span>
                <button class="btn btn-xs ${sim.finalExamPercent !== undefined ? 'btn-accent' : ''}" id="btn-lock-sim" type="button">
                  ${sim.finalExamPercent !== undefined ? '已计入总 GPA（点此解锁）' : '锁定并计入总 GPA'}
                </button>
              </div>
            </div>

            <div class="custom-target-box">
              <div class="row" style="gap:6px;">
                <span>想冲到</span>
                <input type="number" id="custom-target-pct" min="0" max="100" step="0.5" value="${customTarget}" style="width:72px;text-align:right;" />
                <span>%，期末至少考</span>
              </div>
              <div class="row" id="custom-target-out">
                <strong style="font-size:15px;" class="tabnum">${fmtReq(customReq, rules)}</strong>
                <span class="pill ${customSCls}">${customSTxt}</span>
              </div>
            </div>

            <div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>目标等级</th>
                    <th class="num">总评线</th>
                    <th class="num">${esc(active.finalCategoryName)} 至少</th>
                    <th>难度</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  ${active.targetMatrix.length === 0
                    ? '<tr><td colspan="5" class="muted">当前 GPA 规则尚无有效等级边界，可前往「GPA 规则配置」填写；上方自定义目标 % 仍可直接使用。</td></tr>'
                    : active.targetMatrix.map((row) => {
                      const [sCls, sTxt] = statusBadge(row.status);
                      const meterPct = Math.max(0, Math.min(100, row.requiredPercent ?? 0));
                      const color = row.status === 'secured' ? '#10b981' : (row.status === 'achievable' ? '#0d9488' : (row.status === 'stretch' ? '#f59e0b' : '#ef4444'));
                      return `
                        <tr class="clickable ${row.label === active.targetLabel ? 'hl-row' : ''}" data-jump-req="${row.requiredPercent ?? ''}" title="点击将滑块定位到该分数">
                          <td><strong>${esc(row.label)}</strong></td>
                          <td class="num">${row.minPercent}%${rules?.roundToIntegerAtHalf && row.effectiveThreshold !== null && row.effectiveThreshold !== row.minPercent ? ` <span class="muted">(≥${row.effectiveThreshold}%)</span>` : ''}</td>
                          <td class="num"><strong>${fmtReq(row, rules)}</strong></td>
                          <td><span class="meter"><i style="width:${meterPct}%;background:${color};"></i></span></td>
                          <td><span class="pill ${sCls}">${sTxt}</span></td>
                        </tr>
                      `;
                    }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <!-- Cross-Course Top 3 ROI Opportunities -->
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">跨科提分最优解（Top 3）</h2>
            <div class="muted">按距上一等级边界最小、且期末理论可达排序</div>
          </div>
        </div>
        ${!rulesOk
          ? '<div class="muted">配置 GPA 规则后自动识别最划算冲刺的 3 门课程。</div>'
          : (portfolio.opportunities.length === 0
            ? '<div class="muted">全部已计分课程已达到最高等级，或当前暂无可冲刺数据。</div>'
            : `<div class="roi-grid">
                ${portfolio.opportunities.slice(0, 3).map((o, idx) => `
                  <div class="roi-card" data-focus-roi="${esc(o.courseId)}">
                    <div class="row-between">
                      <span class="pill pill-accent">ROI #${idx + 1}</span>
                      <span class="pill pill-positive">${fmtDeltaGpa(o.gpaGain, rules)} GPA</span>
                    </div>
                    <strong style="font-size:13.5px;">${esc(o.courseName)}</strong>
                    <div class="muted">${fmtPct(o.currentPercent, rules)} (${esc(o.currentLabel)}) → 差 <strong>${o.gapPercent}%</strong> 到 ${esc(o.nextLabel)}</div>
                    <div class="muted">期末需考：<strong>${o.status === 'secured' ? '已稳拿' : fmtPct(o.requiredFinal, rules)}</strong></div>
                  </div>
                `).join('')}
              </div>`)}
      </div>
    </div>
  `;

  // Event bindings
  el.querySelector('#kpi-edit-rules')?.addEventListener('click', () => goTab('gpa-rules'));

  el.querySelectorAll('[data-pick-course]').forEach((card) => {
    card.addEventListener('click', () => {
      ui.selectedCourseId = card.dataset.pickCourse;
      renderGpaTab(el);
      document.getElementById('deep-workbench')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  el.querySelectorAll('[data-focus-roi]').forEach((card) => {
    card.addEventListener('click', () => {
      ui.selectedCourseId = card.dataset.focusRoi;
      renderGpaTab(el);
      document.getElementById('deep-workbench')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  const saveOverride = (patch) => {
    const cur = settings.courseOverrides?.[cid] || {};
    patchSettings({ courseOverrides: { [cid]: { ...cur, ...patch } } });
  };
  el.querySelector('#co-include')?.addEventListener('change', (e) => saveOverride({ includeInGpa: e.target.checked }));
  el.querySelector('#co-credits')?.addEventListener('change', (e) => saveOverride({ credits: toNum(e.target.value, 1) || 1 }));
  el.querySelector('#co-bonus')?.addEventListener('change', (e) => saveOverride({ bonus: toNum(e.target.value, 0) ?? 0 }));
  el.querySelector('#co-target')?.addEventListener('change', (e) => saveOverride({ targetLabel: e.target.value }));
  el.querySelector('#co-reset')?.addEventListener('click', () => {
    patchSettings({ courseOverrides: { [cid]: null } });
    toast('已还原该课程的默认设置');
  });

  el.querySelectorAll('[data-cat-sim]').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const s = { ...(appState.simulations[cid] || {}) };
      s.categoryOverrides = { ...(s.categoryOverrides || {}), [inp.dataset.catSim]: toNum(inp.value, active.defaultOtherAssume) };
      appState.simulations[cid] = s;
      await saveSims();
      renderGpaTab(el);
    });
  });

  el.querySelector('#btn-assume-cur')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    s.categoryOverrides = {};
    s.otherAssumePercent = active.currentPercent ?? 90;
    appState.simulations[cid] = s;
    await saveSims();
    renderGpaTab(el);
  });

  el.querySelector('#btn-assume-100')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    s.categoryOverrides = {};
    s.otherAssumePercent = 100;
    appState.simulations[cid] = s;
    await saveSims();
    renderGpaTab(el);
  });

  el.querySelector('#btn-save-ec')?.addEventListener('click', () => {
    const map = new Map();
    el.querySelectorAll('[data-ec-idx]').forEach((inp) => {
      const i = Number(inp.dataset.ecIdx);
      const orig = active.categories[i];
      if (!map.has(i)) {
        map.set(i, { id: orig.id, name: orig.name, weight: orig.weight, average: orig.average, letter: orig.letter, isFinal: orig.isFinal });
      }
      const rec = map.get(i);
      const f = inp.dataset.ecField;
      if (f === 'name') rec.name = inp.value.trim() || orig.name;
      else if (f === 'weight') rec.weight = Math.max(0, toNum(inp.value, 0) ?? 0);
      else if (f === 'isFinal') rec.isFinal = inp.checked;
    });
    saveOverride({ categories: Array.from(map.values()) });
    toast('已保存分类权重并重新核对');
  });

  // Hypothetical task simulator
  el.querySelector('#hypo-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const score = toNum(el.querySelector('#hypo-score').value, null);
    const maxScore = toNum(el.querySelector('#hypo-max').value, null);
    if (score === null || maxScore === null || maxScore <= 0) {
      toast('请输入有效的得分和满分');
      return;
    }
    const s = { ...(appState.simulations[cid] || {}) };
    const list = Array.isArray(s.hypotheticalTasks) ? [...s.hypotheticalTasks] : [];
    list.push({
      title: el.querySelector('#hypo-title').value.trim() || `假设任务 #${list.length + 1}`,
      categoryId: el.querySelector('#hypo-cat').value,
      score,
      maxScore,
      weightInCategory: 1,
    });
    s.hypotheticalTasks = list;
    appState.simulations[cid] = s;
    await saveSims();
    toast('已加入假设任务并重算');
    renderGpaTab(el);
  });

  el.querySelectorAll('[data-del-hypo]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delHypo);
      const s = { ...(appState.simulations[cid] || {}) };
      const list = Array.isArray(s.hypotheticalTasks) ? [...s.hypotheticalTasks] : [];
      list.splice(idx, 1);
      s.hypotheticalTasks = list;
      appState.simulations[cid] = s;
      await saveSims();
      renderGpaTab(el);
    });
  });

  // Custom target %
  const customInput = el.querySelector('#custom-target-pct');
  const customOut = el.querySelector('#custom-target-out');
  customInput?.addEventListener('input', () => {
    const val = toNum(customInput.value, null);
    ui.customTargetPct[cid] = val;
    const req = solveRequiredFinal({
      targetPercent: val,
      preFinalContribution: active.preFinalContribution,
      finalWeight: active.finalWeight,
      currentPercent: active.currentPercent,
      precision: rules?.precision ?? 2,
      rounding: rules?.rounding || 'round',
    });
    const [cls, txt] = statusBadge(req.status);
    customOut.innerHTML = `<strong style="font-size:15px;" class="tabnum">${fmtReq(req, rules)}</strong> <span class="pill ${cls}">${txt}</span>`;
  });

  // Silky 60fps Final Exam Slider
  const slider = el.querySelector('#sim-slider');
  const lbl = el.querySelector('#sim-exam-lbl');
  const metrics = el.querySelector('#sim-metrics');
  const updatePreview = () => {
    const exam = Number(slider.value);
    lbl.textContent = `${exam}%`;
    const projected = roundWithMode(
      active.preFinalContribution + exam * (active.finalWeight / 100),
      rules?.precision === 3 ? 3 : 2,
      rules?.rounding || 'round',
    );
    const band = scoreToBand(projected, rules);
    const previewSims = { ...appState.simulations, [cid]: { ...(appState.simulations[cid] || {}), finalExamPercent: exam } };
    const nextPort = evaluatePortfolio(dataset.courses, settings, previewSims);

    const wDelta = rulesOk && nextPort.weightedGpa !== null && portfolio.weightedGpa !== null
      ? nextPort.weightedGpa - portfolio.weightedGpa
      : null;
    const uwDelta = rulesOk && nextPort.unweightedGpa !== null && portfolio.unweightedGpa !== null
      ? nextPort.unweightedGpa - portfolio.unweightedGpa
      : null;

    metrics.innerHTML = portfolio.isUnweightedMode
      ? `
      <div class="sim-tile">
        <div class="sim-tile-l">预测本课总评</div>
        <div class="sim-tile-v">${fmtPct(projected, rules)}</div>
        <div class="sim-tile-sub" style="color:${band.color};font-weight:700;">等级 ${esc(band.label || '—')}</div>
      </div>
      <div class="sim-tile" style="grid-column:span 2;">
        <div class="sim-tile-l">预测总 GPA（无加权）</div>
        <div class="sim-tile-v">${rulesOk ? fmtGpa(nextPort.unweightedGpa, rules) : '—'}</div>
        <div class="sim-tile-sub" style="color:${uwDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${rulesOk && uwDelta !== null ? fmtDeltaGpa(uwDelta, rules) : '需先配置规则'}</div>
      </div>
      `
      : `
      <div class="sim-tile">
        <div class="sim-tile-l">预测本课总评</div>
        <div class="sim-tile-v">${fmtPct(projected, rules)}</div>
        <div class="sim-tile-sub" style="color:${band.color};font-weight:700;">等级 ${esc(band.label || '—')}</div>
      </div>
      <div class="sim-tile">
        <div class="sim-tile-l">加权总 GPA</div>
        <div class="sim-tile-v">${rulesOk ? fmtGpa(nextPort.weightedGpa, rules) : '—'}</div>
        <div class="sim-tile-sub" style="color:${wDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${rulesOk && wDelta !== null ? fmtDeltaGpa(wDelta, rules) : '需先配置规则'}</div>
      </div>
      <div class="sim-tile">
        <div class="sim-tile-l">未加权总 GPA</div>
        <div class="sim-tile-v">${rulesOk ? fmtGpa(nextPort.unweightedGpa, rules) : '—'}</div>
        <div class="sim-tile-sub" style="color:${uwDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${rulesOk && uwDelta !== null ? fmtDeltaGpa(uwDelta, rules) : '需先配置规则'}</div>
      </div>
      `;
  };
  updatePreview();
  slider?.addEventListener('input', updatePreview);

  el.querySelectorAll('[data-jump-req]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const target = toNum(tr.dataset.jumpReq, null);
      if (target === null) return;
      slider.value = String(Math.max(0, Math.min(100, target)));
      updatePreview();
    });
  });

  el.querySelector('#btn-lock-sim')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    if (s.finalExamPercent !== undefined) {
      delete s.finalExamPercent;
      toast('已解锁该科期末模拟');
    } else {
      s.finalExamPercent = Number(slider.value);
      toast(`已将 ${active.course.name} 期末 ${slider.value}% 锁定计入总 GPA`);
    }
    appState.simulations[cid] = s;
    await saveSims();
    renderGpaTab(el);
  });
}

/* ==================== TAB 2: 作业与 DDL (#tasks) ==================== */
function renderTasksTab(el) {
  const { settings, dataset } = appState;
  const allTasks = dataset.tasks || [];

  // Future 14-day pressure strip
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const wdNames = ['日', '一', '二', '三', '四', '五', '六'];
  const pressureDays = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(todayStart.getTime() + i * 86400000);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const count = allTasks.filter((t) => {
      if (!t.dueDate) return false;
      const done = Boolean(settings.localDone?.[t.id] || t.status === 'submitted' || t.status === 'graded');
      return !done && t.dueDate.slice(0, 10) === key;
    }).length;
    return { d, key, count, isToday: i === 0 };
  });
  const maxDayCount = Math.max(1, ...pressureDays.map((x) => x.count));

  const tasks = allTasks.filter((t) => {
    if (ui.taskCourse !== 'all' && t.courseId !== ui.taskCourse) return false;
    if (ui.taskType !== 'all' && String(t.typeTag || '').toLowerCase() !== ui.taskType.toLowerCase()) return false;
    if (ui.taskStatus !== 'all') {
      const done = Boolean(settings.localDone?.[t.id] || t.status === 'submitted' || t.status === 'graded');
      const graded = t.score !== null && t.score !== undefined;
      const na = isNotAssessed(t);
      const bucket = classifyTaskBucket(t, settings.localDone);
      if (ui.taskStatus === 'pending' && (done || na || graded)) return false;
      if (ui.taskStatus === 'overdue' && bucket !== 'overdue') return false;
      if (ui.taskStatus === 'not_assessed' && !na) return false;
      if (ui.taskStatus === 'graded' && !graded) return false;
    }
    if (ui.taskQuery.trim()) {
      const hay = `${t.title || ''} ${t.courseName || ''} ${t.categoryName || ''} ${t.typeTag || ''} ${t.statusText || ''}`.toLowerCase();
      if (!hay.includes(ui.taskQuery.trim().toLowerCase())) return false;
    }
    return true;
  }).sort((a, b) => new Date(a.dueDate || 9e15) - new Date(b.dueDate || 9e15));

  const cols = [
    ['overdue', '逾期 / 缺失', 'pill-danger'],
    ['today', '24 小时内', 'pill-warn'],
    ['week', '7 天内', 'pill-accent'],
    ['later', '后续 / 待排期', ''],
  ];

  let viewHtml = '';
  if (ui.taskView === 'kanban') {
    viewHtml = `
      <div class="kanban">
        ${cols.map(([k, title, pCls]) => {
          const items = tasks.filter((t) => classifyTaskBucket(t, settings.localDone) === k);
          return `
            <div class="k-col">
              <div class="k-head"><span>${title}</span><span class="pill ${pCls}">${items.length}</span></div>
              ${items.length === 0 ? '<div class="muted">暂无</div>' : items.map((t) => {
                const cd = formatCountdown(t.dueDate);
                return `
                  <div class="k-card">
                    <div class="k-title">${esc(t.title)}</div>
                    <div class="muted">${esc(t.courseName)} · ${esc(t.categoryName || t.typeTag || 'Task')}</div>
                    <div class="row-between">
                      <span class="pill ${cd.level === 'danger' ? 'pill-danger' : (cd.level === 'warn' ? 'pill-warn' : '')}">${esc(cd.text)}</span>
                      <button class="btn btn-xs" data-done="${esc(t.id)}" type="button">完成</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `;
        }).join('')}
      </div>
    `;
  } else if (ui.taskView === 'list') {
    viewHtml = `
      <div class="card table-wrap">
        <table class="tbl">
          <thead>
            <tr>
              <th>完成</th>
              <th>任务</th>
              <th>课程</th>
              <th>类型 / 分类</th>
              <th>截止</th>
              <th class="num">状态 / 成绩</th>
            </tr>
          </thead>
          <tbody>
            ${tasks.length === 0
              ? '<tr><td colspan="6" class="muted">当前筛选条件下没有任务</td></tr>'
              : tasks.map((t) => {
                const done = Boolean(settings.localDone?.[t.id] || t.status === 'submitted' || t.status === 'graded');
                const url = safeUrl(t.url);
                const na = isNotAssessed(t);
                return `
                  <tr>
                    <td><input type="checkbox" data-chk="${esc(t.id)}" ${done ? 'checked' : ''} aria-label="标记完成" /></td>
                    <td>${url ? `<a href="${esc(url)}" target="_blank" rel="noreferrer" style="color:inherit;font-weight:620;text-decoration:none;">${esc(t.title)}</a>` : `<strong>${esc(t.title)}</strong>`}</td>
                    <td>${esc(t.courseName)}</td>
                    <td><span class="pill">${esc(t.typeTag || 'Task')}</span> ${t.categoryName ? `<span class="muted">${esc(t.categoryName)}</span>` : ''}</td>
                    <td class="tabnum">${t.dueDate ? t.dueDate.slice(0, 10) : '—'}</td>
                    <td class="num">
                      ${t.score !== null && t.score !== undefined
                        ? `<strong>${t.score}/${t.maxScore}</strong>`
                        : (na ? '<span class="pill pill-info">Not Assessed Yet</span>' : esc(t.statusText || formatCountdown(t.dueDate).text))}
                    </td>
                  </tr>
                `;
              }).join('')}
          </tbody>
        </table>
      </div>
    `;
  } else {
    const base = new Date();
    base.setDate(1);
    base.setMonth(base.getMonth() + ui.calOffset);
    const y = base.getFullYear();
    const m = base.getMonth();
    const start = new Date(y, m, 1 - ((base.getDay() + 6) % 7));
    const todayIso = new Date().toISOString().slice(0, 10);
    viewHtml = `
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">${y} 年 ${m + 1} 月</h2>
          <div class="row">
            <button class="btn btn-xs" id="cal-p" type="button">上月</button>
            <button class="btn btn-xs" id="cal-t" type="button">本月</button>
            <button class="btn btn-xs" id="cal-n" type="button">下月</button>
          </div>
        </div>
        <div class="cal-grid">
          ${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<div class="cal-wd">周${w}</div>`).join('')}
          ${Array.from({ length: 42 }, (_, i) => {
            const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const hit = tasks.filter((t) => t.dueDate && t.dueDate.slice(0, 10) === key);
            return `
              <div class="cal-cell ${d.getMonth() !== m ? 'muted' : ''} ${key === todayIso ? 'today' : ''}">
                <div class="cal-num">${d.getDate()}</div>
                ${hit.slice(0, 2).map((t) => `<div class="cal-ev" title="${esc(t.title)}">${esc(t.title)}</div>`).join('')}
                ${hit.length > 2 ? `<div class="muted">+${hit.length - 2}</div>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  el.innerHTML = `
    <div class="stack">
      <div class="card">
        <div class="card-head" style="margin-bottom:10px;">
          <div>
            <h2 class="card-title">未来 14 天 DDL 压力条</h2>
            <div class="muted">仅统计未完成任务 · 颜色随当日任务密度变化</div>
          </div>
          <a class="btn btn-xs" href="/api/export.ics">导出日历 .ics</a>
        </div>
        <div class="ddl-strip">
          ${pressureDays.map((x) => {
            const h = x.count > 0 ? Math.max(22, Math.round((x.count / maxDayCount) * 100)) : 8;
            const barCls = x.count === 0 ? '' : (x.count >= 3 ? 'danger' : (x.count === 2 ? 'warn' : 'ok'));
            const boxCls = x.count >= 3 ? 'heavy' : (x.count === 2 ? 'busy' : '');
            return `
              <div class="ddl-day ${x.isToday ? 'today' : ''} ${boxCls}" title="${x.key}: ${x.count} 项待交">
                <div class="ddl-wd">${x.isToday ? '今' : `周${wdNames[x.d.getDay()]}`}</div>
                <div class="ddl-num">${x.d.getDate()}</div>
                <div class="ddl-bar-wrap"><div class="ddl-bar ${barCls}" style="height:${h}%;"></div></div>
                <div class="ddl-cnt">${x.count || '·'}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="row-between">
        <div class="row">
          <input type="text" id="t-q" placeholder="搜索任务、课程或分类..." value="${esc(ui.taskQuery)}" style="min-width:190px;" />
          <select id="t-c" aria-label="按课程筛选">
            <option value="all">全部课程</option>
            ${(dataset.courses || []).map((c) => `<option value="${esc(c.id)}" ${ui.taskCourse === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
          <select id="t-type" aria-label="按类型筛选">
            <option value="all" ${ui.taskType === 'all' ? 'selected' : ''}>全部类型</option>
            <option value="Summative" ${ui.taskType === 'Summative' ? 'selected' : ''}>Summative</option>
            <option value="Formative" ${ui.taskType === 'Formative' ? 'selected' : ''}>Formative</option>
          </select>
          <select id="t-status" aria-label="按状态筛选">
            <option value="all" ${ui.taskStatus === 'all' ? 'selected' : ''}>全部状态</option>
            <option value="pending" ${ui.taskStatus === 'pending' ? 'selected' : ''}>待交</option>
            <option value="overdue" ${ui.taskStatus === 'overdue' ? 'selected' : ''}>逾期</option>
            <option value="not_assessed" ${ui.taskStatus === 'not_assessed' ? 'selected' : ''}>Not Assessed Yet</option>
            <option value="graded" ${ui.taskStatus === 'graded' ? 'selected' : ''}>已出分</option>
          </select>
        </div>
        <div class="seg" role="tablist">
          <button data-tv="kanban" class="${ui.taskView === 'kanban' ? 'active' : ''}" type="button">看板</button>
          <button data-tv="list" class="${ui.taskView === 'list' ? 'active' : ''}" type="button">列表</button>
          <button data-tv="calendar" class="${ui.taskView === 'calendar' ? 'active' : ''}" type="button">月历</button>
        </div>
      </div>

      ${viewHtml}

      <div class="card">
        <div class="card-head"><h2 class="card-title">新增自定义 DDL</h2></div>
        <form id="add-task" class="add-task-form">
          <input type="text" id="nt-title" placeholder="例如 Lab Report Draft" required />
          <select id="nt-course">
            ${(dataset.courses || []).length === 0 ? '<option value="">自定义课程</option>' : (dataset.courses || []).map((c) => `<option value="${esc(c.id)}" data-name="${esc(c.name)}">${esc(c.name)}</option>`).join('')}
          </select>
          <select id="nt-type">
            <option value="Summative">Summative</option>
            <option value="Formative">Formative</option>
          </select>
          <input type="datetime-local" id="nt-due" required />
          <button type="submit" class="btn btn-primary btn-sm">添加</button>
        </form>
      </div>
    </div>
  `;

  const qEl = el.querySelector('#t-q');
  qEl?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart ?? e.target.value.length;
    ui.taskQuery = e.target.value;
    renderTasksTab(el);
    const n = el.querySelector('#t-q');
    if (n) {
      n.focus();
      n.setSelectionRange(pos, pos);
    }
  });
  el.querySelector('#t-c')?.addEventListener('change', (e) => { ui.taskCourse = e.target.value; renderTasksTab(el); });
  el.querySelector('#t-type')?.addEventListener('change', (e) => { ui.taskType = e.target.value; renderTasksTab(el); });
  el.querySelector('#t-status')?.addEventListener('change', (e) => { ui.taskStatus = e.target.value; renderTasksTab(el); });
  el.querySelectorAll('[data-tv]').forEach((b) => b.addEventListener('click', () => { ui.taskView = b.dataset.tv; renderTasksTab(el); }));
  el.querySelectorAll('[data-done]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/tasks/${encodeURIComponent(b.dataset.done)}/done`, { method: 'POST', body: { done: true } });
    toast('已标记完成');
    loadState();
  }));
  el.querySelectorAll('[data-chk]').forEach((c) => c.addEventListener('change', async () => {
    await api(`/api/tasks/${encodeURIComponent(c.dataset.chk)}/done`, { method: 'POST', body: { done: c.checked } });
    loadState();
  }));
  el.querySelector('#cal-p')?.addEventListener('click', () => { ui.calOffset -= 1; renderTasksTab(el); });
  el.querySelector('#cal-n')?.addEventListener('click', () => { ui.calOffset += 1; renderTasksTab(el); });
  el.querySelector('#cal-t')?.addEventListener('click', () => { ui.calOffset = 0; renderTasksTab(el); });
  el.querySelector('#add-task')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sel = el.querySelector('#nt-course');
    const dueRaw = el.querySelector('#nt-due').value;
    await api('/api/tasks', {
      method: 'POST',
      body: {
        title: el.querySelector('#nt-title').value.trim(),
        courseId: sel.value,
        courseName: sel.selectedOptions[0]?.dataset.name || '自定义',
        typeTag: el.querySelector('#nt-type').value,
        dueDate: dueRaw ? new Date(dueRaw).toISOString() : null,
      },
    });
    toast('已添加自定义 DDL');
    loadState();
  });
}

/* ==================== TAB 3: 变动与趋势 (#history) ==================== */
function renderHistoryTab(el) {
  const { snapshots = [], events = [], dataset, settings } = appState;
  const rules = settings.gpaRules;
  const courses = dataset.courses || [];

  if (!ui.historyCourseId && courses.length > 0) ui.historyCourseId = courses[0].id;

  let chartHtml = '<div class="muted">同步至少 2 次后自动生成持久化趋势曲线。</div>';
  if (ui.historyMode === 'gpa') {
    const valid = snapshots.filter((s) => s.weightedGpa !== null || s.unweightedGpa !== null);
    if (valid.length >= 2) {
      const W = 760, H = 220, padL = 48, padR = 24, padT = 18, padB = 30;
      const allVals = valid.flatMap((s) => [s.weightedGpa, s.unweightedGpa].filter((v) => v !== null && v !== undefined));
      const minV = Math.max(0, Math.floor((Math.min(...allVals) - 0.1) * 10) / 10);
      const maxV = Math.ceil((Math.max(...allVals) + 0.1) * 10) / 10;
      const span = Math.max(0.1, maxV - minV);
      const xOf = (i) => padL + (i / (valid.length - 1)) * (W - padL - padR);
      const yOf = (v) => padT + (1 - (v - minV) / span) * (H - padT - padB);
      const lineFor = (key) => valid.map((s, i) => (s[key] !== null && s[key] !== undefined ? { x: xOf(i), y: yOf(s[key]), v: s[key], at: s.at } : null)).filter(Boolean);
      const wPts = lineFor('weightedGpa');
      const uwPts = lineFor('unweightedGpa');
      const toPath = (pts) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

      chartHtml = `
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="总 GPA 趋势图">
          ${[minV, (minV + maxV) / 2, maxV].map((v) => `
            <line x1="${padL}" y1="${yOf(v)}" x2="${W - padR}" y2="${yOf(v)}" stroke="var(--border)" stroke-dasharray="3 3" />
            <text x="6" y="${yOf(v) + 4}" font-size="11" fill="var(--muted)">${v.toFixed(2)}</text>
          `).join('')}
          ${uwPts.length >= 2 ? `<path d="${toPath(uwPts)}" fill="none" stroke="var(--preap)" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round" />` : ''}
          ${wPts.length >= 2 ? `<path d="${toPath(wPts)}" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linejoin="round" />` : ''}
          ${uwPts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="var(--surface)" stroke="var(--preap)" stroke-width="2"><title>未加权 ${new Date(p.at).toLocaleDateString('zh-CN')}: ${fmtGpa(p.v, rules)}</title></circle>`).join('')}
          ${wPts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--surface)" stroke="var(--accent)" stroke-width="2.2"><title>加权 ${new Date(p.at).toLocaleDateString('zh-CN')}: ${fmtGpa(p.v, rules)}</title></circle>`).join('')}
          <text x="${padL}" y="${H - 8}" font-size="10.5" fill="var(--muted)">${new Date(valid[0].at).toLocaleDateString('zh-CN')}</text>
          <text x="${W - padR}" y="${H - 8}" text-anchor="end" font-size="10.5" fill="var(--muted)">${new Date(valid[valid.length - 1].at).toLocaleDateString('zh-CN')}</text>
        </svg>
        <div class="row" style="margin-top:8px;font-size:11.5px;color:var(--muted);">
          <span><i style="display:inline-block;width:12px;height:3px;background:var(--accent);vertical-align:middle;margin-right:5px;"></i>加权 GPA</span>
          <span><i style="display:inline-block;width:12px;height:2px;border-top:2px dashed var(--preap);vertical-align:middle;margin-right:5px;"></i>未加权 GPA</span>
        </div>
      `;
    }
  } else {
    const cid = ui.historyCourseId;
    const pts = snapshots
      .map((s) => ({ at: s.at, v: toNum(s.coursePercents?.[cid], null) }))
      .filter((p) => p.v !== null);
    if (pts.length >= 2) {
      const W = 760, H = 220, padL = 48, padR = 24, padT = 18, padB = 30;
      const vals = pts.map((p) => p.v);
      const minV = Math.max(0, Math.floor((Math.min(...vals) - 2) / 2) * 2);
      const maxV = Math.min(100, Math.ceil((Math.max(...vals) + 2) / 2) * 2);
      const span = Math.max(2, maxV - minV);
      const xOf = (i) => padL + (i / (pts.length - 1)) * (W - padL - padR);
      const yOf = (v) => padT + (1 - (v - minV) / span) * (H - padT - padB);
      const dPath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ');
      chartHtml = `
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="单科总评趋势图">
          ${[minV, (minV + maxV) / 2, maxV].map((v) => `
            <line x1="${padL}" y1="${yOf(v)}" x2="${W - padR}" y2="${yOf(v)}" stroke="var(--border)" stroke-dasharray="3 3" />
            <text x="6" y="${yOf(v) + 4}" font-size="11" fill="var(--muted)">${v.toFixed(0)}%</text>
          `).join('')}
          <path d="${dPath}" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linejoin="round" />
          ${pts.map((p, i) => `<circle cx="${xOf(i)}" cy="${yOf(p.v)}" r="4" fill="var(--surface)" stroke="var(--accent)" stroke-width="2.2"><title>${new Date(p.at).toLocaleDateString('zh-CN')}: ${fmtPct(p.v, rules)}</title></circle>`).join('')}
          <text x="${padL}" y="${H - 8}" font-size="10.5" fill="var(--muted)">${new Date(pts[0].at).toLocaleDateString('zh-CN')}</text>
          <text x="${W - padR}" y="${H - 8}" text-anchor="end" font-size="10.5" fill="var(--muted)">${new Date(pts[pts.length - 1].at).toLocaleDateString('zh-CN')}</text>
        </svg>
      `;
    } else {
      chartHtml = '<div class="muted">该课程在历史快照中的有效数据点少于 2 个，同步更多次后将自动绘制。</div>';
    }
  }

  const filteredEvents = events.filter((ev) => ui.eventFilter === 'all' || ev.type === ui.eventFilter);

  el.innerHTML = `
    <div class="stack">
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">${ui.historyMode === 'gpa' ? '总 GPA 趋势快照' : '单科总评趋势快照'}</h2>
            <div class="muted">累计 ${snapshots.length} 个本地存档点</div>
          </div>
          <div class="row">
            ${ui.historyMode === 'course' && courses.length > 0 ? `
              <select id="hist-course-sel" aria-label="选择课程">
                ${courses.map((c) => `<option value="${esc(c.id)}" ${ui.historyCourseId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
              </select>
            ` : ''}
            <div class="seg">
              <button data-hm="gpa" class="${ui.historyMode === 'gpa' ? 'active' : ''}" type="button">总 GPA 趋势</button>
              <button data-hm="course" class="${ui.historyMode === 'course' ? 'active' : ''}" type="button">单科总评趋势</button>
            </div>
          </div>
        </div>
        ${chartHtml}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">变动监控日志</h2>
            <div class="muted">自动对比每次同步：新作业、DDL 变更、新出分、改分、分类均分、总评变动、评语与状态</div>
          </div>
          <button class="btn btn-xs" id="btn-read-all" type="button">全部标记已读</button>
        </div>
        <div class="chip-row" style="margin-bottom:12px;">
          ${Object.entries(EVENT_TYPE_LABELS).map(([k, label]) => {
            const cnt = k === 'all' ? events.length : events.filter((e) => e.type === k).length;
            return `<button class="chip-btn ${ui.eventFilter === k ? 'active' : ''}" data-ef="${k}" type="button">${label}${cnt > 0 ? ` (${cnt})` : ''}</button>`;
          }).join('')}
        </div>
        ${filteredEvents.length === 0
          ? '<div class="muted">该筛选下暂无变动记录。</div>'
          : filteredEvents.map((ev) => `
            <div class="list-row">
              <div class="list-main">
                <div class="list-title">${esc(ev.title)}</div>
                <div class="list-sub">
                  <span class="pill" style="margin-right:5px;">${esc(EVENT_TYPE_LABELS[ev.type] || ev.type)}</span>
                  ${esc(ev.detail || '')} · ${new Date(ev.createdAt).toLocaleString('zh-CN')}
                </div>
              </div>
              <span class="pill ${ev.severity === 'positive' ? 'pill-positive' : (ev.severity === 'warning' ? 'pill-warn' : '')}">${ev.read ? '已读' : 'NEW'}</span>
            </div>
          `).join('')}
      </div>
    </div>
  `;

  el.querySelectorAll('[data-hm]').forEach((b) => b.addEventListener('click', () => {
    ui.historyMode = b.dataset.hm;
    renderHistoryTab(el);
  }));
  el.querySelector('#hist-course-sel')?.addEventListener('change', (e) => {
    ui.historyCourseId = e.target.value;
    renderHistoryTab(el);
  });
  el.querySelectorAll('[data-ef]').forEach((b) => b.addEventListener('click', () => {
    ui.eventFilter = b.dataset.ef;
    renderHistoryTab(el);
  }));
  el.querySelector('#btn-read-all')?.addEventListener('click', async () => {
    await api('/api/events/read', { method: 'POST', body: {} });
    toast('已全部标记已读');
    loadState();
  });
}

/* ==================== TAB 4: GPA 规则配置 (#gpa-rules) ==================== */
function updateRulesSandboxDom() {
  const bar = document.getElementById('rules-sandbox-bar');
  if (!bar || !appState || !ui.rulesDraft) return;
  const { settings, dataset, simulations } = appState;
  const courses = dataset.courses || [];

  const savedPort = evaluatePortfolio(courses, settings, simulations);
  const draftSettings = {
    ...settings,
    gpaRules: ui.rulesDraft,
    targetGpa: ui.rulesTargetGpa,
    useWeightedGpa: ui.rulesUseWeighted,
  };
  const draftPort = evaluatePortfolio(courses, draftSettings, simulations);
  const draftStatus = draftPort.rulesStatus;

  const uwDelta = draftStatus.configured && savedPort.rulesStatus.configured
    && draftPort.unweightedGpa !== null && savedPort.unweightedGpa !== null
    ? draftPort.unweightedGpa - savedPort.unweightedGpa
    : null;
  const wDelta = draftStatus.configured && savedPort.rulesStatus.configured
    && draftPort.weightedGpa !== null && savedPort.weightedGpa !== null
    ? draftPort.weightedGpa - savedPort.weightedGpa
    : null;

  const stEl = bar.querySelector('#sb-status');
  const uwEl = bar.querySelector('#sb-uw');
  const wEl = bar.querySelector('#sb-w');
  const dirtyEl = bar.querySelector('#sb-dirty');
  const saveBtn = bar.querySelector('#btn-save-rules');

  if (stEl) {
    stEl.innerHTML = draftStatus.configured
      ? `<span class="pill pill-positive">已就绪（${draftStatus.validBandsCount} 档）</span>`
      : `<span class="pill pill-warn">待补全（还差 ${draftStatus.missingCount} 项）</span>`;
  }
  const uwWrap = bar.querySelector('#sb-uw-wrap');
  const wWrap = bar.querySelector('#sb-w-wrap');
  const isNoneDraft = ui.rulesDraft?.weightingMode === 'none';
  if (uwWrap) uwWrap.querySelector('.sb-l').textContent = isNoneDraft ? '预览 GPA（无加权）' : '试算未加权 GPA';
  if (wWrap) wWrap.classList.toggle('hidden', isNoneDraft);
  if (uwEl) {
    uwEl.innerHTML = `${draftStatus.configured ? fmtGpa(draftPort.unweightedGpa, ui.rulesDraft) : '—'}${uwDelta !== null ? `<span class="sb-delta" style="color:${uwDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${fmtDeltaGpa(uwDelta, ui.rulesDraft)}</span>` : ''}`;
  }
  if (wEl) {
    wEl.innerHTML = `${draftStatus.configured ? fmtGpa(draftPort.weightedGpa, ui.rulesDraft) : '—'}${wDelta !== null ? `<span class="sb-delta" style="color:${wDelta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${fmtDeltaGpa(wDelta, ui.rulesDraft)}</span>` : ''}`;
  }
  if (dirtyEl) dirtyEl.classList.toggle('hidden', !ui.rulesDirty);
  if (saveBtn) saveBtn.disabled = false;

  const rulesDot = document.getElementById('nav-rules-dot');
  if (rulesDot) rulesDot.classList.toggle('hidden', isRulesConfigured(settings.gpaRules).configured && !ui.rulesDirty);
}

function renderGpaRulesTab(el) {
  if (!ui.rulesDraft) syncRulesDraftFromState();
  const draft = ui.rulesDraft;
  const templates = appState.gpaRuleTemplates || {};
  const courses = appState.dataset.courses || [];
  const settings = appState.settings;
  const isNone = draft.weightingMode === 'none';
  const isTable = draft.weightingMode === 'table';

  const bandRows = Array.isArray(draft.bands) ? draft.bands : [];
  const trackMap = draft.tracks || {};

  el.innerHTML = `
    <div class="stack">
      <!-- Starter Templates Bar + JSON Import/Export -->
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">快速起步模板 & 分享</h2>
            <div class="muted">先选一套模板微调，或点击「空白填空模板」按学校官方手册逐项录入；可导出 JSON 发给同学一键导入。</div>
          </div>
          <div class="row">
            <label class="btn btn-xs" for="rules-import-file" style="cursor:pointer;">导入规则 JSON</label>
            <input type="file" id="rules-import-file" accept=".json,application/json" class="hidden" />
            <button class="btn btn-xs" id="btn-export-rules" type="button">导出分享 JSON</button>
          </div>
        </div>
        <div class="tpl-bar">
          ${TPL_META.map((tpl) => `
            <button class="tpl-card ${ui.activeTplKey === tpl.key ? 'active' : ''}" data-apply-tpl="${tpl.key}" type="button" ${templates[tpl.key] ? '' : 'disabled'}>
              <span class="tpl-name">${esc(tpl.title)}</span>
              <span class="tpl-desc">${esc(tpl.desc)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <!-- Section 1: Basic Rules -->
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">1. 基础规则</h2>
        </div>
        <div class="rules-grid">
          <div class="field" style="grid-column:span 2;">
            <label for="gr-name">规则名称</label>
            <input type="text" id="gr-name" value="${esc(draft.name || '')}" placeholder="例如：XX中学 2026 官方 GPA 规则" />
          </div>
          <div class="field">
            <label for="gr-max">满绩上限 (maxGpa)</label>
            <input type="number" id="gr-max" step="0.1" min="0" value="${fmtInputVal(draft.maxGpa)}" placeholder="留空表示未填" />
          </div>
          <div class="field">
            <label for="gr-target-gpa">目标 GPA</label>
            <input type="number" id="gr-target-gpa" step="0.05" min="0" value="${fmtInputVal(ui.rulesTargetGpa)}" />
          </div>
          <div class="field">
            <label for="gr-rounding">进位方式</label>
            <select id="gr-rounding">
              <option value="round" ${draft.rounding !== 'truncate' ? 'selected' : ''}>四舍五入 (round)</option>
              <option value="truncate" ${draft.rounding === 'truncate' ? 'selected' : ''}>直接截断 (truncate)</option>
            </select>
          </div>
          <div class="field">
            <label for="gr-prec">课程百分比小数位</label>
            <select id="gr-prec">
              <option value="2" ${Number(draft.precision) !== 3 ? 'selected' : ''}>2 位小数</option>
              <option value="3" ${Number(draft.precision) === 3 ? 'selected' : ''}>3 位小数</option>
            </select>
          </div>
          <div class="field">
            <label for="gr-gpaprec">GPA 小数位</label>
            <select id="gr-gpaprec">
              <option value="2" ${Number(draft.gpaPrecision) === 2 ? 'selected' : ''}>2 位小数</option>
              <option value="3" ${Number(draft.gpaPrecision) !== 2 ? 'selected' : ''}>3 位小数</option>
            </select>
          </div>
          <div class="field">
            <label for="gr-default-label">默认目标等级</label>
            <input type="text" id="gr-default-label" value="${esc(draft.defaultTargetLabel || '')}" placeholder="如 A+ 或 A" />
          </div>
        </div>
        <div class="row" style="margin-top:14px;gap:18px;flex-wrap:wrap;">
          <label class="inline-field"><input type="checkbox" id="gr-round-half" ${draft.roundToIntegerAtHalf ? 'checked' : ''} /> 小数点后一位 .5 四舍五入定级（如 94.5% → 95% 记为 A+）</label>
          ${!isNone ? `<label class="inline-field"><input type="checkbox" id="gr-use-weighted" ${ui.rulesUseWeighted ? 'checked' : ''} /> 首页默认主显加权 GPA</label>` : ''}
          ${!isNone ? `<label class="inline-field"><input type="checkbox" id="gr-no-bonus-fail" ${draft.noBonusOnFail !== false ? 'checked' : ''} /> 不及格 (0.0) 不加权</label>` : ''}
          ${!isNone ? `<label class="inline-field"><input type="checkbox" id="gr-cap-weighted" ${draft.capWeightedGpa ? 'checked' : ''} /> 加权绩点封顶（不超过 maxGpa）</label>` : ''}
        </div>
      </div>

      <!-- Section 2: Weighting Mode -->
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">2. 加权模式</h2>
            <div class="muted">${isNone ? '当前为无加权模式，所有课程统一按等级表换算 GPA。' : (isTable ? '当前为「独立加权表制」：下方等级边界表将展开 AP / PreAP / DD / CNCC 四列独立绩点。' : '当前为「累加加分制」：课程加权绩点 = 未加权绩点 + 轨道加分。')}</div>
          </div>
          <div class="seg" role="tablist">
            <button data-wm="none" class="${isNone ? 'active' : ''}" type="button">无加权</button>
            <button data-wm="additive" class="${draft.weightingMode === 'additive' ? 'active' : ''}" type="button">累加加分制</button>
            <button data-wm="table" class="${isTable ? 'active' : ''}" type="button">独立加权表制</button>
          </div>
        </div>
        ${isNone
          ? '<div class="muted">所有 AP / PreAP / DD / CNCC 课程均不额外加分，统一按下方等级绩点表计算。</div>'
          : (isTable
            ? '<div class="muted">提示：独立加权表制下，若某轨道在某档位留空，引擎会回退使用该行的未加权绩点。请在下方表格逐行填写各轨道绩点。</div>'
            : `<div class="track-rule-grid">
              ${TRACK_KEYS.map((tk) => {
                const tr = trackMap[tk] || { label: TRACK_LABELS[tk], bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#64748b' };
                return `
                  <div class="track-rule-card">
                    <div class="row-between">
                      <span class="pill track-${tk}">${esc(tr.label || TRACK_LABELS[tk])}</span>
                      <label class="inline-field" style="font-size:11.5px;"><input type="checkbox" data-tk="${tk}" data-tf="includeInGpa" ${tr.includeInGpa !== false ? 'checked' : ''} /> 默认计入</label>
                    </div>
                    <div class="field">
                      <label>轨道加分</label>
                      <input type="number" step="0.05" data-tk="${tk}" data-tf="bonus" value="${fmtInputVal(tr.bonus)}" placeholder="留空未填" />
                    </div>
                    <div class="field">
                      <label>默认学分</label>
                      <input type="number" step="0.5" min="0.25" data-tk="${tk}" data-tf="defaultCredits" value="${fmtInputVal(tr.defaultCredits ?? 1)}" />
                    </div>
                  </div>
                `;
              }).join('')}
            </div>`)}
      </div>

      <!-- Section 3: Editable Grade Bands Table -->
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">3. 等级边界表（空白输入保持留空，不会误填为 0）</h2>
            <div class="muted">可自由增删行，支持 A+ 到 F 或任意自定义等级。保存时自动按最低 % 从高到低排序。</div>
          </div>
          <button class="btn btn-xs btn-primary" id="btn-add-band" type="button">+ 新增等级行</button>
        </div>
        <div class="table-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:42px;">色</th>
                <th style="width:86px;">等级</th>
                <th class="num" style="width:105px;">最低 %</th>
                <th class="num" style="width:110px;">未加权绩点</th>
                ${isTable ? TRACK_KEYS.map((tk) => `<th class="num" style="width:94px;">${esc(TRACK_LABELS[tk])} 绩点</th>`).join('') : ''}
                <th style="width:64px;text-align:right;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${bandRows.length === 0
                ? `<tr><td colspan="${isTable ? 9 : 5}" class="muted">暂无等级行，请点击右上角「+ 新增等级行」或应用上方模板。</td></tr>`
                : bandRows.map((b, i) => `
                  <tr>
                    <td><input type="color" data-bi="${i}" data-bf="color" value="${esc(/^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#0d9488')}" aria-label="等级颜色" /></td>
                    <td><input type="text" data-bi="${i}" data-bf="label" value="${esc(b.label || '')}" placeholder="如 A+" style="width:74px;" /></td>
                    <td class="num"><input type="number" step="0.1" data-bi="${i}" data-bf="minPercent" value="${fmtInputVal(b.minPercent)}" placeholder="留空" style="width:84px;text-align:right;" /></td>
                    <td class="num"><input type="number" step="0.05" data-bi="${i}" data-bf="unweightedGpa" value="${fmtInputVal(b.unweightedGpa)}" placeholder="留空" style="width:86px;text-align:right;" /></td>
                    ${isTable ? TRACK_KEYS.map((tk) => `
                      <td class="num"><input type="number" step="0.05" data-bi="${i}" data-bw="${tk}" value="${fmtInputVal(b.weightedByTrack?.[tk])}" placeholder="留空" style="width:76px;text-align:right;" /></td>
                    `).join('') : ''}
                    <td style="text-align:right;"><button class="btn btn-xs btn-danger" data-del-band="${i}" type="button">删除</button></td>
                  </tr>
                `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Section 4: Exclude Patterns & Per-Course Overrides -->
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">4. 排除关键词 & 单科精细覆盖表</h2>
        </div>
        <div class="field" style="margin-bottom:16px;">
          <label for="gr-exclude">自动排除课程关键词 / 正则（英文逗号分隔，匹配课程名或原始名）</label>
          <input type="text" id="gr-exclude" value="${esc((draft.excludePatterns || []).join(', '))}" placeholder="例如：\bPE\b, 体育, Advisory, Homeroom" />
        </div>
        ${courses.length === 0
          ? '<div class="muted">同步课程后，可在此集中调整每门课的轨道、学分、计入 GPA 与目标等级。</div>'
          : `<div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>课程</th>
                    <th>轨道</th>
                    <th class="num">学分</th>
                    <th>计入 GPA</th>
                    <th>目标等级</th>
                  </tr>
                </thead>
                <tbody>
                  ${courses.map((c) => {
                    const ov = settings.courseOverrides?.[c.id] || {};
                    const track = ov.track || c.track || 'cncc';
                    const credits = toNum(ov.credits, toNum(c.credits, trackMap[track]?.defaultCredits ?? 1)) || 1;
                    const include = ov.includeInGpa !== undefined ? Boolean(ov.includeInGpa) : (c.includeInGpa !== false);
                    const tgt = ov.targetLabel || draft.defaultTargetLabel || '';
                    return `
                      <tr>
                        <td><strong>${esc(c.name)}</strong> ${c.code ? `<span class="muted mono">${esc(c.code)}</span>` : ''}</td>
                        <td>
                          <select data-cov-id="${esc(c.id)}" data-cov-f="track">
                            ${TRACK_KEYS.map((tk) => `<option value="${tk}" ${track === tk ? 'selected' : ''}>${TRACK_LABELS[tk]}</option>`).join('')}
                          </select>
                        </td>
                        <td class="num"><input type="number" step="0.5" min="0.25" max="10" data-cov-id="${esc(c.id)}" data-cov-f="credits" value="${credits}" style="width:66px;text-align:right;" /></td>
                        <td><input type="checkbox" data-cov-id="${esc(c.id)}" data-cov-f="includeInGpa" ${include ? 'checked' : ''} /></td>
                        <td>
                          <select data-cov-id="${esc(c.id)}" data-cov-f="targetLabel">
                            ${bandRows.filter((b) => b.label).map((b) => `<option value="${esc(b.label)}" ${tgt === b.label ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
                          </select>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>`}
      </div>

      <!-- Section 5: Sticky Live Preview Sandbox Bar -->
      <div class="sandbox-bar" id="rules-sandbox-bar">
        <div class="sandbox-metrics">
          <div class="sb-item">
            <span class="sb-l">规则完整度</span>
            <div id="sb-status" style="margin-top:4px;"></div>
          </div>
          <div class="sb-item" id="sb-uw-wrap">
            <span class="sb-l">${isNone ? '预览 GPA（无加权）' : '试算未加权 GPA'}</span>
            <div class="sb-v" id="sb-uw">—</div>
          </div>
          <div class="sb-item ${isNone ? 'hidden' : ''}" id="sb-w-wrap">
            <span class="sb-l">试算加权 GPA</span>
            <div class="sb-v" id="sb-w">—</div>
          </div>
          <span class="pill pill-warn hidden" id="sb-dirty">有未保存更改</span>
        </div>
        <div class="row">
          <button class="btn btn-sm" id="btn-discard-rules" type="button">还原未保存更改</button>
          <button class="btn btn-sm btn-accent" id="btn-save-rules" type="button">${isGpaSetupCompleted(appState.settings) ? '保存并返回' : '保存并完成配置'}</button>
        </div>
      </div>
    </div>
  `;

  const markDirty = () => {
    ui.rulesDirty = true;
    updateRulesSandboxDom();
  };

  // Templates
  el.querySelectorAll('[data-apply-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.applyTpl;
      if (!templates[key]) return;
      ui.rulesDraft = deepClone(templates[key]);
      ui.activeTplKey = key;
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
      toast(`已载入「${ui.rulesDraft.name}」到草稿，点击保存后生效`);
    });
  });

  // Import / Export JSON
  el.querySelector('#btn-export-rules')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(ui.rulesDraft, null, 2)], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'managebac-plus-gpa-rules.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('已导出 GPA 规则 JSON，可直接分享给同学');
  });

  el.querySelector('#rules-import-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.bands)) {
        toast('JSON 格式不正确：缺少 bands 数组');
        return;
      }
      ui.rulesDraft = parsed;
      ui.activeTplKey = null;
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
      toast('已导入规则到草稿，请核对后点击「保存 GPA 规则」');
    } catch {
      toast('读取或解析 JSON 文件失败');
    } finally {
      e.target.value = '';
    }
  });

  // Basic fields
  el.querySelector('#gr-name')?.addEventListener('input', (e) => { draft.name = e.target.value; markDirty(); });
  el.querySelector('#gr-max')?.addEventListener('input', (e) => { draft.maxGpa = nullableInputNum(e.target.value); markDirty(); });
  el.querySelector('#gr-target-gpa')?.addEventListener('input', (e) => { ui.rulesTargetGpa = nullableInputNum(e.target.value); markDirty(); });
  el.querySelector('#gr-rounding')?.addEventListener('change', (e) => { draft.rounding = e.target.value; markDirty(); });
  el.querySelector('#gr-prec')?.addEventListener('change', (e) => { draft.precision = Number(e.target.value); markDirty(); });
  el.querySelector('#gr-gpaprec')?.addEventListener('change', (e) => { draft.gpaPrecision = Number(e.target.value); markDirty(); });
  el.querySelector('#gr-default-label')?.addEventListener('input', (e) => { draft.defaultTargetLabel = e.target.value.trim(); markDirty(); });
  el.querySelector('#gr-round-half')?.addEventListener('change', (e) => { draft.roundToIntegerAtHalf = e.target.checked; markDirty(); });
  el.querySelector('#gr-use-weighted')?.addEventListener('change', (e) => { ui.rulesUseWeighted = e.target.checked; markDirty(); });
  el.querySelector('#gr-no-bonus-fail')?.addEventListener('change', (e) => { draft.noBonusOnFail = e.target.checked; markDirty(); });
  el.querySelector('#gr-cap-weighted')?.addEventListener('change', (e) => { draft.capWeightedGpa = e.target.checked; markDirty(); });

  // Weighting mode switch
  el.querySelectorAll('[data-wm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draft.weightingMode = ['none', 'additive', 'table'].includes(btn.dataset.wm) ? btn.dataset.wm : 'none';
      if (draft.weightingMode === 'none') ui.rulesUseWeighted = false;
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
    });
  });

  // Track cards (additive mode)
  el.querySelectorAll('[data-tk]').forEach((inp) => {
    const handler = () => {
      const tk = inp.dataset.tk;
      const tf = inp.dataset.tf;
      if (!draft.tracks) draft.tracks = {};
      if (!draft.tracks[tk]) draft.tracks[tk] = { label: TRACK_LABELS[tk], bonus: 0, defaultCredits: 1, includeInGpa: true, color: '#64748b' };
      if (tf === 'includeInGpa') draft.tracks[tk].includeInGpa = inp.checked;
      else draft.tracks[tk][tf] = nullableInputNum(inp.value);
      markDirty();
    };
    inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', handler);
  });

  // Bands editing (blank stays null!)
  el.querySelectorAll('[data-bi]').forEach((inp) => {
    const handler = () => {
      const i = Number(inp.dataset.bi);
      if (!draft.bands[i]) return;
      if (inp.dataset.bw) {
        if (!draft.bands[i].weightedByTrack) draft.bands[i].weightedByTrack = { ap: null, preap: null, dd: null, cncc: null };
        draft.bands[i].weightedByTrack[inp.dataset.bw] = nullableInputNum(inp.value);
      } else {
        const f = inp.dataset.bf;
        if (f === 'label') draft.bands[i].label = inp.value;
        else if (f === 'color') draft.bands[i].color = inp.value;
        else draft.bands[i][f] = nullableInputNum(inp.value);
      }
      markDirty();
    };
    inp.addEventListener('input', handler);
  });

  el.querySelector('#btn-add-band')?.addEventListener('click', () => {
    if (!Array.isArray(draft.bands)) draft.bands = [];
    draft.bands.push({
      label: '',
      minPercent: null,
      unweightedGpa: null,
      color: '#64748b',
      weightedByTrack: { ap: null, preap: null, dd: null, cncc: null },
    });
    ui.rulesDirty = true;
    renderGpaRulesTab(el);
  });

  el.querySelectorAll('[data-del-band]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draft.bands.splice(Number(btn.dataset.delBand), 1);
      ui.rulesDirty = true;
      renderGpaRulesTab(el);
    });
  });

  // Exclude patterns
  el.querySelector('#gr-exclude')?.addEventListener('input', (e) => {
    draft.excludePatterns = e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    markDirty();
  });

  // Per-course overrides (immediate save)
  el.querySelectorAll('[data-cov-id]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const cid = inp.dataset.covId;
      const f = inp.dataset.covF;
      const val = f === 'includeInGpa' ? inp.checked : (f === 'credits' ? (toNum(inp.value, 1) || 1) : inp.value);
      patchSettings({ courseOverrides: { [cid]: { [f]: val } } });
      toast('已更新课程覆盖设置');
    });
  });

  // Discard & Save
  el.querySelector('#btn-discard-rules')?.addEventListener('click', () => {
    syncRulesDraftFromState();
    renderGpaRulesTab(el);
    toast('已还原为当前已保存的规则');
  });

  el.querySelector('#btn-save-rules')?.addEventListener('click', async () => {
    const res = await api('/api/gpa-rules', { method: 'PUT', body: { gpaRules: ui.rulesDraft } });
    if (!res.ok) {
      toast(`保存失败：${res.error || '规则格式有误'}`);
      return;
    }
    const settingsPatch = {};
    if (ui.rulesTargetGpa !== null && ui.rulesTargetGpa !== appState.settings.targetGpa) {
      settingsPatch.targetGpa = ui.rulesTargetGpa;
    }
    if (ui.rulesUseWeighted !== (appState.settings.useWeightedGpa !== false)) {
      settingsPatch.useWeightedGpa = ui.rulesUseWeighted;
    }
    if (Object.keys(settingsPatch).length > 0) {
      await api('/api/settings', { method: 'PATCH', body: settingsPatch });
    }
    ui.rulesDirty = false;
    const savedConfigured = isRulesConfigured(res.gpaRules || ui.rulesDraft).configured;
    await loadState({ forceResetDraft: true, silent: true });
    if (savedConfigured) {
      toast('GPA 规则已保存并收起（双击左上角 M+ 或按 ⌘⇧G 可随时再次打开）');
      goTab('gpa');
    } else {
      toast('已保存空白/未完成草稿，请补全边界与绩点后再完成配置');
    }
  });

  updateRulesSandboxDom();
}

/* ==================== TAB 5: 课表与诊断 (#schedule) ==================== */
function renderScheduleTab(el) {
  const { settings, dataset, profiles, diagnostics, lastSyncReport } = appState;
  const cls = resolveClassNow(dataset.timetable, settings.bellSchedule);
  const att = summarizeAttendance(dataset.attendance, settings.attendanceWarningThreshold);
  const bell = settings.bellSchedule || [];

  const syncModeLabel = {
    fetch: '后台 Fetch 采集',
    background_tab: '后台标签页采集',
    current_page: '当前页 DOM 采集',
    sample_preview: '合成样例预览',
    ingest: '直接写入',
  };

  el.innerHTML = `
    <div class="stack">
      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">今日课表（${esc(cls.weekdayZh)}）</h2>
            <span class="pill pill-accent">${cls.current ? `上课中 · 剩 ${cls.current.minutesLeft} 分` : (cls.next ? `下节：${esc(cls.next.countdown)}` : '今日无课')}</span>
          </div>
          ${cls.today.length === 0
            ? '<div class="muted">今天没有排课记录。</div>'
            : cls.today.map((s) => `
              <div class="list-row">
                <span class="muted tabnum" style="width:94px;">${esc(s.start)}–${esc(s.end)}</span>
                <div class="list-main">
                  <strong>${esc(s.courseName)}</strong>
                  <div class="list-sub">${esc(s.room || '未标教室')}</div>
                </div>
              </div>
            `).join('')}
        </div>

        <div class="card">
          <div class="card-head"><h2 class="card-title">考勤概览</h2></div>
          <div class="kpi-v" style="margin:0 0 10px;">${att.rate !== null ? `${att.rate}%` : '—'}</div>
          <div class="row" style="gap:16px;font-size:13px;">
            <span>出勤 <strong>${att.present}</strong></span>
            <span>迟到 <strong style="color:var(--warn)">${att.late}</strong></span>
            <span>缺勤 <strong style="color:var(--danger)">${att.absent}</strong></span>
            <span>请假 <strong>${att.excused}</strong></span>
          </div>
        </div>
      </div>

      <div class="card table-wrap">
        <div class="card-head"><h2 class="card-title">周课表</h2></div>
        <table class="tt-tbl">
          <thead><tr><th style="width:92px;">节次</th><th>周一</th><th>周二</th><th>周三</th><th>周四</th><th>周五</th></tr></thead>
          <tbody>
            ${bell.map((b) => `
              <tr>
                <td style="text-align:center;" class="muted"><strong>${esc(b.label)}</strong><br><span class="tabnum">${esc(b.start)}–${esc(b.end)}</span></td>
                ${[1, 2, 3, 4, 5].map((wd) => {
                  const s = (dataset.timetable?.slots || []).find((x) => Number(x.weekday) === wd && String(x.period) === String(b.period));
                  return s ? `<td><div class="tt-pill"><strong>${esc(s.courseName)}</strong>${s.room ? `<div class="muted">${esc(s.room)}</div>` : ''}</div></td>` : '<td></td>';
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <details class="card">
        <summary style="cursor:pointer;font-weight:700;">编辑 BNDS 作息铃声时间表</summary>
        <div class="grid-4" style="margin-top:12px;">
          ${bell.map((b, i) => `
            <div style="background:var(--surface-subtle);padding:10px;border-radius:9px;">
              <div style="font-weight:620;margin-bottom:6px;">${esc(b.label)}</div>
              <div style="display:flex;gap:5px;">
                <input type="time" data-bi-bell="${i}" data-bf-bell="start" value="${esc(b.start)}" style="width:100%;" />
                <input type="time" data-bi-bell="${i}" data-bf-bell="end" value="${esc(b.end)}" style="width:100%;" />
              </div>
            </div>
          `).join('')}
        </div>
        <button class="btn btn-primary btn-xs" id="btn-save-bell" style="margin-top:12px;" type="button">保存作息表</button>
      </details>

      <!-- Real Sync Health Panel (lastSyncReport) -->
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">真实同步健康面板</h2>
            <div class="muted">展示最近一次同步的模式、各课程采集明细与异常告警</div>
          </div>
          ${lastSyncReport ? `<span class="pill pill-accent">${esc(syncModeLabel[lastSyncReport.mode] || lastSyncReport.mode || '未知模式')}</span>` : ''}
        </div>
        ${!lastSyncReport
          ? '<div class="muted">尚未收到同步报告。点击 ManageBac 页面右下角 <code>MB+ → 同步全部课程</code> 后这里将显示真实健康明细。</div>'
          : `
            <div class="row" style="margin-bottom:12px;font-size:12.5px;">
              <span class="pill">课程数：${lastSyncReport.courseCount ?? (lastSyncReport.courses || []).length}</span>
              <span class="pill">任务数：${lastSyncReport.taskCount ?? '—'}</span>
              <span class="muted">同步时间：${lastSyncReport.syncedAt ? new Date(lastSyncReport.syncedAt).toLocaleString('zh-CN') : '—'}</span>
            </div>
            ${Array.isArray(lastSyncReport.warnings) && lastSyncReport.warnings.length > 0
              ? `<ul class="warn-list">${lastSyncReport.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
              : ''}
            <div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>课程</th>
                    <th class="num">总评 %</th>
                    <th class="num">分类数</th>
                    <th class="num">任务数</th>
                    <th>采集方式</th>
                    <th>备注</th>
                  </tr>
                </thead>
                <tbody>
                  ${(lastSyncReport.courses || []).length === 0
                    ? '<tr><td colspan="6" class="muted">无逐课报告条目</td></tr>'
                    : (lastSyncReport.courses || []).map((c) => `
                      <tr>
                        <td><strong>${esc(c.name || c.id || '—')}</strong></td>
                        <td class="num">${c.overallPercent !== null && c.overallPercent !== undefined ? `${Number(c.overallPercent).toFixed(2)}%` : '—'}</td>
                        <td class="num">${c.categoryCount ?? '—'}</td>
                        <td class="num">${c.taskCount ?? '—'}</td>
                        <td><span class="pill">${esc(syncModeLabel[c.method] || c.method || '—')}</span></td>
                        <td class="muted">${esc(c.note || '')}</td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          `}
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">DOM 脱敏诊断 JSON</h2>
          </div>
          ${diagnostics
            ? `<pre class="code-box">${esc(JSON.stringify(diagnostics, null, 2))}</pre>`
            : '<div class="muted">尚未收到诊断报告。在 ManageBac 页面点击 <code>MB+ → 发送脱敏 DOM 诊断</code> 即可同步到这里。</div>'}
        </div>

        <div class="card">
          <div class="card-head"><h2 class="card-title">数据管理</h2></div>
          <p class="muted" style="margin:0 0 14px;line-height:1.6;">
            所有真实数据仅保存在本机 <code>data/db.json</code>。如需体验完整界面可使用样例预览（明确标注非真实数据）；真实同步后会自动替换。
          </p>
          <div class="row">
            <button class="btn btn-sm" id="btn-s-sample" type="button">载入样例预览 (非真实数据)</button>
            <button class="btn btn-sm btn-danger" id="btn-s-reset" type="button">清空全部本地数据</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Profiles 蓝图</h2>
            <div class="muted">按 ManageBac 课程体系扩展的采集器与配置包</div>
          </div>
        </div>
        <div class="profile-grid">
          ${(profiles || []).map((p) => {
            const isCur = p.id === settings.profileId;
            return `
              <div class="profile-card ${isCur ? 'active' : ''}">
                <div class="row-between">
                  <strong>${esc(p.name)}</strong>
                  <span class="pill ${p.status === 'active' ? 'pill-positive' : ''}">${p.status === 'active' ? '已启用' : '规划中'}</span>
                </div>
                <div class="muted">${esc(p.region || '')} · ${esc(p.uiGeneration || '')}</div>
                <div style="font-size:12.5px;color:var(--ink-2);">${esc(p.description || '')}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div style="text-align:center;padding:6px 0 2px;font-size:11.5px;color:var(--muted);">
        <button class="btn-ghost btn-sm" id="btn-reopen-rules" type="button" style="border:none;color:var(--muted);text-decoration:underline;">重新配置 GPA 规则</button>
        <span style="margin-left:8px;">双击左上角 M+ 或按 ⌘⇧G 也可随时唤出</span>
      </div>
    </div>
  `;

  el.querySelector('#btn-reopen-rules')?.addEventListener('click', () => goTab('gpa-rules'));

  el.querySelector('#btn-save-bell')?.addEventListener('click', () => {
    const next = bell.map((b) => ({ ...b }));
    el.querySelectorAll('[data-bi-bell]').forEach((inp) => {
      next[Number(inp.dataset.biBell)][inp.dataset.bfBell] = inp.value;
    });
    patchSettings({ bellSchedule: next });
    toast('已保存作息表');
  });

  el.querySelector('#btn-s-sample')?.addEventListener('click', async () => {
    await api('/api/sample', { method: 'POST' });
    toast('已载入样例预览（非真实数据）');
    loadState();
  });

  el.querySelector('#btn-s-reset')?.addEventListener('click', async () => {
    if (!confirm('确认清空本机 data/db.json 中的全部同步数据？')) return;
    await api('/api/reset', { method: 'POST' });
    toast('已清空全部本地数据');
    loadState({ forceResetDraft: true });
  });
}

function render() {
  if (!appState) return;
  const el = document.getElementById('view');
  try {
    renderShell();
    if (ui.tab === 'gpa') renderGpaTab(el);
    else if (ui.tab === 'tasks') renderTasksTab(el);
    else if (ui.tab === 'history') renderHistoryTab(el);
    else if (ui.tab === 'gpa-rules') renderGpaRulesTab(el);
    else if (ui.tab === 'schedule') renderScheduleTab(el);
  } catch (err) {
    console.error('[ManageBac+] render error:', err);
    if (el) {
      el.innerHTML = `<div class="card"><strong>页面渲染出错</strong><div class="muted" style="margin-top:6px;">${esc(err?.message || String(err))}</div></div>`;
    }
  }
}

document.querySelectorAll('#nav .nav-btn').forEach((b) => {
  b.addEventListener('click', () => goTab(b.dataset.tab));
});
document.getElementById('btn-refresh')?.addEventListener('click', () => {
  loadState({ silent: true }).then(() => toast('已刷新本地数据库'));
});
document.getElementById('btn-theme')?.addEventListener('click', () => {
  const cur = appState?.settings?.theme || 'light';
  const next = cur === 'dark' ? 'light' : 'dark';
  patchSettings({ theme: next });
});
document.getElementById('brand-trigger')?.addEventListener('dblclick', () => {
  goTab('gpa-rules');
  toast('已通过隐藏入口打开 GPA 规则配置');
});
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'g') {
    e.preventDefault();
    goTab('gpa-rules');
    toast('已通过快捷键打开 GPA 规则配置');
  }
});
window.addEventListener('hashchange', () => {
  const h = normalizeTab((location.hash || '#gpa').replace('#', ''));
  if (h !== ui.tab) {
    ui.tab = h;
    render();
  }
});

connectSse();
loadState({ forceResetDraft: true });
