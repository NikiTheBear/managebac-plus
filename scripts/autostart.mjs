/**
 * ManageBac+ 本地服务开机自启动管理工具（macOS launchd / Windows Startup）
 * 用法：node scripts/autostart.mjs install | uninstall | status
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_LABEL = 'com.managebacplus.server';
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 4321;

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeVbs(value) {
  return String(value ?? '').replace(/"/g, '""');
}

export function isMacTccProtectedDir(dirPath, homeDir = os.homedir()) {
  if (!dirPath) return false;
  const resolvedDir = path.resolve(dirPath);
  const resolvedHome = path.resolve(homeDir);
  return ['Desktop', 'Documents', 'Downloads'].some((folder) => {
    const protectedDir = path.join(resolvedHome, folder);
    return resolvedDir === protectedDir || resolvedDir.startsWith(protectedDir + path.sep);
  });
}

function getMacTccWarning(rootDir, homeDir = os.homedir()) {
  if (!isMacTccProtectedDir(rootDir, homeDir)) return null;
  return 'macOS TCC warning: This project is inside ~/Desktop, ~/Documents, or ~/Downloads. Headless LaunchAgents may be blocked from reading files there. Recommended: use Zero-Server Extension Mode (no local server required), or move the project to ~/Projects/managebac-plus or ~/.managebac-plus.';
}

export function buildLaunchdPlist({
  label = DEFAULT_LABEL,
  nodeBin,
  rootDir,
  host = DEFAULT_HOST,
  port = DEFAULT_PORT,
  logDir = path.join(os.homedir(), 'Library', 'Logs', 'managebac-plus'),
}) {
  const startScript = path.join(rootDir, 'scripts', 'start.mjs');
  const stdoutPath = path.join(logDir, 'server.log');
  const stderrPath = path.join(logDir, 'server.err.log');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeBin)}</string>
    <string>${escapeXml(startScript)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(rootDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(stdoutPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(stderrPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOST</key>
    <string>${escapeXml(String(host))}</string>
    <key>PORT</key>
    <string>${escapeXml(String(port))}</string>
  </dict>
</dict>
</plist>
`;
}

export function buildWindowsStartupVbs({ nodeBin, rootDir }) {
  const startScript = path.win32.join(rootDir, 'scripts', 'start.mjs');
  const safeRoot = escapeVbs(rootDir);
  const safeNode = escapeVbs(nodeBin);
  const safeScript = escapeVbs(startScript);
  return [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.CurrentDirectory = "${safeRoot}"`,
    `WshShell.Run """${safeNode}"" ""${safeScript}""", 0, False`,
    '',
  ].join('\r\n');
}

async function checkHealth(port = DEFAULT_PORT) {
  const url = `http://127.0.0.1:${port}/api/health`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { reachable: false, status: res.status };
    const data = await res.json();
    return { reachable: true, status: res.status, health: data };
  } catch (err) {
    return { reachable: false, error: err?.message || String(err) };
  }
}

async function runCli() {
  const action = String(process.argv[2] || '').trim().toLowerCase();
  if (!['install', 'uninstall', 'status'].includes(action)) {
    console.error('Usage: node scripts/autostart.mjs <install|uninstall|status>');
    process.exit(1);
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(__dirname, '..');
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const host = DEFAULT_HOST;
  const platform = process.platform;

  if (platform === 'darwin') {
    const label = DEFAULT_LABEL;
    const launchAgentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
    const logDir = path.join(os.homedir(), 'Library', 'Logs', 'managebac-plus');
    const plistPath = path.join(launchAgentsDir, `${label}.plist`);
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    const domain = `gui/${uid}`;
    const tccWarning = getMacTccWarning(rootDir);

    if (action === 'install') {
      if (tccWarning) {
        console.warn(tccWarning);
      }
      fs.mkdirSync(launchAgentsDir, { recursive: true });
      fs.mkdirSync(logDir, { recursive: true });
      fs.mkdirSync(path.join(rootDir, 'data'), { recursive: true });
      const plist = buildLaunchdPlist({
        label,
        nodeBin: process.execPath,
        rootDir,
        host,
        port,
        logDir,
      });
      fs.writeFileSync(plistPath, plist, 'utf8');

      spawnSync('launchctl', ['bootout', domain, plistPath], { encoding: 'utf8' });
      const bootRes = spawnSync('launchctl', ['bootstrap', domain, plistPath], { encoding: 'utf8' });
      let loaded = bootRes.status === 0;
      let loadNote = loaded ? 'bootstrap' : '';
      if (!loaded) {
        const legacyRes = spawnSync('launchctl', ['load', '-w', plistPath], { encoding: 'utf8' });
        loaded = legacyRes.status === 0;
        loadNote = loaded ? 'load -w' : (bootRes.stderr || legacyRes.stderr || 'unknown error').trim();
      }
      console.log(`Plist written: ${plistPath}`);
      console.log(`Log dir: ${logDir}`);
      if (loaded) {
        console.log(`launchd service installed and loaded (${label}, via ${loadNote}).`);
      } else {
        console.error(`Failed to load launchd service (${label}): ${loadNote}`);
        process.exit(1);
      }
      return;
    }

    if (action === 'uninstall') {
      spawnSync('launchctl', ['bootout', domain, plistPath], { encoding: 'utf8' });
      let removed = false;
      if (fs.existsSync(plistPath)) {
        fs.unlinkSync(plistPath);
        removed = true;
      }
      console.log(removed
        ? `launchd service unloaded and removed: ${plistPath}`
        : `launchd service unloaded (plist was not present): ${plistPath}`);
      return;
    }

    if (tccWarning) {
      console.warn(tccWarning);
    }
    const plistExists = fs.existsSync(plistPath);
    const printRes = spawnSync('launchctl', ['print', `${domain}/${label}`], { encoding: 'utf8' });
    const loaded = printRes.status === 0;
    const healthInfo = await checkHealth(port);
    console.log(JSON.stringify({
      platform: 'darwin',
      label,
      plistPath,
      plistExists,
      logDir,
      loaded,
      serverReachable: healthInfo.reachable,
      tccWarning,
      ...(healthInfo.health ? { version: healthInfo.health.version, source: healthInfo.health.source } : {}),
    }, null, 2));
    return;
  }

  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const startupDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    const vbsPath = path.join(startupDir, 'ManageBacPlusServer.vbs');

    if (action === 'install') {
      fs.mkdirSync(startupDir, { recursive: true });
      fs.mkdirSync(path.join(rootDir, 'data'), { recursive: true });
      const vbs = buildWindowsStartupVbs({ nodeBin: process.execPath, rootDir });
      fs.writeFileSync(vbsPath, vbs, 'utf8');
      console.log(`Windows startup script installed: ${vbsPath}`);
      return;
    }

    if (action === 'uninstall') {
      if (fs.existsSync(vbsPath)) {
        fs.unlinkSync(vbsPath);
        console.log(`Windows startup script removed: ${vbsPath}`);
      } else {
        console.log(`Windows startup script not present: ${vbsPath}`);
      }
      return;
    }

    const exists = fs.existsSync(vbsPath);
    const healthInfo = await checkHealth(port);
    console.log(JSON.stringify({
      platform: 'win32',
      startupScript: vbsPath,
      installed: exists,
      serverReachable: healthInfo.reachable,
      ...(healthInfo.health ? { version: healthInfo.health.version, source: healthInfo.health.source } : {}),
    }, null, 2));
    return;
  }

  console.log(`Auto-start helper is not automated on "${platform}".`);
  console.log('Please configure a systemd user service or cron @reboot job to run:');
  console.log(`  "${process.execPath}" "${path.join(rootDir, 'scripts', 'start.mjs')}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli().catch((err) => {
    console.error(err?.message || String(err));
    process.exit(1);
  });
}
