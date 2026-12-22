/**
 * 一键启动 ManageBac+ 本地网页工作台
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const extensionDir = path.join(rootDir, 'extension');

function readAppVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // ignore and fall back
  }
  return '0.6.1';
}

const appVersion = readAppVersion();
const port = Number(process.env.PORT) || 4321;
const host = '127.0.0.1';
const server = createAppServer();

server.on('error', async (err) => {
  if (err?.code !== 'EADDRINUSE') {
    console.error(err);
    process.exitCode = 1;
    return;
  }

  console.error('');
  console.error(`  ManageBac+ 无法启动：端口 ${port} 已被占用。`);
  try {
    const response = await fetch(`http://${host}:${port}/api/health`);
    const health = await response.json();
    if (health?.app === 'ManageBac+ Local Server') {
      console.error(`  占用端口的是正在运行的 ManageBac+ v${health.version}。`);
      if (health.version === appVersion) {
        console.error(`  可直接访问 http://${host}:${port}，无需重复启动。`);
      } else {
        console.error('  这是旧版本的本地服务。请先关闭它，再重新运行 npm start，');
        console.error('  否则浏览器和扩展仍会连接到旧版本。');
      }
    } else {
      console.error('  请先关闭占用该端口的程序，再重新运行 npm start。');
    }
  } catch {
    console.error('  请先关闭占用该端口的程序，再重新运行 npm start。');
  }
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log('');
  console.log(`  ManageBac+ Local Workbench v${appVersion}`);
  console.log('  -----------------------------------------');
  console.log(`  Web App:   http://${host}:${port}`);
  console.log(`  Extension: Load ${extensionDir}`);
  console.log('  Privacy:   Data stays in ./data/db.json (gitignored)');
  console.log('  Tip:       You can also use zero-server extension mode, or run "npm run autostart:install" to start on login.');
  console.log('');
});
