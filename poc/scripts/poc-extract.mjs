// M1 PoC：抽帧精度、逐帧/批量抽帧耗时基准
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  FFMPEG, probeVideo, computeFrames, frameIndexAt, safeSeekTime, extractRgbAt, extractRgbRef,
  extractBatch, extractPerFrame
} from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(ROOT, 'fixtures');
const OUT = path.join(ROOT, 'out');
fs.mkdirSync(OUT, { recursive: true });
const fixtures = JSON.parse(fs.readFileSync(path.join(FIX, 'fixtures.json'), 'utf8'));
const md5 = buf => crypto.createHash('md5').update(buf).digest('hex');
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const round = (v, d = 2) => +Number(v).toFixed(d);

const report = { generatedAt: new Date().toISOString(), accuracy: [], extractionBench: [] };

/* ---------- 1. 抽帧精度（逐帧精确 seek + 全解码参考帧 md5 对比） ---------- */
async function accuracyCase(name, times) {
  const file = path.join(FIX, name);
  const meta = fixtures[name];
  const total = meta.nbFrames || Math.round(meta.durationSec * meta.fps);
  const interval = 1 / meta.fps;
  // 画面时间偏差：目标 t 落在命中帧显示区间 [pts, pts+interval) 内记为 0，否则为 pts - t
  const deviationOf = (t, pts) => (t >= pts - 1e-6 && t < pts + interval - 1e-6) ? 0 : round(pts - t, 4);
  console.log(`\n[accuracy] ${name} ${meta.width}x${meta.height} ${meta.fps}fps ${meta.durationSec}s frames=${total}`);
  const rows = [];
  for (const t of times) {
    const k = frameIndexAt(t, meta.fps, total);
    const seekT = safeSeekTime(t, meta.fps, total);
    const t0 = process.hrtime.bigint();
    const buf = await extractRgbAt(file, seekT, meta.width, meta.height);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const h = md5(buf);
    let matched = null;
    for (const kk of [k, k - 1, k + 1]) {
      if (kk < 0 || kk >= total) continue;
      if (md5(await extractRgbRef(file, kk, meta.width, meta.height)) === h) { matched = kk; break; }
    }
    const pts = matched === null ? null : matched / meta.fps;
    const deviation = pts === null ? null : deviationOf(t, pts);
    rows.push({ t, seekT: round(seekT, 3), expectedFrame: k, matchedFrame: matched, pts: pts === null ? null : round(pts, 4), ptsDiffSec: pts === null ? null : round(pts - t, 4), deviationSec: deviation, seekMs: round(ms, 1) });
  }
  const row = {
    fixture: name,
    fps: meta.fps,
    frameIntervalSec: round(interval, 4),
    tested: rows.length,
    matched: rows.filter(r => r.matchedFrame !== null).length,
    maxAbsDeviationSec: Math.max(...rows.map(r => Math.abs(r.deviationSec ?? 99))),
    maxDeviationSec: Math.max(...rows.map(r => r.deviationSec ?? 99)),
    meanSeekMs: round(mean(rows.map(r => r.seekMs)), 1),
    p95SeekMs: round(rows.map(r => r.seekMs).sort((a, b) => a - b)[Math.floor(rows.length * 0.95)], 1),
    toleranceOk: rows.every(r => r.matchedFrame !== null && Math.abs(r.deviationSec) <= Math.min(0.25, interval) + 1e-6),
    rows
  };
  report.accuracy.push(row);
  console.log(`  matched ${row.matched}/${row.tested}, maxDev ${row.maxDeviationSec}s, meanSeek ${row.meanSeekMs}ms, toleranceOk=${row.toleranceOk}`);
  return row;
}

const times60 = computeFrames(60, 'seconds', 5, true).concat([1.234, 7.777, 33.333, 58.888]);
await accuracyCase('clip-60s.mp4', times60);
await accuracyCase('clip-30s-vertical.mp4', computeFrames(30, 'seconds', 5, true));
await accuracyCase('clip-long-3725s.mp4', [0, 18.8, 1862.3, 3724.9]);

/* ---------- 2. 抽帧耗时基准：逐帧并行 vs 单遍批量 ---------- */
async function benchCase(label, fixtureName, times, cellW, cellH, { perFrame = true, concurrency = 4 } = {}) {
  const file = path.join(FIX, fixtureName);
  const meta = fixtures[fixtureName];
  const total = meta.nbFrames || Math.round(meta.durationSec * meta.fps);
  const res = { label, fixture: fixtureName, frames: times.length, cellW, cellH };
  if (perFrame) {
    const dir = path.join(OUT, 'frames', 'per-' + label);
    fs.rmSync(dir, { recursive: true, force: true });
    const r = await extractPerFrame(file, times, cellW, cellH, dir, { concurrency, format: 'jpg', quality: 2, fps: meta.fps, totalFrames: total });
    res.perFrameMs = round(r.ms, 1);
    res.perFrameConcurrency = concurrency;
    res.perFrameFiles = r.files.length;
  }
  const dir2 = path.join(OUT, 'frames', 'batch-' + label);
  fs.rmSync(dir2, { recursive: true, force: true });
  const b = await extractBatch(file, times, meta.fps, total, cellW, cellH, dir2, { format: 'jpg', quality: 2 });
  res.batchMs = round(b.ms, 1);
  res.batchFiles = b.files.length;
  res.outputDir = path.relative(ROOT, dir2).replace(/\\/g, '/');
  report.extractionBench.push(res);
  console.log(`[bench] ${label}: frames=${times.length}, perFrame=${res.perFrameMs ?? '-'}ms, batch=${res.batchMs}ms`);
  return res;
}

await benchCase('60s_s5_13', 'clip-60s.mp4', computeFrames(60, 'seconds', 5, true), 480, 270, { perFrame: true });
await benchCase('60s_s5_13_c1', 'clip-60s.mp4', computeFrames(60, 'seconds', 5, true), 480, 270, { perFrame: true, concurrency: 1 });
await benchCase('60s_p1_101', 'clip-60s.mp4', computeFrames(60, 'percent', 1, true), 480, 270, { perFrame: false });
await benchCase('long_18.8s_200', 'clip-long-3725s.mp4', computeFrames(3725, 'seconds', 18.8, true), 480, 270, { perFrame: true });
await benchCase('long_18.8s_200_vert360', 'clip-long-3725s.mp4', computeFrames(3725, 'seconds', 18.8, true), 360, 640, { perFrame: false });

fs.writeFileSync(path.join(OUT, 'extract-results.json'), JSON.stringify(report, null, 2));
console.log('\nwritten out/extract-results.json');
