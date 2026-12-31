// M4 验收补充测试：真实数据源错误映射（本地 mock）、预览/导出超时、TTL 过期清理
// 脚本自行拉起 mock 数据源 + 多个隔离服务端实例，运行结束自动关闭
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(SERVER_ROOT, 'data-m4');
const MOCK_DIR = path.join(DATA_DIR, 'mock');
const FFMPEG = ffmpegInstaller.path;

const results = [];
function check(name, cond, info = '') {
  results.push({ name, pass: !!cond, info });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : ''));
  if (!cond) process.exitCode = 1;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DEMO_BASE_PORT = 4010;

function generateVideo(file, { w, h, fps, dur, crf = 35 }) {
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync(FFMPEG, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${fps}`,
    '-t', String(dur), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(crf),
    '-pix_fmt', 'yuv420p', file
  ], { windowsHide: true });
}

/* ---------------- 本地 mock 数据源（实现 fx 兼容接口的最小子集） ---------------- */
const hits = [];
let mockBase = '';
function tinyVideoUrl(q = '') { return mockBase + '/video/tiny.mp4' + q; }
function makeTweet(id, text, author, videos) {
  return {
    code: 200, message: 'OK',
    tweet: {
      id: String(id), text,
      author: { name: author[1], screen_name: author[0] },
      media: { videos }
    }
  };
}
function startMock() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://localhost');
      hits.push(u.pathname + u.search);
      const p = u.pathname;
      const json = (status, obj, headers = {}) => {
        const b = Buffer.from(JSON.stringify(obj));
        res.writeHead(status, Object.assign({ 'Content-Type': 'application/json', 'Content-Length': b.length }, headers));
        res.end(b);
      };
      if (p === '/status/1001') return json(401, { code: 401, message: 'Unauthorized', tweet: null });
      if (p === '/status/1002') return json(403, { code: 403, message: 'Forbidden', tweet: null });
      if (p === '/status/1003') return json(429, { code: 429, message: 'Too Many Requests', tweet: null }, { 'Retry-After': '7' });
      if (p === '/status/1004') {
        const b = Buffer.from('<html><body>This tweet doesn\'t exist</body></html>');
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': b.length }); res.end(b); return;
      }
      if (p === '/status/1005') return json(200, makeTweet('1005', 'HLS only', ['mock_hls', 'HLS User'], [
        { duration: 30, width: 1280, height: 720, variants: [{ url: mockBase + '/video/x.m3u8', bitrate: 0 }] }
      ]));
      if (p === '/status/1006') return json(200, { code: 200, message: 'OK', tweet: { id: '1006', text: 'Only text and photos', author: { name: 'No Video', screen_name: 'mock_photo' }, media: { photos: [{ url: mockBase + '/photo.jpg' }] } } });
      if (p === '/status/1007') return json(200, makeTweet('1007', 'Download will fail 404', ['mock_404', 'Video 404'], [
        { duration: 10, width: 640, height: 360, variants: [{ url: mockBase + '/video/missing.mp4', bitrate: 500 }] }
      ]));
      if (p === '/status/1008') return json(200, makeTweet('1008', 'Video longer than 2h', ['mock_long', 'Long Video'], [
        { duration: 7201, width: 64, height: 64, variants: [{ url: mockBase + '/video/too-long.mp4', bitrate: 200 }] }
      ]));
      if (p === '/status/1009') return json(200, makeTweet('1009', 'Mock video for acceptance tests https://t.co/abc', ['mock_user', 'Mock User'], [
        { duration: 2.0, width: 64, height: 64, variants: [
          { url: tinyVideoUrl('?low=1'), bitrate: 100, width: 32, height: 32 },
          { url: tinyVideoUrl('?high=1'), bitrate: 900, width: 64, height: 64 }
        ] }
      ]));
      if (p === '/status/1011') {
        setTimeout(() => { if (!res.writableEnded) json(200, makeTweet('1011', 'Slow response', ['mock_slow', 'Slow'], [ { duration: 2, width: 64, height: 64, variants: [{ url: tinyVideoUrl('?high=1'), bitrate: 900 }] } ])); }, 2500);
        return;
      }
      if (p === '/video/tiny.mp4') {
        if (!fs.existsSync(path.join(MOCK_DIR, 'tiny.mp4'))) { res.writeHead(404); res.end(); return; }
        const st = fs.statSync(path.join(MOCK_DIR, 'tiny.mp4'));
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': st.size });
        fs.createReadStream(path.join(MOCK_DIR, 'tiny.mp4')).pipe(res); return;
      }
      if (p === '/video/too-long.mp4') {
        if (!fs.existsSync(path.join(MOCK_DIR, 'too-long.mp4'))) { res.writeHead(404); res.end(); return; }
        const st = fs.statSync(path.join(MOCK_DIR, 'too-long.mp4'));
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': st.size });
        fs.createReadStream(path.join(MOCK_DIR, 'too-long.mp4')).pipe(res); return;
      }
      if (p === '/video/missing.mp4') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
      if (p === '/video/x.m3u8') { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end('#EXTM3U\n'); return; }
      res.writeHead(404); res.end('mock: not found');
    });
    server.listen(0, '127.0.0.1', () => {
      mockBase = 'http://127.0.0.1:' + server.address().port;
      resolve(server);
    });
  });
}

/* ---------------- 应用实例 ---------------- */
async function startInstance(name, port, env = {}) {
  const child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: SERVER_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), DATA_DIR,
      RESOLVER_MODE: 'x', RESOLVER_SOURCE: 'fx', RESOLVER_FX_BASE: mockBase,
      RESOLVER_PROXY: '', HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '', ALL_PROXY: '', all_proxy: '',
      RESOLVER_NO_PROXY: '1', FAIL_FRAMES: '',
      RATE_RESOLVE: '1000', RATE_JOBS: '1000', MAX_PREVIEW: '10', MAX_EXPORT: '10'
    }, env),
    windowsHide: true
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    if (child.exitCode !== null) throw new Error(`instance ${name} exited: ${log.slice(-400)}`);
    try { const r = await fetch(base + '/api/v1/health'); if (r.ok) return { name, base, child }; } catch (e) { /* wait */ }
    await sleep(200);
  }
  throw new Error(`instance ${name} timeout: ${log.slice(-400)}`);
}
async function stopInstance(inst) {
  if (!inst || !inst.child || inst.child.exitCode !== null) return;
  inst.child.kill();
  await new Promise(r => {
    const t = setTimeout(() => { try { inst.child.kill('SIGKILL'); } catch (e) { /* ignore */ } r(); }, 2000);
    inst.child.once('exit', () => { clearTimeout(t); r(); });
  });
}
async function req(base, method, p, body) {
  const res = await fetch(base + p, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, json, text };
}
async function pollJob(base, jobId, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await req(base, 'GET', '/api/v1/jobs/' + jobId);
    if (r.status !== 200) throw new Error('poll HTTP ' + r.status + ' ' + r.text);
    if (['done', 'failed', 'cancelled'].includes(r.json.state)) return r.json;
    await sleep(120);
  }
  throw new Error('poll timeout ' + jobId);
}

/* ---------------- 准备 ---------------- */
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(MOCK_DIR, { recursive: true });
console.log('[setup] generating mock videos...');
generateVideo(path.join(MOCK_DIR, 'tiny.mp4'), { w: 64, h: 64, fps: 10, dur: 2, crf: 30 });
generateVideo(path.join(MOCK_DIR, 'too-long.mp4'), { w: 64, h: 64, fps: 1, dur: 7201, crf: 40 });
console.log('[setup] mock videos ready:', fs.readdirSync(MOCK_DIR).map(f => `${f} ${(fs.statSync(path.join(MOCK_DIR, f)).size / 1024).toFixed(0)}KB`).join(', '));

const mock = await startMock();
const instances = [];
let mockPort = new URL(mockBase).port;
console.log('[mock] fx mock at', mockBase);

try {
  /* ================= A：错误映射（mock 数据源） ================= */
  const A = await startInstance('A-mapping', DEMO_BASE_PORT + 1);
  instances.push(A);
  const expectErr = async (id, status, code, name) => {
    const r = await req(A.base, 'POST', '/api/v1/resolve', { url: 'https://x.com/mock/status/' + id });
    check(name, r.status === status && r.json && r.json.error && r.json.error.code === code, `HTTP ${r.status} code=${r.json && r.json.error ? r.json.error.code : 'n/a'}${r.json && r.json.error ? ' msg=' + r.json.error.message.slice(0, 32) : ''}`);
  };
  await expectErr('1001', 403, 'E-05', 'A1 数据源 401 → 403 E-05');
  await expectErr('1002', 403, 'E-05', 'A2 数据源 403 → 403 E-05');
  await expectErr('1003', 429, 'E-07', 'A3 数据源 429 → 429 E-07');
  await expectErr('1004', 404, 'E-03', 'A4 数据源 HTML "doesn\'t exist" → 404 E-03');
  await expectErr('1005', 415, 'E-12', 'A5 仅 HLS 变体 → 415 E-12');
  await expectErr('1006', 422, 'E-04', 'A6 仅图文无视频 → 422 E-04');
  await expectErr('1007', 504, 'E-06', 'A7 MP4 下载 404 → 504 E-06（可重试）');
  await expectErr('1008', 422, 'E-09', 'A8 视频时长 7201s → 422 E-09');
  check('A9 超长视频不保留本地缓存', !fs.existsSync(path.join(DATA_DIR, 'media', '1008.mp4')), 'media/1008.mp4 exists=' + fs.existsSync(path.join(DATA_DIR, 'media', '1008.mp4')));

  const hitsBefore = hits.length;
  const ok = await req(A.base, 'POST', '/api/v1/resolve', { url: 'https://x.com/mock_user/status/1009' });
  check('A10 mock 正常视频解析成功', ok.status === 200 && ok.json.video && ok.json.video.author.handle === 'mock_user' && ok.json.video.width === 64 && ok.json.video.height === 64 && Math.abs(ok.json.video.durationSec - 2) < 0.2, ok.json && ok.json.video ? `${ok.json.video.width}x${ok.json.video.height} ${ok.json.video.durationSec}s author=${ok.json.video.author.handle}` : ok.text.slice(0, 120));
  const newHits = hits.slice(hitsBefore).map(s => s.split('?')[1] || '');
  check('A11 选择最高码率 MP4 变体（high 而非 low）', hits.slice(hitsBefore).some(s => s.includes('/video/tiny.mp4?high=1')) && !hits.slice(hitsBefore).some(s => s.includes('low=1')), newHits.join(','));
  const ref = ok.json.videoRef;
  check('A12 标题/封面生成', ok.json.video.title.includes('Mock video') && fs.existsSync(path.join(DATA_DIR, 'covers', '1009.jpg')), 'title=' + ok.json.video.title);

  /* ================= B：预览/导出/解析超时 ================= */
  const B = await startInstance('B-timeout', DEMO_BASE_PORT + 2, { PREVIEW_TIMEOUT_MS: '1', EXPORT_TIMEOUT_MS: '1', RESOLVER_TIMEOUT_MS: '1500' });
  instances.push(B);
  const bOk = await req(B.base, 'POST', '/api/v1/resolve', { url: 'https://x.com/mock_user/status/1009' });
  check('B1 超时实例：正常解析仍可用', bOk.status === 200 && bOk.json.videoRef, 'HTTP ' + bOk.status);
  const bRef = bOk.json.videoRef;
  const tSample = { mode: 'seconds', value: 0.5, includeTail: true };
  const bpv = await req(B.base, 'POST', '/api/v1/jobs/preview', { videoRef: bRef, sample: tSample });
  const bpvDone = bpv.status === 201 ? await pollJob(B.base, bpv.json.jobId) : null;
  check('B2 预览超时（1ms）→ failed E-13', bpv.status === 201 && bpvDone && bpvDone.state === 'failed' && bpvDone.error.code === 'E-13' && bpvDone.error.retryable === true, bpvDone ? `state=${bpvDone.state} code=${bpvDone.error && bpvDone.error.code}` : 'create failed HTTP ' + bpv.status);
  const bex = await req(B.base, 'POST', '/api/v1/jobs/export', {
    videoRef: bRef, sample: tSample,
    layout: { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' },
    export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: false }
  });
  const bexDone = bex.status === 202 ? await pollJob(B.base, bex.json.jobId) : null;
  check('B3 导出超时（1ms）→ failed E-15', bex.status === 202 && bexDone && bexDone.state === 'failed' && bexDone.error.code === 'E-15' && bexDone.error.retryable === true, bexDone ? `state=${bexDone.state} code=${bexDone.error && bexDone.error.code}` : 'create failed HTTP ' + bex.status);
  const t0 = Date.now();
  const slow = await req(B.base, 'POST', '/api/v1/resolve', { url: 'https://x.com/mock_user/status/1011' });
  const slowMs = Date.now() - t0;
  check('B4 数据源响应慢于 RESOLVER_TIMEOUT_MS → E-06', slow.status === 504 && slow.json.error.code === 'E-06' && slowMs < 2400, `HTTP ${slow.status} code=${slow.json && slow.json.error && slow.json.error.code} ${slowMs}ms`);

  /* ================= C：TTL 过期与清理 ================= */
  const C = await startInstance('C-ttl', DEMO_BASE_PORT + 3, { TTL_MS: '2500', SWEEP_INTERVAL_MS: '400' });
  instances.push(C);
  const cOk = await req(C.base, 'POST', '/api/v1/resolve', { url: 'https://x.com/mock_user/status/1009' });
  const cRef = cOk.json.videoRef;
  const mediaFile = path.join(DATA_DIR, 'media', '1009.mp4');
  check('C1 解析后媒体缓存存在', cOk.status === 200 && fs.existsSync(mediaFile), mediaFile);
  const cSample = { mode: 'seconds', value: 1, includeTail: true };
  const cpv = await req(C.base, 'POST', '/api/v1/jobs/preview', { videoRef: cRef, sample: cSample });
  const cpvDone = await pollJob(C.base, cpv.json.jobId);
  check('C2 TTL 内预览正常完成', cpvDone.state === 'done' && cpvDone.result.frames.length === 3, cpvDone.state + ' frames=' + (cpvDone.result ? cpvDone.result.frames.length : 'n/a'));
  const thumbUrl = cpvDone.result.frames[0].thumbUrl;
  const cex = await req(C.base, 'POST', '/api/v1/jobs/export', {
    videoRef: cRef, sample: cSample,
    layout: { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' },
    export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: false }
  });
  const cexDone = cex.status === 202 ? await pollJob(C.base, cex.json.jobId) : null;
  const thumbOk = (await fetch(C.base + thumbUrl)).status;
  const dl = cexDone && cexDone.state === 'done' ? await fetch(C.base + cexDone.result.downloadUrl) : null;
  const dlBuf = dl ? Buffer.from(await dl.arrayBuffer()) : null;
  const dlMeta = dlBuf ? await sharp(dlBuf).metadata() : null;
  check('C3 TTL 内导出与文件下载正常', cexDone && cexDone.state === 'done' && dl && dl.status === 200 && dlMeta && dlMeta.width === cex.json.plan.width && dlMeta.height === cex.json.plan.height && thumbOk === 200, cexDone ? `${dlMeta ? dlMeta.width + 'x' + dlMeta.height : 'n/a'} thumb=${thumbOk}` : 'export failed');

  const jobId = cpv.json.jobId;
  const exportJobId = cex.json.jobId;
  const downloadUrl = cexDone && cexDone.result ? cexDone.result.downloadUrl : '';
  await sleep(3200); // 超过 TTL(2.5s) 且已触发多次清扫
  const jobAfter = await req(C.base, 'GET', '/api/v1/jobs/' + jobId);
  check('C4 过期任务不可访问（E-17 / 404 或 410）', [404, 410].includes(jobAfter.status) && jobAfter.json && jobAfter.json.error && jobAfter.json.error.code === 'E-17', `HTTP ${jobAfter.status} code=${jobAfter.json && jobAfter.json.error && jobAfter.json.error.code}`);
  const refAfter = await req(C.base, 'POST', '/api/v1/jobs/preview', { videoRef: cRef, sample: cSample });
  check('C5 过期 videoRef → 410 E-17', refAfter.status === 410 && refAfter.json.error.code === 'E-17', 'HTTP ' + refAfter.status);
  const dlAfter = await fetch(C.base + downloadUrl);
  const dlAfterJson = await dlAfter.json().catch(() => null);
  check('C6 过期下载文件不可访问（E-17）', [404, 410].includes(dlAfter.status) && dlAfterJson && dlAfterJson.error && dlAfterJson.error.code === 'E-17', 'HTTP ' + dlAfter.status);
  const thumbAfter = await fetch(C.base + thumbUrl);
  check('C7 过期缩略图不可访问（404）', thumbAfter.status === 404, 'HTTP ' + thumbAfter.status);
  check('C8 清扫删除解析视频缓存', !fs.existsSync(mediaFile), 'media/1009.mp4 exists=' + fs.existsSync(mediaFile));
  check('C9 清扫删除导出目录与任务目录', !fs.existsSync(path.join(DATA_DIR, 'exports', exportJobId)) && !fs.existsSync(path.join(DATA_DIR, 'cells', exportJobId)), 'exports/exists=' + fs.existsSync(path.join(DATA_DIR, 'exports', exportJobId)));
  check('C10 清扫删除缩略图缓存目录', !fs.existsSync(path.join(DATA_DIR, 'thumbs', (thumbUrl.split('/')[5] || ''))), 'thumbUrl dir=' + thumbUrl.split('/').slice(0, 6).join('/'));

  const passed = results.filter(r => r.pass).length;
  console.log(`\nM4 ACCEPTANCE RESULT: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exitCode = 1;
} catch (err) {
  console.error('m4 acceptance fatal:', err);
  process.exitCode = 1;
} finally {
  for (const inst of instances) { try { await stopInstance(inst); } catch (e) { /* ignore */ } }
  try { mock.close(); } catch (e) { /* ignore */ }
}
