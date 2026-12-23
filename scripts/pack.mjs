/**
 * ManageBac+ 发布打包脚本（零外部依赖，纯扩展零服务器单包）
 * 先运行 scripts/build.mjs，清理 dist/ 与 site/downloads/ 中旧的 managebac-plus-*.zip，
 * 生成唯一发布包：dist/managebac-plus-extension-<version>.zip（manifest.json 位于 zip 根目录），
 * 并在存在 site/downloads/（或 site/ 目录）时自动同步复制一份至 site/downloads/。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const extDir = path.join(rootDir, 'extension');
const distDir = path.join(rootDir, 'dist');
const siteDir = path.join(rootDir, 'site');
const siteDownloadsDir = path.join(siteDir, 'downloads');

const EXCLUDED_FILES = new Set(['content-src.js', 'background-src.js', 'inbox-src.js', '.DS_Store']);
const EXCLUDED_DIRS = new Set(['data', '.git', 'dist', 'node_modules']);

function shouldCopyEntry(srcPath) {
  const base = path.basename(srcPath);
  if (EXCLUDED_FILES.has(base)) return false;
  if (EXCLUDED_DIRS.has(base)) return false;
  return true;
}

function cleanOldReleaseZips(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    if (/^managebac-plus-.*\.zip$/i.test(entry)) {
      fs.rmSync(path.join(dir, entry), { force: true });
    }
  }
}

function zipFromStage(stageDir, targetPath, zipTarget) {
  if (process.platform === 'win32') {
    const psTarget = zipTarget === '*' ? '*' : `'${zipTarget.replace(/'/g, "''")}'`;
    const escapedDest = targetPath.replace(/'/g, "''");
    const psCmd = `Compress-Archive -Path ${psTarget} -DestinationPath '${escapedDest}' -Force`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
      cwd: stageDir,
      stdio: 'inherit',
    });
  } else {
    execFileSync('zip', ['-r', '-q', targetPath, zipTarget], {
      cwd: stageDir,
      stdio: 'inherit',
    });
  }
}

// 1. Rebuild extension artifacts first
execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'build.mjs')], {
  cwd: rootDir,
  stdio: 'inherit',
});

// 2. Clean old managebac-plus-*.zip releases in dist/ and site/downloads/
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
const version = manifest.version;
const zipName = `managebac-plus-extension-${version}.zip`;

fs.mkdirSync(distDir, { recursive: true });
cleanOldReleaseZips(distDir);
cleanOldReleaseZips(siteDownloadsDir);

const extZipPath = path.join(distDir, zipName);

// 3. Pack zero-server extension ZIP (manifest.json at archive root)
const extStageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-ext-'));
try {
  fs.cpSync(extDir, extStageDir, {
    recursive: true,
    filter: shouldCopyEntry,
  });
  zipFromStage(extStageDir, extZipPath, process.platform === 'win32' ? '*' : '.');
} finally {
  fs.rmSync(extStageDir, { recursive: true, force: true });
}

const extSizeKb = (fs.statSync(extZipPath).size / 1024).toFixed(1);
console.log(`Packed extension v${version} -> ${extZipPath} (${extSizeKb} KB)`);

// 4. Mirror release ZIP into site/downloads/ when the static site directory exists
if (fs.existsSync(siteDir)) {
  fs.mkdirSync(siteDownloadsDir, { recursive: true });
  const siteZipPath = path.join(siteDownloadsDir, zipName);
  fs.copyFileSync(extZipPath, siteZipPath);
  console.log(`Copied extension v${version} -> ${siteZipPath} (${extSizeKb} KB)`);
}
