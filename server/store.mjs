/**
 * 本地持久化存储与历史快照引擎（data/db.json — 严格被 .gitignore 忽略）
 * 核心数据与自愈逻辑已抽离至 shared/store-core.js，此处仅负责 Node 原子文件读写。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  StoreCore,
  createDefaultDb,
  dispatchApiRequest,
  healDbInPlace,
  normalizeGpaRules,
  normalizeHomeRecentHours,
  toLocalDayKey,
} from '../shared/store-core.js';

export {
  StoreCore,
  createDefaultDb,
  dispatchApiRequest,
  healDbInPlace,
  normalizeGpaRules,
  normalizeHomeRecentHours,
  toLocalDayKey,
};

function readInitialDb(dbPath) {
  try {
    if (fs.existsSync(dbPath)) {
      return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    }
  } catch {
    // fall through to default
  }
  return null;
}

export class LocalStore extends StoreCore {
  constructor(dataDir) {
    const dbPath = path.join(dataDir, 'db.json');
    const initialDb = readInitialDb(dbPath);
    const writeAtomic = (db) => {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${dbPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
      fs.renameSync(tmp, dbPath);
    };
    super({
      initialDb,
      onSave: writeAtomic,
    });
    this.dataDir = dataDir;
    this.dbPath = dbPath;
  }
}
