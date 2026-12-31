// 帧序拼图 FrameSheet · M2 MVP HTTP 服务
// API 按 docs/03-接口契约.md（v1.1）实现；静态托管 web/ 前端
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.mjs';
import { HttpError, sendJson, sendError, readJsonBody } from './util.mjs';
import { ensureDemoMedia, probeVideo } from './media.mjs';
import { fmtDuration } from './sampling.mjs';
import { Resolver, DEMO_SCENARIOS } from './resolver.mjs';
import { JobManager } from './jobs.mjs';
import { RateLimiter } from './ratelimit.mjs';
import { SettingsStore } from './settings.mjs';

function clientIp(req) {
  if (CONFIG.trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function readRawBody(req, maxBytes, tooLargeMsg) {
  return new Promise((resolve, reject) => {
    let size = 0, done = false;
    const chunks = [];
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        reject(new HttpError('E-18', tooLargeMsg));
        try { req.resume(); } catch (e) { /* ignore */ }
        return;
      }
      chunks.push(chunk);
    });
    req.on('aborted', () => { if (!done) { done = true; reject(new HttpError('E-20', '上传已中断，请重试')); } });
    req.on('error', () => { if (!done) { done = true; reject(new HttpError('E-20', '上传失败，请重试')); } });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
  });
}

function streamToFile(req, filePath, maxBytes, tooLargeMsg) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const ws = fs.createWriteStream(filePath);
    let size = 0, done = false;
    const cleanup = () => {
      try { ws.destroy(); } catch (e) { /* ignore */ }
      try { fs.rmSync(filePath, { force: true }); } catch (e) { /* ignore */ }
    };
    const fail = err => {
      if (done) return;
      done = true;
      cleanup();
      try { req.resume(); } catch (e) { /* ignore */ }
      reject(err);
    };
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) { fail(new HttpError('E-18', tooLargeMsg)); return; }
      if (!ws.write(chunk)) { req.pause(); ws.once('drain', () => { try { req.resume(); } catch (e) { /* ignore */ } }); }
    });
    req.on('aborted', () => fail(new HttpError('E-20', '上传已中断，请重试')));
    req.on('error', () => fail(new HttpError('E-20', '上传失败，请重试')));
    ws.on('error', () => fail(new HttpError('E-20', '写入上传文件失败，请重试')));
    req.on('end', () => {
      if (done) return;
      if (size === 0) { fail(new HttpError('E-20', '上传文件为空，请重试')); return; }
      ws.end(() => { if (!done) { done = true; resolve(size); } });
    });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}

