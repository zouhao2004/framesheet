// 采样与排版规则（与《项目文档》§6、§7 及《接口契约》§5 一致，移植自 M1 PoC）
import { CONFIG } from './config.mjs';

export const MAX_FRAMES = CONFIG.maxFrames;
export const MAX_SIDE = CONFIG.maxSide;
export const MAX_PIXELS = CONFIG.maxPixels;
export const PAD = CONFIG.pad;

/* ---------------- 采样 ---------------- */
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

/* ---------------- 排版 ---------------- */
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

/**
 * @param layout {colsMode, cols, cellW, gap, background, label:{show,format}, header, lastRowAlign}
 * @returns 契约 Plan 结构
 */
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

/* ---------------- 文案与标签 ---------------- */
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
  const author = (video.author && typeof video.author === 'object')
    ? (video.author.handle || video.author.displayName || 'unknown')
    : (video.author || 'unknown');
  const owner = video.source === 'local' ? '本地文件' : ('@' + author);
  const modeTxt = sample.mode === 'seconds' ? '每 ' + trimNum(sample.value) + ' 秒截取' : '每 ' + trimNum(sample.value) + '% 时长截取';
  return owner + ' · 时长 ' + fmtDuration(video.durationSec) + ' · ' + modeTxt + ' · 共 ' + N + ' 帧';
}

/* ---------------- 帧对齐（契约 §5.3） ---------------- */
export function frameIndexAt(t, fps, totalFrames) {
  return Math.min(totalFrames - 1, Math.max(0, Math.ceil(t * fps - 1e-9)));
}
export function safeSeekTime(t, fps, totalFrames) {
  return Math.min(t, (totalFrames - 1) / fps);
}
