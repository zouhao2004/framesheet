// 一键启动：启动服务并在就绪后自动打开浏览器（Windows 下由根目录 start.bat 调用；也支持 npm run start:open）
import { spawn } from 'node:child_process';
import { CONFIG } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';

const displayHost = (CONFIG.host === '0.0.0.0' || CONFIG.host === '::') ? '127.0.0.1' : CONFIG.host;
const url = `http://${displayHost}:${CONFIG.port}`;

function openBrowser(target) {
  if (process.env.NO_OPEN === '1') return;
  try {
    let cmd, args;
    if (process.platform === 'win32') {
      cmd = 'cmd';
      args = ['/c', 'start', '', target];
    } else if (process.platform === 'darwin') {
      cmd = 'open';
      args = [target];
    } else {
      cmd = 'xdg-open';
      args = [target];
    }
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => { /* 打开浏览器失败不影响服务 */ });
    child.unref();
  } catch (e) { /* ignore */ }
}

try {
  await startServer();
  console.log(`[start] 浏览器即将自动打开：${url}（若未打开请手动访问）`);
  console.log('[start] 关闭本窗口即可停止服务。');
  setTimeout(() => openBrowser(url), 600);
} catch (err) {
  const code = err && err.code ? err.code : '';
  const msg = String(err && err.message ? err.message : err);
  if (code === 'EADDRINUSE' || /EADDRINUSE/.test(msg)) {
    console.log(`[start] 端口 ${CONFIG.port} 上已有服务在运行，直接打开页面：${url}`);
    openBrowser(url);
    setTimeout(() => process.exit(0), 800);
  } else {
    console.error('[start] 启动失败：', msg);
    process.exit(1);
  }
}
