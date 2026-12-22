import { buildInbox, filterInbox, INBOX_KINDS, schoolLink } from '../shared/inbox.js';

const clock = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

function stamp(item) {
  const time = Date.parse(item.createdAt || item.receivedAt);
  if (!Number.isFinite(time)) return '历史评语';
  return (item.createdAt ? '' : '同步于 ') + clock.format(time);
}

const kinds = {
  announcement: 'M3 10v4h4l11 5V5L7 10H3Zm4 4 2 6h3l-2-5M21 10v4',
  private: 'M4 5h16v14H4z M4 6l8 7 8-7',
  notice: 'M6 10a6 6 0 0 1 12 0v4l2 3H4l2-3zM10 20h4',
  feedback: 'M4 4h16v13H9l-5 4z M8 9h8M8 13h5',
  deadline: 'M4 6h16v14H4z M8 4v4m8-4v4M4 11h16M8 15h3',
  grade: 'M4 20h16M6 16v-5m6 5V4m6 12V8',
  status: 'M4 4h16v16H4z M8 12l3 3 5-6',
};

function glyph(kind) {
  return `<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${kinds[kind]}"/></svg>`;
}

export function renderInbox(el, state, ui, { esc, courseHref, updateInbox, formatDueWithWeekday, extIcon }) {
  const box = ui.inbox;
  const { dataset } = state;
  const items = buildInbox(state);
  const source = dataset.source === 'live' ? schoolLink(dataset.schoolOrigin, '/student/notifications') : '';
  const sourceCount = dataset.messages?.length || 0;
  const sourceHint = sourceCount
    ? `已收录 ${sourceCount} 条原站消息摘要`
    : '暂未收到原站消息。请打开 ManageBac 的通知铃铛，等待列表加载。';
  const option = (value, label, selected) => `<option value="${esc(value)}" ${selected === value ? 'selected' : ''}>${esc(label)}</option>`;
  const modeItems = [['all', '全部'], ['unread', '未读'], ['starred', '已收藏']];
  const oldReader = el.querySelector('#inbox-reader');
  const readerScroll = oldReader?.scrollTop || 0;
  const oldSelection = box.selected;
  el.innerHTML = `
    <section class="inbox card" aria-label="消息列表与预览">
      <div class="inbox-tools">
        <div class="inbox-tabs" role="group" aria-label="筛选消息状态">
          ${modeItems.map(([mode, label]) => `<button type="button" data-mode="${mode}" aria-pressed="${box.mode === mode}">${label} <span></span></button>`).join('')}
        </div>
        <div class="inbox-filters">
          <input id="inbox-query" type="search" placeholder="搜索标题、正文或科目" aria-label="搜索消息" value="${esc(box.query)}" />
          <select id="inbox-kind" aria-label="筛选消息类型">${option('', '全部类型', box.kind)}
            ${Object.entries(INBOX_KINDS).map(([kind, label]) => option(kind, label, box.kind)).join('')}
          </select>
          <select id="inbox-course" aria-label="筛选消息科目">${option('', '全部科目', ui.inboxCourse)}
            ${dataset.courses.map(c => option(c.id, c.name + (c.code ? ` · ${c.code}` : ''), ui.inboxCourse)).join('')}
          </select>
        </div>
      </div>
      <div class="inbox-info">
        <span id="inbox-summary" role="status"></span>
        <button id="inbox-clear" class="btn-ghost" type="button">清除筛选</button>
        <button id="inbox-read" class="btn btn-sm" type="button"></button>
      </div>
      <div class="inbox-split">
        <div id="inbox-items" class="inbox-items" role="group" aria-label="消息列表"></div>
        <article id="inbox-reader" class="inbox-reader" aria-label="消息预览" tabindex="-1"></article>
      </div>
      ${source ? `<div class="inbox-foot"><span>${esc(sourceHint)}</span>
        <a class="btn btn-sm" href="${esc(source)}" target="_blank" rel="noreferrer">原站通知 ${extIcon}</a></div>` : ''}
    </section>`;
  const root = el.querySelector('.inbox');
  const list = el.querySelector('#inbox-items');
  const reader = el.querySelector('#inbox-reader');
  const clear = el.querySelector('#inbox-clear');
  const read = el.querySelector('#inbox-read');
  const query = el.querySelector('#inbox-query');
  const byKind = el.querySelector('#inbox-kind');
  const byCourse = el.querySelector('#inbox-course');
  let shown = [];

  function showReader(item) {
    root.classList.toggle('reading', Boolean(box.mobileOpen && item));
    if (!item) {
      reader.innerHTML = '';
      return;
    }
    box.selected = item.id;
    const task = item.taskId && dataset.tasks.find(t => t.id === item.taskId);
    const course = item.courseId && dataset.courses.find(c => c.id === item.courseId);
    reader.innerHTML = `
      <div class="row-between">
        <button type="button" class="btn btn-sm inbox-back">← 消息列表</button>
        <span class="inbox-type type-${esc(item.kind)}">${glyph(item.kind)} ${esc(INBOX_KINDS[item.kind])}</span>
        <div class="row">
          <button class="btn btn-sm" type="button" data-star aria-pressed="${!!item.starred}">${item.starred ? '★ 已收藏' : '☆ 收藏'}</button>
          <button class="btn btn-sm" type="button" data-toggle-read>${item.read ? '标为未读' : '标为已读'}</button>
        </div>
      </div>
      <h2>${esc(item.title)}</h2>
      <div class="inbox-meta">
        ${item.courseName ? `<strong>${esc(item.courseName)}</strong> · ` : ''}${esc(item.source)} · ${esc(stamp(item))}
      </div>
      <div class="inbox-body">${esc(item.detail || '列表未提供正文摘要。')}</div>
      ${task?.dueDate ? `<p class="muted">当前截止时间　${esc(formatDueWithWeekday(task))}</p>` : ''}
      <div class="row inbox-links">
        ${item.url ? `<a class="btn btn-primary" href="${esc(item.url)}" rel="noreferrer" target="_blank">在 ManageBac 打开 ${extIcon}</a>` : ''}
        ${course ? `<a class="btn" data-route href="${esc(courseHref(item.courseId))}">科目详情 →</a>` : ''}
      </div>`;
    reader.querySelector('[data-star]').onclick = () => updateInbox([item.id], { starred: !item.starred });
    reader.querySelector('[data-toggle-read]').onclick = () => updateInbox([item.id], { read: !item.read });
    reader.querySelector('.inbox-back').onclick = () => {
      box.mobileOpen = false;
      root.classList.remove('reading');
      list.scrollTop = box.scroll;
      list.querySelector('[aria-current="true"]')?.focus({ preventScroll: true });
    };
  }

  function refresh(reset = true) {
    if (reset) Object.assign(box, { selected: '', scroll: 0, mobileOpen: false });
    const matches = filterInbox(items, { ...box, course: ui.inboxCourse, mode: 'all' });
    for (const button of el.querySelectorAll('[data-mode]')) {
      const mode = button.dataset.mode;
      button.setAttribute('aria-pressed', String(mode === box.mode));
      button.querySelector('span').textContent = filterInbox(matches, { mode }).length;
    }
    shown = filterInbox(matches, { mode: box.mode });
    const unread = shown.filter(m => !m.read);
    const selected = shown.find(m => m.id === box.selected) || shown[0];
    clear.hidden = !box.query && !box.kind && !ui.inboxCourse && box.mode === 'all';
    read.disabled = !unread.length;
    read.textContent = unread.length ? `将这 ${unread.length} 条标为已读` : '已全部读完';
    read.onclick = () => updateInbox(unread.map(m => m.id), { read: true });
    el.querySelector('#inbox-summary').textContent = `共 ${shown.length} 条 · ${unread.length} 条未读`;
    root.classList.toggle('empty', !shown.length);
    const empty = !items.length ? '同步后，新的学校通知和作业动态会显示在这里。'
      : box.mode === 'unread' ? '当前筛选下没有未读消息。'
        : box.mode === 'starred' ? '这里还没有收藏，点击消息中的 ☆ 收藏即可。' : '没有匹配的消息，试试换个关键词或科目。';
    list.innerHTML = shown.map((item, i) => `
      <button type="button" class="inbox-row ${item.read ? '' : 'is-unread'}" data-index="${i}" aria-current="${selected === item}">
        <span class="inbox-icon type-${esc(item.kind)}">${glyph(item.kind)}</span>
        <span class="inbox-copy">
          <span class="inbox-line">
            <span>${item.starred ? '<span class="star" aria-label="已收藏">★</span> ' : ''}${esc(item.courseName || INBOX_KINDS[item.kind])}</span>
            <span>${esc(stamp(item))}</span>
          </span>
          <strong>${!item.read ? '<i aria-label="未读"></i>' : ''}${esc(item.title)}</strong>
          <span>${esc(item.detail || INBOX_KINDS[item.kind])}</span>
        </span>
      </button>`).join('') || `<p class="inbox-empty">${empty}</p>`;
    showReader(selected);
    list.scrollTop = box.scroll;
    if (!reset && selected?.id === oldSelection) reader.scrollTop = readerScroll;
  }

  function setCourse(value) {
    ui.inboxCourse = value;
    history.replaceState(history.state, '', value ? `#messages/${encodeURIComponent(value)}` : '#messages');
  }
  list.onscroll = () => { if (list.clientHeight) box.scroll = list.scrollTop; };
  list.onclick = e => {
    const row = e.target.closest('[data-index]');
    if (!row) return;
    list.querySelector('[aria-current="true"]')?.setAttribute('aria-current', 'false');
    row.setAttribute('aria-current', 'true');
    box.mobileOpen = true;
    box.scroll = list.scrollTop;
    showReader(shown[Number(row.dataset.index)]);
    reader.scrollTop = 0;
    if (!list.clientHeight) reader.focus();
  };
  for (const button of el.querySelectorAll('[data-mode]')) {
    button.onclick = () => { box.mode = button.dataset.mode; refresh(); };
  }
  query.oninput = () => { box.query = query.value; refresh(); };
  byKind.onchange = () => { box.kind = byKind.value; refresh(); };
  byCourse.onchange = () => { setCourse(byCourse.value); refresh(); };
  clear.onclick = () => {
    setCourse('');
    byCourse.value = byKind.value = query.value = '';
    Object.assign(box, { kind: '', mode: 'all', query: '' });
    refresh();
    query.focus();
  };
  refresh(false);
}
