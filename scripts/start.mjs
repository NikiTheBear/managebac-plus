/**
 * 一键启动 ManageBac+ 本地网页工作台
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(__dirname, '..', 'extension');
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
      if (health.version === '0.6.0') {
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
  console.log('  ManageBac+ Local Workbench v0.6.0');
  console.log('  -----------------------------------------');
  console.log(`  Web App:   http://${host}:${port}`);
  console.log(`  Extension: Load ${extensionDir}`);
  console.log('  Privacy:   Data stays in ./data/db.json (gitignored)');
  console.log('');
});
