// M2 MVP 接口冒烟测试（需先启动 server：npm start）
// 用法：node scripts/smoke.mjs   （BASE 默认 http://127.0.0.1:3000）
import sharp from 'sharp';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const results = [];
function check(name, cond, info = '') {
  results.push({ name, pass: !!cond, info });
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
  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}
async function pollJob(jobId, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await req('GET', '/api/v1/jobs/' + jobId);
    if (r.status !== 200) throw new Error('poll failed HTTP ' + r.status + ': ' + r.text);
    const j = r.json;
    if (['done', 'failed', 'cancelled'].includes(j.state)) return j;
    await new Promise(rs => setTimeout(rs, 250));
  }
  throw new Error('poll timeout for ' + jobId);
}

const DEMO_NORMAL = 'https://x.com/demo_creator/status/1834567890123456789';
const DEMO_VERTICAL = 'https://x.com/coffee_lab/status/1834567890123456790';
const DEMO_VLONG = 'https://x.com/craft_live/status/1834567890123456792';

// 0. 健康检查
const health = await req('GET', '/api/v1/health');
check('health 200 & demo mode', health.status === 200 && health.json.ok && health.json.resolverMode === 'demo', JSON.stringify(health.json && { mode: health.json.resolverMode }));

// 1. 解析
const badLink = await req('POST', '/api/v1/resolve', { url: 'https://www.youtube.com/watch?v=abc' });
check('resolve non-X → 400 E-02', badLink.status === 400 && badLink.json.error.code === 'E-02');
const badFmt = await req('POST', '/api/v1/resolve', { url: 'not a url' });
check('resolve empty/invalid → 400 E-01', badFmt.status === 400 && badFmt.json.error.code === 'E-01');
const noVideo = await req('POST', '/api/v1/resolve', { url: 'https://x.com/someone/status/1000000000000000004' });
check('resolve E-04', noVideo.status === 422 && noVideo.json.error.code === 'E-04');
const timeout = await req('POST', '/api/v1/resolve', { url: 'https://x.com/someone/status/1000000000000000006' });
check('resolve E-06 retryable', timeout.status === 504 && timeout.json.error.code === 'E-06' && timeout.json.error.retryable === true);
const unknown = await req('POST', '/api/v1/resolve', { url: 'https://x.com/someone/status/1234567890123456789' });
check('resolve unknown demo id → E-03 with hint', unknown.status === 404 && unknown.json.error.code === 'E-03' && /演示/.test(unknown.json.error.message));

const resolved = await req('POST', '/api/v1/resolve', { url: DEMO_NORMAL + '?s=20' });
check('resolve normal 200', resolved.status === 200 && resolved.json.videoRef && resolved.json.video.durationSec === 60 && resolved.json.video.width === 640 && resolved.json.video.height === 360, JSON.stringify(resolved.json.video && { d: resolved.json.video.durationSec, w: resolved.json.video.width, h: resolved.json.video.height }));
const videoRef = resolved.json.videoRef;
const video = resolved.json.video;
const cover = await fetch(BASE + video.coverUrl);
check('resolve coverUrl fetch 200 jpeg', cover.status === 200 && /image\/jpeg/.test(cover.headers.get('content-type') || ''));

// 2. 预览（默认 13 帧）
const pvReq = { videoRef, sample: { mode: 'seconds', value: 5, includeTail: true } };
const pv1 = await req('POST', '/api/v1/jobs/preview', pvReq);
check('preview create 201 queued/running', pv1.status === 201 && ['queued', 'running'].includes(pv1.json.state) && pv1.json.progress.total === 13, 'state=' + (pv1.json && pv1.json.state));
const pv1Done = await pollJob(pv1.json.jobId);
check('preview done: 13 frames, times ok', pv1Done.state === 'done' && pv1Done.result.frames.length === 13 && pv1Done.result.frames[12].t === 59.9 && pv1Done.result.frames[0].t === 0, 'frames=' + (pv1Done.result ? pv1Done.result.frames.length : 'n/a') + ' last=' + (pv1Done.result ? pv1Done.result.frames[12].t : 'n/a'));
const thumb = await fetch(BASE + pv1Done.result.frames[0].thumbUrl);
const thumbBuf = Buffer.from(await thumb.arrayBuffer());
const thumbMeta = await sharp(thumbBuf).metadata();
check('preview thumb fetch 200 & 640x360', thumb.status === 200 && thumbMeta.width === 640 && thumbMeta.height === 360, thumbMeta.width + 'x' + thumbMeta.height);

const pvCache = await req('POST', '/api/v1/jobs/preview', pvReq);
check('preview cache hit (done & cached)', pvCache.status === 201 && pvCache.json.state === 'done' && pvCache.json.result.cached === true && pvCache.json.result.frames.length === 13, 'state=' + pvCache.json.state);

