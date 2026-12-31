// 帧序拼图 FrameSheet · M1 PoC 公共模块
// 采样 / 排版公式与《项目文档》§6、§7 及《接口契约》§5 保持一致
import { spawn } from 'node:child_process';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import ffprobeInstaller from '@ffprobe-installer/ffprobe';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

export const FFMPEG = ffmpegInstaller.path;
export const FFPROBE = ffprobeInstaller.path;
export const MAX_FRAMES = 200;
export const MAX_SIDE = 16384;
export const MAX_PIXELS = 80000000;
export const PAD = 16;

/* ---------------- 采样公式 ---------------- */
export function computeFrames(D, mode, value, includeTail) {
  const eps = 1e-9;
  const out = [];
  if (mode === 'seconds') {
    const N = Math.max(1, Math.ceil(D / value - eps));
    for (let i = 0; i < N; i++) {
      const t = Math.round(i * value * 100) / 100;
      if (t < D - eps) out.push(t);
    }
  } else {
    const N = Math.floor(100 / value + eps);
    for (let i = 0; i < N; i++) {
      const t = Math.round(D * i * value / 100 * 100) / 100;
      if (t < D - eps) out.push(t);
    }
  }
  if (includeTail && out.length) {
    const last = out[out.length - 1];
    const tEnd = Math.max(0, Math.round((D - 0.1) * 100) / 100);
    if (D - last > 0.1 && tEnd > last + eps) out.push(tEnd);
  }
  return out;
}

export function suggestSec(D) {
  let s = Math.max(0.5, Math.ceil((D / (MAX_FRAMES - 1)) / 0.1) * 0.1);
  s = Math.round(s * 10) / 10;
  let guard = 0;
  while (computeFrames(D, 'seconds', s, true).length > MAX_FRAMES && s < 3600 && guard++ < 400) s = Math.round((s + 0.1) * 10) / 10;
  return s;
}
export function suggestPct(D) {
  let p = Math.max(0.5, Math.ceil((100 / (MAX_FRAMES - 1)) / 0.5) * 0.5);
  let guard = 0;
  while (computeFrames(D, 'percent', p, true).length > MAX_FRAMES && p < 50 && guard++ < 120) p = Math.round((p + 0.5) * 10) / 10;
  return p;
}

/* ---------------- 排版公式 ---------------- */
export function autoCols(N, video, layout) {
  const ar = video.height / video.width;
  const gap = layout.gap, cw = layout.cellW, ch = Math.round(cw * ar);
  let best = Infinity, bc = 1;
  for (let c = 1; c <= Math.min(12, N); c++) {
    const rows = Math.ceil(N / c);
    const W = c * cw + (c - 1) * gap;
    const H = rows * ch + (rows - 1) * gap;
    const d = Math.abs(Math.log((W / H) / 1.6));
    if (d < best - 1e-9) { best = d; bc = c; }
  }
  return bc;
}

export function planLayout(N, video, layout) {
  const ar = video.height / video.width;
  const cols = layout.colsMode === 'auto' ? autoCols(N, video, layout) : Math.min(layout.cols, N);
  const rows = Math.ceil(N / cols);
  const gap = layout.gap;
  const cands = [720, 480, 360, 240].filter(w => w <= layout.cellW);
  let cellW = layout.cellW, cellH = Math.round(layout.cellW * ar), headerH = layout.header ? Math.round(layout.cellW / 6) : 0;
  let W = 0, H = 0, feasible = false, adjusted = false;
  for (const cw of cands) {
    const ch = Math.round(cw * ar);
    const hh = layout.header ? Math.round(cw / 6) : 0;
    const w = 2 * PAD + cols * cw + (cols - 1) * gap;
    const h = 2 * PAD + hh + rows * ch + (rows - 1) * gap;
    cellW = cw; cellH = ch; headerH = hh; W = w; H = h;
    adjusted = cw !== layout.cellW;
    feasible = w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_PIXELS;
    if (feasible) break;
  }
  return { frames: N, cols, rows, cellWidth: cellW, cellHeight: cellH, headerHeight: headerH, gap, pad: PAD, width: W, height: H, adjusted, feasible };
}

