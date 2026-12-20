/**
 * ManageBac+ v0.2 独立本地 Web 工作台
 * 零框架、零构建依赖，直接从本地 API (/api/state) 读取真实持久化快照并调用 /shared/* 引擎。
 */
import { classifyTaskBucket, formatCountdown } from '/shared/diff.js';
import { evaluatePortfolio, roundTo, scoreToBand, toNum } from '/shared/grading.js';
import { resolveClassNow, summarizeAttendance } from '/shared/schedule.js';

let appState = null;
const ui = {
  tab: (location.hash || '#overview').replace('#', '') || 'overview',
  selectedCourseId: null,
  taskView: 'kanban',
  taskCourse: 'all',
  taskQuery: '',
  calOffset: 0,
};

const TAB_META = {
  overview: ['总览', 'GPA 实时汇总、下节课动态与全部课程距目标差距'],
  courses: ['课程与期末反推', '直接基于 ManageBac Task Category Averages 计算，多未考分类联动反推'],
  tasks: ['作业与 DDL', '按紧急度分组管理，支持看板、列表、月历与 .ics 导出'],
  history: ['变动与趋势', '每次扩展同步自动存档快照，真实记录分数与总评变化'],
  schedule: ['课表与考勤', '今日课程时间轴、下节课倒计时与可编辑作息表'],
  profiles: ['Profile 与设置', '按 ManageBac 课程体系选择优化包，自定义 BNDS 评分边界与诊断'],
};

const TRACK_LABELS = { ap: 'AP', preap: 'PreAP', dd: 'DD', cncc: 'CNCC' };

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const safeUrl = (u) => {
  try {
    const p = new URL(String(u || ''));
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.toString() : '';
  } catch { return ''; }
};

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2400);
}

async function api(path, options = {}) {
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return r.json();
}

async function loadState() {
  appState = await api('/api/state');
  render();
}

async function patchSettings(patch) {
  const res = await api('/api/settings', { method: 'PATCH', body: patch });
  if (res.ok) appState.settings = res.settings;
  render();
}

async function saveSims() {
  await api('/api/simulations', { method: 'PATCH', body: appState.simulations });
}

function statusBadge(status) {
  if (status === 'secured') return ['pill-positive', '已稳拿'];
  if (status === 'achievable') return ['pill-accent', '可达成'];
  if (status === 'stretch') return ['pill-warn', '需冲刺'];
  if (status === 'unreachable') return ['pill-danger', '超 100%'];
  return ['', '—'];
}

function fmtReq(req) {
  if (!req || req.requiredPercent === null) return '—';
  if (req.status === 'secured') return '≤ 0%';
  return `${req.requiredPercent}%`;
}

function goTab(tab) {
  ui.tab = tab in TAB_META ? tab : 'overview';
  location.hash = `#${ui.tab}`;
  render();
}

