/**
 * ManageBac+ 发布打包脚本（零外部依赖）
 * 先运行 scripts/build.mjs，清理 dist/ 中旧的 managebac-plus-*.zip，然后生成 2 个发布包：
 *   1. dist/managebac-plus-extension-<version>.zip（manifest.json 位于 zip 根目录）
 *   2. dist/managebac-plus-<version>.zip（顶层目录 managebac-plus-<version>/，含可选本地服务启动脚本）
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

const EXCLUDED_FILES = new Set(['content-src.js', 'background-src.js', 'inbox-src.js', '.DS_Store']);
const EXCLUDED_DIRS = new Set(['data', '.git', 'dist', 'node_modules']);

const FULL_DIRS = ['extension', 'server', 'web', 'shared', 'profiles', 'scripts', 'tests'];
const FULL_FILES = ['package.json', 'README.md', 'INSTALL.md', 'INSTALL-MACOS.md', 'INSTALL-WINDOWS.md'];

function shouldCopyEntry(srcPath) {
  const base = path.basename(srcPath);
  if (EXCLUDED_FILES.has(base)) return false;
  if (EXCLUDED_DIRS.has(base)) return false;
  return true;
}

function buildMacLauncher() {
  return [
    '#!/bin/sh',
    'set -eu',
    'cd "$(dirname "$0")"',
    '',
    'if ! command -v node >/dev/null 2>&1; then',
    '  echo "[ManageBac+] 未检测到 Node.js 20+。请先从 https://nodejs.org/ 安装 LTS 版本，或直接使用零服务器纯扩展版。"',
    '  printf "按回车键退出..."',
    '  read -r _ || true',
    '  exit 1',
    'fi',
    '',
    'NODE_MAJOR=$(node -p \'process.versions.node.split(".")[0]\' 2>/dev/null || echo 0)',
    'if [ "$NODE_MAJOR" -lt 20 ]; then',
    '  echo "[ManageBac+] 当前 Node.js 版本过低 ($(node -v))，需要 Node.js 20+。"',
    '  printf "按回车键退出..."',
    '  read -r _ || true',
    '  exit 1',
    'fi',
    '',
    'echo "[ManageBac+] 正在启动可选本地服务 (http://127.0.0.1:4321)..."',
    'exec node scripts/start.mjs',
    '',
  ].join('\n');
}

function buildWinLauncher() {
  return [
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    '',
    'where node >nul 2>nul',
    'if errorlevel 1 (',
    '  echo [ManageBac+] 未检测到 Node.js 20+。请先从 https://nodejs.org/ 安装 LTS 版本，或直接使用零服务器纯扩展版。',
    '  pause',
    '  exit /b 1',
    ')',
    '',
    'for /f %%v in (\'node -p "process.versions.node.split(\'.\')[0]"\') do set NODE_MAJOR=%%v',
    'if %NODE_MAJOR% LSS 20 (',
    '  echo [ManageBac+] 当前 Node.js 版本过低，请安装 Node.js 20+ 后重试。',
    '  pause',
    '  exit /b 1',
    ')',
    '',
    'echo [ManageBac+] 正在启动可选本地服务 (http://127.0.0.1:4321)...',
    'node scripts/start.mjs',
    'if errorlevel 1 pause',
    '',
  ].join('\r\n');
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

// 2. Clean old managebac-plus-*.zip releases in dist/
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
const version = manifest.version;
fs.mkdirSync(distDir, { recursive: true });
for (const entry of fs.readdirSync(distDir)) {
  if (/^managebac-plus-.*\.zip$/i.test(entry)) {
    fs.rmSync(path.join(distDir, entry), { force: true });
  }
}

const extZipPath = path.join(distDir, `managebac-plus-extension-${version}.zip`);
const fullDirName = `managebac-plus-${version}`;
const fullZipPath = path.join(distDir, `${fullDirName}.zip`);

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

// 4. Pack full dual-mode ZIP (wrapped in top-level managebac-plus-<version>/)
const fullStageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mbp-full-'));
try {
  const fullPkgDir = path.join(fullStageRoot, fullDirName);
  fs.mkdirSync(fullPkgDir, { recursive: true });

  for (const dir of FULL_DIRS) {
    fs.cpSync(path.join(rootDir, dir), path.join(fullPkgDir, dir), {
      recursive: true,
      filter: shouldCopyEntry,
    });
  }
  for (const file of FULL_FILES) {
    const src = path.join(rootDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(fullPkgDir, file));
    }
  }

  const macLauncherPath = path.join(fullPkgDir, 'start-macos.command');
  fs.writeFileSync(macLauncherPath, buildMacLauncher(), 'utf8');
  fs.chmodSync(macLauncherPath, 0o755);

  const winLauncherPath = path.join(fullPkgDir, 'start-windows.bat');
  fs.writeFileSync(winLauncherPath, buildWinLauncher(), 'utf8');

  zipFromStage(fullStageRoot, fullZipPath, fullDirName);
} finally {
  fs.rmSync(fullStageRoot, { recursive: true, force: true });
}

const extSizeKb = (fs.statSync(extZipPath).size / 1024).toFixed(1);
const fullSizeKb = (fs.statSync(fullZipPath).size / 1024).toFixed(1);
console.log(`Packed extension v${version} -> ${extZipPath} (${extSizeKb} KB)`);
console.log(`Packed full suite v${version} -> ${fullZipPath} (${fullSizeKb} KB)`);