/* ---------------- 文案与时间标签 ---------------- */
const pad2 = n => String(n).padStart(2, '0');
export function fmtTime(t, tenths, D) {
  const showH = D >= 3600 - 1e-9;
  if (tenths) {
    const d = Math.round(t * 10) / 10;
    const h = Math.floor(d / 3600), m = Math.floor((d % 3600) / 60), s = (d - h * 3600 - m * 60).toFixed(1);
    return (showH ? h + ':' : '') + pad2(m) + ':' + s.padStart(4, '0');
  }
  const total = Math.floor(Math.round(t * 10) / 10 + 1e-9);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return showH ? h + ':' + pad2(m) + ':' + pad2(s) : pad2(m) + ':' + pad2(s);
}
export function fmtDuration(D) {
  const total = Math.round(D);
  const showH = D >= 3600 - 1e-9;
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return showH ? h + ':' + pad2(m) + ':' + pad2(s) : pad2(m) + ':' + pad2(s);
}
export function labelText(t, idx, D, format) {
  if (format === 'idx') return '#' + pad2(idx + 1) + '  ' + fmtTime(t, false, D);
  return fmtTime(t, format === 'tenths', D);
}
export function trimNum(v) { return String(Number(Number(v).toFixed(2))); }
export function sheetMeta(N, video, sample) {
  const modeTxt = sample.mode === 'seconds' ? '每 ' + trimNum(sample.value) + ' 秒截取' : '每 ' + trimNum(sample.value) + '% 时长截取';
  return '@' + video.author + ' · 时长 ' + fmtDuration(video.durationSec) + ' · ' + modeTxt + ' · 共 ' + N + ' 帧';
}

/* ---------------- 进程与探测 ---------------- */
export function spawnCollect(bin, args, { encoding = 'utf8', maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const cp = spawn(bin, args, { windowsHide: true });
    const out = [], err = [];
    let outLen = 0;
    cp.stdout.on('data', d => { outLen += d.length; if (outLen > maxBuffer) { cp.kill(); reject(new Error('stdout exceeded maxBuffer')); } else out.push(d); });
    cp.stderr.on('data', d => err.push(d));
    cp.on('error', reject);
    cp.on('close', code => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() });
      else reject(new Error(path.basename(bin) + ' exit ' + code + ': ' + Buffer.concat(err).toString().slice(-400)));
    });
  });
}

export async function probeVideo(file) {
  const { stdout } = await spawnCollect(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,codec_name,nb_frames,duration:format=duration,size', '-of', 'json', file]);
  const j = JSON.parse(stdout.toString());
  const st = j.streams[0], fmt = j.format;
  const parseRate = s => { const [a, b] = s.split('/').map(Number); return b ? a / b : a; };
  const fps = parseRate(st.avg_frame_rate || st.r_frame_rate || '30/1');
  return { width: st.width, height: st.height, fps, codec: st.codec_name, durationSec: Number(fmt.duration), sizeBytes: Number(fmt.size), nbFrames: st.nb_frames ? Number(st.nb_frames) : null };
}

/**
 * 帧选择规则（契约补充）：目标时间点 t 对应"pts >= t 的第一帧"，
 * 帧序号 k = ceil(t × fps - 1e-9)，上限为 lastFrame。
 */
export function frameIndexAt(t, fps, totalFrames) {
  return Math.min(totalFrames - 1, Math.max(0, Math.ceil(t * fps - 1e-9)));
}

/* ---------------- 抽帧 ---------------- */
// 逐帧精确 seek，输出 raw rgb24（用于精度验证）
// 注意：-ss 取"pts >= t 的第一帧"，当 t 落在末帧显示区间之后（如低帧率视频的 D-0.1）会无帧可出，
// 调用方需将 seekT 夹取到 lastFramePts = (totalFrames - 1) / fps（见 safeSeekTime）。
export function safeSeekTime(t, fps, totalFrames) {
  return Math.min(t, (totalFrames - 1) / fps);
}
export async function extractRgbAt(file, t, w, h, seekT = t) {
  const { stdout } = await spawnCollect(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(seekT), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer' });
  if (stdout.length !== w * h * 3) throw new Error('unexpected raw size ' + stdout.length + ' != ' + (w * h * 3));
  return stdout;
}
// 参考帧：全解码 + select 按帧序号精确取帧
export async function extractRgbRef(file, k, w, h) {
  const vf = 'select=eq(n\\,' + k + ')';
  const { stdout } = await spawnCollect(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', vf, '-vsync', '0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer' });
  if (stdout.length !== w * h * 3) throw new Error('unexpected ref size ' + stdout.length);
  return stdout;
}

// 单遍批量抽帧：select 按帧序号选出所有目标帧，直接缩放到单元尺寸
export async function extractBatch(file, times, fps, totalFrames, cellW, cellH, outDir, { format = 'jpg', quality = 2 } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const idxs = times.map(t => frameIndexAt(t, fps, totalFrames));
  const uniq = Array.from(new Set(idxs));
  const expr = uniq.map(k => 'eq(n\\,' + k + ')').join('+');
  const vf = 'select=' + expr + ',scale=' + cellW + ':' + cellH + ':flags=lanczos';
  const outPattern = path.join(outDir, 'f_%03d.' + format);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-vf', vf, '-vsync', '0'];
  if (format === 'jpg') args.push('-q:v', String(quality));
  args.push(outPattern);
  const t0 = process.hrtime.bigint();
  await spawnCollect(FFMPEG, args);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const files = fs.readdirSync(outDir).filter(f => /^f_\d+\.(jpg|png)$/.test(f)).sort();
  if (files.length !== uniq.length) throw new Error('batch extracted ' + files.length + ' frames, expected ' + uniq.length);
  return { files: files.map(f => path.join(outDir, f)), idxs: uniq, ms };
}

// 逐帧 seek 并行抽帧（基准对比）
export async function extractPerFrame(file, times, cellW, cellH, outDir, { concurrency = 4, format = 'jpg', quality = 2, fps = null, totalFrames = null } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const t0 = process.hrtime.bigint();
  const files = new Array(times.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= times.length) return;
      const out = path.join(outDir, 'p_' + String(i).padStart(3, '0') + '.' + format);
      const seekT = (fps && totalFrames) ? safeSeekTime(times[i], fps, totalFrames) : times[i];
      const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(seekT), '-i', file, '-frames:v', '1', '-vf', 'scale=' + cellW + ':' + cellH + ':flags=lanczos'];
      if (format === 'jpg') args.push('-q:v', String(quality));
      args.push(out);
      await spawnCollect(FFMPEG, args);
      files[i] = out;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, times.length) }, worker));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { files, ms };
}

