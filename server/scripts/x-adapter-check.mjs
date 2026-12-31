// 真实 X 解析链路检查（需以默认 x 模式启动服务，并确保可出网/代理可用）
// 用法：npm run x-check -- "https://x.com/<用户>/status/<帖子ID>"
// 可选：BASE 环境变量指定服务地址（默认 http://127.0.0.1:3000）
import sharp from 'sharp';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const url = process.argv[2] || process.env.REAL_X_URL;
if (!url) {
  console.error('用法: npm run x-check -- "https://x.com/<user>/status/<id>"');
  process.exit(2);
}
const results = [];
function check(name, cond, info = '') {
  results.push({ name, pass: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : ''));
  if (!cond) process.exitCode = 1;
}
async function req(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, json, text };
}
async function pollJob(jobId, timeoutMs = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await req('GET', '/api/v1/jobs/' + jobId);
    if (r.status !== 200) throw new Error('poll HTTP ' + r.status + ': ' + r.text);
    if (['done', 'failed', 'cancelled'].includes(r.json.state)) return r.json;
    await new Promise(rs => setTimeout(rs, 300));
  }
  throw new Error('job timeout');
}

const t0 = Date.now();
const resolved = await req('POST', '/api/v1/resolve', { url });
check('resolve 200', resolved.status === 200 && resolved.json.videoRef && resolved.json.video, `HTTP ${resolved.status}, ${Date.now() - t0}ms`);
if (resolved.status !== 200) { console.log(resolved.text.slice(0, 300)); process.exit(1); }
const v = resolved.json.video;
const videoRef = resolved.json.videoRef;
check('video metadata', v.videoId && v.author && v.author.handle && v.width > 0 && v.height > 0 && v.durationSec >= 1 && v.title, JSON.stringify({ author: v.author.handle, title: v.title.slice(0, 40), duration: v.durationSec, size: v.width + 'x' + v.height }));

const cover = await fetch(BASE + v.coverUrl);
check('cover fetch 200', cover.status === 200, 'HTTP ' + cover.status);

const sample = { mode: 'seconds', value: 5, includeTail: true };
const t1 = Date.now();
const pv = await req('POST', '/api/v1/jobs/preview', { videoRef, sample });
check('preview create 201', pv.status === 201, 'HTTP ' + pv.status + (pv.json && pv.json.error ? ' ' + pv.json.error.message : ''));
const pvd = pv.status === 201 ? await pollJob(pv.json.jobId) : null;
const expectFrames = Math.max(1, Math.ceil(v.durationSec / 5 - 1e-9));
check('preview done', pvd && pvd.state === 'done' && Array.isArray(pvd.result.frames) && pvd.result.frames.length >= expectFrames, pvd ? `state=${pvd.state} frames=${pvd.result ? pvd.result.frames.length : 'n/a'} first=${pvd.result ? pvd.result.frames[0].t : '-'} last=${pvd.result ? pvd.result.frames[pvd.result.frames.length - 1].t : '-'}` : 'no job');
if (pvd && pvd.result && pvd.result.frames[0]) {
  const th = await fetch(BASE + pvd.result.frames[0].thumbUrl);
  const tb = Buffer.from(await th.arrayBuffer());
  const tm = await sharp(tb).metadata();
  check('thumb fetch & long edge 640', th.status === 200 && Math.max(tm.width, tm.height) === 640, `${tm.width}x${tm.height} ${Date.now() - t1}ms`);
}

const layout = { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' };
const ex = await req('POST', '/api/v1/jobs/export', { videoRef, sample, layout, export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: false } });
check('export create 202', ex.status === 202 && ex.json.plan, 'HTTP ' + ex.status + (ex.json && ex.json.error ? ' ' + ex.json.error.message : ''));
const exd = ex.status === 202 ? await pollJob(ex.json.jobId) : null;
check('export done', exd && exd.state === 'done' && exd.result, exd ? `state=${exd.state} ${exd.result ? exd.result.width + 'x' + exd.result.height + ' ' + (exd.result.bytes / 1048576).toFixed(2) + 'MB' : JSON.stringify(exd.error)}` : 'no job');
if (exd && exd.state === 'done') {
  const dl = await fetch(BASE + exd.result.downloadUrl);
  const buf = Buffer.from(await dl.arrayBuffer());
  const meta = await sharp(buf).metadata();
  check('download matches plan', dl.status === 200 && meta.width === ex.json.plan.width && meta.height === ex.json.plan.height && buf.length === exd.result.bytes, `${meta.width}x${meta.height} ${buf.length}B`);
}

const passed = results.filter(r => r.pass).length;
console.log(`\nX CHECK RESULT: ${passed}/${results.length} passed`);
if (passed !== results.length) process.exit(1);
