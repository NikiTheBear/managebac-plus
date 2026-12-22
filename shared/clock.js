/**
 * 精准校时与公开授时源解析（纯函数，供扩展后台与测试共享）
 *
 * 约定：offsetMs = 网络准确时间 − 本机系统时间。
 * 运行时用 Date.now() + offsetMs 得到校正后的当前时间。
 */
export const CLOCK_REFRESH_MS = 6 * 60 * 60 * 1000;
export const MAX_CLOCK_OFFSET_MS = 24 * 60 * 60 * 1000;
export const HTTP_DATE_MID_SECOND_MS = 500;

export const PUBLIC_TIME_SOURCES = [
  {
    id: 'timeapi.io',
    label: 'timeapi.io 授时',
    url: 'https://timeapi.io/api/Time/current/zone?timeZone=UTC',
    timeoutMs: 2500,
  },
  {
    id: 'worldtimeapi.org',
    label: 'worldtimeapi.org 授时',
    url: 'https://worldtimeapi.org/api/ip',
    timeoutMs: 2500,
  },
  {
    id: 'taobao',
    label: '淘宝授时接口',
    url: 'https://api.m.taobao.com/rest/api3.do?api=mtop.common.getTimestamp',
    timeoutMs: 2500,
  },
];

export function normalizeClockOffsetMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-MAX_CLOCK_OFFSET_MS, Math.min(MAX_CLOCK_OFFSET_MS, Math.round(n)));
}

// 以请求往返的中点作为本机采样时刻，抵消一部分网络延迟。
export function computeClockOffsetMs(startedMs, serverMs, endedMs) {
  const isValid = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  if (![startedMs, serverMs, endedMs].every(isValid)) return null;
  return normalizeClockOffsetMs(Number(serverMs) - (Number(startedMs) + Number(endedMs)) / 2);
}

export function parseHttpDateMs(raw) {
  const t = Date.parse(String(raw || ''));
  return Number.isFinite(t) ? t : null;
}

// HTTP Date 头通常只精确到整秒，按该秒的中点（+500ms）估算。
export function computeHttpDateOffsetMs(rawDate, startedMs, endedMs) {
  const serverSecMs = parseHttpDateMs(rawDate);
  if (serverSecMs === null) return null;
  return computeClockOffsetMs(startedMs, serverSecMs + HTTP_DATE_MID_SECOND_MS, endedMs);
}

export function parseTimeApiServerMs(sourceId, json) {
  if (!json || typeof json !== 'object') return null;
  if (sourceId === 'timeapi.io') {
    const raw = String(json.dateTime || '').trim();
    if (!raw) return null;
    const iso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
  }
  if (sourceId === 'worldtimeapi.org') {
    const sec = Number(json.unixtime);
    return Number.isFinite(sec) ? sec * 1000 + HTTP_DATE_MID_SECOND_MS : null;
  }
  if (sourceId === 'taobao') {
    const t = Number(json?.data?.t);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export function getLocalTimeZoneLabel() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}