/* ---------------- 合成图 SVG 叠加层与渲染 ---------------- */
function escXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
// 估算文字宽度（CJK 按 1.0 em，其他按 0.56 em），用于单行截断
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
  const FONT = "'Microsoft YaHei', 'Segoe UI', 'Noto Sans SC', Arial, sans-serif";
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
      parts.push('<text x="' + (p.x + padX) + '" y="' + Math.round(p.y + plan.cellHeight - padBottom - labelSize * 0.16) + '" font-family="' + FONT + '" font-size="' + labelSize + '" font-weight="700" fill="#FFFFFF" style="font-variant-numeric:tabular-nums">' + escXml(label) + '</text>');
    });
  }
  parts.push('</svg>');
  return { svg: parts.join(''), positions };
}

/**
 * 合成并导出合成图（PNG / JPEG）
 * @param cellFiles 与 frames 顺序一致的单元图（cellW×cellH）
 */
export async function composeSheet({ plan, frames, cellFiles, video, sample, layout, format = 'png', quality = 0.92, outFile }) {
  if (cellFiles.length !== plan.frames) throw new Error('cell files ' + cellFiles.length + ' != frames ' + plan.frames);
  const { svg, positions } = buildOverlaySvg(plan, frames, video, sample, layout);
  const bg = layout.background === 'light' ? '#FFFFFF' : '#0F1115';
  const composites = positions.map((p, i) => ({ input: cellFiles[i], left: p.x, top: p.y }));
  composites.push({ input: Buffer.from(svg), left: 0, top: 0 });

  const rss0 = process.memoryUsage().rss;
  const t0 = process.hrtime.bigint();
  let pipe = sharp({ create: { width: plan.width, height: plan.height, channels: 3, background: bg }, limitInputPixels: false })
    .composite(composites);
  if (format === 'jpeg') pipe = pipe.jpeg({ quality: Math.round(quality * 100) });
  else pipe = pipe.png({ compressionLevel: 6 });
  await pipe.toFile(outFile);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const meta = await sharp(outFile).metadata();
  if (meta.width !== plan.width || meta.height !== plan.height) {
    throw new Error('size mismatch: got ' + meta.width + 'x' + meta.height + ', expected ' + plan.width + 'x' + plan.height);
  }
  const bytes = fs.statSync(outFile).size;
  return { ms, bytes, width: meta.width, height: meta.height, rssBeforeMB: +(rss0 / 1048576).toFixed(1), rssAfterMB: +(process.memoryUsage().rss / 1048576).toFixed(1) };
}
