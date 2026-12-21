// Bundled alongside content-src.js. Only fetch list pages, never the links to individual messages.
const INBOX_LIST = /^\/student\/(?:notifications|messages|conversations|inbox)\/?$/;
const CLASS_LIST = /^\/student\/classes\/(\d+)\/(?:class_stream|discussions|announcements)\/?$/;
const INBOX_RECORD = /^\/student\/(?:notifications|messages|conversations|inbox)\/\d+\/?$/;
const CLASS_RECORD = /^\/student\/classes\/(\d+)\/(?:discussions|class_stream|announcements|posts)\/\d+\/?$/;
const INBOX_ANCHORS = 'a[href*="/notifications/"], a[href*="/messages/"], a[href*="/conversations/"], a[href*="/inbox/"], a[href*="/class_stream/"], a[href*="/discussions/"], a[href*="/announcements/"], a[href*="/posts/"]';

function previewParts(node) {
  const parts = [];
  function visit(el) {
    if (parts.length >= 60 || el.nodeType === 8 || /^(SCRIPT|STYLE|NOSCRIPT|TIME|BUTTON|SVG|TEXTAREA|TEMPLATE)$/i.test(el.tagName)) return;
    if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return;
    if (el.childNodes?.length) {
      for (const child of el.childNodes) visit(child);
    } else {
      const part = clean(el.textContent);
      if (part && !/^(?:[:：]|view full details|mark (?:as )?read|查看详情|标为已读)$/i.test(part)) parts.push(part);
    }
  }
  visit(node);
  return parts;
}

function messagePreview(row, url, groupUnread, key) {
  const parts = previewParts(row);
  if (!parts.length) return null;
  const heading = clean(row.querySelector?.('[data-message-title], .notification-title, .message-title, .discussion-title, .subject, h2, h3, h4, h5, h6')?.textContent);
  const title = (heading || parts[0]).replace(/[:：]\s*$/, '').slice(0, 220);
  if (!title || /^(?:view all|details|notifications|discussions|class stream|messages)$/i.test(title)) return null;
  const text = clean(parts.join(' '));
  const detail = (text.startsWith(title) ? text.slice(title.length) : text).replace(/^[\s:：]+/, '').slice(0, 1500);
  const time = row.querySelector?.('[datetime], [data-timestamp], [data-time]');
  const date = time?.getAttribute('datetime') || time?.getAttribute('data-timestamp') || time?.getAttribute('data-time') || '';
  const ms = /^\d{10,13}$/.test(date) ? Number(date) * (date.length === 10 ? 1000 : 1) : Date.parse(date);
  const state = row.getAttribute?.('data-unread');
  const unread = state === 'true' || state === 'false' ? state === 'true'
    : row.matches?.('.unread, .is-unread, [data-read="false"]') ? true
      : row.matches?.('.read, .is-read, [data-read="true"]') ? false : groupUnread;
  return { url: url.origin + url.pathname, key, title, detail, unread,
    createdAt: Number.isFinite(ms) ? new Date(ms).toISOString() : null };
}

