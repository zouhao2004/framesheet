/* 帧序拼图 FrameSheet · 交互原型脚本（M0 设计冻结稿）
   本文件仅用于原型演示：解析、截取、导出均为本地模拟，不访问任何真实服务。 */
'use strict';

const MAX_FRAMES = 200;
const MAX_SIDE = 16384;
const MAX_PIXELS = 80000000;
const PAD = 16;

const $ = id => document.getElementById(id);
const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round1 = v => Math.round(v * 10) / 10;
const round2 = v => Math.round(v * 100) / 100;
const trimNum = v => String(Number(Number(v).toFixed(2)));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const DEMO_LINK = 'https://x.com/demo_creator/status/1834567890123456789';

const SCENARIOS = {
  normal:   { ok: true,  video: { id: '1834567890123456789', title: '如何用 5 分钟做出高转化落地页 · 完整拆解', author: 'demo_creator', durationSec: 60,   width: 1920, height: 1080 } },
  vertical: { ok: true,  video: { id: '1834567890123456790', title: '竖屏 30 秒：手工咖啡拉花全过程',               author: 'coffee_lab',   durationSec: 30,   width: 1080, height: 1920 } },
  long:     { ok: true,  video: { id: '1834567890123456791', title: '产品设计系统公开课（完整回放）',               author: 'design_class', durationSec: 3725, width: 1280, height: 720  } },
  vlong:    { ok: true,  video: { id: '1834567890123456792', title: '竖屏直播回放：手作木工全过程',               author: 'craft_live',   durationSec: 3725, width: 1080, height: 1920 } },
  novideo:  { ok: false, code: 'E-04' },
  private:  { ok: false, code: 'E-03' },
  timeout:  { ok: false, code: 'E-06' }
};

const ERRORS = {
  'E-01': { title: '请输入完整的 X 视频链接（示例：https://x.com/用户名/status/帖子ID）', desc: '', retry: false },
  'E-02': { title: '当前仅支持 X（x.com / twitter.com）平台的视频链接', desc: '请更换为 X 平台公开帖子的视频链接。', retry: false },
  'E-03': { title: '无法访问该帖子', desc: '可能已被删除、设为私密或仅关注者可见。请更换公开帖子链接。', retry: false },
  'E-04': { title: '该帖子不包含可截取的视频', desc: '当前帖子仅有图片、文字或其他内容，请更换包含视频的帖子链接。', retry: false },
  'E-05': { title: '该视频需要登录或受地区/年龄限制', desc: '无法截取受限内容，请更换可直接观看的公开视频链接。', retry: false },
  'E-06': { title: '解析超时', desc: '请检查网络连接后重试。', retry: true },
  'E-07': { title: '操作过于频繁', desc: '请稍后再试（建议等待 1 分钟）。', retry: true },
  'E-08': { title: '无法读取视频时长', desc: '暂时无法按频次截取，请更换链接或重试。', retry: true },
  'E-09': { title: '视频时长超出支持范围', desc: '当前仅支持 1 秒至 2 小时（7200 秒）的视频。', retry: false },
  'E-14': { title: '输出图片过大', desc: '请减少列数或帧数后重试。', retry: false },
  'E-15': { title: '导出失败', desc: '可能是图片过大或内存不足。请降低单元宽度/帧数，或改用 JPEG。', retry: true }
};

const ICONS = {
  film: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>',
  alert: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.7 19a1.6 1.6 0 0 0 1.4 2.4h15.8a1.6 1.6 0 0 0 1.4-2.4L12 3Z"/><path d="M12 9v5"/><circle cx="12" cy="17.3" r=".7" fill="currentColor"/></svg>',
  loader: '<span class="spinner" style="width:22px;height:22px;border-width:3px"></span>'
};

/* ---------------- 状态 ---------------- */
const S = {
  parseState: 'empty',       // empty | parsing | parsed | error
  parseError: null,
  parsed: false,
  video: null,
  mode: 'sec',               // sec | pct
  sec: 5, secLast: 5,
  pct: 10, pctLast: 10,
  tail: true,
  token: 0,
  parseToken: 0,
  samplingTimer: null,
  debounceTimer: null,
  framesState: 'empty',      // empty | sampling | ready | cancelled
  frames: [],
  sampleProgress: { done: 0, total: 0 },
  overLimit: null,           // { count, sug:{value} } | null
  layout: {
    colsMode: 'auto', cols: 4,
    cellW: 480, gap: 8,
    bg: 'dark',
    labelShow: true, labelFmt: 'mmss',
    header: true,
    lastRow: 'left'
  },
  exportCfg: { format: 'png', quality: 0.92, nameEdited: false, nameBase: '' }
};

let exporting = false;
let exportRaf = null;
let exportToken = 0;
let exportPlan = null;

/* ---------------- 工具函数 ---------------- */
function setSwitch(btn, on) {
  btn.classList.toggle('on', !!on);
  btn.setAttribute('aria-checked', on ? 'true' : 'false');
}

function validateLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return { ok: false, err: 'E-01' };
  let u;
  try { u = new URL(v); } catch (e) { return { ok: false, err: 'E-01' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, err: 'E-01' };
  const host = u.hostname.toLowerCase().replace(/^(www\.|mobile\.)/, '');
  if (host !== 'x.com' && host !== 'twitter.com') return { ok: false, err: 'E-02' };
  const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
  if (!m) return { ok: false, err: 'E-01' };
  return { ok: true, normalized: 'https://x.com/' + m[1] + '/status/' + m[2] };
}

function fmtTime(t, tenths, D) {
  const showH = D >= 3600 - 1e-9;
  const pad2 = n => String(n).padStart(2, '0');
  if (tenths) {
    const d = Math.round(t * 10) / 10;
    const h = Math.floor(d / 3600), m = Math.floor((d % 3600) / 60), s = (d - h * 3600 - m * 60).toFixed(1);
    return (showH ? h + ':' : '') + pad2(m) + ':' + s.padStart(4, '0');
  }
  const total = Math.floor(Math.round(t * 10) / 10 + 1e-9);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return showH ? h + ':' + pad2(m) + ':' + pad2(s) : pad2(m) + ':' + pad2(s);
}

function fmtDuration(D) {
  const total = Math.round(D);
  const showH = D >= 3600 - 1e-9;
  const pad2 = n => String(n).padStart(2, '0');
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return showH ? h + ':' + pad2(m) + ':' + pad2(s) : pad2(m) + ':' + pad2(s);
}

function timestampNow() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}

