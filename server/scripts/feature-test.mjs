// v1.1 功能测试：本地视频上传（含上限设置）、全局设置读写校验、自定义主题底图上传/删除
// 脚本自行拉起隔离服务端实例（端口 4002，数据目录 server/data-feature），结束后自动关闭
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(SERVER_ROOT, 'data-feature');
const PORT = 4002;
const BASE = `http://127.0.0.1:${PORT}`;
const results = [];
function check(name, cond, info = '') {
  results.push({ name, pass: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : ''));
  if (!cond) process.exitCode = 1;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function req(method, p, body, headers = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: Object.assign(body && !(body instanceof Buffer || body instanceof Uint8Array) ? { 'Content-Type': 'application/json' } : {}, headers),
    body: body === undefined ? undefined : (Buffer.isBuffer(body) || body instanceof Uint8Array ? body : (typeof body === 'string' ? body : JSON.stringify(body)))
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, json, text };
}

// 启动隔离实例
fs.rmSync(DATA_DIR, { recursive: true, force: true });
const child = spawn(process.execPath, ['src/server.mjs'], {
  cwd: SERVER_ROOT,
  env: Object.assign({}, process.env, {
    PORT: String(PORT), DATA_DIR, RESOLVER_MODE: 'demo',
    RATE_RESOLVE: '1000', RATE_JOBS: '1000', MAX_PREVIEW: '10', MAX_EXPORT: '10',
    UPLOAD_MAX_MB: '1', UPLOAD_HARD_MAX_MB: '4096'
  }),
  windowsHide: true
});
let log = '';
child.stdout.on('data', d => { log += d; });
child.stderr.on('data', d => { log += d; });
async function waitUp() {
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    if (child.exitCode !== null) throw new Error('server exited early: ' + log.slice(-400));
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch (e) { /* not ready */ }
    await sleep(250);
  }
  throw new Error('server start timeout: ' + log.slice(-400));
}
async function stop() {
  if (child.exitCode !== null) return;
  child.kill();
  await new Promise(r => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* ignore */ } r(); }, 2000);
    child.once('exit', () => { clearTimeout(t); r(); });
  });
}
async function pollJob(jobId, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await req('GET', '/api/v1/jobs/' + jobId);
    if (r.status !== 200) throw new Error('poll HTTP ' + r.status);
    if (['done', 'failed', 'cancelled'].includes(r.json.state)) return r.json;
    await sleep(200);
  }
  throw new Error('poll timeout');
}