function parseMessageList(doc, origin, pageUrl = location.href) {
  const source = studentUrl(pageUrl, origin);
  if (!source) return [];
  const classId = source.pathname.match(CLASS_LIST)?.[1];
  const items = new Map();
  let groupUnread;
  // The dropdown and the full Notifications page both link to /student/notifications/:id.
  for (const el of doc.querySelectorAll(`h1, h2, h3, h4, h5, h6, [role="heading"], ${INBOX_ANCHORS}`)) {
    const href = el.getAttribute('href');
    if (!href) {
      const label = clean(el.textContent);
      if (/^(new for you|unread|未读(?:消息|通知)?|新通知)$/i.test(label)) groupUnread = true;
      if (/^(previous notifications|earlier|read|已读(?:消息|通知)?|之前的通知)$/i.test(label)) groupUnread = false;
      continue;
    }
    const url = studentUrl(href, origin, source.href);
    if (!url) continue;
    const cid = url.pathname.match(CLASS_RECORD)?.[1];
    if (cid ? cid !== classId : !INBOX_RECORD.test(url.pathname)) continue;
    if (el.closest?.('form, [contenteditable="true"], .trix-content, .message-body')) continue;
    // An overlay anchor can be empty. Never climb into a container with several messages.
    let row = el;
    for (let i = 0; i < 3; i++) {
      const parent = row.parentElement;
      if (!parent || /^(?:MAIN|NAV|UL|OL|BODY|TABLE)$/i.test(parent.tagName)
        || parent.querySelectorAll(INBOX_ANCHORS).length !== 1) break;
      if (clean(row.textContent) && !cid && !parent.matches('li, tr, article, [data-notification-id], [data-message-id], [class*="notification-item"]')) break;
      row = parent;
      if (row.matches('li, tr, article, [data-notification-id], [data-message-id], [data-discussion-id]')) break;
    }
    const item = messagePreview(row, url, cid ? undefined : groupUnread);
    if (item && !items.has(item.url)) items.set(item.url, item);
    if (items.size >= 100) break;
  }
  if (classId) {
    const posts = doc.querySelectorAll('[data-post-id], [data-announcement-id], [data-stream-item-id], .class-stream-item, .stream-post, .announcement-item');
    for (const row of posts) {
      if (row.querySelector(INBOX_ANCHORS) || row.closest?.('form, [contenteditable="true"]')) continue;
      const key = row.getAttribute('data-post-id') || row.getAttribute('data-announcement-id')
        || row.getAttribute('data-stream-item-id') || hashId('post', clean(row.textContent).slice(0, 256));
      const item = messagePreview(row, source, undefined, key);
      if (item) items.set(`${item.url}#${key}`, item);
      if (items.size >= 100) break;
    }
  }
  return Array.from(items.values());
}

function discoverMessageLists(doc, origin, courseId = '') {
  const urls = new Set();
  for (const link of doc.querySelectorAll('a[href$="/notifications"], a[href$="/messages"], a[href$="/conversations"], a[href$="/inbox"], a[href$="/class_stream"], a[href$="/discussions"], a[href$="/announcements"]')) {
    const url = studentUrl(link.getAttribute('href'), origin);
    if (!url) continue;
    const cid = url.pathname.match(CLASS_LIST)?.[1];
    if (cid ? cid === courseId : INBOX_LIST.test(url.pathname)) urls.add(url.origin + url.pathname);
  }
  return [...urls];
}

async function fetchMessageList(href, origin) {
  const url = studentUrl(href, origin);
  if (!url || url.search || !(INBOX_LIST.test(url.pathname) || CLASS_LIST.test(url.pathname))) return [];
  const read = async (target, headers = {}) => {
    const resp = await fetch(target, { credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
      cache: 'no-store', headers, signal: AbortSignal.timeout(6500) });
    if (!resp.ok) throw Error('message_list_unavailable');
    return new DOMParser().parseFromString(await resp.text(), 'text/html');
  };
  const doc = await read(url.href);
  const messages = parseMessageList(doc, origin, url.href);
  if (messages.length) return messages;
  // Some installations lazy-load the list inside a frame on the same route.
  for (const frame of doc.querySelectorAll('turbo-frame[src]')) {
    const target = studentUrl(frame.getAttribute('src'), origin, url.href);
    if (!target || target.pathname !== url.pathname || !frame.id
      || [...target.searchParams.keys()].some(k => !['page', 'per_page', 'frame'].includes(k))) continue;
    const inner = await read(target.href, { 'Turbo-Frame': frame.id });
    return parseMessageList(inner, origin, url.href);
  }
  return [];
}

// A timer should not request every course feed every 30 s. Visit two per round, oldest first.
const lastFeedCheck = new Map();
async function collectMessageLists(urls, origin, silent) {
  const all = [...new Set(urls)];
  const site = all.filter(href => INBOX_LIST.test(new URL(href).pathname));
  const classes = all.filter(href => CLASS_LIST.test(new URL(href).pathname))
    .sort((a, b) => (lastFeedCheck.get(a) || 0) - (lastFeedCheck.get(b) || 0));
  const queue = [...site, ...(silent ? classes.filter(href => Date.now() - (lastFeedCheck.get(href) || 0) > 600000).slice(0, 2) : classes)];
  const messages = [];
  const worker = async () => {
    while (queue.length) {
      const href = queue.shift();
      lastFeedCheck.set(href, Date.now());
      try { messages.push(...await fetchMessageList(href, origin)); }
      catch { /* A missing feed must never break grade or timetable sync. */ }
    }
  };
  await Promise.all([worker(), worker()]);
  return messages;
}