function sanitizeBase(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '')
    .slice(0, 60);
}

/* ---------------- 采样算法（与项目文档 §6 一致） ---------------- */
function computeFrames(D, mode, value, tail) {
  const eps = 1e-9;
  const out = [];
  if (mode === 'sec') {
    const N = Math.max(1, Math.ceil(D / value - eps));
    for (let i = 0; i < N; i++) {
      const t = round2(i * value);
      if (t < D - eps) out.push(t);
    }
  } else {
    const N = Math.floor(100 / value + eps);
    for (let i = 0; i < N; i++) {
      const t = round2(D * i * value / 100);
      if (t < D - eps) out.push(t);
    }
  }
  if (tail && out.length) {
    const last = out[out.length - 1];
    const tEnd = Math.max(0, round2(D - 0.1));
    if (D - last > 0.1 && tEnd > last + eps) out.push(tEnd);
  }
  return out;
}

function getSpec() {
  if (!S.video) return [];
  const val = S.mode === 'sec' ? S.sec : S.pct;
  return computeFrames(S.video.durationSec, S.mode, val, S.tail);
}

function suggestSec(D) {
  let s = Math.max(0.5, Math.ceil((D / (MAX_FRAMES - 1)) / 0.1) * 0.1);
  s = round1(s);
  let guard = 0;
  while (computeFrames(D, 'sec', s, true).length > MAX_FRAMES && s < 3600 && guard++ < 400) s = round1(s + 0.1);
  return { value: s };
}

function suggestPct(D) {
  let p = Math.max(0.5, Math.ceil((100 / (MAX_FRAMES - 1)) / 0.5) * 0.5);
  let guard = 0;
  while (computeFrames(D, 'pct', p, true).length > MAX_FRAMES && p < 50 && guard++ < 120) p = Math.round((p + 0.5) * 10) / 10;
  return { value: p };
}

/* ---------------- 排版计算（与项目文档 §7 一致） ---------------- */
function autoCols(N, layout) {
  if (!S.video || !N) return 1;
  const ar = S.video.height / S.video.width;
  const gap = layout.gap, cw = layout.cellW;
  const ch = Math.round(cw * ar);
  let best = Infinity, bc = 1;
  const maxC = Math.min(12, N);
  for (let c = 1; c <= maxC; c++) {
    const rows = Math.ceil(N / c);
    const W = c * cw + (c - 1) * gap;
    const H = rows * ch + (rows - 1) * gap;
    const d = Math.abs(Math.log((W / H) / 1.6));
    if (d < best - 1e-9) { best = d; bc = c; }
  }
  return bc;
}

function computePlan(N) {
  if (!S.video || !N) return null;
  const L = S.layout;
  const ar = S.video.height / S.video.width;
  const cols = L.colsMode === 'auto' ? autoCols(N, L) : Math.min(L.cols, N);
  const rows = Math.ceil(N / cols);
  const gap = L.gap;
  const cands = [720, 480, 360, 240].filter(w => w <= L.cellW);
  let cellW = L.cellW, cellH = Math.round(L.cellW * ar), headerH = L.header ? Math.round(L.cellW / 6) : 0;
  let W = 0, H = 0, feasible = false, adjusted = false;
  for (let i = 0; i < cands.length; i++) {
    const cw = cands[i];
    const ch = Math.round(cw * ar);
    const hh = L.header ? Math.round(cw / 6) : 0;
    const w = 2 * PAD + cols * cw + (cols - 1) * gap;
    const h = 2 * PAD + hh + rows * ch + (rows - 1) * gap;
    cellW = cw; cellH = ch; headerH = hh; W = w; H = h;
    adjusted = cw !== L.cellW;
    feasible = w <= MAX_SIDE && h <= MAX_SIDE && (w * h) <= MAX_PIXELS;
    if (feasible) break;
  }
  return { N: N, cols: cols, rows: rows, cellW: cellW, cellH: cellH, gap: gap, headerH: headerH, width: W, height: H, pad: PAD, bg: L.bg, adjusted: adjusted, feasible: feasible };
}

function getSpecPlan() {
  if (!S.video) return null;
  const spec = getSpec();
  if (!spec.length || spec.length > MAX_FRAMES) return null;
  return computePlan(spec.length);
}

/* ---------------- 大小估算 ---------------- */
function fmtMB(bytes) {
  const mb = bytes / 1048576;
  if (mb >= 100) return mb.toFixed(0) + ' MB';
  if (mb >= 10) return mb.toFixed(1) + ' MB';
  if (mb >= 1) return mb.toFixed(2) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}
function estimateSize(plan) {
  const px = plan.width * plan.height;
  if (S.exportCfg.format === 'jpeg') {
    return '约 ' + fmtMB(px * (0.07 + 0.12 * S.exportCfg.quality));
  }
  const lo = px * 0.35, hi = px * 0.9;
  const a = lo / 1048576, b = hi / 1048576;
  if (b >= 100) return '约 ' + a.toFixed(0) + '–' + b.toFixed(0) + ' MB';
  return '约 ' + a.toFixed(1) + '–' + b.toFixed(1) + ' MB';
}

/* ---------------- 帧画面模拟 ---------------- */
function frameArt(t, idx, D) {
  const f = D > 0 ? Math.min(1, t / D) : 0;
  const hue = Math.round((205 + idx * 29 + f * 90) % 360);
  const hue2 = (hue + 48) % 360;
  const cx = 60 + ((idx * 53) % 220);
  const cy = 48 + ((idx * 31) % 90);
  const r = 26 + (idx % 5) * 7;
  const r2 = 12 + ((idx * 7) % 22);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">'
    + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
    + '<stop offset="0" stop-color="hsl(' + hue + ',48%,32%)"/>'
    + '<stop offset="0.55" stop-color="hsl(' + hue2 + ',46%,18%)"/>'
    + '<stop offset="1" stop-color="hsl(' + ((hue2 + 30) % 360) + ',50%,9%)"/>'
    + '</linearGradient></defs>'
    + '<rect width="320" height="180" fill="url(#g)"/>'
    + '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="hsla(' + ((hue2 + 70) % 360) + ',70%,70%,0.35)"/>'
    + '<circle cx="' + (320 - cx) + '" cy="' + (180 - cy * 0.8) + '" r="' + r2 + '" fill="hsla(' + hue + ',80%,75%,0.22)"/>'
    + '<path d="M0 180 L' + (40 + (idx % 6) * 10) + ' ' + (110 - (idx % 17)) + ' L' + (120 + (idx % 4) * 10) + ' 150 L' + (200 - (idx % 3) * 10) + ' ' + (95 + (idx % 20)) + ' L320 170 L320 180 Z" fill="rgba(6,10,20,0.55)"/>'
    + '<rect x="14" y="14" width="' + (52 + (idx % 3) * 10) + '" height="6" rx="3" fill="rgba(255,255,255,0.25)"/>'
    + '<text x="160" y="112" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="54" fill="rgba(255,255,255,0.14)">' + String(idx + 1).padStart(2, '0') + '</text>'
    + '</svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function labelText(t, idx) {
  const D = S.video.durationSec;
  if (S.layout.labelFmt === 'idx') {
    return '#' + String(idx + 1).padStart(2, '0') + '  ' + fmtTime(t, false, D);
  }
  return fmtTime(t, S.layout.labelFmt === 'tenths', D);
}

