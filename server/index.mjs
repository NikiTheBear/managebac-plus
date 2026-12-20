/**
 * ManageBac+ 本地零依赖 API + Web 静态服务器
 * 默认监听 http://127.0.0.1:4321（仅本机可访问，保护学生成绩隐私）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILES } from '../profiles/index.js';
import { exportTasksToIcs } from '../shared/ical.js';
import { LocalStore } from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const webDir = path.join(rootDir, 'web');
const sharedDir = path.join(rootDir, 'shared');
const profilesDir = path.join(rootDir, 'profiles');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function isAllowedOrigin(origin = '') {
  if (!origin) return false;
  return (
    /^chrome-extension:\/\//.test(origin)
    || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)
    || /^https:\/\/[a-z0-9-]+\.managebac\.(cn|com)$/i.test(origin)
  );
}

function setCors(req, res) {
  const origin = req.headers.origin || '';
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function readJsonBody(req, limitBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid_json')); }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res, baseDir, relPath) {
  const safeBase = path.resolve(baseDir);
  const target = path.resolve(safeBase, '.' + relPath);
  if (!target.startsWith(safeBase)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return true;
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) return false;
  const ext = path.extname(target).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(target).pipe(res);
  return true;
}

export function createAppServer({ dataDir = path.join(rootDir, 'data') } = {}) {
  const store = new LocalStore(dataDir);

  return http.createServer(async (req, res) => {
    setCors(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    try {
      // === REST API ===
      if (pathname === '/api/health' && req.method === 'GET') {
        const st = store.getState();
        return sendJson(res, 200, {
          ok: true,
          app: 'ManageBac+ Local Server',
          version: '0.2.0',
          source: st.dataset.source,
          courseCount: st.dataset.courses.length,
          syncedAt: st.dataset.syncedAt,
        });
      }

      if (pathname === '/api/state' && req.method === 'GET') {
        return sendJson(res, 200, {
          ...store.getState(),
          profiles: PROFILES.map(({ classifyCourse, ...rest }) => rest),
        });
      }

      if (pathname === '/api/sync' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, store.ingestSync(body));
      }

      if (pathname === '/api/settings' && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, settings: store.updateSettings(body) });
      }

      if (pathname === '/api/simulations' && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, simulations: store.updateSimulations(body) });
      }

      if (pathname === '/api/tasks' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.title) return sendJson(res, 400, { ok: false, error: 'missing_title' });
        return sendJson(res, 201, { ok: true, task: store.addCustomTask(body) });
      }

      const taskDoneMatch = /^\/api\/tasks\/([^/]+)\/done$/.exec(pathname);
      if (taskDoneMatch && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, localDone: store.toggleTaskDone(decodeURIComponent(taskDoneMatch[1]), body.done) });
      }

      if (pathname === '/api/events/read' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, events: store.markEventsRead(body.ids || null) });
      }

      if (pathname === '/api/sample' && req.method === 'POST') {
        return sendJson(res, 200, { ok: true, state: store.loadSamplePreview() });
      }

      if (pathname === '/api/diagnostic' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, diagnostic: store.saveDiagnostic(body) });
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        return sendJson(res, 200, { ok: true, state: store.resetAll() });
      }

      if (pathname === '/api/export.ics' && req.method === 'GET') {
        const ics = exportTasksToIcs(store.getState().dataset.tasks || [], 'ManageBac+ Deadlines');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="managebac-deadlines.ics"');
        res.end(ics);
        return;
      }

      // === Static Assets (web/, shared/, profiles/) ===
      if (pathname.startsWith('/shared/')) {
        if (serveStaticFile(res, sharedDir, pathname.slice('/shared'.length))) return;
      }
      if (pathname.startsWith('/profiles/')) {
        if (serveStaticFile(res, profilesDir, pathname.slice('/profiles'.length))) return;
      }
      if (pathname === '/' || pathname === '/index.html') {
        if (serveStaticFile(res, webDir, '/index.html')) return;
      }
      if (serveStaticFile(res, webDir, pathname)) return;

      // SPA fallback
      if (!pathname.startsWith('/api/') && serveStaticFile(res, webDir, '/index.html')) return;

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      sendJson(res, err.message === 'invalid_json' ? 400 : 500, { ok: false, error: String(err?.message || err) });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT) || 4321;
  const host = '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`ManageBac+ Web Workbench running at http://${host}:${port}`);
  });
}