function serveFile(res, filePath, { contentType, cacheControl = 'no-store', extraHeaders = {}, downloadName = null } = {}) {
  if (!fileExists(filePath)) throw new HttpError('E-17', '文件不存在或已过期', { status: 404 });
  const stat = fs.statSync(filePath);
  const headers = Object.assign({
    'Content-Type': contentType || MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff'
  }, extraHeaders);
  if (downloadName) {
    const ascii = downloadName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    headers['Content-Disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
  return true;
}

export function createHandler({ resolver, jobs, settings }) {
  const limiter = new RateLimiter();
  const enforceRate = (key, limit, message) => {
    if (limit <= 0) return;
    const r = limiter.check(key, limit, CONFIG.rate.windowMs);
    if (!r.allowed) throw new HttpError('E-07', message, { retryAfter: r.retryAfterSec });
  };
  return async function handler(req, res) {
    try {
      const u = new URL(req.url, 'http://localhost');
      const pathname = decodeURIComponent(u.pathname);
      const method = req.method || 'GET';

      /* ---------- API ---------- */
      if (pathname.startsWith('/api/v1/')) {
        // 健康检查
        if (pathname === '/api/v1/health' && method === 'GET') {
          return sendJson(res, 200, {
            ok: true, service: 'framesheet', version: '1.1.0', stage: 'v1.1',
            resolverMode: resolver.mode,
            demoScenarios: resolver.mode === 'demo' ? DEMO_SCENARIOS.map(s => ({ id: s.id, label: s.label, author: s.author })) : []
          });
        }
        // 全局设置
        if (pathname === '/api/v1/settings' && method === 'GET') {
          return sendJson(res, 200, settings.payload());
        }
        if (pathname === '/api/v1/settings' && method === 'PUT') {
          const body = await readJsonBody(req, CONFIG.maxBodyBytes);
          const updated = settings.update(body && body.settings ? body.settings : body);
          return sendJson(res, 200, Object.assign(settings.payload(), { settings: updated }));
        }
        if (pathname === '/api/v1/settings/background' && method === 'POST') {
          const maxBytes = CONFIG.themeBackgroundMaxMB * 1024 * 1024;
          const buf = await readRawBody(req, maxBytes, `底图大小超过上限 ${CONFIG.themeBackgroundMaxMB} MB`);
          settings.setBackground(buf, req.headers['content-type']);
          return sendJson(res, 200, settings.payload());
        }
        if (pathname === '/api/v1/settings/background' && method === 'DELETE') {
          settings.removeBackground();
          return sendJson(res, 200, settings.payload());
        }
        // 主题底图文件
        if (pathname === '/api/v1/files/theme/background' && method === 'GET') {
          const bg = settings.findBackground();
          if (!bg) throw new HttpError('E-17', '未设置主题底图', { status: 404 });
          return serveFile(res, bg.path, { contentType: bg.contentType, cacheControl: 'no-cache' });
        }
        // 本地视频上传（原始二进制流，文件名通过 X-File-Name 传递）
        if (pathname === '/api/v1/local/upload' && method === 'POST') {
          const ip = clientIp(req);
          enforceRate('upload:' + ip, CONFIG.rate.resolvePerMin, '上传操作过于频繁，请稍后再试（建议等待 1 分钟）');
          let originalName = '';
          try { originalName = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch (e) { originalName = ''; }
          originalName = path.basename(String(originalName).replace(/\\/g, '/')) || '本地视频.mp4';
          const ext = path.extname(originalName).toLowerCase();
          if (!CONFIG.uploadAllowedExt.includes(ext)) {
            throw new HttpError('E-19', '仅支持 MP4、MOV、M4V、WebM 格式的本地视频文件');
          }
          const curMaxMB = settings.get().uploadMaxMB;
          const maxBytes = curMaxMB * 1024 * 1024;
          const tooLargeMsg = `文件大小超过当前上限 ${curMaxMB} MB，可在「全局设置」中调高上传上限`;
          const cl = Number(req.headers['content-length']);
          if (Number.isFinite(cl) && cl > maxBytes) {
            try { req.resume(); } catch (e) { /* ignore */ }
            throw new HttpError('E-18', tooLargeMsg);
          }
          const mediaDir = path.join(CONFIG.dataDir, 'media');
          fs.mkdirSync(mediaDir, { recursive: true });
          const tmp = path.join(mediaDir, 'upload_' + crypto.randomBytes(8).toString('hex') + '.part');
          try {
            await streamToFile(req, tmp, maxBytes, tooLargeMsg);
            let meta;
            try { meta = await probeVideo(tmp); } catch (e) { throw new HttpError('E-12', '视频编码或封装格式不受支持，无法截取'); }
            if (!meta || !(meta.width > 0) || !(meta.height > 0) || !(meta.totalFrames > 0)) {
              throw new HttpError('E-08', '无法读取视频时长，暂时无法按频次截取');
            }
            if (!(meta.durationSec >= 1) || meta.durationSec > 7200) {
              throw new HttpError('E-09', `当前仅支持 1 秒至 2 小时（7200 秒）的视频（该视频时长 ${fmtDuration(meta.durationSec)}）`);
            }
            const videoId = 'lc_' + crypto.randomBytes(8).toString('hex');
            const finalFile = path.join(mediaDir, videoId + ext);
            fs.renameSync(tmp, finalFile);
            let result;
            try {
              result = await resolver.registerLocalVideo({ file: finalFile, originalName, meta });
            } catch (e) {
              try { fs.rmSync(finalFile, { force: true }); } catch (e2) { /* ignore */ }
              throw e;
            }
            return sendJson(res, 200, result);
          } catch (err) {
            try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* ignore */ }
            throw err;
          }
        }
        // 解析
        if (pathname === '/api/v1/resolve' && method === 'POST') {
          const ip = clientIp(req);
          enforceRate('resolve:' + ip, CONFIG.rate.resolvePerMin, '解析请求过于频繁，请稍后再试（建议等待 1 分钟）');
          const body = await readJsonBody(req, CONFIG.maxBodyBytes);
          const result = await resolver.resolve(body.url);
          return sendJson(res, 200, result);
        }
        // 创建任务
        if (pathname === '/api/v1/jobs/preview' && method === 'POST') {
          const ip = clientIp(req);
          enforceRate('jobs:' + ip, CONFIG.rate.jobsPerMin, '操作过于频繁，请稍后再试（建议等待 1 分钟）');
          const body = await readJsonBody(req, CONFIG.maxBodyBytes);
          const job = jobs.createPreview(body, ip);
          return sendJson(res, 201, job);
        }
        if (pathname === '/api/v1/jobs/export' && method === 'POST') {
          const ip = clientIp(req);
          enforceRate('jobs:' + ip, CONFIG.rate.jobsPerMin, '操作过于频繁，请稍后再试（建议等待 1 分钟）');
          const body = await readJsonBody(req, CONFIG.maxBodyBytes);
          const job = jobs.createExport(body, ip);
          return sendJson(res, 202, job);
        }
        // 方法不匹配
        if (['/api/v1/health', '/api/v1/resolve', '/api/v1/jobs/preview', '/api/v1/jobs/export'].includes(pathname)) {
          const expect = pathname === '/api/v1/health' ? 'GET' : 'POST';
          throw new HttpError('E-01', '不支持的请求方法', { status: 405, details: { allow: expect } });
        }
        // 任务查询 / 取消
        const jobMatch = pathname.match(/^\/api\/v1\/jobs\/([A-Za-z0-9_]+)$/);
        if (jobMatch) {
          if (method === 'GET') return sendJson(res, 200, jobs.getJob(jobMatch[1]));
          if (method === 'DELETE') return sendJson(res, 200, jobs.cancelJob(jobMatch[1]));
          throw new HttpError('E-01', '不支持的请求方法', { status: 405 });
        }
        // 封面
        const coverMatch = pathname.match(/^\/api\/v1\/files\/covers\/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png))$/i);
        if (coverMatch && method === 'GET') {
          const p = path.join(CONFIG.dataDir, 'covers', coverMatch[1]);
          return serveFile(res, p, { cacheControl: 'private, max-age=1800' });
        }
        // 预览缩略图
        const thumbMatch = pathname.match(/^\/api\/v1\/files\/thumbs\/([a-f0-9]{8,32})\/([A-Za-z0-9_.-]+\.(?:jpg|png))$/);
        if (thumbMatch && method === 'GET') {
          const p = path.join(CONFIG.dataDir, 'thumbs', thumbMatch[1], thumbMatch[2]);
          return serveFile(res, p, { cacheControl: 'private, max-age=1800' });
        }
        // 导出文件下载
        const fileMatch = pathname.match(/^\/api\/v1\/files\/(fl_[a-f0-9]+)$/);
        if (fileMatch && method === 'GET') {
          const f = jobs.getFile(fileMatch[1]);
          return serveFile(res, f.path, {
            contentType: f.contentType,
            cacheControl: 'private, max-age=1800',
            downloadName: f.filename
          });
        }
        throw new HttpError('E-17', '接口不存在', { status: 404 });
      }

      /* ---------- 静态前端 ---------- */
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError('E-01', '不支持的请求方法', { status: 405 });
      let rel = pathname === '/' ? '/index.html' : pathname;
      rel = path.posix.normalize(rel);
      if (rel.includes('..')) throw new HttpError('E-17', '资源不存在', { status: 404 });
      const filePath = path.join(CONFIG.webDir, rel);
      if (!filePath.startsWith(CONFIG.webDir)) throw new HttpError('E-17', '资源不存在', { status: 404 });
      if (pathname === '/favicon.ico' && !fileExists(filePath)) { res.writeHead(204); res.end(); return; }
      if (!fileExists(filePath)) throw new HttpError('E-17', '资源不存在', { status: 404 });
      const ext = path.extname(filePath).toLowerCase();
      return serveFile(res, filePath, {
        contentType: MIME[ext] || 'application/octet-stream',
        cacheControl: ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600'
      });
    } catch (err) {
      if (res.headersSent) { try { res.end(); } catch (e) { /* ignore */ } return; }
      if (err instanceof HttpError) return sendError(res, err);
      return sendError(res, err);
    }
  };
}