function sheetMeta(N) {
  const D = S.video.durationSec;
  const modeTxt = S.mode === 'sec' ? ('每 ' + trimNum(S.sec) + ' 秒截取') : ('每 ' + trimNum(S.pct) + '% 时长截取');
  return '@' + S.video.author + ' · 时长 ' + fmtDuration(D) + ' · ' + modeTxt + ' · 共 ' + N + ' 帧';
}

/* ---------------- 预览渲染 ---------------- */
function buildSheet(frames, plan) {
  const D = S.video.durationSec;
  const k = Math.min(1, 320 / plan.cellW);
  const padP = Math.max(2, Math.round(plan.pad * k));
  const gapP = plan.gap === 0 ? 0 : Math.max(1, Math.round(plan.gap * k));
  const cellWp = Math.max(24, Math.round(plan.cellW * k));
  const cellHp = Math.max(24, Math.round(plan.cellH * k));
  const dark = plan.bg !== 'light';
  const sheet = el('div', 'sheet');
  sheet.style.width = (padP * 2 + plan.cols * cellWp + (plan.cols - 1) * gapP) + 'px';
  sheet.style.padding = padP + 'px';
  sheet.style.background = dark ? '#0F1115' : '#FFFFFF';

  if (S.layout.header) {
    const head = el('div', 'sheet-head');
    head.style.height = Math.max(24, Math.round(plan.headerH * k)) + 'px';
    const title = el('div', 'sheet-title');
    title.textContent = S.video.title;
    title.style.fontSize = Math.max(11, Math.round(Math.round(plan.cellW / 14) * k)) + 'px';
    title.style.color = dark ? '#FFFFFF' : '#111827';
    const meta = el('div', 'sheet-meta');
    meta.textContent = sheetMeta(frames.length);
    meta.style.fontSize = Math.max(9, Math.round(Math.round(plan.cellW / 22) * k)) + 'px';
    meta.style.color = dark ? '#A0A6B1' : '#5A6270';
    head.append(title, meta);
    sheet.appendChild(head);
  }

  const rowsWrap = el('div', 'sheet-rows');
  for (let r = 0; r < plan.rows; r++) {
    const row = el('div', 'prow');
    row.style.height = cellHp + 'px';
    row.style.gap = gapP + 'px';
    row.style.marginBottom = r < plan.rows - 1 ? gapP + 'px' : '0';
    const rowFrames = frames.slice(r * plan.cols, r * plan.cols + plan.cols);
    if (r === plan.rows - 1 && S.layout.lastRow === 'center' && rowFrames.length < plan.cols) {
      row.style.justifyContent = 'center';
    }
    rowFrames.forEach((f, c) => {
      const idx = r * plan.cols + c;
      const cell = el('div', 'cell');
      cell.style.width = cellWp + 'px';
      cell.style.height = cellHp + 'px';
      cell.style.backgroundImage = 'url("' + frameArt(f.t, idx, D) + '")';
      cell.title = '帧 ' + (idx + 1) + ' · ' + fmtTime(f.t, false, D);
      if (S.layout.labelShow) {
        const lab = el('div', 'cell-label');
        const exportFont = clamp(Math.round(plan.cellW / 18), 12, 40);
        const padX = Math.max(4, Math.round(Math.round(plan.cellW / 30) * k));
        lab.style.fontSize = Math.max(8, Math.round(exportFont * k)) + 'px';
        lab.style.padding = '0 ' + padX + 'px ' + Math.max(3, Math.round(padX * 0.9)) + 'px ' + padX + 'px';
        lab.textContent = labelText(f.t, idx);
        cell.appendChild(lab);
      }
      row.appendChild(cell);
    });
    rowsWrap.appendChild(row);
  }
  sheet.appendChild(rowsWrap);
  return sheet;
}

function stateBox(opts) {
  const box = el('div', 'state' + (opts.tone ? ' ' + opts.tone : ''));
  const icon = el('div', 'state-icon');
  icon.innerHTML = opts.loading ? ICONS.loader : (opts.tone === 'error' || opts.tone === 'warn' ? ICONS.alert : ICONS.film);
  const h = el('h3');
  h.textContent = opts.title;
  box.append(icon, h);
  if (opts.desc) { const p = el('p'); p.textContent = opts.desc; box.append(p); }
  if (opts.action) {
    const b = el('button', 'btn primary');
    b.type = 'button';
    b.textContent = opts.action.label;
    b.addEventListener('click', opts.action.onclick);
    box.append(b);
  }
  return box;
}

function buildLoadOverlay() {
  const ov = el('div', 'load-overlay');
  const done = S.sampleProgress.done, total = S.sampleProgress.total;
  const pct = total ? Math.round(done / total * 100) : 0;
  ov.innerHTML = '<div class="load-box">'
    + '<div class="row"><span class="spinner"></span><span>正在截取画面 <span id="loadCount">' + done + '/' + total + '</span></span></div>'
    + '<div class="bar"><i id="loadBar" style="width:' + pct + '%"></i></div>'
    + '<div class="sub">按设定时间点逐帧截取，完成后自动排版预览</div>'
    + '<div class="modal-foot"><button class="btn secondary sm" id="cancelSampleBtn" type="button">取消截取</button></div>'
    + '</div>';
  ov.querySelector('#cancelSampleBtn').addEventListener('click', cancelSampling);
  return ov;
}

