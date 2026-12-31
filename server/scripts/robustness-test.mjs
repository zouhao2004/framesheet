// M3 健壮性测试：限流 E-07、并发配额、失败帧占位 / E-11 与 allowFailedFrames 二次确认
// 脚本自行拉起多个服务端实例（使用独立端口与 server/data-robust 数据目录），运行结束自动关闭
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(SERVER_ROOT, 'data-robust');
const VERIFY_DIR = path.join(DATA_DIR, 'verify');

const results = [];
function check(name, cond, info = '') {
  results.push({ name, pass: !!cond, info });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : ''));
  if (!cond) process.exitCode = 1;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DEMO_NORMAL = 'https://x.com/demo_creator/status/1834567890123456789';
const DEMO_VLONG = 'https://x.com/craft_live/status/1834567890123456792';

async function startInstance(name, port, env = {}) {
  const child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: SERVER_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), DATA_DIR, FAIL_FRAMES: '', RESOLVER_MODE: 'demo',
      RATE_RESOLVE: '1000', RATE_JOBS: '1000', MAX_PREVIEW: '10', MAX_EXPORT: '10',
      TTL_MS: '1800000', SWEEP_INTERVAL_MS: '60000', PREVIEW_TIMEOUT_MS: '30000', EXPORT_TIMEOUT_MS: '120000'
    }, env),
    windowsHide: true
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    if (child.exitCode !== null) throw new Error(`instance ${name} exited early: ${log.slice(-400)}`);
    try {
      const r = await fetch(base + '/api/v1/health');
      if (r.ok) return { name, port, base, child, log: () => log };
    } catch (e) { /* not ready */ }
    await sleep(250);
  }
  throw new Error(`instance ${name} start timeout: ${log.slice(-400)}`);
}
async function stopInstance(inst) {
  if (!inst || !inst.child || inst.child.exitCode !== null) return;
  inst.child.kill();
  await new Promise(r => {
    const timer = setTimeout(() => { try { inst.child.kill('SIGKILL'); } catch (e) { /* ignore */ } r(); }, 2000);
    inst.child.once('exit', () => { clearTimeout(timer); r(); });
  });
}