export async function startServer() {
  const t0 = Date.now();
  fs.mkdirSync(CONFIG.dataDir, { recursive: true });
  const demoDir = path.join(CONFIG.dataDir, 'demo');
  fs.mkdirSync(demoDir, { recursive: true });
  let demoMeta = {};
  if (CONFIG.resolverMode === 'demo') {
    demoMeta = await ensureDemoMedia(demoDir);
    console.log(`[media] demo media ready (${Date.now() - t0}ms): ${Object.keys(demoMeta).join(', ')}`);
  }
  const resolver = new Resolver({ dataDir: CONFIG.dataDir, mediaMeta: demoMeta, mode: CONFIG.resolverMode, source: CONFIG.resolverSource });
  const settings = new SettingsStore(CONFIG.dataDir);
  const jobs = new JobManager({ dataDir: CONFIG.dataDir, resolver });
  const server = http.createServer(createHandler({ resolver, jobs, settings }));
  // 本地视频上传可能持续较久，关闭 Node 默认 5 分钟的请求总超时（大小由全局设置上限控制）
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(CONFIG.port, CONFIG.host, resolve);
  });
  const base = `http://${CONFIG.host}:${CONFIG.port}`;
  console.log(`[server] 帧序拼图 M2/M3 运行中: ${base}`);
  if (resolver.mode === 'demo') {
    console.log('[server] 解析模式: demo（仅支持内置演示链接）');
    for (const s of DEMO_SCENARIOS) console.log(`  demo: https://x.com/${s.author}/status/${s.id}  (${s.label})`);
  } else {
    console.log(`[server] 解析模式: ${resolver.mode} · 数据源: ${resolver.source} · 出网代理: ${resolver.proxyLabel()}`);
  }
  console.log(`[server] 限流: resolve ${CONFIG.rate.resolvePerMin}/min · jobs ${CONFIG.rate.jobsPerMin}/min · 并发 preview ${CONFIG.rate.previewConcurrent} / export ${CONFIG.rate.exportConcurrent}（按 IP）`);
  console.log(`[server] 本地上传上限: ${settings.get().uploadMaxMB} MB（可在全局设置中调整，硬上限 ${CONFIG.uploadHardMaxMB} MB）`);
  const shutdown = () => { try { server.close(); } catch (e) { /* ignore */ } try { jobs.sweep(); } catch (e) { /* ignore */ } process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return { server, resolver, jobs, base };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  startServer().catch(err => {
    console.error('[server] 启动失败:', err.message || err);
    process.exit(1);
  });
}