const pvPct = await req('POST', '/api/v1/jobs/preview', { videoRef, sample: { mode: 'percent', value: 10, includeTail: true } });
const pvPctDone = await pollJob(pvPct.json.jobId);
check('preview percent 10% → 11 frames', pvPctDone.state === 'done' && pvPctDone.result.frames.length === 11 && pvPctDone.result.frames[10].t === 59.9, 'frames=' + (pvPctDone.result ? pvPctDone.result.frames.length : 'n/a'));

const pvTailOff = await req('POST', '/api/v1/jobs/preview', { videoRef, sample: { mode: 'seconds', value: 5, includeTail: false } });
const pvTailOffDone = await pollJob(pvTailOff.json.jobId);
check('preview tail off → 12 frames', pvTailOffDone.state === 'done' && pvTailOffDone.result.frames.length === 12, 'frames=' + (pvTailOffDone.result ? pvTailOffDone.result.frames.length : 'n/a'));

// 3. 校验与错误
const rVert = await req('POST', '/api/v1/resolve', { url: DEMO_VERTICAL });
const pvVert = await req('POST', '/api/v1/jobs/preview', { videoRef: rVert.json.videoRef, sample: { mode: 'seconds', value: 5, includeTail: true } });
const pvVertDone = await pollJob(pvVert.json.jobId);
const vThumb = await fetch(BASE + pvVertDone.result.frames[0].thumbUrl);
const vThumbMeta = await sharp(Buffer.from(await vThumb.arrayBuffer())).metadata();
check('vertical preview 7 frames & thumb long-edge 640 (360x640)', pvVertDone.state === 'done' && pvVertDone.result.frames.length === 7 && vThumbMeta.width === 360 && vThumbMeta.height === 640, `frames=${pvVertDone.result ? pvVertDone.result.frames.length : 'n/a'} thumb=${vThumbMeta.width}x${vThumbMeta.height}`);

const e10 = await req('POST', '/api/v1/jobs/preview', { videoRef, sample: { mode: 'percent', value: 0.5, includeTail: true } });
check('preview 201 frames → 422 E-10 + suggest 1', e10.status === 422 && e10.json.error.code === 'E-10' && e10.json.error.details.frames === 201 && e10.json.error.details.suggest.value === 1, JSON.stringify(e10.json && e10.json.error.details));
const expiredRef = await req('POST', '/api/v1/jobs/preview', { videoRef: 'vt_notexist', sample: { mode: 'seconds', value: 5, includeTail: true } });
check('invalid videoRef → 410 E-17', expiredRef.status === 410 && expiredRef.json.error.code === 'E-17');
const badSample = await req('POST', '/api/v1/jobs/preview', { videoRef, sample: { mode: 'hours', value: 1 } });
check('invalid sample mode → 422 E-10', badSample.status === 422 && badSample.json.error.code === 'E-10');
const badLayout = await req('POST', '/api/v1/jobs/export', { videoRef, sample: pvReq.sample, layout: { cellW: 500 }, export: { format: 'png' } });
check('invalid layout cellW → 422 E-10', badLayout.status === 422 && badLayout.json.error.code === 'E-10' && badLayout.json.error.field === 'layout.cellWidth', JSON.stringify(badLayout.json && badLayout.json.error));

// 4. 取消预览（200 帧竖屏长视频）
const rVlong = await req('POST', '/api/v1/resolve', { url: DEMO_VLONG });
check('resolve vlong (downgrade fixture)', rVlong.status === 200 && rVlong.json.video.durationSec === 3725 && rVlong.json.video.height > rVlong.json.video.width, rVlong.json.video && (rVlong.json.video.width + 'x' + rVlong.json.video.height));
const vlongRef = rVlong.json.videoRef;
const pvLong = await req('POST', '/api/v1/jobs/preview', { videoRef: vlongRef, sample: { mode: 'seconds', value: 18.8, includeTail: true } });
check('preview 200 frames accepted', pvLong.status === 201 && pvLong.json.progress.total === 200);
const cancelled = await req('DELETE', '/api/v1/jobs/' + pvLong.json.jobId);
check('cancel preview → cancelled', cancelled.status === 200 && cancelled.json.state === 'cancelled');
await new Promise(r => setTimeout(r, 500));
const afterCancel = await req('GET', '/api/v1/jobs/' + pvLong.json.jobId);
check('cancelled stays cancelled', afterCancel.status === 200 && afterCancel.json.state === 'cancelled' && afterCancel.json.result === null, 'state=' + afterCancel.json.state);
const cancelAgain = await req('DELETE', '/api/v1/jobs/' + pvLong.json.jobId);
check('cancel idempotent', cancelAgain.status === 200 && cancelAgain.json.state === 'cancelled');