async function req(base, method, p, body, headers = {}) {
  const res = await fetch(base + p, {
    method,
    headers: Object.assign(body ? { 'Content-Type': 'application/json' } : {}, headers),
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}
async function pollJob(base, jobId, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await req(base, 'GET', '/api/v1/jobs/' + jobId);
    if (r.status !== 200) throw new Error('poll HTTP ' + r.status);
    if (['done', 'failed', 'cancelled'].includes(r.json.state)) return r.json;
    await sleep(150);
  }
  throw new Error('poll timeout ' + jobId);
}

fs.mkdirSync(VERIFY_DIR, { recursive: true });
const instances = [];
try {
  /* ================= A：限流 E-07（resolve 3/min、jobs 2/min） ================= */
  const A = await startInstance('A-rate', 3996, { RATE_RESOLVE: '3', RATE_JOBS: '2' });
  instances.push(A);

  const r1 = await req(A.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const r2 = await req(A.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const r3 = await req(A.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const r4 = await req(A.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  check('A1 resolve 限流：前 3 次 200，第 4 次 429 E-07', r1.status === 200 && r2.status === 200 && r3.status === 200 && r4.status === 429 && r4.json.error.code === 'E-07' && r4.json.error.retryable === true, `statuses=${[r1, r2, r3, r4].map(r => r.status).join(',')}`);
  check('A2 429 带 Retry-After 响应头', Number(r4.headers.get('retry-after')) > 0, 'Retry-After=' + r4.headers.get('retry-after'));

  const videoRef = r1.json.videoRef;
  const bodyP = { videoRef, sample: { mode: 'seconds', value: 5, includeTail: true } };
  const j1 = await req(A.base, 'POST', '/api/v1/jobs/preview', bodyP);
  if (j1.json && j1.json.jobId) await req(A.base, 'DELETE', '/api/v1/jobs/' + j1.json.jobId);
  const j2 = await req(A.base, 'POST', '/api/v1/jobs/preview', bodyP);
  if (j2.json && j2.json.jobId) await req(A.base, 'DELETE', '/api/v1/jobs/' + j2.json.jobId);
  const j3 = await req(A.base, 'POST', '/api/v1/jobs/preview', bodyP);
  check('A3 创建任务限流：前 2 次 201，第 3 次 429 E-07 + Retry-After', j1.status === 201 && j2.status === 201 && j3.status === 429 && j3.json.error.code === 'E-07' && Number(j3.headers.get('retry-after')) > 0, `statuses=${[j1, j2, j3].map(r => r.status).join(',')}`);
  await stopInstance(A);

  /* ================= B：并发配额（预览 1 / 导出 1） ================= */
  const B = await startInstance('B-concurrency', 3997, { MAX_PREVIEW: '1', MAX_EXPORT: '1' });
  instances.push(B);
  const bRes = await req(B.base, 'POST', '/api/v1/resolve', { url: DEMO_VLONG });
  const vlongRef = bRes.json.videoRef;
  const longSample = { mode: 'seconds', value: 18.8, includeTail: true };

  const p1 = await req(B.base, 'POST', '/api/v1/jobs/preview', { videoRef: vlongRef, sample: longSample });
  const p2 = await req(B.base, 'POST', '/api/v1/jobs/preview', { videoRef: vlongRef, sample: longSample });
  check('B1 预览并发上限 1：第 2 个运行中任务 → 429 E-07', p1.status === 201 && p2.status === 429 && p2.json.error.code === 'E-07', `p1=${p1.status}, p2=${p2.status}, ${p2.json && p2.json.error ? p2.json.error.message : ''}`);
  await req(B.base, 'DELETE', '/api/v1/jobs/' + p1.json.jobId);
  await sleep(150);
  const p3 = await req(B.base, 'POST', '/api/v1/jobs/preview', { videoRef: vlongRef, sample: { mode: 'seconds', value: 30, includeTail: true } });
  check('B2 取消后释放预览并发配额', p3.status === 201, 'status=' + p3.status);
  if (p3.json && p3.json.jobId) await req(B.base, 'DELETE', '/api/v1/jobs/' + p3.json.jobId);

  const bRes2 = await req(B.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const normalRef = bRes2.json.videoRef;
  const exBody = (sample, extra = {}) => ({
    videoRef: normalRef, sample,
    layout: { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' },
    export: Object.assign({ format: 'png', quality: null, filenameBase: '', allowFailedFrames: false }, extra)
  });
  const eLong = await req(B.base, 'POST', '/api/v1/jobs/export', {
    videoRef: vlongRef, sample: longSample,
    layout: { colsMode: 'auto', cols: null, cellW: 360, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' },
    export: { format: 'jpeg', quality: 0.9, filenameBase: '', allowFailedFrames: false }
  });
  const e2 = await req(B.base, 'POST', '/api/v1/jobs/export', exBody({ mode: 'seconds', value: 5, includeTail: true }));
  check('B3 导出并发上限 1：第 2 个运行中导出 → 429 E-07', eLong.status === 202 && e2.status === 429 && e2.json.error.code === 'E-07', `first=${eLong.status}, second=${e2.status}`);
  await req(B.base, 'DELETE', '/api/v1/jobs/' + eLong.json.jobId);
  await sleep(200);
  const e3 = await req(B.base, 'POST', '/api/v1/jobs/export', exBody({ mode: 'seconds', value: 5, includeTail: true }));
  const e3Done = e3.status === 202 ? await pollJob(B.base, e3.json.jobId) : null;
  check('B4 取消导出后释放配额并可成功导出', e3.status === 202 && e3Done && e3Done.state === 'done' && e3Done.result.width === 1976, e3Done ? `state=${e3Done.state}` : 'create failed');
  await stopInstance(B);

  /* ================= C：单帧失败（FAIL_FRAMES=1）→ 预览占位 + 导出二次确认 ================= */
  const C = await startInstance('C-fail1', 3998, { FAIL_FRAMES: '1' });
  instances.push(C);
  const cRes = await req(C.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const cRef = cRes.json.videoRef;
  check('C1 解析正常（故障注入实例）', cRes.status === 200, 'status=' + cRes.status);

  const cLayout = { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' };
  const cSample = { mode: 'seconds', value: 5, includeTail: true }; // 13 帧，1 帧失败 ≤ 3 且 ≤ 10%
  // 首次预览：FAIL_FRAMES=1 → 逐帧回退路径
  const cpv = await req(C.base, 'POST', '/api/v1/jobs/preview', { videoRef: cRef, sample: cSample });
  const cpvDone = await pollJob(C.base, cpv.json.jobId);
  const f0 = cpvDone.result && cpvDone.result.frames[0];
  const f1 = cpvDone.result && cpvDone.result.frames[1];
  check('C2 预览部分失败（1/13 帧）→ done + 失败帧占位', cpvDone.state === 'done' && cpvDone.result.failed.length === 1 && cpvDone.result.failed[0].index === 1 && cpvDone.result.failed[0].t === 5 && f1 && f1.thumbUrl === null && f0 && typeof f0.thumbUrl === 'string', cpvDone.result ? `failed=${JSON.stringify(cpvDone.result.failed)} frame0=${!!(f0 && f0.thumbUrl)} frame1=${f1 && f1.thumbUrl}` : cpvDone.state);
  if (f0 && f0.thumbUrl) {
    const th = await fetch(C.base + f0.thumbUrl);
    check('C3 正常帧缩略图可访问', th.status === 200, 'HTTP ' + th.status);
  }
  // 缓存命中时保留 failed
  const cpvCached = await req(C.base, 'POST', '/api/v1/jobs/preview', { videoRef: cRef, sample: cSample });
  check('C4 预览缓存命中保留 failed 信息', cpvCached.status === 201 && cpvCached.json.state === 'done' && cpvCached.json.result.cached === true && cpvCached.json.result.failed.length === 1 && cpvCached.json.result.frames[1].thumbUrl === null, `state=${cpvCached.json.state} cached=${cpvCached.json.result && cpvCached.json.result.cached}`);

  const exNo = await req(C.base, 'POST', '/api/v1/jobs/export', { videoRef: cRef, sample: cSample, layout: cLayout, export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: false } });
  const exNoDone = exNo.status === 202 ? await pollJob(C.base, exNo.json.jobId) : null;
  check('C5 导出未确认占位（allowFailedFrames=false）→ E-11 + confirm_placeholders', exNoDone && exNoDone.state === 'failed' && exNoDone.error.code === 'E-11' && exNoDone.error.action === 'confirm_placeholders' && exNoDone.error.details.failedFrames.length === 1, exNoDone ? JSON.stringify({ state: exNoDone.state, code: exNoDone.error && exNoDone.error.code, action: exNoDone.error && exNoDone.error.action }) : 'create failed');

  const exYes = await req(C.base, 'POST', '/api/v1/jobs/export', { videoRef: cRef, sample: cSample, layout: cLayout, export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: true } });
  const exYesDone = exYes.status === 202 ? await pollJob(C.base, exYes.json.jobId) : null;
  let savedFile = null;
  if (exYesDone && exYesDone.state === 'done' && exYes.json.plan) {
    const plan = exYes.json.plan;
    const dl = await fetch(C.base + exYesDone.result.downloadUrl);
    const buf = Buffer.from(await dl.arrayBuffer());
    const meta = await sharp(buf).metadata();
    savedFile = path.join(VERIFY_DIR, 'placeholder-13frames.png');
    fs.writeFileSync(savedFile, buf);
    check('C6 allowFailedFrames=true 导出成功（尺寸与 Plan 一致，占位格已绘制）', dl.status === 200 && meta.width === plan.width && meta.height === plan.height && buf.length === exYesDone.result.bytes, `${meta.width}x${meta.height} bytes=${buf.length} -> ${savedFile}`);
    // 校验失败帧（index=1，第 2 格）位置为占位格深色背景而非正常画面：取该格左上偏内 8×8 像素
    const col = 1 % plan.cols;
    const row = Math.floor(1 / plan.cols);
    const sx = plan.pad + col * (plan.cellWidth + plan.gap) + 16;
    const sy = plan.pad + plan.headerHeight + row * (plan.cellHeight + plan.gap) + 16;
    const { data, info } = await sharp(buf).extract({ left: sx, top: sy, width: 8, height: 8 }).raw().toBuffer({ resolveWithObject: true });
    // 占位格背景 #1E2637（30,38,55）
    const okPix = Math.abs(data[0] - 30) <= 3 && Math.abs(data[1] - 38) <= 3 && Math.abs(data[2] - 55) <= 3;
    check('C7 失败帧格子为占位背景色 #1E2637', okPix, `pixel rgb(${data[0]},${data[1]},${data[2]}) @ (${sx},${sy}) plan=${plan.width}x${plan.height} cols=${plan.cols}`);
  } else {
    check('C6 allowFailedFrames=true 导出成功', false, exYesDone ? `state=${exYesDone.state} err=${JSON.stringify(exYesDone.error)}` : 'create failed');
  }
  await stopInstance(C);

  /* ================= D：失败帧超过容错阈值（13 帧中失败 5 帧）→ E-11 失败 ================= */
  const D = await startInstance('D-fail5', 3999, { FAIL_FRAMES: '0,1,2,3,4' });
  instances.push(D);
  const dRes = await req(D.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const dRef = dRes.json.videoRef;
  const dpv = await req(D.base, 'POST', '/api/v1/jobs/preview', { videoRef: dRef, sample: { mode: 'seconds', value: 5, includeTail: true } });
  const dpvDone = await pollJob(D.base, dpv.json.jobId);
  check('D1 预览失败 5/13 帧超过阈值 → failed E-11 + failedFrames', dpvDone.state === 'failed' && dpvDone.error.code === 'E-11' && Array.isArray(dpvDone.error.details && dpvDone.error.details.failedFrames) && dpvDone.error.details.failedFrames.length === 5, dpvDone.error ? JSON.stringify({ code: dpvDone.error.code, n: dpvDone.error.details && dpvDone.error.details.failedFrames.length }) : dpvDone.state);
  const dex = await req(D.base, 'POST', '/api/v1/jobs/export', { videoRef: dRef, sample: { mode: 'seconds', value: 5, includeTail: true }, layout: cLayout, export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: true } });
  const dexDone = dex.status === 202 ? await pollJob(D.base, dex.json.jobId) : null;
  check('D2 导出超阈值失败帧即使 allowFailedFrames=true 仍 E-11', dexDone && dexDone.state === 'failed' && dexDone.error.code === 'E-11' && dexDone.error.action !== 'confirm_placeholders', dexDone ? JSON.stringify({ state: dexDone.state, code: dexDone.error && dexDone.error.code, action: dexDone.error && dexDone.error.action }) : 'create failed');
  await stopInstance(D);

  /* ================= E：超时分支（预览 E-13 / 导出 E-15） ================= */
  const E = await startInstance('E-timeout', 4000, { PREVIEW_TIMEOUT_MS: '30', EXPORT_TIMEOUT_MS: '30' });
  instances.push(E);
  const eRes = await req(E.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const eRef = eRes.json.videoRef;
  const eSample = { mode: 'seconds', value: 10, includeTail: false };
  const epv = await req(E.base, 'POST', '/api/v1/jobs/preview', { videoRef: eRef, sample: eSample });
  const epvDone = epv.status === 201 ? await pollJob(E.base, epv.json.jobId) : null;
  check('E1 预览超时（30ms）→ failed E-13 可重试', epvDone && epvDone.state === 'failed' && epvDone.error.code === 'E-13' && epvDone.error.retryable === true, epvDone ? JSON.stringify({ state: epvDone.state, code: epvDone.error && epvDone.error.code }) : 'create failed');
  const eEx = await req(E.base, 'POST', '/api/v1/jobs/export', { videoRef: eRef, sample: eSample, layout: cLayout, export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: false } });
  const eExDone = eEx.status === 202 ? await pollJob(E.base, eEx.json.jobId) : null;
  check('E2 导出超时（30ms）→ failed E-15 可重试', eExDone && eExDone.state === 'failed' && eExDone.error.code === 'E-15' && eExDone.error.retryable === true, eExDone ? JSON.stringify({ state: eExDone.state, code: eExDone.error && eExDone.error.code }) : 'create failed');
  await stopInstance(E);

  /* ================= F：TTL 过期（任务 404/410 E-17、文件 E-17、videoRef E-17） ================= */
  const F = await startInstance('F-ttl', 4001, { TTL_MS: '2500', SWEEP_INTERVAL_MS: '200' });
  instances.push(F);
  const fRes = await req(F.base, 'POST', '/api/v1/resolve', { url: DEMO_NORMAL });
  const fRef = fRes.json.videoRef;
  const fSample = { mode: 'seconds', value: 10, includeTail: false };
  const fpv = await req(F.base, 'POST', '/api/v1/jobs/preview', { videoRef: fRef, sample: fSample });
  const fpvDone = fpv.status === 201 ? await pollJob(F.base, fpv.json.jobId) : null;
  check('F0 TTL 短周期内预览正常完成', fpvDone && fpvDone.state === 'done', fpvDone ? fpvDone.state : 'create failed');
  const fEx = await req(F.base, 'POST', '/api/v1/jobs/export', { videoRef: fRef, sample: fSample, layout: cLayout, export: { format: 'png', quality: null, filenameBase: '', allowFailedFrames: false } });
  let fExDone = null, fDownloadUrl = null;
  if (fEx.status === 202) { fExDone = await pollJob(F.base, fEx.json.jobId); fDownloadUrl = fExDone && fExDone.result ? fExDone.result.downloadUrl : null; }
  let dlOk = false;
  if (fDownloadUrl) { const r = await fetch(F.base + fDownloadUrl); dlOk = r.status === 200; }
  check('F1 TTL 内导出与首次下载正常', fExDone && fExDone.state === 'done' && dlOk, fExDone ? `state=${fExDone.state} download=${dlOk}` : 'export failed');
  await sleep(2900);
  if (fpv.status === 201) {
    const g = await req(F.base, 'GET', '/api/v1/jobs/' + fpv.json.jobId);
    check('F2 任务过期后访问 → E-17（404/410）', [404, 410].includes(g.status) && g.json && g.json.error && g.json.error.code === 'E-17', 'HTTP ' + g.status + ' ' + (g.json && g.json.error ? g.json.error.code : ''));
  }
  if (fDownloadUrl) {
    const d = await fetch(F.base + fDownloadUrl);
    check('F3 导出文件过期后下载 → E-17（404/410）', [404, 410].includes(d.status) && /E-17/.test(await d.text()), 'HTTP ' + d.status);
  }
  const oldRef = await req(F.base, 'POST', '/api/v1/jobs/preview', { videoRef: fRef, sample: fSample });
  check('F4 videoRef 过期后创建任务 → E-17', oldRef.status === 410 && oldRef.json && oldRef.json.error && oldRef.json.error.code === 'E-17', 'HTTP ' + oldRef.status);
  await stopInstance(F);

  const passed = results.filter(r => r.pass).length;
  console.log(`\nROBUSTNESS RESULT: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
} catch (err) {
  console.error('robustness test fatal:', err);
  process.exit(1);
} finally {
  for (const inst of instances) { try { await stopInstance(inst); } catch (e) { /* ignore */ } }
}