try {
  await waitUp();

  /* ---------- 1. 全局设置 API ---------- */
  const g0 = await req('GET', '/api/v1/settings');
  check('S1 GET settings 默认值（env UPLOAD_MAX_MB=1）', g0.status === 200 && g0.json.settings.uploadMaxMB === 1 && g0.json.settings.theme.mode === 'dark' && g0.json.limits.uploadHardMaxMB === 4096 && g0.json.factory && g0.json.backgroundUrl === null, JSON.stringify({ max: g0.json.settings && g0.json.settings.uploadMaxMB, limits: g0.json.limits }));

  const badSet = await req('PUT', '/api/v1/settings', { uploadMaxMB: 99999 });
  check('S2 非法上传上限（> 硬上限）→ 422 E-10', badSet.status === 422 && badSet.json.error.code === 'E-10' && badSet.json.error.field === 'settings.uploadMaxMB', JSON.stringify(badSet.json && badSet.json.error));

  // 调高上传上限到 10MB，并修改默认截取/排版/导出与主题
  const newSettings = {
    theme: { mode: 'light' },
    uploadMaxMB: 10,
    defaults: {
      sampling: { mode: 'percent', seconds: 8, percent: 20, includeTail: false },
      layout: { cellW: 360, gap: 16, background: 'light' },
      export: { format: 'jpeg', quality: 0.85 }
    }
  };
  const put1 = await req('PUT', '/api/v1/settings', newSettings);
  check('S3 PUT settings 调高上限并修改默认项/主题', put1.status === 200 && put1.json.settings.uploadMaxMB === 10 && put1.json.settings.theme.mode === 'light' && put1.json.settings.defaults.sampling.mode === 'percent' && put1.json.settings.defaults.layout.cellW === 360 && put1.json.settings.defaults.export.format === 'jpeg' && put1.json.settings.defaults.export.quality === 0.85, JSON.stringify(put1.json && put1.json.settings && { max: put1.json.settings.uploadMaxMB, theme: put1.json.settings.theme.mode }));

  const g1 = await req('GET', '/api/v1/settings');
  const persisted = fs.existsSync(path.join(DATA_DIR, 'settings.json'));
  check('S4 设置持久化到 settings.json', g1.status === 200 && g1.json.settings.uploadMaxMB === 10 && persisted, 'settings.json=' + persisted);

  // 再 PUT 非法字段恢复：校验默认参数范围
  const badQuality = await req('PUT', '/api/v1/settings', { defaults: { export: { quality: 0.5 } } });
  check('S5 非法默认质量 → E-10', badQuality.status === 422 && badQuality.json.error.code === 'E-10' && badQuality.json.error.field === 'settings.defaults.export.quality', JSON.stringify(badQuality.json && badQuality.json.error));

  /* ---------- 2. 本地视频上传 ---------- */
  const demoFile = path.join(DATA_DIR, 'demo', 'clip-30s-vertical.mp4');
  const demoBuf = fs.readFileSync(demoFile);
  check('U0 演示素材可用于上传测试', demoBuf.length > 1024 * 1024, (demoBuf.length / 1048576).toFixed(2) + ' MB');

  // 先测试过小上限：恢复上限 1MB，上传 4.9MB 应被拦截 E-18
  const set1 = await req('PUT', '/api/v1/settings', { uploadMaxMB: 1 });
  const upTooBig = await req('POST', '/api/v1/local/upload', demoBuf, { 'X-File-Name': encodeURIComponent('clip-30s-vertical.mp4'), 'Content-Type': 'video/mp4' });
  check('U1 超过当前上限（1MB）→ 413 E-18 且提示可调高', upTooBig.status === 413 && upTooBig.json && upTooBig.json.error.code === 'E-18' && /设置/.test(upTooBig.json.error.message), upTooBig.status + ' ' + (upTooBig.json && upTooBig.json.error && upTooBig.json.error.message));
  const set2 = await req('PUT', '/api/v1/settings', { uploadMaxMB: 10 });

  const upBadExt = await req('POST', '/api/v1/local/upload', Buffer.from('hello'), { 'X-File-Name': encodeURIComponent('note.txt'), 'Content-Type': 'text/plain' });
  check('U2 不支持扩展名 → 415 E-19', upBadExt.status === 415 && upBadExt.json && upBadExt.json.error.code === 'E-19', upBadExt.status + ' ' + (upBadExt.json && upBadExt.json.error && upBadExt.json.error.code));

  const upCorrupt = await req('POST', '/api/v1/local/upload', Buffer.from('this is not a real mp4'), { 'X-File-Name': encodeURIComponent('broken.mp4'), 'Content-Type': 'video/mp4' });
  check('U3 损坏视频 → E-12', [415, 422].includes(upCorrupt.status) && upCorrupt.json && ['E-12', 'E-08'].includes(upCorrupt.json.error.code), upCorrupt.status + ' ' + (upCorrupt.json && upCorrupt.json.error && upCorrupt.json.error.code));

  const upEmpty = await req('POST', '/api/v1/local/upload', Buffer.alloc(0), { 'X-File-Name': encodeURIComponent('empty.mp4'), 'Content-Type': 'video/mp4' });
  check('U4 空文件 → E-20', upEmpty.status === 400 && upEmpty.json && upEmpty.json.error.code === 'E-20', upEmpty.status + ' ' + (upEmpty.json && upEmpty.json.error && upEmpty.json.error.code));

  const upOk = await req('POST', '/api/v1/local/upload', demoBuf, { 'X-File-Name': encodeURIComponent('竖屏测试视频.mp4'), 'Content-Type': 'video/mp4' });
  const lv = upOk.json && upOk.json.video;
  check('U5 上传本地视频成功并识别元数据', upOk.status === 200 && upOk.json.videoRef && lv && lv.source === 'local' && lv.title === '竖屏测试视频' && lv.width === 360 && lv.height === 640 && Math.abs(lv.durationSec - 30) < 1, upOk.status + ' ' + JSON.stringify(lv && { source: lv.source, title: lv.title, dur: lv.durationSec, size: lv.width + 'x' + lv.height }));
  if (!lv) throw new Error('local upload failed: ' + upOk.text);
  const cover = await fetch(BASE + lv.coverUrl);
  check('U6 本地视频封面可访问', cover.status === 200, 'HTTP ' + cover.status);

  // 本地视频预览 + 导出（复用现有任务链路）
  const sample = { mode: 'seconds', value: 5, includeTail: true };
  const pv = await req('POST', '/api/v1/jobs/preview', { videoRef: upOk.json.videoRef, sample });
  const pvd = pv.status === 201 ? await pollJob(pv.json.jobId) : null;
  check('U7 本地视频预览（7 帧，与 X 视频一致）', pvd && pvd.state === 'done' && pvd.result.frames.length === 7 && pvd.result.frames[6].t === 29.9, pvd ? `state=${pvd.state} frames=${pvd.result ? pvd.result.frames.length : 'n/a'}` : 'create failed');
  const layout = { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' };
  const ex = await req('POST', '/api/v1/jobs/export', { videoRef: upOk.json.videoRef, sample, layout, export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: false } });
  const exd = ex.status === 202 ? await pollJob(ex.json.jobId) : null;
  let dimsOk = false, titleOk = false, dlBytes = 0, dlBuf = null;
  if (exd && exd.state === 'done') {
    const dl = await fetch(BASE + exd.result.downloadUrl);
    dlBuf = Buffer.from(await dl.arrayBuffer());
    dlBytes = dlBuf.length;
    const meta = await sharp(dlBuf).metadata();
    dimsOk = meta.width === 2952 && meta.height === 1826 && dlBytes === exd.result.bytes;
    titleOk = /^x_本地文件_lc_[a-f0-9]+_5s_\d{8}-\d{4}\.png$/.test(exd.result.filename) || /^x_.+_5s_/.test(exd.result.filename);
  }
  check('U8 本地视频导出 PNG（2952×1826，文件名使用本地来源命名）', exd && exd.state === 'done' && dimsOk && titleOk, exd && exd.result ? `${exd.result.filename} ${exd.result.width}x${exd.result.height} ${dlBytes}B` : (exd ? JSON.stringify(exd.error) : 'create failed'));

  /* ---------- 3. 主题底图上传 / 删除 ---------- */
  const png = await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: 30, g: 80, b: 160 } } }).png().toBuffer();
  const bgBad = await req('POST', '/api/v1/settings/background', Buffer.from('plain'), { 'Content-Type': 'text/plain' });
  check('B1 非图片类型底图 → 415 E-19', bgBad.status === 415 && bgBad.json && bgBad.json.error.code === 'E-19', bgBad.status + ' ' + (bgBad.json && bgBad.json.error && bgBad.json.error.code));
  const bgUp = await req('POST', '/api/v1/settings/background', png, { 'Content-Type': 'image/png' });
  check('B2 上传自定义底图成功并返回 backgroundUrl', bgUp.status === 200 && bgUp.json.backgroundUrl && bgUp.json.backgroundUrl.startsWith('/api/v1/files/theme/background'), bgUp.json && bgUp.json.backgroundUrl);
  const bgFetch = await fetch(BASE + bgUp.json.backgroundUrl);
  const bgMeta = await sharp(Buffer.from(await bgFetch.arrayBuffer())).metadata();
  check('B3 底图可访问且为 PNG 120×80', bgFetch.status === 200 && bgMeta.format === 'png' && bgMeta.width === 120 && bgMeta.height === 80, `HTTP ${bgFetch.status} ${bgMeta.format} ${bgMeta.width}x${bgMeta.height}`);
  const bgDel = await req('DELETE', '/api/v1/settings/background');
  check('B4 删除自定义底图', bgDel.status === 200 && bgDel.json.backgroundUrl === null, 'backgroundUrl=' + (bgDel.json && bgDel.json.backgroundUrl));
  const bgAfter = await fetch(BASE + '/api/v1/files/theme/background');
  check('B5 删除后底图访问 404', bgAfter.status === 404, 'HTTP ' + bgAfter.status);

  /* ---------- 4. 恢复默认设置 ---------- */
  const putFactory = await req('GET', '/api/v1/settings');
  const reset = await req('PUT', '/api/v1/settings', putFactory.json.factory);
  check('S6 恢复出厂默认设置', reset.status === 200 && reset.json.settings.uploadMaxMB === 1 && reset.json.settings.theme.mode === 'dark' && reset.json.settings.defaults.sampling.mode === 'seconds' && reset.json.settings.defaults.layout.cellW === 480, JSON.stringify(reset.json && reset.json.settings && { max: reset.json.settings.uploadMaxMB, theme: reset.json.settings.theme.mode }));

  const passed = results.filter(r => r.pass).length;
  console.log(`\nFEATURE RESULT: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exitCode = 1;
} catch (err) {
  console.error('feature test fatal:', err);
  process.exitCode = 1;
} finally {
  await stop();
}