function renderPreview() {
  const body = $('previewBody');
  body.innerHTML = '';

  if (S.parseState === 'error') {
    const e = ERRORS[S.parseError] || ERRORS['E-06'];
    const action = e.retry
      ? { label: '重试', onclick: handleParse }
      : { label: '修改链接', onclick: () => { $('linkInput').focus(); $('linkInput').select(); } };
    body.appendChild(stateBox({ tone: 'error', title: e.title, desc: e.desc, action: action }));
    return;
  }

  if (!S.video) {
    if (S.parseState === 'parsing') {
      body.appendChild(stateBox({ loading: true, title: '正在解析视频链接…', desc: '正在读取标题、作者、时长与画面比例' }));
    } else {
      const box = stateBox({ title: '粘贴 X 视频链接，开始生成画面时间轴', desc: '支持 x.com / twitter.com 的公开视频帖子。解析后将按默认参数（每 5 秒截取、补采末尾帧）自动生成预览。' });
      const steps = el('div', 'mini-steps');
      ['① 粘贴链接并解析', '② 调整截取频次', '③ 排版并导出图片'].forEach(t => {
        const s = el('span', 'mini-step'); s.textContent = t; steps.appendChild(s);
      });
      box.appendChild(steps);
      body.appendChild(box);
    }
    return;
  }

  if (S.overLimit) {
    body.appendChild(stateBox({
      tone: 'warn',
      title: '当前设置超出帧数上限',
      desc: '将生成 ' + S.overLimit.count + ' 帧，超过上限 ' + MAX_FRAMES + ' 帧。请在左侧调整参数，或使用建议值快速修正。',
      action: { label: '一键应用建议', onclick: applySuggestion }
    }));
    return;
  }

  if (S.framesState === 'sampling') {
    let content = null;
    if (S.frames.length) {
      const p = computePlan(S.frames.length);
      if (p) content = buildSheet(S.frames, p);
    }
    if (!content) {
      const grid = el('div', 'skel-grid');
      const total = S.sampleProgress.total || 6;
      const n = Math.min(total, 8);
      const k = Math.min(1, 320 / S.layout.cellW);
      const ar = S.video.height / S.video.width;
      const w = clamp(Math.round(S.layout.cellW * k), 140, 220);
      const h = Math.max(84, Math.round(w * ar));
      for (let i = 0; i < n; i++) {
        const c = el('div', 'skel skel-cell');
        c.style.width = w + 'px';
        c.style.height = h + 'px';
        grid.appendChild(c);
      }
      content = grid;
    }
    body.appendChild(content);
    body.appendChild(buildLoadOverlay());
    return;
  }

  if (S.framesState === 'cancelled') {
    body.appendChild(stateBox({
      tone: 'warn',
      title: '已取消本次截取',
      desc: '当前没有可用的预览画面。可点击「重新截取」或调整参数重新生成。',
      action: { label: '重新截取', onclick: startSampling }
    }));
    return;
  }

  if (S.framesState === 'ready' && S.frames.length) {
    const p = computePlan(S.frames.length);
    if (!p) return;
    if (!p.feasible) {
      const warn = el('div', 'inline-warn');
      warn.textContent = '输出尺寸超出上限（' + p.width + ' × ' + p.height + ' px）。请减少列数或帧数后再导出。';
      body.appendChild(warn);
    }
    const wrap = el('div', 'sheet-wrap');
    wrap.appendChild(buildSheet(S.frames, p));
    body.appendChild(wrap);
    return;
  }

  body.appendChild(stateBox({ loading: true, title: '准备截取…', desc: '正在按当前参数生成预览' }));
}

/* ---------------- 配置区渲染 ---------------- */
function renderLinkUI() {
  const parsing = S.parseState === 'parsing';
  const ok = validateLink($('linkInput').value).ok;
  $('linkInput').disabled = parsing;
  $('pasteBtn').disabled = parsing;
  $('parseBtn').disabled = parsing || !ok;
  $('parseBtn').textContent = parsing ? '解析中…' : '解析';
}

function showLinkError(code) {
  const e = ERRORS[code];
  $('linkErrorText').textContent = e ? e.title : '链接格式无效';
  $('linkError').hidden = false;
  $('linkInput').classList.add('invalid');
}
function hideLinkError() {
  $('linkError').hidden = true;
  $('linkInput').classList.remove('invalid');
}

function renderPanesEnabled() {
  const enabled = S.parseState === 'parsed' && !!S.video;
  document.querySelectorAll('.pane-body').forEach(b => b.classList.toggle('is-disabled', !enabled));
  document.querySelectorAll('.pane .hint[data-hint]').forEach(h => {
    h.textContent = enabled ? '' : '解析链接后可用';
    h.style.display = enabled ? 'none' : '';
  });
}

function renderInfo() {
  const slot = $('infoSlot');
  slot.innerHTML = '';
  if (S.parseState === 'empty') { slot.hidden = true; return; }
  slot.hidden = false;

  if (S.parseState === 'parsing') {
    slot.innerHTML = '<div class="info-card">'
      + '<div class="skel" style="width:104px;height:58px;border-radius:7px;flex:none"></div>'
      + '<div style="flex:1;display:flex;flex-direction:column;gap:8px">'
      + '<div class="skel" style="height:12px;width:86%"></div>'
      + '<div class="skel" style="height:12px;width:58%"></div>'
      + '<div class="skel" style="height:10px;width:42%"></div>'
      + '</div></div>';
    return;
  }

  if (S.parseState === 'parsed' && S.video) {
    const v = S.video;
    const card = el('div', 'info-card');
    const cover = el('div', 'info-cover');
    cover.style.backgroundImage = 'url("' + frameArt(0, 0, v.durationSec) + '")';
    const main = el('div', 'info-main');
    const title = el('div', 'info-title');
    title.textContent = v.title;
    title.title = v.title;
    const meta = el('div', 'info-meta');
    const a = el('span'); a.textContent = '@' + v.author;
    const s1 = el('span', 'sep'); s1.textContent = '·';
    const d = el('span'); d.textContent = fmtDuration(v.durationSec);
    const s2 = el('span', 'sep'); s2.textContent = '·';
    const r = el('span'); r.textContent = v.width + '×' + v.height;
    meta.append(a, s1, d, s2, r);
    main.append(title, meta);
    card.append(cover, main);
    slot.appendChild(card);
    return;
  }

  if (S.parseState === 'error') {
    const e = ERRORS[S.parseError] || ERRORS['E-06'];
    const box = el('div', 'info-error');
    const t = el('div', 'err-title'); t.textContent = e.title;
    const d = el('div', 'err-desc'); d.textContent = e.desc;
    box.append(t, d);
    if (e.retry) {
      const b = el('button', 'btn secondary sm');
      b.type = 'button'; b.textContent = '重试';
      b.addEventListener('click', handleParse);
      box.appendChild(b);
    }
    slot.appendChild(box);
  }
}