// 5. 导出 PNG（默认配置，13 帧）
const exBody = { videoRef, sample: pvReq.sample, layout: { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' }, export: { format: 'png', quality: null, filenameBase: '' } };
const ex1 = await req('POST', '/api/v1/jobs/export', exBody);
check('export create 202 + plan 1976x1216', ex1.status === 202 && ex1.json.plan.width === 1976 && ex1.json.plan.height === 1216 && ex1.json.plan.adjusted === false && Array.isArray(ex1.json.warnings) && ex1.json.warnings.length === 0, ex1.json.plan && (ex1.json.plan.width + 'x' + ex1.json.plan.height));
const ex1Done = await pollJob(ex1.json.jobId);
check('export done with result', ex1Done.state === 'done' && ex1Done.result && ex1Done.result.width === 1976 && ex1Done.result.height === 1216 && /^x_demo_creator_1834567890123456789_5s_\d{8}-\d{4}\.png$/.test(ex1Done.result.filename), ex1Done.result && ex1Done.result.filename);
const dl = await fetch(BASE + ex1Done.result.downloadUrl);
const dlBuf = Buffer.from(await dl.arrayBuffer());
const dlMeta = await sharp(dlBuf).metadata();
check('download PNG 200 & dims match', dl.status === 200 && /image\/png/.test(dl.headers.get('content-type') || '') && /attachment/.test(dl.headers.get('content-disposition') || '') && dlMeta.format === 'png' && dlMeta.width === 1976 && dlMeta.height === 1216 && dlBuf.length === ex1Done.result.bytes, `${dlMeta.format} ${dlMeta.width}x${dlMeta.height} ${dlBuf.length}B`);

// 6. 导出 JPEG（百分比 10%，11 帧，浅色 + 序号标签）
const ex2Body = { videoRef, sample: { mode: 'percent', value: 10, includeTail: true }, layout: { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'light', label: { show: true, format: 'idx' }, header: true, lastRowAlign: 'center' }, export: { format: 'jpeg', quality: 0.85, filenameBase: 'my:sheet?1' } };
const ex2 = await req('POST', '/api/v1/jobs/export', ex2Body);
check('export create JPEG plan 1488x1216', ex2.status === 202 && ex2.json.plan.width === 1488 && ex2.json.plan.height === 1216 && ex2.json.plan.cols === 3, ex2.json.plan && (ex2.json.plan.width + 'x' + ex2.json.plan.height));
const ex2Done = await pollJob(ex2.json.jobId);
const dl2 = await fetch(BASE + ex2Done.result.downloadUrl);
const dl2Buf = Buffer.from(await dl2.arrayBuffer());
const dl2Meta = await sharp(dl2Buf).metadata();
check('export JPEG done & sanitized filename & dims', ex2Done.state === 'done' && ex2Done.result.format === 'jpeg' && ex2Done.result.filename === 'my_sheet_1.jpg' && dl2Meta.format === 'jpeg' && dl2Meta.width === 1488 && dl2Meta.height === 1216, ex2Done.result && ex2Done.result.filename);

// 7. 降档 W-01 与超限 E-14（200 帧竖屏长视频，不等待大图导出完成）
const exDown = await req('POST', '/api/v1/jobs/export', { videoRef: vlongRef, sample: { mode: 'seconds', value: 18.8, includeTail: true }, layout: { colsMode: 'manual', cols: 12, cellW: 720, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' }, export: { format: 'jpeg', quality: 0.9 } });
check('downgrade plan 4440x11100 @360 + W-01', exDown.status === 202 && exDown.json.plan.cellWidth === 360 && exDown.json.plan.width === 4440 && exDown.json.plan.height === 11100 && exDown.json.plan.adjusted === true && exDown.json.warnings.some(w => w.code === 'W-01'), exDown.json.plan && JSON.stringify({ cellW: exDown.json.plan.cellWidth, W: exDown.json.plan.width, H: exDown.json.plan.height, warn: exDown.json.warnings && exDown.json.warnings[0] }));
if (exDown.json && exDown.json.jobId) await req('DELETE', '/api/v1/jobs/' + exDown.json.jobId);
const exOver = await req('POST', '/api/v1/jobs/export', { videoRef: vlongRef, sample: { mode: 'seconds', value: 18.8, includeTail: true }, layout: { colsMode: 'manual', cols: 1, cellW: 240, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' }, export: { format: 'png' } });
check('infeasible layout → 422 E-14', exOver.status === 422 && exOver.json.error.code === 'E-14' && exOver.json.error.details.width === 272 && exOver.json.error.details.height === 87064, JSON.stringify(exOver.json && exOver.json.error.details));

// 8. 不存在任务 / 方法
const noJob = await req('GET', '/api/v1/jobs/pv_doesnotexist');
check('unknown job → 404', noJob.status === 404);
const badMethod = await req('GET', '/api/v1/jobs/preview');
check('wrong method → 405', badMethod.status === 405);

const passed = results.filter(r => r.pass).length;
console.log(`\nSMOKE RESULT: ${passed}/${results.length} passed`);
if (passed !== results.length) process.exit(1);
