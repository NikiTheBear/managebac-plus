import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StoreCore, dispatchApiRequest, toLocalDayKey } from '../shared/store-core.js';

export { toLocalDayKey };

export class FileBackedStore extends StoreCore {
  constructor(dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-store-'))) {
    const resolvedDir = path.resolve(dataDir);
    const dbPath = path.join(resolvedDir, 'db.json');
    let initialDb = null;
    if (fs.existsSync(dbPath)) {
      try {
        initialDb = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      } catch {
        initialDb = null;
      }
    }
    super({ initialDb });
    this.dataDir = resolvedDir;
    this.dbPath = dbPath;
    if (this._pendingSave) {
      this._pendingSave = false;
      this.save();
    }
  }

  save() {
    if (!this.dbPath) {
      this._pendingSave = true;
      return;
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.dbPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.db, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.dbPath);
  }
}

export function createApiCaller(store, version = '0.6.2') {
  return (route, options = {}) => dispatchApiRequest(store, {
    method: options.method || 'GET',
    pathname: route.startsWith('/api/') ? route : `/api/${route.replace(/^\/+/, '')}`,
    body: options.body || {},
    version,
  });
}
