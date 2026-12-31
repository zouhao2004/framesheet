// 媒体处理：ffmpeg/ffprobe 探测、演示素材生成、单遍批量抽帧、SVG 叠加与合成导出
// 方案与 M1 PoC（docs/06-M1-PoC报告.md）一致
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import ffprobeInstaller from '@ffprobe-installer/ffprobe';
import sharp from 'sharp';
import { frameIndexAt, safeSeekTime, labelText, sheetMeta } from './sampling.mjs';

// 支持通过环境变量指定系统/镜像内置的 ffmpeg/ffprobe（部署时建议固定较新稳定版，见 docs/11）
export const FFMPEG = process.env.FFMPEG_PATH || ffmpegInstaller.path;
export const FFPROBE = process.env.FFPROBE_PATH || ffprobeInstaller.path;

// 新版本 ffmpeg（≥5）使用 -fps_mode passthrough，旧版（npm 内置 2018 构建）继续使用 -vsync 0
function detectFpsModeArgs() {
  try {
    const out = execFileSync(FFMPEG, ['-version'], { encoding: 'utf8', windowsHide: true });
    const m = /^ffmpeg version (\d+)\./m.exec(out || '');
    if (m && Number(m[1]) >= 5) return ['-fps_mode', 'passthrough'];
  } catch (e) { /* ignore */ }
  return ['-vsync', '0'];
}
const FPS_MODE_ARGS = detectFpsModeArgs();

/* ---------------- 进程工具 ---------------- */
export function spawnCollect(bin, args, opts = {}) {
  const { encoding = 'utf8', maxBuffer = 64 * 1024 * 1024, onStdoutLine = null, onSpawn = null } = opts;
  return new Promise((resolve, reject) => {
    const cp = spawn(bin, args, { windowsHide: true });
    if (onSpawn) onSpawn(cp);
    const out = [], err = [];
    let outLen = 0, rejected = false, lineBuf = '';
    cp.stdout.on('data', d => {
      if (onStdoutLine) {
        lineBuf += d.toString('utf8');
        let idx;
        while ((idx = lineBuf.indexOf('\n')) >= 0) {
          onStdoutLine(lineBuf.slice(0, idx).replace(/\r$/, ''));
          lineBuf = lineBuf.slice(idx + 1);
        }
      }
      outLen += d.length;
      if (outLen > maxBuffer) {
        if (!rejected) { rejected = true; try { cp.kill(); } catch (e) { /* ignore */ } reject(new Error('stdout exceeded maxBuffer')); }
      } else out.push(d);
    });
    cp.stderr.on('data', d => err.push(d));
    cp.on('error', e => { if (!rejected) { rejected = true; reject(e); } });
    cp.on('close', code => {
      if (rejected) return;
      if (onStdoutLine && lineBuf) onStdoutLine(lineBuf.replace(/\r$/, ''));
      const stderr = Buffer.concat(err).toString();
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr });
      else reject(new Error(path.basename(bin) + ' exit ' + code + ': ' + stderr.slice(-400)));
    });
  });
}

export async function probeVideo(file) {
  const { stdout } = await spawnCollect(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,codec_name,nb_frames,duration:format=duration,size', '-of', 'json', file]);
  const j = JSON.parse(stdout.toString());
  const st = j.streams && j.streams[0];
  if (!st) throw new Error('no video stream');
  const fmt = j.format || {};
  const parseRate = s => { const [a, b] = String(s).split('/').map(Number); return b ? a / b : a; };
  const fps = parseRate(st.avg_frame_rate || st.r_frame_rate || '30/1');
  const durationSec = Number(fmt.duration || st.duration);
  const nbFrames = st.nb_frames ? Number(st.nb_frames) : null;
  const totalFrames = nbFrames || Math.round(durationSec * fps);
  return {
    width: st.width, height: st.height, fps, codec: st.codec_name,
    durationSec, sizeBytes: Number(fmt.size || 0), nbFrames, totalFrames
  };
}

/* ---------------- 演示素材（未配置真实 X 解析时的本地视频源） ---------------- */
export const DEMO_MEDIA_SPECS = [
  { name: 'clip-60s.mp4',          w: 640, h: 360, fps: 30, dur: 60,   crf: 30 },
  { name: 'clip-30s-vertical.mp4', w: 360, h: 640, fps: 30, dur: 30,   crf: 30 },
  { name: 'clip-long-3725s.mp4',   w: 320, h: 180, fps: 2,  dur: 3725, crf: 36 },
  { name: 'clip-vlong-3725s.mp4',  w: 180, h: 320, fps: 2,  dur: 3725, crf: 36 }
];

export async function ensureDemoMedia(demoDir) {
  fs.mkdirSync(demoDir, { recursive: true });
  const meta = {};
  for (const s of DEMO_MEDIA_SPECS) {
    const out = path.join(demoDir, s.name);
    if (!fs.existsSync(out)) {
      await spawnCollect(FFMPEG, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', `testsrc2=size=${s.w}x${s.h}:rate=${s.fps}`,
        '-t', String(s.dur), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(s.crf),
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out
      ]);
    }
    meta[s.name] = await probeVideo(out);
  }
  return meta;
}

