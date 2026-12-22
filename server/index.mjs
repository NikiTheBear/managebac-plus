/**
 * ManageBac+ 本地零依赖 API + Web 静态服务器（含 SSE 实时推送）
 * 默认监听 http://127.0.0.1:4321（仅本机可访问，保护学生成绩隐私）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dispatchApiRequest } from '../shared/store-core.js';
import { LocalStore, toLocalDayKey } from './store.mjs';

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

function readAppVersion() {
  try {
    const pkgPath = path.join(rootDir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // ignore and fall back
  }
  return '0.6.1';
}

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
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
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
  if (target !== safeBase && !target.startsWith(safeBase + path.sep)) {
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
  const appVersion = readAppVersion();
  const sseClients = new Set();

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  function emitStateUpdated(reason) {
    const payload = JSON.stringify({ reason, at: new Date().toISOString() });
    const frame = `event: state_updated\ndata: ${payload}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    setCors(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    try {
      // === SSE Live Stream ===
      if (pathname === '/api/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      // === REST API (shared StoreCore dispatcher) ===
      if (pathname.startsWith('/api/')) {
        const needsBody = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH';
        const limitBytes = pathname === '/api/backup/import' ? 16 * 1024 * 1024 : 4 * 1024 * 1024;
        const body = needsBody ? await readJsonBody(req, limitBytes) : {};
        const result = dispatchApiRequest(store, {
          method: req.method,
          pathname,
          body,
          version: appVersion,
        });

        if (pathname === '/api/backup.json' && req.method === 'GET' && result.status === 200) {
          const dayKey = toLocalDayKey(new Date());
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="managebac-plus-backup-${dayKey}.json"`);
          res.end(JSON.stringify(result.data, null, 2));
          return;
        }

        if (pathname === '/api/export.ics' && req.method === 'GET' && result.status === 200) {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="managebac-deadlines.ics"');
          res.end(result.data.icsText);
          return;
        }

        if (result.eventReason) {
          emitStateUpdated(result.eventReason);
        }
        return sendJson(res, result.status, result.data);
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
      const code = err?.message === 'invalid_json'
        || err?.message === 'invalid_profile'
        || err?.message === 'invalid_gpa_rules'
        || err?.message === 'invalid_gpa_rules_bands'
        ? 400
        : (err?.message === 'payload_too_large' ? 413 : 500);
      sendJson(res, code, { ok: false, error: String(err?.message || err) });
    }
  });

  server.on('close', () => {
    clearInterval(heartbeat);
    for (const client of sseClients) {
      try { client.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
  });

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 4321;
  const host = '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`ManageBac+ Web Workbench running at http://${host}:${port}`);
  });
}