function syncModeUI() {
  const sec = S.mode === 'sec';
  const val = sec ? S.sec : S.pct;
  document.querySelectorAll('#modeSeg .seg-btn, .seg .seg-btn').forEach(b => {
    const on = b.dataset.mode === S.mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('paramLabel').textContent = sec ? '秒间隔' : '占总时长百分比';
  $('paramUnit').textContent = sec ? '秒' : '%';
  $('paramUnit2').textContent = sec ? '秒' : '%';

  const slider = $('paramSlider'), num = $('paramNumber');
  if (sec) {
    slider.min = '0.5';
    slider.max = String(Math.max(120, Math.ceil(val / 60) * 60));
    slider.step = '0.1';
  } else {
    slider.min = '0.5';
    slider.max = '50';
    slider.step = '0.5';
  }
  slider.value = String(val);
  slider.setAttribute('aria-label', sec ? '秒间隔' : '百分比间隔');
  if (document.activeElement !== num) num.value = trimNum(val);
  num.min = '0.5';
  num.max = sec ? '3600' : '50';
  num.step = sec ? '0.1' : '0.5';
  num.setAttribute('aria-label', sec ? '秒间隔数值' : '百分比间隔数值');

  const presets = $('presets');
  presets.innerHTML = '';
  const list = sec ? [1, 2, 5, 10, 30, 60] : [5, 10, 20, 25];
  list.forEach(v => {
    const b = el('button', 'chip');
    b.type = 'button';
    b.dataset.val = String(v);
    b.textContent = sec ? (v + 's') : (v + '%');
    if (Math.abs(v - val) < 1e-9) b.classList.add('active');
    b.addEventListener('click', () => { setParam(v); updateReadouts(); startSampling(); });
    presets.appendChild(b);
  });
}

function syncPresetActive() {
  const cur = S.mode === 'sec' ? S.sec : S.pct;
  document.querySelectorAll('#presets .chip').forEach(b => {
    b.classList.toggle('active', Math.abs(Number(b.dataset.val) - cur) < 1e-9);
  });
}

function setParam(v) {
  const sec = S.mode === 'sec';
  let val = clamp(Number(v), 0.5, sec ? 3600 : 50);
  val = sec ? round1(val) : Math.round(val * 2) / 2;
  if (!isFinite(val)) val = sec ? S.sec : S.pct;
  if (sec) { S.sec = val; S.secLast = val; } else { S.pct = val; S.pctLast = val; }
  const slider = $('paramSlider'), num = $('paramNumber');
  if (sec) slider.max = String(Math.max(120, Math.ceil(val / 60) * 60));
  slider.value = String(val);
  if (document.activeElement !== num) num.value = trimNum(val);
  syncPresetActive();
}

function shortTimes(spec) {
  if (!spec.length) return '';
  const f = t => trimNum(t) + 's';
  if (spec.length <= 4) return spec.map(f).join(', ');
  return f(spec[0]) + ', ' + f(spec[1]) + ', ' + f(spec[2]) + ' … ' + f(spec[spec.length - 1]);
}

function refreshOverLimit() {
  if (!S.video) { S.overLimit = null; return; }
  const spec = getSpec();
  if (spec.length > MAX_FRAMES) {
    const sug = S.mode === 'sec' ? suggestSec(S.video.durationSec) : suggestPct(S.video.durationSec);
    S.overLimit = { count: spec.length, sug: sug };
  } else {
    S.overLimit = null;
  }
}

function updateReadouts() {
  const spec = getSpec();
  const N = spec.length;
  refreshOverLimit();

  $('estimateFrames').textContent = S.video ? String(N) : '—';
  $('estimateTimes').textContent = S.video ? shortTimes(spec) : '';
  $('statLine').classList.toggle('over', !!S.overLimit);

  setSwitch($('tailSwitch'), S.tail);
  syncPresetActive();

  const wb = $('limitWarn');
  if (S.overLimit) {
    wb.hidden = false;
    const sugTxt = S.mode === 'sec'
      ? ('秒间隔不小于 ' + trimNum(S.overLimit.sug.value) + ' 秒')
      : ('百分比间隔不小于 ' + trimNum(S.overLimit.sug.value) + '%');
    $('warnText').textContent = '当前设置将生成 ' + N + ' 帧，超过上限 ' + MAX_FRAMES + ' 帧。建议' + sugTxt + '。';
  } else {
    wb.hidden = true;
  }

  const sel = $('colsSelect');
  if (sel && sel.options.length) {
    sel.options[0].textContent = (S.video && N) ? ('自动（' + autoCols(N, S.layout) + ' 列）') : '自动';
  }

  refreshFileNameIfAuto();
  renderSummary();
  if (S.video && S.overLimit) renderPreview();
}

function renderLayoutControls() {
  const L = S.layout;
  const spec = getSpec();
  const n = spec.length;
  const sel = $('colsSelect');
  sel.innerHTML = '';
  const oa = document.createElement('option');
  oa.value = 'auto';
  oa.textContent = (S.video && n) ? ('自动（' + autoCols(n, L) + ' 列）') : '自动';
  sel.appendChild(oa);
  for (let i = 1; i <= 12; i++) {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = i + ' 列';
    sel.appendChild(o);
  }
  sel.value = L.colsMode === 'auto' ? 'auto' : String(Math.min(12, L.cols));

  document.querySelectorAll('#cellWChips .chip').forEach(b => b.classList.toggle('active', Number(b.dataset.cellw) === L.cellW));
  document.querySelectorAll('#gapChips .chip').forEach(b => b.classList.toggle('active', Number(b.dataset.gap) === L.gap));
  document.querySelectorAll('#bgChips .chip').forEach(b => b.classList.toggle('active', b.dataset.bg === L.bg));
  document.querySelectorAll('#alignChips .chip').forEach(b => b.classList.toggle('active', b.dataset.align === L.lastRow));

  $('labelFmt').value = L.labelFmt;
  $('labelFmt').disabled = !L.labelShow;
  setSwitch($('labelSwitch'), L.labelShow);
  setSwitch($('headerSwitch'), L.header);
}

function renderSummary() {
  const sum = $('summary'), ms = $('mobileSummary');

  if (!S.video || S.parseState !== 'parsed') {
    sum.innerHTML = '<span>粘贴链接并解析后，自动计算帧数、输出尺寸与大小</span>';
    ms.textContent = '解析链接后计算';
    setActionState(false, false);
    return;
  }

  const spec = getSpec();
  const N = spec.length;
  if (S.overLimit) {
    sum.innerHTML = '<span>共 <b>' + N + '</b> 帧</span><span class="sep">·</span><span class="over">超过 ' + MAX_FRAMES + ' 帧上限，请调整参数或一键应用建议</span>';
    ms.innerHTML = '<b>' + N + '</b> 帧 · 超出 ' + MAX_FRAMES + ' 帧上限，请调整参数';
    setActionState(false, false);
    return;
  }

  const plan = computePlan(N);
  if (!plan) { setActionState(false, false); return; }

  if (!plan.feasible) {
    sum.innerHTML = '<span>共 <b>' + N + '</b> 帧</span><span class="sep">·</span><span class="over">输出尺寸超限（' + plan.width + '×' + plan.height + ' px），请减少列数或帧数</span>';
    ms.textContent = N + ' 帧 · 输出尺寸超限';
    setActionState(true, false);
    return;
  }

  const size = estimateSize(plan);
  sum.innerHTML = '<span>共 <b>' + N + '</b> 帧</span><span class="sep">·</span><span>输出 <b>' + plan.width + ' × ' + plan.height + ' px</b></span><span class="sep">·</span><span>' + size + '</span>'
    + (plan.adjusted ? '<span class="sep">·</span><span class="adjusted" title="超出单边或总像素上限，单元宽度已自动降档">已自动降档至 ' + plan.cellW + ' px/格</span>' : '');
  ms.innerHTML = '<b>' + N + '</b> 帧 · ' + plan.width + '×' + plan.height + ' px · ' + size + (plan.adjusted ? ' · 已降档 ' + plan.cellW + 'px' : '');
  setActionState(true, S.framesState === 'ready' && S.frames.length > 0 && !exporting);
}

function setActionState(canSample, canExport) {
  $('resampleBtn').disabled = !canSample;
  $('exportBtn').disabled = !canExport;
  $('mobileExportBtn').disabled = !canExport;
}

function currentExt() { return S.exportCfg.format === 'jpeg' ? '.jpg' : '.png'; }

function autoBase() {
  if (!S.video) return 'framesheet';
  const author = sanitizeBase((S.video.author || 'unknown').replace(/^@/, '')).replace(/\s+/g, '_') || 'unknown';
  const tag = S.mode === 'sec' ? (trimNum(S.sec) + 's') : (trimNum(S.pct) + 'pct');
  return sanitizeBase('x_' + author + '_' + S.video.id + '_' + tag + '_' + timestampNow());
}

function updateFileNamePreview() {
  const raw = $('fileNameInput').value;
  const base = sanitizeBase(raw) || (S.parsed ? autoBase() : 'framesheet');
  $('fileNameExt').textContent = currentExt();
  $('fileNamePreview').textContent = '最终文件名：' + base + currentExt();
}

function refreshFileNameIfAuto() {
  if (!S.parsed) return;
  const input = $('fileNameInput');
  if (!S.exportCfg.nameEdited && document.activeElement !== input) {
    input.value = autoBase();
  }
  updateFileNamePreview();
}

function renderExportControls() {
  $('formatSelect').value = S.exportCfg.format;
  $('qualityRow').hidden = S.exportCfg.format !== 'jpeg';
  $('qualitySlider').value = String(S.exportCfg.quality);
  $('qualityVal').textContent = S.exportCfg.quality.toFixed(2);
  refreshFileNameIfAuto();
}

function renderAll() {
  renderLinkUI();
  renderPanesEnabled();
  renderInfo();
  syncModeUI();
  renderLayoutControls();
  renderExportControls();
  updateReadouts();
  renderPreview();
}

/* ---------------- 截取流程 ---------------- */
function clearSamplingTimer() {
  if (S.samplingTimer) { clearTimeout(S.samplingTimer); S.samplingTimer = null; }
}

function startSampling() {
  clearTimeout(S.debounceTimer);
  S.debounceTimer = null;
  if (!S.video) return;

  clearSamplingTimer();
  S.token++;
  const token = S.token;
  const spec = getSpec();
  if (!spec.length) return;

  if (spec.length > MAX_FRAMES) {
    S.framesState = S.frames.length ? 'ready' : 'empty';
    renderAll();
    return;
  }

  S.framesState = 'sampling';
  S.sampleProgress = { done: 0, total: spec.length };
  renderAll();

  const total = spec.length;
  const batch = Math.max(1, Math.ceil(total / 14));
  const ticks = Math.ceil(total / batch);
  const stepMs = Math.max(26, Math.min(110, Math.round(1500 / ticks)));
  let done = 0;

  const tick = () => {
    if (token !== S.token || S.framesState !== 'sampling') return;
    done = Math.min(total, done + batch);
    S.sampleProgress = { done: done, total: total };
    const c = $('loadCount'), b = $('loadBar');
    if (c) c.textContent = done + '/' + total;
    if (b) b.style.width = Math.round(done / total * 100) + '%';
    if (done >= total) {
      S.frames = spec.map((t, i) => ({ t: t, idx: i }));
      S.framesState = 'ready';
      S.samplingTimer = null;
      renderAll();
    } else {
      S.samplingTimer = setTimeout(tick, stepMs);
    }
  };
  S.samplingTimer = setTimeout(tick, 180);
}

function cancelSampling() {
  if (S.framesState !== 'sampling') return;
  clearSamplingTimer();
  S.token++;
  if (S.frames.length) {
    S.framesState = 'ready';
  } else {
    S.framesState = 'cancelled';
  }
  renderAll();
  toast('已取消本次截取', 'warn');
}

function scheduleSampling() {
  clearTimeout(S.debounceTimer);
  S.debounceTimer = setTimeout(() => {
    S.debounceTimer = null;
    startSampling();
  }, 300);
}

function applySuggestion() {
  if (!S.overLimit) return;
  const v = S.overLimit.sug.value;
  if (S.mode === 'sec') { S.sec = v; S.secLast = v; } else { S.pct = v; S.pctLast = v; }
  S.overLimit = null;
  clearTimeout(S.debounceTimer);
  syncModeUI();
  startSampling();
}

function setMode(m) {
  if (!S.video || S.mode === m) return;
  S.mode = m;
  syncModeUI();
  updateReadouts();
  startSampling();
}

/* ---------------- 解析流程 ---------------- */
let linkTouched = false;

function onLinkInput() {
  const raw = $('linkInput').value;
  const res = validateLink(raw);
  if (!res.ok && (raw.trim() || linkTouched)) {
    showLinkError(res.err);
  } else {
    hideLinkError();
  }
  renderLinkUI();
}

async function handleParse() {
  clearTimeout(S.debounceTimer);
  S.debounceTimer = null;
  clearSamplingTimer();
  S.token++;
  linkTouched = true;

  const raw = $('linkInput').value.trim();
  const res = validateLink(raw);
  if (!res.ok) {
    showLinkError(res.err);
    renderLinkUI();
    return;
  }
  hideLinkError();

  const my = ++S.parseToken;
  S.parseState = 'parsing';
  S.parseError = null;
  S.parsed = false;
  S.video = null;
  S.frames = [];
  S.framesState = 'empty';
  S.overLimit = null;
  S.exportCfg.nameEdited = false;
  renderAll();

  await sleep(950);
  if (my !== S.parseToken) return;

  const sc = SCENARIOS[$('scenario').value] || SCENARIOS.normal;
  if (!sc.ok) {
    S.parseState = 'error';
    S.parseError = sc.code;
    renderAll();
    return;
  }

  S.video = Object.assign({}, sc.video);
  S.parsed = true;
  S.parseState = 'parsed';

  S.mode = 'sec';
  S.sec = 5; S.secLast = 5;
  S.pct = 10; S.pctLast = 10;
  S.tail = true;
  S.frames = [];
  S.framesState = 'empty';

  const spec = computeFrames(S.video.durationSec, 'sec', 5, true);
  if (spec.length > MAX_FRAMES) {
    const sug = suggestSec(S.video.durationSec);
    S.sec = sug.value;
    S.secLast = sug.value;
    setTimeout(() => toast('默认秒间隔已自动调整为 ' + trimNum(sug.value) + ' 秒，以满足 ' + MAX_FRAMES + ' 帧上限', 'warn'), 60);
  }
  renderAll();
  startSampling();
}

/* ---------------- 导出流程 ---------------- */
function openExportModal() {
  $('exportSuccessView').hidden = true;
  $('exportProgressView').hidden = false;
  $('exportBackdrop').hidden = false;
}
function closeExportModal() {
  $('exportBackdrop').hidden = true;
}

function updateExportUI(p, N) {
  const pct = Math.round(p * 100);
  $('exportBar').style.width = pct + '%';
  $('exportPct').textContent = pct + '%';
  const idx = p < 0.55 ? 0 : p < 0.82 ? 1 : 2;
  $('exportStageText').textContent = ['正在截取高清帧', '正在合成大图', '正在编码输出'][idx];
  const rows = document.querySelectorAll('#exportProgressView .stage-row');
  rows.forEach((row, i) => {
    const done = i < idx || p >= 1;
    row.classList.toggle('active', i === idx && p < 1);
    row.classList.toggle('done', done);
    row.querySelector('.dot').textContent = done ? '✓' : '';
    const r = row.querySelector('.r');
    if (i === 0) r.textContent = Math.min(N, Math.max(1, Math.ceil(N * Math.min(1, p / 0.55)))) + '/' + N + ' 帧';
    else if (i === 1) r.textContent = done ? '完成' : (i === idx ? '进行中…' : '');
    else r.textContent = p >= 1 ? '完成' : (i === idx ? (S.exportCfg.format === 'jpeg' ? 'JPEG' : 'PNG') : '');
  });
}

function startExport() {
  if (!S.video || S.overLimit || S.framesState !== 'ready' || exporting) return;
  const plan = computePlan(S.frames.length);
  if (!plan || !plan.feasible) return;

  const N = S.frames.length;
  exporting = true;
  exportToken++;
  const token = exportToken;
  exportPlan = plan;
  $('exportBtn').disabled = true;
  $('mobileExportBtn').disabled = true;
  openExportModal();
  updateExportUI(0, N);
  $('exportCancelBtn').focus();

  const duration = 2600;
  const started = performance.now();
  const tick = now => {
    if (token !== exportToken || !exporting) return;
    const p = Math.min(1, (now - started) / duration);
    updateExportUI(p, N);
    if (p >= 1) {
      finishExport(plan);
      return;
    }
    exportRaf = requestAnimationFrame(tick);
  };
  exportRaf = requestAnimationFrame(tick);
}

function finishExport(plan) {
  exporting = false;
  exportToken++;
  if (exportRaf) { cancelAnimationFrame(exportRaf); exportRaf = null; }

  const ext = S.exportCfg.format === 'jpeg' ? 'jpg' : 'png';
  const base = sanitizeBase($('fileNameInput').value) || autoBase();
  const filename = base + '.' + ext;
  const px = plan.width * plan.height;
  const bytes = S.exportCfg.format === 'jpeg'
    ? px * (0.07 + 0.12 * S.exportCfg.quality)
    : px * 0.45;

  $('resultName').textContent = filename;
  $('resultDims').textContent = plan.width + ' × ' + plan.height + ' px（单元 ' + plan.cellW + ' px' + (plan.adjusted ? '，已自动降档' : '') + '）';
  $('resultSize').textContent = '约 ' + fmtMB(bytes) + ' · ' + S.exportCfg.format.toUpperCase();
  $('exportProgressView').hidden = true;
  $('exportSuccessView').hidden = false;
  $('exportDoneBtn').focus();
  toast('已导出 ' + filename, 'ok');
  renderSummary();
}

function cancelExport() {
  if (!exporting) return;
  exporting = false;
  exportToken++;
  if (exportRaf) { cancelAnimationFrame(exportRaf); exportRaf = null; }
  closeExportModal();
  toast('已取消导出', 'warn');
  renderSummary();
}

/* ---------------- 帮助抽屉 & Toast ---------------- */
function openHelp() {
  $('helpDrawer').classList.add('open');
  $('helpDrawer').setAttribute('aria-hidden', 'false');
  $('drawerBackdrop').classList.add('open');
  $('helpCloseBtn').focus();
}
function closeHelp() {
  $('helpDrawer').classList.remove('open');
  $('helpDrawer').setAttribute('aria-hidden', 'true');
  $('drawerBackdrop').classList.remove('open');
}

function toast(msg, type) {
  const wrap = $('toastWrap');
  const t = el('div', 'toast' + (type ? ' ' + type : ''));
  t.setAttribute('role', 'status');
  const ico = el('span');
  ico.innerHTML = type === 'ok'
    ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
    : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>';
  const span = el('span');
  span.textContent = msg;
  t.append(ico, span);
  wrap.appendChild(t);
  setTimeout(() => {
    t.style.transition = 'opacity .2s, transform .2s';
    t.style.opacity = '0';
    t.style.transform = 'translateY(6px)';
    setTimeout(() => t.remove(), 220);
  }, 3200);
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  const linkInput = $('linkInput');
  linkInput.addEventListener('input', onLinkInput);
  linkInput.addEventListener('blur', () => {
    linkTouched = true;
    if (!validateLink(linkInput.value).ok) showLinkError(validateLink(linkInput.value).err);
    renderLinkUI();
  });
  linkInput.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    linkTouched = true;
    if (validateLink(linkInput.value).ok) {
      if (!linkInput.disabled) handleParse();
    } else {
      showLinkError(validateLink(linkInput.value).err);
      renderLinkUI();
    }
  });
  $('parseBtn').addEventListener('click', handleParse);
  $('pasteBtn').addEventListener('click', async () => {
    let text = '';
    try {
      if (navigator.clipboard && navigator.clipboard.readText) text = (await navigator.clipboard.readText()).trim();
    } catch (e) { text = ''; }
    if (!text) text = DEMO_LINK;
    linkInput.value = text;
    linkTouched = true;
    onLinkInput();
    linkInput.focus();
  });

  $('scenario').addEventListener('change', () => {
    if (S.parseState === 'parsed' || S.parseState === 'error' || S.parseState === 'parsing') {
      toast('演示场景已切换，请重新点击「解析」查看对应效果', 'warn');
    }
  });

  /* 截取设置 */
  document.querySelectorAll('.seg-btn').forEach(b => {
    b.addEventListener('click', () => { if (S.video) setMode(b.dataset.mode); });
  });
  $('paramSlider').addEventListener('input', e => {
    if (!S.video) return;
    setParam(parseFloat(e.target.value));
    updateReadouts();
    scheduleSampling();
  });
  const commitNumber = () => {
    if (!S.video) return;
    const cur = S.mode === 'sec' ? S.sec : S.pct;
    let v = parseFloat($('paramNumber').value);
    if (!isFinite(v)) v = cur;
    setParam(v);
    $('paramNumber').value = trimNum(S.mode === 'sec' ? S.sec : S.pct);
    updateReadouts();
    startSampling();
  };
  $('paramNumber').addEventListener('change', commitNumber);
  $('paramNumber').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); $('paramNumber').blur(); }
  });
  $('tailSwitch').addEventListener('click', () => {
    if (!S.video) return;
    S.tail = !S.tail;
    updateReadouts();
    startSampling();
  });
  $('applySugBtn').addEventListener('click', applySuggestion);

  /* 排版设置 */
  $('colsSelect').addEventListener('change', e => {
    if (!S.video) return;
    const v = e.target.value;
    if (v === 'auto') S.layout.colsMode = 'auto';
    else { S.layout.colsMode = 'manual'; S.layout.cols = Number(v); }
    renderLayoutControls(); renderSummary(); renderPreview();
  });
  $('cellWChips').addEventListener('click', e => {
    const b = e.target.closest('[data-cellw]'); if (!b || !S.video) return;
    S.layout.cellW = Number(b.dataset.cellw);
    renderLayoutControls(); renderSummary(); renderPreview();
  });
  $('gapChips').addEventListener('click', e => {
    const b = e.target.closest('[data-gap]'); if (!b || !S.video) return;
    S.layout.gap = Number(b.dataset.gap);
    renderLayoutControls(); renderSummary(); renderPreview();
  });
  $('bgChips').addEventListener('click', e => {
    const b = e.target.closest('[data-bg]'); if (!b || !S.video) return;
    S.layout.bg = b.dataset.bg;
    renderLayoutControls(); renderSummary(); renderPreview();
  });
  $('alignChips').addEventListener('click', e => {
    const b = e.target.closest('[data-align]'); if (!b || !S.video) return;
    S.layout.lastRow = b.dataset.align;
    renderLayoutControls(); renderSummary(); renderPreview();
  });
  $('labelFmt').addEventListener('change', e => {
    if (!S.video) return;
    S.layout.labelFmt = e.target.value;
    renderLayoutControls(); renderPreview();
  });
  $('labelSwitch').addEventListener('click', () => {
    if (!S.video) return;
    S.layout.labelShow = !S.layout.labelShow;
    renderLayoutControls(); renderPreview();
  });
  $('headerSwitch').addEventListener('click', () => {
    if (!S.video) return;
    S.layout.header = !S.layout.header;
    renderLayoutControls(); renderSummary(); renderPreview();
  });

  /* 导出设置 */
  $('formatSelect').addEventListener('change', e => {
    S.exportCfg.format = e.target.value;
    renderExportControls();
    renderSummary();
  });
  $('qualitySlider').addEventListener('input', e => {
    S.exportCfg.quality = parseFloat(e.target.value);
    $('qualityVal').textContent = S.exportCfg.quality.toFixed(2);
    renderSummary();
  });
  $('fileNameInput').addEventListener('input', () => {
    S.exportCfg.nameEdited = true;
    updateFileNamePreview();
  });
  $('fileNameInput').addEventListener('blur', () => {
    const cleaned = sanitizeBase($('fileNameInput').value);
    if (!cleaned) {
      S.exportCfg.nameEdited = false;
      $('fileNameInput').value = autoBase();
    } else {
      $('fileNameInput').value = cleaned;
    }
    updateFileNamePreview();
  });

  /* 工作区 */
  $('resampleBtn').addEventListener('click', () => { if (S.video) startSampling(); });
  $('exportBtn').addEventListener('click', startExport);
  $('mobileExportBtn').addEventListener('click', startExport);

  /* 导出模态 */
  $('exportCancelBtn').addEventListener('click', cancelExport);
  $('exportDoneBtn').addEventListener('click', closeExportModal);
  $('exportBackdrop').addEventListener('click', e => {
    if (e.target === $('exportBackdrop') && !exporting) closeExportModal();
  });

  /* 帮助抽屉 */
  $('helpBtn').addEventListener('click', openHelp);
  $('helpCloseBtn').addEventListener('click', closeHelp);
  $('drawerBackdrop').addEventListener('click', closeHelp);

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('exportBackdrop').hidden && !exporting) { closeExportModal(); return; }
    if ($('helpDrawer').classList.contains('open')) closeHelp();
  });
}

/* ---------------- 启动 ---------------- */
function init() {
  bindEvents();
  renderAll();
}
init();