export async function generateCover(file, outFile, width = 480, atSec = 1) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  await spawnCollect(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(atSec), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2:flags=lanczos`, outFile]);
}

/* ---------------- 单遍批量抽帧（select 按帧序号，直接缩放至目标单元尺寸） ---------------- */
export async function extractBatch({ file, times, fps, totalFrames, cellW, cellH, outDir, format = 'jpg', quality = 2, onProgress = null, onSpawn = null, signal = null }) {
  fs.mkdirSync(outDir, { recursive: true });
  const idxByTime = times.map(t => frameIndexAt(t, fps, totalFrames));
  const uniq = Array.from(new Set(idxByTime));
  const expr = uniq.map(k => 'eq(n\\,' + k + ')').join('+');
  const vf = 'select=' + expr + ',scale=' + cellW + ':' + cellH + ':flags=lanczos';
  const outPattern = path.join(outDir, 'f_%03d.' + format);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-vf', vf, ...FPS_MODE_ARGS];
  if (format === 'jpg') args.push('-q:v', String(quality));
  args.push('-progress', 'pipe:1', outPattern);

  let lastReported = 0;
  const onLine = onProgress ? line => {
    const m = /^frame=(\d+)/.exec(line);
    if (m) {
      const done = Math.min(uniq.length, Number(m[1]));
      if (done >= lastReported) { lastReported = done; onProgress(done, uniq.length); }
    }
  } : null;

  const t0 = process.hrtime.bigint();
  const wrappedOnSpawn = cp => {
    if (onSpawn) onSpawn(cp);
    if (signal) {
      if (signal.aborted) { try { cp.kill(); } catch (e) { /* ignore */ } }
      else signal.addEventListener('abort', () => { try { cp.kill(); } catch (e) { /* ignore */ } }, { once: true });
    }
  };
  await spawnCollect(FFMPEG, args, { onStdoutLine: onLine, onSpawn: wrappedOnSpawn });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (onProgress) onProgress(uniq.length, uniq.length);

  const files = fs.readdirSync(outDir).filter(f => /^f_\d+\.(jpg|png)$/.test(f)).sort();
  if (files.length !== uniq.length) throw new Error('batch extracted ' + files.length + ' frames, expected ' + uniq.length);
  const byK = new Map();
  uniq.forEach((k, i) => byK.set(k, path.join(outDir, files[i])));
  const ordered = idxByTime.map(k => byK.get(k));
  return { files: ordered, uniqCount: uniq.length, ms };
}

/**
 * 逐帧精确 seek 抽帧（失败帧回退路径）：单帧失败自动重试 2 次，仍失败则记录为失败帧。
 * failSet 仅用于 QA 故障注入（按输出帧序号强制失败），生产为空。
 */
export async function extractPerFrameWithRetry({ file, times, fps, totalFrames, cellW, cellH, outDir, format = 'jpg', quality = 2, onProgress = null, onSpawn = null, signal = null, failSet = null, concurrency = 3, retries = 2 }) {
  fs.mkdirSync(outDir, { recursive: true });
  const N = times.length;
  const files = new Array(N).fill(null);
  const failed = [];
  const t0 = process.hrtime.bigint();
  let next = 0, processed = 0;
  const ext = format === 'jpg' ? 'jpg' : 'png';

  async function oneFrame(i) {
    const out = path.join(outDir, 'r_' + String(i + 1).padStart(3, '0') + '.' + ext);
    if (failSet && failSet.has(i)) {
      try { fs.rmSync(out, { force: true }); } catch (e) { /* ignore */ }
      return { index: i, ok: false, code: 'DECODE_FAILED' };
    }
    const seekT = safeSeekTime(times[i], fps, totalFrames);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(seekT), '-i', file, '-frames:v', '1', '-vf', 'scale=' + cellW + ':' + cellH + ':flags=lanczos'];
    if (format === 'jpg') args.push('-q:v', String(quality));
    args.push(out);
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal && signal.aborted) return { index: i, ok: false, code: 'CANCELLED' };
      try {
        await spawnCollect(FFMPEG, args, { onSpawn });
        if (fs.existsSync(out) && fs.statSync(out).size > 0) return { index: i, ok: true, file: out };
      } catch (e) { /* retry */ }
      if (attempt < retries) await new Promise(r => setTimeout(r, 80));
    }
    return { index: i, ok: false, code: 'DECODE_FAILED' };
  }

  async function worker() {
    while (true) {
      if (signal && signal.aborted) return;
      const i = next++;
      if (i >= N) return;
      const r = await oneFrame(i);
      if (r.ok) files[i] = r.file;
      else if (r.code === 'DECODE_FAILED') failed.push({ index: i, t: times[i], code: 'DECODE_FAILED' });
      processed++;
      if (onProgress) onProgress(processed, N);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, N) }, worker));
  failed.sort((a, b) => a.index - b.index);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { files, failed, ms };
}

/** 失败帧占位格（背景色 + 居中 !），标签仍由 SVG 叠加层统一绘制 */
export async function createPlaceholderCell(outFile, width, height) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const size = Math.max(16, Math.round(Math.min(width, height) / 4));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">'
    + '<rect width="' + width + '" height="' + height + '" fill="#1E2637"/>'
    + '<text x="' + Math.round(width / 2) + '" y="' + Math.round(height / 2 + size * 0.35) + '" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="' + size + '" fill="#F87171">!</text>'
    + '</svg>';
  await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toFile(outFile);
  return outFile;
}

/* ---------------- SVG 叠加层与合成导出（移植自 M1 PoC） ---------------- */
function escXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function fitText(text, fontSize, maxW) {
  const widthOf = s => Array.from(s).reduce((w, ch) => w + (/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1.0 : 0.56) * fontSize, 0);
  if (widthOf(text) <= maxW) return text;
  const chars = Array.from(text);
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (widthOf(chars.slice(0, mid).join('')) + fontSize <= maxW) lo = mid; else hi = mid - 1;
  }
  return chars.slice(0, lo).join('') + '…';
}

function cellPositions(plan, layout) {
  const positions = [];
  const { cols, rows, cellWidth: cw, cellHeight: ch, gap, pad, headerHeight } = plan;
  for (let r = 0; r < rows; r++) {
    const rowStart = r * cols;
    const count = Math.min(cols, plan.frames - rowStart);
    let startX = pad;
    if (r === rows - 1 && layout.lastRowAlign === 'center' && count < cols) {
      startX = pad + Math.round((cols - count) * (cw + gap) / 2);
    }
    const y = pad + headerHeight + r * (ch + gap);
    for (let c = 0; c < count; c++) positions.push({ x: startX + c * (cw + gap), y, idx: rowStart + c });
  }
  return positions;
}

export function buildOverlaySvg(plan, frames, video, sample, layout) {
  const W = plan.width, H = plan.height;
  const dark = layout.background !== 'light';
  const parts = [];
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">');
  parts.push('<defs>'
    + '<linearGradient id="lg" x1="0" y1="1" x2="0" y2="0">'
    + '<stop offset="0" stop-color="#000000" stop-opacity="0.72"/>'
    + '<stop offset="1" stop-color="#000000" stop-opacity="0"/>'
    + '</linearGradient>'
    + '<clipPath id="hc"><rect x="' + plan.pad + '" y="' + plan.pad + '" width="' + (W - 2 * plan.pad) + '" height="' + Math.max(1, plan.headerHeight) + '"/></clipPath>'
    + '</defs>');
  const FONT = "'Microsoft YaHei', 'Segoe UI', 'Noto Sans SC', 'PingFang SC', Arial, sans-serif";
  if (layout.header && plan.headerHeight > 0) {
    const titleSize = Math.round(plan.cellWidth / 14);
    const metaSize = Math.round(plan.cellWidth / 22);
    const gap = Math.max(2, Math.round(plan.cellWidth / 120));
    const innerW = W - 2 * plan.pad;
    const title = fitText(video.title, titleSize, innerW);
    const meta = fitText(sheetMeta(frames.length, video, sample), metaSize, innerW);
    const totalH = titleSize * 1.2 + gap + metaSize * 1.25;
    const top = plan.pad + Math.max(0, Math.round((plan.headerHeight - totalH) / 2));
    const titleBase = Math.round(top + titleSize * 0.95);
    const metaBase = Math.round(top + titleSize * 1.2 + gap + metaSize * 0.92);
    parts.push('<g clip-path="url(#hc)">');
    parts.push('<text x="' + plan.pad + '" y="' + titleBase + '" font-family="' + FONT + '" font-size="' + titleSize + '" font-weight="700" fill="' + (dark ? '#FFFFFF' : '#111827') + '">' + escXml(title) + '</text>');
    parts.push('<text x="' + plan.pad + '" y="' + metaBase + '" font-family="' + FONT + '" font-size="' + metaSize + '" font-weight="400" fill="' + (dark ? '#A0A6B1' : '#5A6270') + '">' + escXml(meta) + '</text>');
    parts.push('</g>');
  }
  const positions = cellPositions(plan, layout);
  if (layout.label.show) {
    const labelSize = Math.min(40, Math.max(12, Math.round(plan.cellWidth / 18)));
    const padX = Math.round(plan.cellWidth / 30);
    const padBottom = Math.max(2, Math.round(padX * 0.9));
    const maskH = Math.round(plan.cellHeight * 0.32);
    positions.forEach(p => {
      const f = frames[p.idx];
      const label = labelText(f.t, p.idx, video.durationSec, layout.label.format);
      parts.push('<rect x="' + p.x + '" y="' + (p.y + plan.cellHeight - maskH) + '" width="' + plan.cellWidth + '" height="' + maskH + '" fill="url(#lg)"/>');
      parts.push('<text x="' + (p.x + padX) + '" y="' + Math.round(p.y + plan.cellHeight - padBottom - labelSize * 0.16) + '" font-family="' + FONT + '" font-size="' + labelSize + '" font-weight="700" fill="#FFFFFF">' + escXml(label) + '</text>');
    });
  }
  parts.push('</svg>');
  return { svg: parts.join(''), positions };
}

export async function composeSheet({ plan, frames, cellFiles, video, sample, layout, format = 'png', quality = 0.92, outFile, onStage = null }) {
  if (cellFiles.length !== plan.frames) throw new Error('cell files ' + cellFiles.length + ' != frames ' + plan.frames);
  if (onStage) onStage('svg');
  const { svg, positions } = buildOverlaySvg(plan, frames, video, sample, layout);
  const bg = layout.background === 'light' ? '#FFFFFF' : '#0F1115';
  const composites = positions.map((p, i) => ({ input: cellFiles[i], left: p.x, top: p.y }));
  composites.push({ input: Buffer.from(svg), left: 0, top: 0 });
  if (onStage) onStage('raster');
  let pipe = sharp({ create: { width: plan.width, height: plan.height, channels: 3, background: bg }, limitInputPixels: false })
    .composite(composites);
  if (format === 'jpeg') pipe = pipe.jpeg({ quality: Math.round(quality * 100) });
  else pipe = pipe.png({ compressionLevel: 6 });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const info = await pipe.toFile(outFile);
  const meta = await sharp(outFile).metadata();
  if (meta.width !== plan.width || meta.height !== plan.height) {
    throw new Error('size mismatch: got ' + meta.width + 'x' + meta.height + ', expected ' + plan.width + 'x' + plan.height);
  }
  return { bytes: fs.statSync(outFile).size, width: meta.width, height: meta.height };
}