function renderShell() {
  const { settings, dataset, events } = appState;
  document.documentElement.dataset.theme = settings.theme || 'system';

  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  const [title, sub] = TAB_META[ui.tab] || TAB_META.overview;
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-sub').textContent = sub;

  const dot = document.getElementById('source-dot');
  const lbl = document.getElementById('source-label');
  const st = document.getElementById('sync-time');
  const banner = document.getElementById('source-banner');

  if (dataset.source === 'live') {
    dot.className = 'status-dot live';
    lbl.textContent = '真实同步数据';
    st.textContent = dataset.syncedAt
      ? `${new Date(dataset.syncedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
      : '已连接';
    banner.classList.add('hidden');
  } else if (dataset.source === 'sample') {
    dot.className = 'status-dot sample';
    lbl.textContent = 'BNDS 结构样例预览';
    st.textContent = '非真实账号数据';
    banner.classList.remove('hidden');
    banner.innerHTML = `
      <span>当前为 <strong>BNDS New UI 结构预览样例</strong>（仅用于体验多分类期末反推与交互界面）。打开 <code>bnds.managebac.cn</code> 并点击右下角 <strong>MB+ → 同步全部课程到网页</strong> 即可一键切换为真实数据。</span>
      <button class="btn btn-sm" id="banner-clear">清空样例</button>
    `;
    document.getElementById('banner-clear')?.addEventListener('click', async () => {
      await api('/api/reset', { method: 'POST' });
      toast('已清空预览样例');
      loadState();
    });
  } else {
    dot.className = 'status-dot';
    lbl.textContent = '等待首次同步';
    st.textContent = '请通过扩展同步';
    banner.classList.add('hidden');
  }

  const urgentDdl = (dataset.tasks || []).filter((t) => ['overdue', 'today'].includes(classifyTaskBucket(t, settings.localDone))).length;
  const ddlBadge = document.getElementById('nav-ddl-count');
  ddlBadge.textContent = String(urgentDdl);
  ddlBadge.classList.toggle('hidden', urgentDdl === 0);

  const hasUnread = (events || []).some((e) => !e.read);
  document.getElementById('nav-event-dot').classList.toggle('hidden', !hasUnread);
}

function renderEmptyOnboarding(el) {
  el.innerHTML = `
    <div class="empty-hero">
      <h2>连接你的 ManageBac，只需 10 秒</h2>
      <p>我们已为 <strong>BNDS · AP / PreAP / CNCC (New UI)</strong> 做好专属采集器，自动读取左侧全部课程与右侧 <code>Task Category Averages</code> 分类加权表。所有数据只存放在本机 <code>data/db.json</code>。</p>
      <div class="steps">
        <div class="step-box">
          <div class="step-n">STEP 01</div>
          <div class="step-t">加载轻量采集扩展</div>
          <div class="step-d">在 <code>chrome://extensions</code> 加载项目里的 <code>extension/</code> 文件夹</div>
        </div>
        <div class="step-box">
          <div class="step-n">STEP 02</div>
          <div class="step-t">打开并登录 BNDS</div>
          <div class="step-d">进入 <code>bnds.managebac.cn</code> 任意课程或工作台页面</div>
        </div>
        <div class="step-box">
          <div class="step-n">STEP 03</div>
          <div class="step-t">点 MB+ 一键同步</div>
          <div class="step-d">点击右下角 <code>MB+</code> → 同步全部课程到网页，本页会自动刷新</div>
        </div>
      </div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
        <button class="btn btn-primary" id="btn-load-sample">先载入 BNDS 结构样例预览</button>
        <button class="btn" id="btn-go-profiles">查看支持的 MB 类型</button>
      </div>
    </div>
  `;
  el.querySelector('#btn-load-sample').addEventListener('click', async () => {
    await api('/api/sample', { method: 'POST' });
    toast('已载入 BNDS 结构预览样例');
    loadState();
  });
  el.querySelector('#btn-go-profiles').addEventListener('click', () => goTab('profiles'));
}

/* ==================== 总览 ==================== */
function renderOverview(el) {
  const { settings, dataset, events, simulations } = appState;
  if ((dataset.courses || []).length === 0) return renderEmptyOnboarding(el);

  const portfolio = evaluatePortfolio(dataset.courses, settings, simulations);
  const cls = resolveClassNow(dataset.timetable, settings.bellSchedule);
  const tasks = dataset.tasks || [];
  const weekTasks = tasks
    .filter((t) => ['overdue', 'today', 'week'].includes(classifyTaskBucket(t, settings.localDone)))
    .sort((a, b) => new Date(a.dueDate || 9e15) - new Date(b.dueDate || 9e15));
  const unreadEvents = (events || []).filter((e) => !e.read);

  el.innerHTML = `
    <div class="stack">
      <div class="kpi-row">
        <div class="kpi">
          <div class="kpi-l">${settings.useWeightedGpa !== false ? '加权 GPA' : '未加权 GPA'}</div>
          <div class="kpi-v">${portfolio.primaryGpa !== null ? portfolio.primaryGpa.toFixed(3) : '—'}</div>
          <div class="kpi-sub">${settings.useWeightedGpa !== false ? `未加权 ${portfolio.unweightedGpa?.toFixed(3) ?? '—'}` : `加权 ${portfolio.weightedGpa?.toFixed(3) ?? '—'}`} · ${portfolio.totalCredits} 学分</div>
        </div>
        <div class="kpi">
          <div class="kpi-l">${cls.current ? '上课中' : '下一节课'}</div>
          <div class="kpi-v text">${cls.current ? esc(cls.current.courseName) : (cls.next ? esc(cls.next.courseName) : '暂无课表')}</div>
          <div class="kpi-sub">${cls.current ? `剩 ${cls.current.minutesLeft} 分 · ${esc(cls.current.room || '')}` : (cls.next ? `${esc(cls.next.countdown)}${cls.next.room ? ` · ${esc(cls.next.room)}` : ''}` : '同步课表或手动编辑')}</div>
        </div>
        <div class="kpi">
          <div class="kpi-l">7 天内待交</div>
          <div class="kpi-v">${weekTasks.length}</div>
          <div class="kpi-sub">共 ${tasks.length} 条任务记录</div>
        </div>
        <div class="kpi">
          <div class="kpi-l">目标距离 (${portfolio.targetGpa})</div>
          <div class="kpi-v">${portfolio.gpaGap !== null ? (portfolio.gpaGap <= 0 ? '达标' : `-${portfolio.gpaGap.toFixed(3)}`) : '—'}</div>
          <div class="kpi-sub">${unreadEvents.length > 0 ? `${unreadEvents.length} 条未读新变动` : '所有变动已读'}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">全部课程与期末目标速览</h2>
            <div class="muted">${esc(dataset.semester || '当前学期')} · 点击任意课程进入多分类期末反推器</div>
          </div>
          <button class="btn btn-sm" id="ov-open-courses">进入反推器</button>
        </div>
        <div class="course-grid">
          ${portfolio.results.map((r) => {
            const [sCls, sTxt] = statusBadge(r.reqForTarget?.status);
            const pct = r.effectivePercent;
            return `
              <div class="course-card ${r.includeInGpa ? '' : 'excluded'}" data-open-course="${esc(r.course.id)}">
                <div class="cc-top">
                  <div style="min-width:0;">
                    <div class="cc-name">${esc(r.course.name)}</div>
                    <div class="cc-code">${esc(r.course.code || '')}</div>
                  </div>
                  <span class="pill track-${esc(r.track)}">${esc(TRACK_LABELS[r.track] || r.track)}</span>
                </div>
                <div class="cc-score-row">
                  <div class="cc-score">${pct !== null ? `${pct.toFixed(2)}%` : '—'}</div>
                  <span class="pill" style="background:${r.effectiveBand.color}1e;color:${r.effectiveBand.color}">${esc(r.effectiveBand.label)}</span>
                </div>
                <div class="progress"><i style="width:${Math.min(100, pct || 0)}%;background:${r.effectiveBand.color}"></i></div>
                <div class="cc-foot">
                  <span>${r.includeInGpa ? `${r.finalCategoryName} 占 ${r.finalWeight}%` : '不计入 GPA'}</span>
                  ${r.includeInGpa && r.reqForTarget
                    ? `<span class="pill ${sCls}">${esc(r.targetLabel)} 需 ${fmtReq(r.reqForTarget)}</span>`
                    : `<span class="pill">${sTxt}</span>`}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">近期 DDL</h2>
            <button class="btn btn-sm" data-goto="tasks">全部作业</button>
          </div>
          ${weekTasks.length === 0 ? '<div class="muted">7 天内没有待交作业</div>' : weekTasks.slice(0, 6).map((t) => {
            const cd = formatCountdown(t.dueDate);
            return `
              <div class="list-row">
                <div class="list-main">
                  <div class="list-title">${esc(t.title)}</div>
                  <div class="list-sub">${esc(t.courseName)} · ${esc(t.categoryName || t.typeTag || '')}</div>
                </div>
                <span class="pill ${cd.level === 'danger' ? 'pill-danger' : (cd.level === 'warn' ? 'pill-warn' : '')}">${esc(cd.text)}</span>
              </div>
            `;
          }).join('')}
        </div>

        <div class="card">
          <div class="card-head">
            <h2 class="card-title">最值得冲刺的提分科目</h2>
            <span class="muted">按距下一档边界排序</span>
          </div>
          ${portfolio.opportunities.length === 0 ? '<div class="muted">全部已计分科目都已达到最高档或暂无数据</div>' : portfolio.opportunities.slice(0, 5).map((o) => `
            <div class="list-row" style="cursor:pointer;" data-open-course="${esc(o.courseId)}">
              <div class="list-main">
                <div class="list-title">${esc(o.courseName)}</div>
                <div class="list-sub">${o.currentPercent?.toFixed(2)}% (${o.currentLabel}) → 差 ${o.gapPercent}% 到 ${o.nextLabel}</div>
              </div>
              <span class="pill pill-positive">+${o.gpaGain.toFixed(3)} GPA</span>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;

  el.querySelector('#ov-open-courses')?.addEventListener('click', () => goTab('courses'));
  el.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => goTab(b.dataset.goto)));
  el.querySelectorAll('[data-open-course]').forEach((c) => {
    c.addEventListener('click', () => {
      ui.selectedCourseId = c.dataset.openCourse;
      goTab('courses');
    });
  });
}

/* ==================== 课程与期末反推（核心王牌！） ==================== */
function renderCourses(el) {
  const { settings, dataset, simulations } = appState;
  if ((dataset.courses || []).length === 0) return renderEmptyOnboarding(el);

  const portfolio = evaluatePortfolio(dataset.courses, settings, simulations);
  if (!ui.selectedCourseId || !portfolio.results.some((r) => r.course.id === ui.selectedCourseId)) {
    ui.selectedCourseId = portfolio.results[0]?.course.id;
  }
  const active = portfolio.results.find((r) => r.course.id === ui.selectedCourseId);
  const cid = active.course.id;
  const sim = simulations[cid] || {};
  const sliderVal = sim.finalExamPercent !== undefined && sim.finalExamPercent !== null ? sim.finalExamPercent : 92;

  // 按 AP / PreAP & DD / CNCC 分组
  const groups = [
    { key: 'ap', label: 'AP', items: portfolio.results.filter((r) => r.track === 'ap') },
    { key: 'preap', label: 'DD', items: portfolio.results.filter((r) => r.track === 'preap' || r.track === 'dd') },
    { key: 'cncc', label: 'CNCC', items: portfolio.results.filter((r) => r.track === 'cncc') },
  ].filter((g) => g.items.length > 0);

  el.innerHTML = `
    <div class="stack">
      <div class="card" style="padding:14px 18px;">
        <div class="picker-groups" style="margin-bottom:0;">
          ${groups.map((g) => `
            <div class="picker-row">
              <span class="picker-group-lbl">${g.label}</span>
              ${g.items.map((r) => `
                <button class="course-chip ${r.course.id === cid ? 'active' : ''} ${r.includeInGpa ? '' : 'excluded'}" data-pick="${esc(r.course.id)}">
                  <span>${esc(r.course.name)}</span>
                  <span class="chip-pct">${r.effectivePercent !== null ? `${r.effectivePercent.toFixed(1)}%` : '—'}</span>
                </button>
              `).join('')}
            </div>
          `).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="flex-wrap:wrap;align-items:flex-start;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h2 style="margin:0;font-size:20px;letter-spacing:-0.02em;">${esc(active.course.name)}</h2>
              <span class="pill track-${esc(active.track)}">${esc(TRACK_LABELS[active.track] || active.track)}</span>
              ${active.course.code ? `<span class="muted" style="font-family:monospace;">${esc(active.course.code)}</span>` : ''}
              ${active.matchesOfficial === true ? '<span class="pill pill-positive">✓ 与 MB 官方总评一致</span>' : ''}
              ${active.matchesOfficial === false ? `<span class="pill pill-warn">MB 官方显示 ${active.officialPercent}%（请核对权重）</span>` : ''}
            </div>
            <div class="muted" style="margin-top:4px;">已出分权重 ${active.earnedWeight}% / ${active.totalWeight}% · 反推目标列：<strong>${esc(active.finalCategoryName)} (${active.finalWeight}%)</strong></div>
          </div>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <label style="font-size:12px;display:flex;align-items:center;gap:5px;cursor:pointer;">
              <input type="checkbox" id="co-include" ${active.includeInGpa ? 'checked' : ''} /> 计入 GPA
            </label>
            <label style="font-size:12px;">学分 <input type="number" id="co-credits" step="0.5" min="0.5" max="4" value="${active.credits}" style="width:62px;" /></label>
            <label style="font-size:12px;">加权 +<input type="number" id="co-bonus" step="0.05" min="0" max="1.5" value="${active.bonus}" style="width:62px;" /></label>
            <label style="font-size:12px;">目标
              <select id="co-target">
                ${(settings.gradingScale?.bands || []).map((b) => `<option value="${esc(b.label)}" ${active.targetLabel === b.label ? 'selected' : ''}>${esc(b.label)} (≥${b.min}%)</option>`).join('')}
              </select>
            </label>
          </div>
        </div>

        <div class="grid-calc">
          <div class="stack">
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <strong style="font-size:13.5px;">Task Category Averages（分类均分与假设）</strong>
                ${active.otherUngradedCats.length > 0 ? `
                  <div style="display:flex;gap:6px;">
                    <button class="btn btn-sm" id="btn-assume-cur">未考项按均分 (${active.currentPercent?.toFixed(1) ?? 90}%)</button>
                    <button class="btn btn-sm" id="btn-assume-100">按满分 100%</button>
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
                      <th class="num">假设分（未考可调）</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr class="hl-row">
                      <td><strong>Overall</strong></td>
                      <td class="num">100%</td>
                      <td class="num"><strong>${active.currentPercent !== null ? `${active.currentPercent.toFixed(2)}% (${active.currentBand.label})` : '—'}</strong></td>
                      <td class="num"><span class="muted">预测：</span><strong>${active.effectivePercent !== null ? `${active.effectivePercent.toFixed(2)}%` : '—'}</strong></td>
                    </tr>
                    ${active.categories.map((cat) => {
                      const isFinalRow = cat.id === active.finalCategoryId && !cat.hasScore;
                      return `
                        <tr>
                          <td>
                            ${esc(cat.name)}
                            ${cat.inferredWeight ? '<span class="pill" title="权重由 100% - 其余权重自动补全">推算权重</span>' : ''}
                            ${isFinalRow ? '<span class="pill pill-accent">反推目标</span>' : ''}
                          </td>
                          <td class="num">${cat.weight}%</td>
                          <td class="num">${cat.hasScore ? `<strong>${cat.average.toFixed(2)}%</strong> <span class="muted">${esc(cat.letter || cat.band.label)}</span>` : '<span class="muted">未出分</span>'}</td>
                          <td class="num">
                            ${isFinalRow
                              ? '<span class="muted">由右侧滑块控制</span>'
                              : (!cat.hasScore
                                ? `<input type="number" min="0" max="100" step="0.5" data-cat-sim="${esc(cat.id)}" value="${sim.categoryOverrides?.[cat.id] ?? active.defaultOtherAssume}" style="width:74px;text-align:right;" />`
                                : '<span class="muted">已定分</span>')}
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>
              <details style="margin-top:10px;">
                <summary class="muted" style="cursor:pointer;">手动修正本课分类权重（若 MB 显示被省略截断）</summary>
                <div style="display:grid;gap:6px;margin-top:8px;">
                  ${active.categories.map((c, idx) => `
                    <div style="display:grid;grid-template-columns:1fr 78px;gap:6px;">
                      <input type="text" data-ec-idx="${idx}" data-ec-field="name" data-ec-id="${esc(c.id)}" value="${esc(c.name)}" />
                      <input type="number" step="0.5" min="0" max="100" data-ec-idx="${idx}" data-ec-field="weight" value="${c.weight}" />
                    </div>
                  `).join('')}
                  <div><button class="btn btn-sm btn-primary" id="btn-save-ec">保存权重并核对</button></div>
                </div>
              </details>
            </div>
          </div>

          <div class="stack">
            <div class="sim-panel">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong style="font-size:13.5px;">期末成绩实时模拟（${esc(active.finalCategoryName)} 占 ${active.finalWeight}%）</strong>
                <strong id="sim-exam-lbl" style="font-size:16px;font-variant-numeric:tabular-nums;">${sliderVal}%</strong>
              </div>
              <input type="range" id="sim-slider" min="0" max="100" step="0.5" value="${sliderVal}" />
              <div class="sim-metrics" id="sim-metrics"></div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;">
                <span class="muted">除期末外已累积贡献：<strong>${active.preFinalContribution.toFixed(2)}</strong> / ${active.preFinalWeight}%</span>
                <button class="btn btn-sm ${sim.finalExamPercent !== undefined ? 'btn-accent' : ''}" id="btn-lock-sim">
                  ${sim.finalExamPercent !== undefined ? '已计入总 GPA（点此取消）' : '计入总 GPA'}
                </button>
              </div>
            </div>

            <div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>目标等级</th>
                    <th class="num">总评线</th>
                    <th class="num">${esc(active.finalCategoryName)} 至少要考</th>
                    <th>难度</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  ${active.targetMatrix.map((row) => {
                    const [sCls, sTxt] = statusBadge(row.status);
                    const pct = Math.max(0, Math.min(100, row.requiredPercent ?? 0));
                    const color = row.status === 'secured' ? '#10b981' : (row.status === 'achievable' ? '#0d9488' : (row.status === 'stretch' ? '#f59e0b' : '#ef4444'));
                    return `
                      <tr class="${row.label === active.targetLabel ? 'hl-row' : ''}">
                        <td><strong>${esc(row.label)}</strong></td>
                        <td class="num">${row.min}%</td>
                        <td class="num"><strong>${fmtReq(row)}</strong></td>
                        <td><span class="meter"><i style="width:${pct}%;background:${color};"></i></span></td>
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
    </div>
  `;

  el.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => {
    ui.selectedCourseId = b.dataset.pick;
    renderCourses(el);
  }));

  const saveOverride = (patch) => {
    const cur = settings.courseOverrides?.[cid] || {};
    patchSettings({ courseOverrides: { [cid]: { ...cur, ...patch } } });
  };
  el.querySelector('#co-include').addEventListener('change', (e) => saveOverride({ includeInGpa: e.target.checked }));
  el.querySelector('#co-credits').addEventListener('change', (e) => saveOverride({ credits: Number(e.target.value) || 1 }));
  el.querySelector('#co-bonus').addEventListener('change', (e) => saveOverride({ bonus: Number(e.target.value) || 0 }));
  el.querySelector('#co-target').addEventListener('change', (e) => saveOverride({ targetLabel: e.target.value }));

  el.querySelectorAll('[data-cat-sim]').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const s = { ...(appState.simulations[cid] || {}) };
      s.categoryOverrides = { ...(s.categoryOverrides || {}), [inp.dataset.catSim]: Number(inp.value) };
      appState.simulations[cid] = s;
      await saveSims();
      renderCourses(el);
    });
  });

  el.querySelector('#btn-assume-cur')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    s.categoryOverrides = {};
    s.otherAssumePercent = active.currentPercent ?? 90;
    appState.simulations[cid] = s;
    await saveSims();
    renderCourses(el);
  });
  el.querySelector('#btn-assume-100')?.addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    s.categoryOverrides = {};
    s.otherAssumePercent = 100;
    appState.simulations[cid] = s;
    await saveSims();
    renderCourses(el);
  });

  el.querySelector('#btn-save-ec')?.addEventListener('click', () => {
    const map = new Map();
    el.querySelectorAll('[data-ec-idx]').forEach((inp) => {
      const i = Number(inp.dataset.ecIdx);
      if (!map.has(i)) map.set(i, { id: inp.dataset.ecId || `cat_${i}`, name: '', weight: 0 });
      const orig = active.categories[i];
      const rec = map.get(i);
      rec.average = orig.average;
      rec.letter = orig.letter;
      rec.isFinal = orig.isFinal;
      if (inp.dataset.ecField === 'name') rec.name = inp.value.trim() || orig.name;
      else rec.weight = Math.max(0, Number(inp.value) || 0);
    });
    saveOverride({ categories: Array.from(map.values()) });
    toast('已保存分类权重');
  });

  // 丝滑滑块实时联动总 GPA
  const slider = el.querySelector('#sim-slider');
  const lbl = el.querySelector('#sim-exam-lbl');
  const metrics = el.querySelector('#sim-metrics');
  const updatePreview = () => {
    const exam = Number(slider.value);
    lbl.textContent = `${exam}%`;
    const projected = roundTo(active.preFinalContribution + exam * (active.finalWeight / 100), 2);
    const band = scoreToBand(projected, settings.gradingScale);
    const previewSims = { ...appState.simulations, [cid]: { ...(appState.simulations[cid] || {}), finalExamPercent: exam } };
    const nextPort = evaluatePortfolio(dataset.courses, settings, previewSims);
    const baseGpa = settings.useWeightedGpa !== false ? portfolio.weightedGpa : portfolio.unweightedGpa;
    const nextGpa = settings.useWeightedGpa !== false ? nextPort.weightedGpa : nextPort.unweightedGpa;
    const delta = nextGpa !== null && baseGpa !== null ? roundTo(nextGpa - baseGpa, 3) : 0;
    metrics.innerHTML = `
      <div class="sim-tile"><div class="sim-tile-l">预测总评</div><div class="sim-tile-v">${projected.toFixed(2)}%</div></div>
      <div class="sim-tile"><div class="sim-tile-l">预测等级</div><div class="sim-tile-v" style="color:${band.color}">${esc(band.label)}</div></div>
      <div class="sim-tile"><div class="sim-tile-l">预测总 GPA</div><div class="sim-tile-v">${nextGpa?.toFixed(3) ?? '—'} <span style="font-size:11px;color:${delta >= 0 ? 'var(--positive)' : 'var(--danger)'}">${delta >= 0 ? '+' : ''}${delta.toFixed(3)}</span></div></div>
    `;
  };
  updatePreview();
  slider.addEventListener('input', updatePreview);

  el.querySelector('#btn-lock-sim').addEventListener('click', async () => {
    const s = { ...(appState.simulations[cid] || {}) };
    if (s.finalExamPercent !== undefined) {
      delete s.finalExamPercent;
      toast('已取消该科模拟锁定');
    } else {
      s.finalExamPercent = Number(slider.value);
      toast(`已将 ${active.course.name} 期末模拟 ${slider.value}% 计入总 GPA`);
    }
    appState.simulations[cid] = s;
    await saveSims();
    render();
  });
}

/* ==================== 作业与 DDL ==================== */
function renderTasks(el) {
  const { settings, dataset } = appState;
  const tasks = (dataset.tasks || []).filter((t) => {
    if (ui.taskCourse !== 'all' && t.courseId !== ui.taskCourse) return false;
    if (ui.taskQuery.trim() && !`${t.title} ${t.courseName} ${t.categoryName}`.toLowerCase().includes(ui.taskQuery.trim().toLowerCase())) return false;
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
              ${items.length === 0 ? '<div class="muted">空</div>' : items.map((t) => {
                const cd = formatCountdown(t.dueDate);
                return `
                  <div class="k-card">
                    <div class="k-title">${esc(t.title)}</div>
                    <div class="muted">${esc(t.courseName)} · ${esc(t.categoryName || t.typeTag)}</div>
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                      <span class="pill ${cd.level === 'danger' ? 'pill-danger' : (cd.level === 'warn' ? 'pill-warn' : '')}">${esc(cd.text)}</span>
                      <button class="btn btn-sm" data-done="${esc(t.id)}">完成</button>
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
          <thead><tr><th>完成</th><th>任务</th><th>课程</th><th>类型 / 分类</th><th>截止</th><th class="num">状态 / 成绩</th></tr></thead>
          <tbody>
            ${tasks.map((t) => {
              const done = Boolean(settings.localDone?.[t.id] || t.status === 'submitted' || t.status === 'graded');
              const url = safeUrl(t.url);
              return `
                <tr>
                  <td><input type="checkbox" data-chk="${esc(t.id)}" ${done ? 'checked' : ''} /></td>
                  <td>${url ? `<a href="${esc(url)}" target="_blank" rel="noreferrer" style="color:inherit;font-weight:600;">${esc(t.title)}</a>` : `<strong>${esc(t.title)}</strong>`}</td>
                  <td>${esc(t.courseName)}</td>
                  <td><span class="pill">${esc(t.typeTag || 'Task')}</span> ${t.categoryName ? `<span class="muted">${esc(t.categoryName)}</span>` : ''}</td>
                  <td>${t.dueDate ? t.dueDate.slice(0, 10) : '—'}</td>
                  <td class="num">${t.score !== null && t.score !== undefined ? `<strong>${t.score}/${t.maxScore}</strong>` : esc(t.statusText || formatCountdown(t.dueDate).text)}</td>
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
          <div style="display:flex;gap:6px;">
            <button class="btn btn-sm" id="cal-p">←</button>
            <button class="btn btn-sm" id="cal-t">本月</button>
            <button class="btn btn-sm" id="cal-n">→</button>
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
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input type="text" id="t-q" placeholder="搜索任务或分类..." value="${esc(ui.taskQuery)}" />
          <select id="t-c">
            <option value="all">全部课程</option>
            ${(dataset.courses || []).map((c) => `<option value="${esc(c.id)}" ${ui.taskCourse === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="seg">
          <button data-tv="kanban" class="${ui.taskView === 'kanban' ? 'active' : ''}">看板</button>
          <button data-tv="list" class="${ui.taskView === 'list' ? 'active' : ''}">列表</button>
          <button data-tv="calendar" class="${ui.taskView === 'calendar' ? 'active' : ''}">月历</button>
        </div>
      </div>
      ${viewHtml}
      <div class="card">
        <div class="card-head"><h2 class="card-title">新增自定义 DDL</h2></div>
        <form id="add-task" class="add-task-form">
          <input type="text" id="nt-title" placeholder="例如 AP Chem Lab Report" required />
          <select id="nt-course">
            ${(dataset.courses || []).map((c) => `<option value="${esc(c.id)}" data-name="${esc(c.name)}">${esc(c.name)}</option>`).join('')}
          </select>
          <input type="datetime-local" id="nt-due" required />
          <button type="submit" class="btn btn-primary btn-sm">添加</button>
        </form>
      </div>
    </div>
  `;

  const qEl = el.querySelector('#t-q');
  qEl.addEventListener('input', (e) => {
    const pos = e.target.selectionStart ?? e.target.value.length;
    ui.taskQuery = e.target.value;
    renderTasks(el);
    const n = el.querySelector('#t-q');
    if (n) { n.focus(); n.setSelectionRange(pos, pos); }
  });
  el.querySelector('#t-c').addEventListener('change', (e) => { ui.taskCourse = e.target.value; renderTasks(el); });
  el.querySelectorAll('[data-tv]').forEach((b) => b.addEventListener('click', () => { ui.taskView = b.dataset.tv; renderTasks(el); }));
  el.querySelectorAll('[data-done]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/tasks/${encodeURIComponent(b.dataset.done)}/done`, { method: 'POST', body: { done: true } });
    toast('已标记完成');
    loadState();
  }));
  el.querySelectorAll('[data-chk]').forEach((c) => c.addEventListener('change', async () => {
    await api(`/api/tasks/${encodeURIComponent(c.dataset.chk)}/done`, { method: 'POST', body: { done: c.checked } });
    loadState();
  }));
  el.querySelector('#cal-p')?.addEventListener('click', () => { ui.calOffset -= 1; renderTasks(el); });
  el.querySelector('#cal-n')?.addEventListener('click', () => { ui.calOffset += 1; renderTasks(el); });
  el.querySelector('#cal-t')?.addEventListener('click', () => { ui.calOffset = 0; renderTasks(el); });
  el.querySelector('#add-task').addEventListener('submit', async (e) => {
    e.preventDefault();
    const sel = el.querySelector('#nt-course');
    await api('/api/tasks', {
      method: 'POST',
      body: {
        title: el.querySelector('#nt-title').value.trim(),
        courseId: sel.value,
        courseName: sel.selectedOptions[0]?.dataset.name || '',
        dueDate: new Date(el.querySelector('#nt-due').value).toISOString(),
      },
    });
    toast('已添加自定义 DDL');
    loadState();
  });
}

/* ==================== 变动与趋势（本地快照数据库） ==================== */
function renderHistory(el) {
  const snaps = appState.snapshots || [];
  const events = appState.events || [];

  let chartHtml = '<div class="muted">同步至少 2 次后自动生成真实 GPA 走势曲线</div>';
  if (snaps.length >= 2) {
    const W = 720, H = 200, padL = 44, padB = 26;
    const vals = snaps.map((s) => s.weightedGpa ?? s.unweightedGpa ?? 0);
    const minV = Math.max(0, Math.floor((Math.min(...vals) - 0.1) * 10) / 10);
    const maxV = Math.ceil((Math.max(...vals) + 0.1) * 10) / 10;
    const xOf = (i) => padL + (i / (snaps.length - 1)) * (W - padL - 20);
    const yOf = (v) => 16 + (1 - (v - minV) / Math.max(0.1, maxV - minV)) * (H - padB - 16);
    const path = snaps.map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(s.weightedGpa ?? s.unweightedGpa ?? 0).toFixed(1)}`).join(' ');
    chartHtml = `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
        ${[minV, (minV + maxV) / 2, maxV].map((v) => `
          <line x1="${padL}" y1="${yOf(v)}" x2="${W - 20}" y2="${yOf(v)}" stroke="var(--border)" />
          <text x="4" y="${yOf(v) + 4}" font-size="11" fill="var(--muted)">${v.toFixed(2)}</text>
        `).join('')}
        <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" />
        ${snaps.map((s, i) => `
          <circle cx="${xOf(i)}" cy="${yOf(s.weightedGpa ?? s.unweightedGpa ?? 0)}" r="4" fill="var(--surface)" stroke="var(--accent)" stroke-width="2">
            <title>${new Date(s.at).toLocaleDateString('zh-CN')}: ${(s.weightedGpa ?? s.unweightedGpa)?.toFixed(3)}</title>
          </circle>
        `).join('')}
      </svg>
    `;
  }

  el.innerHTML = `
    <div class="stack">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">学期加权 GPA 快照走势</h2>
          <span class="muted">累计 ${snaps.length} 个历史存档点</span>
        </div>
        ${chartHtml}
      </div>
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">变动监控日志</h2>
          <button class="btn btn-sm" id="btn-read-all">全部标记已读</button>
        </div>
        ${events.length === 0 ? '<div class="muted">暂无变动记录。每次扩展同步后，新作业、新成绩和分类均分变动都会自动记录在这里。</div>' : events.map((ev) => `
          <div class="list-row">
            <div class="list-main">
              <div class="list-title">${esc(ev.title)}</div>
              <div class="list-sub">${esc(ev.detail || '')} · ${new Date(ev.createdAt).toLocaleString('zh-CN')}</div>
            </div>
            <span class="pill ${ev.severity === 'positive' ? 'pill-positive' : (ev.severity === 'warning' ? 'pill-warn' : '')}">${ev.read ? '已读' : 'NEW'}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;

  el.querySelector('#btn-read-all').addEventListener('click', async () => {
    await api('/api/events/read', { method: 'POST', body: {} });
    toast('已全部标记已读');
    loadState();
  });
}

/* ==================== 课表与考勤 ==================== */
function renderSchedule(el) {
  const { settings, dataset } = appState;
  const cls = resolveClassNow(dataset.timetable, settings.bellSchedule);
  const att = summarizeAttendance(dataset.attendance, settings.attendanceWarningThreshold);
  const bell = settings.bellSchedule || [];

  el.innerHTML = `
    <div class="stack">
      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">今日课表 (${esc(cls.weekdayZh)})</h2>
            <span class="pill pill-accent">${cls.current ? `上课中：${esc(cls.current.courseName)}` : (cls.next ? `下节：${esc(cls.next.countdown)}` : '今日无课')}</span>
          </div>
          ${cls.today.length === 0 ? '<div class="muted">今天没有排课记录</div>' : cls.today.map((s) => `
            <div class="list-row">
              <span class="muted" style="width:94px;font-variant-numeric:tabular-nums;">${esc(s.start)}–${esc(s.end)}</span>
              <div class="list-main"><strong>${esc(s.courseName)}</strong><div class="list-sub">${esc(s.room || '')}</div></div>
            </div>
          `).join('')}
        </div>
        <div class="card">
          <div class="card-head"><h2 class="card-title">考勤概览</h2></div>
          <div class="kpi-v" style="margin:0 0 12px;">${att.rate !== null ? `${att.rate}%` : '—'}</div>
          <div style="display:flex;gap:16px;font-size:13px;">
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
                <td style="text-align:center;" class="muted"><strong>${esc(b.label)}</strong><br>${esc(b.start)}–${esc(b.end)}</td>
                ${[1, 2, 3, 4, 5].map((wd) => {
                  const s = (dataset.timetable?.slots || []).find((x) => Number(x.weekday) === wd && String(x.period) === String(b.period));
                  return s ? `<td><div class="tt-pill"><strong>${esc(s.courseName)}</strong><div class="muted">${esc(s.room || '')}</div></div></td>` : '<td></td>';
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <details class="card">
        <summary style="cursor:pointer;font-weight:700;">编辑作息铃声时间表（对齐 BNDS 真实上下课时间）</summary>
        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px;">
          ${bell.map((b, i) => `
            <div style="background:var(--surface-subtle);padding:10px;border-radius:9px;">
              <div style="font-weight:600;margin-bottom:6px;">${esc(b.label)}</div>
              <div style="display:flex;gap:4px;">
                <input type="time" data-bi="${i}" data-bf="start" value="${esc(b.start)}" style="width:100%;" />
                <input type="time" data-bi="${i}" data-bf="end" value="${esc(b.end)}" style="width:100%;" />
              </div>
            </div>
          `).join('')}
        </div>
        <button class="btn btn-primary btn-sm" id="btn-save-bell" style="margin-top:12px;">保存作息表</button>
      </details>
    </div>
  `;

  el.querySelector('#btn-save-bell').addEventListener('click', () => {
    const next = bell.map((b) => ({ ...b }));
    el.querySelectorAll('[data-bi]').forEach((inp) => { next[Number(inp.dataset.bi)][inp.dataset.bf] = inp.value; });
    patchSettings({ bellSchedule: next });
    toast('已保存作息表');
  });
}

/* ==================== Profile 中心与设置 ==================== */
function renderProfiles(el) {
  const { settings, profiles, diagnostics } = appState;
  const bands = settings.gradingScale?.bands || [];

  el.innerHTML = `
    <div class="stack">
      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">ManageBac 优化包（Profiles）</h2>
            <div class="muted">不同学校 / 课程体系使用不同的采集器与网页布局。当前优先打磨好 <strong>BNDS · AP New UI</strong>。</div>
          </div>
        </div>
        <div class="profile-grid">
          ${(profiles || []).map((p) => {
            const isCur = p.id === settings.profileId;
            return `
              <div class="profile-card ${isCur ? 'active' : ''}">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <strong>${esc(p.name)}</strong>
                  <span class="pill ${p.status === 'active' ? 'pill-positive' : ''}">${p.status === 'active' ? '已可用' : '规划中'}</span>
                </div>
                <div class="muted">${esc(p.region)} · ${esc(p.uiGeneration)}</div>
                <div style="font-size:12.5px;color:var(--ink-2);">${esc(p.description)}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h2 class="card-title">GPA 评分边界（可按 BNDS 官方手册修改）</h2></div>
          <div style="display:flex;gap:12px;margin-bottom:10px;align-items:center;">
            <label style="font-size:12px;">目标 GPA <input type="number" id="s-target" step="0.05" value="${settings.targetGpa}" style="width:76px;" /></label>
            <label style="font-size:12px;display:flex;align-items:center;gap:5px;"><input type="checkbox" id="s-weighted" ${settings.useWeightedGpa !== false ? 'checked' : ''} /> 默认主显加权 GPA</label>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr><th>等级</th><th class="num">最低 %</th><th class="num">绩点</th></tr></thead>
              <tbody>
                ${bands.map((b, i) => `
                  <tr>
                    <td><input type="text" data-si="${i}" data-sf="label" value="${esc(b.label)}" style="width:62px;" /></td>
                    <td class="num"><input type="number" step="0.1" data-si="${i}" data-sf="min" value="${b.min}" style="width:78px;" /></td>
                    <td class="num"><input type="number" step="0.05" data-si="${i}" data-sf="gpa" value="${b.gpa}" style="width:78px;" /></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <button class="btn btn-primary btn-sm" id="btn-save-scale" style="margin-top:10px;">保存评分表</button>
        </div>

        <div class="card">
          <div class="card-head"><h2 class="card-title">最新 DOM 脱敏诊断 & 数据管理</h2></div>
          ${diagnostics ? `<pre class="code-box">${esc(JSON.stringify(diagnostics, null, 2))}</pre>` : '<div class="muted" style="margin-bottom:14px;">尚未收到诊断报告。在 ManageBac 页面点右下角 <code>MB+ → 发送脱敏 DOM 诊断</code> 即可同步到这里。</div>'}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;">
            <button class="btn btn-sm" id="btn-s-sample">载入 BNDS 样例预览</button>
            <button class="btn btn-sm btn-danger" id="btn-s-reset">清空全部本地数据</button>
          </div>
        </div>
      </div>
    </div>
  `;

  el.querySelector('#s-target').addEventListener('change', (e) => patchSettings({ targetGpa: toNum(e.target.value, 4.3) }));
  el.querySelector('#s-weighted').addEventListener('change', (e) => patchSettings({ useWeightedGpa: e.target.checked }));
  el.querySelector('#btn-save-scale').addEventListener('click', () => {
    const nextBands = bands.map((b) => ({ ...b }));
    el.querySelectorAll('[data-si]').forEach((inp) => {
      const i = Number(inp.dataset.si);
      const f = inp.dataset.sf;
      nextBands[i][f] = f === 'label' ? inp.value.trim() : Number(inp.value);
    });
    patchSettings({ gradingScale: { ...settings.gradingScale, bands: nextBands.sort((a, b) => b.min - a.min) } });
    toast('已保存评分边界并重算 GPA');
  });
  el.querySelector('#btn-s-sample').addEventListener('click', async () => {
    await api('/api/sample', { method: 'POST' });
    toast('已载入预览样例');
    loadState();
  });
  el.querySelector('#btn-s-reset').addEventListener('click', async () => {
    if (!confirm('确认清空本机 data/db.json 中的全部同步数据？')) return;
    await api('/api/reset', { method: 'POST' });
    toast('已清空全部本地数据');
    loadState();
  });
}

function render() {
  if (!appState) return;
  renderShell();
  const el = document.getElementById('view');
  if (ui.tab === 'overview') renderOverview(el);
  else if (ui.tab === 'courses') renderCourses(el);
  else if (ui.tab === 'tasks') renderTasks(el);
  else if (ui.tab === 'history') renderHistory(el);
  else if (ui.tab === 'schedule') renderSchedule(el);
  else if (ui.tab === 'profiles') renderProfiles(el);
}

document.querySelectorAll('#nav .nav-btn').forEach((b) => b.addEventListener('click', () => goTab(b.dataset.tab)));
document.getElementById('btn-refresh').addEventListener('click', () => { loadState(); toast('已刷新本地数据库'); });
document.getElementById('btn-theme').addEventListener('click', () => {
  const cur = appState?.settings?.theme || 'system';
  patchSettings({ theme: cur === 'dark' ? 'light' : 'dark' });
});
window.addEventListener('hashchange', () => {
  const h = (location.hash || '#overview').replace('#', '');
  if (h in TAB_META && h !== ui.tab) { ui.tab = h; render(); }
});

loadState();
