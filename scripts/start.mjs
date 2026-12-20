/**
 * 一键启动 ManageBac+ 本地网页工作台
 */
import { createAppServer } from '../server/index.mjs';

const port = Number(process.env.PORT) || 4321;
const host = '127.0.0.1';
const server = createAppServer();

server.listen(port, host, () => {
  console.log('');
  console.log('  ManageBac+ Local Workbench v0.3.0');
  console.log('  -----------------------------------------');
  console.log(`  Web App:   http://${host}:${port}`);
  console.log('  Extension: Load ~/Desktop/Project/managebac-plus/extension');
  console.log('  Privacy:   Data stays in ./data/db.json (gitignored)');
  console.log('');
});
