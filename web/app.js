/* 帧序拼图 FrameSheet · M2 MVP 前端脚本
   对接 /api/v1：resolve / jobs(preview|export) / files；布局与采样预览公式与《项目文档》一致 */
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

const ERRORS = {
  'E-01': { title: '请输入完整的 X 视频链接（示例：https://x.com/用户名/status/帖子ID）', retry: false, desc: '示例：https://x.com/用户名/status/帖子ID' },
  'E-02': { title: '当前仅支持 X（x.com / twitter.com）平台的视频链接', retry: false, desc: '请更换为 X 平台公开帖子的视频链接。' },
  'E-03': { title: '无法访问该帖子', retry: false, desc: '可能已被删除、设为私密或仅关注者可见。请更换公开帖子链接。' },
  'E-04': { title: '该帖子不包含可截取的视频', retry: false, desc: '当前帖子仅有图片、文字或其他内容，请更换包含视频的帖子链接。' },
  'E-05': { title: '该视频需要登录或受地区/年龄限制', retry: false, desc: '无法截取受限内容，请更换可直接观看的公开视频链接。' },
  'E-06': { title: '解析超时或解析服务不可用', retry: true, desc: '请检查网络连接后重试。' },
  'E-07': { title: '操作过于频繁', retry: true, desc: '请稍后再试（建议等待 1 分钟）。' },
  'E-08': { title: '无法读取视频时长', retry: true, desc: '暂时无法按频次截取，请更换链接或重试。' },
  'E-09': { title: '视频时长超出支持范围', retry: false, desc: '当前仅支持 1 秒至 2 小时（7200 秒）的视频。' },
  'E-10': { title: '截取参数超出范围或帧数超限', retry: false, desc: '请调整截取参数后重试。' },
  'E-11': { title: '画面截取失败', retry: true, desc: '截取过程出现异常，请重试。' },
  'E-12': { title: '当前视频编码不受支持', retry: false, desc: '请更换视频链接后重试。' },
  'E-13': { title: '预览生成超时', retry: true, desc: '预览生成超时，请重试或减少截取帧数。' },
  'E-14': { title: '输出图片过大', retry: false, desc: '请减少列数或帧数后重试。' },
  'E-15': { title: '导出失败', retry: true, desc: '可能是图片过大或处理异常。请重试，或降低单元宽度/帧数、改用 JPEG。' },
  'E-16': { title: '下载被拦截', retry: true, desc: '请允许本站下载后重试，或在新标签页打开图片后保存。' },
  'E-17': { title: '视频数据已过期', retry: false, desc: '请重新解析链接。' },
  'E-18': { title: '文件大小超出上限', retry: false, desc: '文件超过当前上传上限，可在「设置」中调高上传上限。' },
  'E-19': { title: '不支持的文件格式', retry: false, desc: '仅支持 MP4、MOV、M4V、WebM 格式的本地视频文件。' },
  'E-20': { title: '上传失败或已中断', retry: true, desc: '请检查网络连接后重试。' }
};

const ICONS = {
  film: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>',
  alert: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.7 19a1.6 1.6 0 0 0 1.4 2.4h15.8a1.6 1.6 0 0 0 1.4-2.4L12 3Z"/><path d="M12 9v5"/><circle cx="12" cy="17.3" r=".7" fill="currentColor"/></svg>',
  loader: '<span class="spinner" style="width:22px;height:22px;border-width:3px"></span>'
};

const DEMO_ERROR_LINKS = [
  { id: '1000000000000000004', label: '无视频 E-04' },
  { id: '1000000000000000003', label: '私密/已删除 E-03' },
  { id: '1000000000000000005', label: '需登录 E-05' },
  { id: '1000000000000000006', label: '解析超时 E-06' }
];

/* ---------------- 状态 ---------------- */
const S = {
  health: { resolverMode: '', demoScenarios: [] },
  parseState: 'empty',   // empty | parsing | parsed | error
  parseError: null,
  parsed: false,
  videoRef: null,
  video: null,
  mode: 'sec', sec: 5, secLast: 5, pct: 10, pctLast: 10, tail: true,
  token: 0, parseToken: 0,
  previewPollTimer: null, previewActiveJob: null,
  debounceTimer: null,
  framesState: 'empty',  // empty | sampling | ready | cancelled | failed
  frames: [], failedFrames: [], previewError: null,
  sampleProgress: { done: 0, total: 0 },
  overLimit: null,
  layout: {
    colsMode: 'auto', cols: 4,
    cellW: 480, gap: 8,
    bg: 'dark',
    labelShow: true, labelFmt: 'mmss',
    header: true,
    lastRow: 'left'
  },
  exportCfg: { format: 'png', quality: 0.92, nameEdited: false, nameBase: '' },
  exporting: false, exportToken: 0, exportJobId: null, exportPollTimer: null,
  pendingAllowFailed: false,
  sourceMode: 'x',       // x | local
  local: { uploading: false, percent: 0, name: '', xhr: null },
  settings: null,        // 服务端全局设置（settings 对象）
  settingsMeta: null,    // GET /settings 完整响应（factory / limits / backgroundUrl）
  settingsOpen: false
};
let settingsLastFocus = null;
let settingsDraft = { theme: 'dark', bgFile: null, bgRemove: false, bgPreviewUrl: '' };
const UPLOAD_EXT = ['.mp4', '.mov', '.m4v', '.webm'];
const THEME_KEY = 'framesheet-theme';

let linkTouched = false;

/* ---------------- 基础工具 ---------------- */
function errTitle(code, message) {
  return (ERRORS[code] && ERRORS[code].title) || message || '操作失败';
}
function errDesc(err) {
  if (err && err.message) return err.message;
  if (err && ERRORS[err.code]) return ERRORS[err.code].desc;
  return '请稍后重试。';
}
function setSwitch(btn, on) {
  btn.classList.toggle('on', !!on);
  btn.setAttribute('aria-checked', on ? 'true' : 'false');
}
async function api(method, path, body) {
  let res;
  try {
    res = await fetch('/api/v1' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    const err = new Error('无法连接服务，请确认服务端已启动（npm start）后重试');
    err.code = 'E-06'; err.retryable = true;
    throw err;
  }
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  if (!res.ok) {
    const e = (json && json.error) || {};
    const err = new Error(e.message || ('请求失败（HTTP ' + res.status + '）'));
    err.code = e.code || 'E-15';
    err.status = res.status;
    err.retryable = e.retryable !== undefined ? e.retryable : true;
    err.details = e.details || null;
    err.action = e.action || null;
    throw err;
  }
  return json;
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

const pad2 = n => String(n).padStart(2, '0');
function fmtTime(t, tenths, D) {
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
function fmtDuration(D) {
  const total = Math.round(D);
  const showH = D >= 3600 - 1e-9;
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return showH ? h + ':' + pad2(m) + ':' + pad2(s) : pad2(m) + ':' + pad2(s);
}
function timestampNow() {
  const d = new Date();
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}
function sanitizeBase(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '')
    .slice(0, 60);
}
function fmtMB(bytes) {
  const mb = bytes / 1048576;
  if (mb >= 100) return mb.toFixed(0) + ' MB';
  if (mb >= 10) return mb.toFixed(1) + ' MB';
  if (mb >= 1) return mb.toFixed(2) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}
function fmtBytes(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(2) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

/* ---------------- 采样与排版公式 ---------------- */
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
  return s;
}
function suggestPct(D) {
  let p = Math.max(0.5, Math.ceil((100 / (MAX_FRAMES - 1)) / 0.5) * 0.5);
  let guard = 0;
  while (computeFrames(D, 'pct', p, true).length > MAX_FRAMES && p < 50 && guard++ < 120) p = Math.round((p + 0.5) * 10) / 10;
  return p;
}
function autoCols(N, layout) {
  if (!S.video || !N) return 1;
  const ar = S.video.height / S.video.width;
  const gap = layout.gap, cw = layout.cellW, ch = Math.round(cw * ar);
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
  for (const cw of cands) {
    const ch = Math.round(cw * ar);
    const hh = L.header ? Math.round(cw / 6) : 0;
    const w = 2 * PAD + cols * cw + (cols - 1) * gap;
    const h = 2 * PAD + hh + rows * ch + (rows - 1) * gap;
    cellW = cw; cellH = ch; headerH = hh; W = w; H = h;
    adjusted = cw !== L.cellW;
    feasible = w <= MAX_SIDE && h <= MAX_SIDE && (w * h) <= MAX_PIXELS;
    if (feasible) break;
  }
  return { N, cols, rows, cellW, cellH, headerH, gap, width: W, height: H, pad: PAD, bg: L.bg, adjusted, feasible };
}
function estimateSize(plan) {
  const px = plan.width * plan.height;
  if (S.exportCfg.format === 'jpeg') return '约 ' + fmtMB(px * (0.07 + 0.12 * S.exportCfg.quality));
  const lo = px * 0.35, hi = px * 0.9;
  const a = lo / 1048576, b = hi / 1048576;
  if (b >= 100) return '约 ' + a.toFixed(0) + '–' + b.toFixed(0) + ' MB';
  return '约 ' + a.toFixed(1) + '–' + b.toFixed(1) + ' MB';
}
function labelText(t, idx) {
  const D = S.video.durationSec;
  if (S.layout.labelFmt === 'idx') return '#' + pad2(idx + 1) + '  ' + fmtTime(t, false, D);
  return fmtTime(t, S.layout.labelFmt === 'tenths', D);
}
function sheetMeta(N) {
  const v = S.video;
  const owner = v.source === 'local' ? '本地文件' : ('@' + v.author.handle);
  const modeTxt = S.mode === 'sec' ? ('每 ' + trimNum(S.sec) + ' 秒截取') : ('每 ' + trimNum(S.pct) + '% 时长截取');
  return owner + ' · 时长 ' + fmtDuration(v.durationSec) + ' · ' + modeTxt + ' · 共 ' + N + ' 帧';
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
      if (f.thumbUrl) cell.style.backgroundImage = 'url("' + f.thumbUrl + '")';
      else cell.classList.add('cell-nothumb');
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
  const done = S.sampleProgress.done, total = S.sampleProgress.total || 1;
  const pct = Math.round(done / total * 100);
  ov.innerHTML = '<div class="load-box">'
    + '<div class="row"><span class="spinner"></span><span>正在截取画面 <span id="loadCount">' + done + '/' + total + '</span></span></div>'
    + '<div class="bar"><i id="loadBar" style="width:' + pct + '%"></i></div>'
    + '<div class="sub">按设定时间点逐帧截取，完成后自动排版预览</div>'
    + '<div class="modal-foot"><button class="btn secondary sm" id="cancelSampleBtn" type="button">取消截取</button></div>'
    + '</div>';
  ov.querySelector('#cancelSampleBtn').addEventListener('click', cancelSampling);
  return ov;
}
function updateSamplingOverlayUI() {
  const c = $('loadCount'), b = $('loadBar');
  const done = S.sampleProgress.done, total = S.sampleProgress.total || 1;
  if (c) c.textContent = done + '/' + total;
  if (b) b.style.width = Math.round(done / total * 100) + '%';
}

function renderPreview() {
  const body = $('previewBody');
  body.innerHTML = '';

  if (S.parseState === 'error' && S.parseError) {
    const e = S.parseError;
    const api_ = ERRORS[e.code] || ERRORS['E-06'];
    const retry = e.retryable !== undefined ? e.retryable : api_.retry;
    const action = S.sourceMode === 'local'
      ? { label: '重新选择', onclick: openLocalPicker }
      : (retry
        ? { label: '重试', onclick: handleParse }
        : { label: '修改链接', onclick: () => { $('linkInput').focus(); $('linkInput').select(); } });
    body.appendChild(stateBox({ tone: 'error', title: errTitle(e.code, e.message), desc: errDesc(e), action }));
    return;
  }

  if (!S.video) {
    if (S.parseState === 'parsing') {
      if (S.sourceMode === 'local') {
        const box = stateBox({ loading: true, title: '正在上传本地视频…', desc: '正在上传 ' + S.local.name + '（' + S.local.percent + '%），完成后将自动探测并生成预览' });
        const p = box.querySelector('p');
        if (p) p.id = 'localPreviewDesc';
        body.appendChild(box);
      } else {
        body.appendChild(stateBox({ loading: true, title: '正在解析视频链接…', desc: '正在解析帖子并缓存视频数据，稍候即可生成预览' }));
      }
    } else if (S.sourceMode === 'local') {
      const maxMB = uploadMaxMB();
      const box = stateBox({
        title: '选择或拖拽本地视频文件',
        desc: '支持 MP4 / MOV / M4V / WebM，大小上限 ' + maxMB + ' MB（可在右上角「设置」中调整）。上传完成后将自动探测并生成预览。',
        action: { label: '选择本地视频', onclick: openLocalPicker }
      });
      body.appendChild(box);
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

  if (S.framesState === 'failed' && S.previewError) {
    const e = S.previewError;
    const action = e.code === 'E-17'
      ? { label: '重新解析', onclick: handleParse }
      : { label: '重试', onclick: startSampling };
    body.appendChild(stateBox({ tone: 'error', title: errTitle(e.code, e.message), desc: errDesc(e), action }));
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
    cover.style.backgroundImage = 'url("' + v.coverUrl + '")';
    const main = el('div', 'info-main');
    const title = el('div', 'info-title');
    title.textContent = v.title;
    title.title = v.title;
    const meta = el('div', 'info-meta');
    const isLocal = v.source === 'local';
    const a = el('span'); a.textContent = isLocal ? '本地文件' : ('@' + v.author.handle);
    const s1 = el('span', 'sep'); s1.textContent = '·';
    const d = el('span'); d.textContent = fmtDuration(v.durationSec);
    const s2 = el('span', 'sep'); s2.textContent = '·';
    const r = el('span'); r.textContent = v.width + '×' + v.height;
    meta.append(a, s1, d, s2, r);
    if (v.hasMultipleVideos) { const b = el('span', 'badge'); b.textContent = '主视频'; meta.append(b); }
    main.append(title, meta);
    card.append(cover, main);
    slot.appendChild(card);
    return;
  }

  if (S.parseState === 'error' && S.parseError) {
    const e = S.parseError;
    const box = el('div', 'info-error');
    const t = el('div', 'err-title'); t.textContent = errTitle(e.code, e.message);
    const d = el('div', 'err-desc'); d.textContent = errDesc(e);
    box.append(t, d);
    const canRetry = e.retryable !== undefined ? e.retryable : (ERRORS[e.code] || {}).retry;
    if (S.sourceMode === 'local') {
      const b = el('button', 'btn secondary sm');
      b.type = 'button'; b.textContent = '重新选择';
      b.addEventListener('click', openLocalPicker);
      box.appendChild(b);
    } else if (canRetry) {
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
  document.querySelectorAll('#modeSeg .seg-btn').forEach(b => {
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
    slider.min = '0.5'; slider.max = '50'; slider.step = '0.5';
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
    b.addEventListener('click', () => { if (!S.video) return; setParam(v); updateReadouts(); startSampling(); });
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
    S.overLimit = { count: spec.length, sug: { value: sug } };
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
    o.value = String(i); o.textContent = i + ' 列';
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
  setActionState(true, S.framesState === 'ready' && S.frames.length > 0 && !S.exporting);
}
function setActionState(canSample, canExport) {
  $('resampleBtn').disabled = !canSample;
  $('exportBtn').disabled = !canExport;
  $('mobileExportBtn').disabled = !canExport;
}

function currentExt() { return S.exportCfg.format === 'jpeg' ? '.jpg' : '.png'; }
function autoBase() {
  if (!S.video) return 'framesheet';
  const handle = (S.video.author && S.video.author.handle) ? S.video.author.handle : 'unknown';
  const author = sanitizeBase(handle.replace(/^@/, '')).replace(/\s+/g, '_') || 'unknown';
  const tag = S.mode === 'sec' ? (trimNum(S.sec) + 's') : (trimNum(S.pct) + 'pct');
  return sanitizeBase('x_' + author + '_' + S.video.videoId + '_' + tag + '_' + timestampNow());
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
  if (!S.exportCfg.nameEdited && document.activeElement !== input) input.value = autoBase();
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
  renderLocalUI();
  renderPanesEnabled();
  renderInfo();
  syncModeUI();
  renderLayoutControls();
  renderExportControls();
  updateReadouts();
  renderPreview();
}

/* ---------------- 解析流程 ---------------- */
function clearPreviewState() {
  if (S.previewPollTimer) { clearTimeout(S.previewPollTimer); S.previewPollTimer = null; }
  S.frames = []; S.failedFrames = []; S.framesState = 'empty'; S.previewError = null; S.overLimit = null;
  S.sampleProgress = { done: 0, total: 0 };
  S.previewActiveJob = null;
}
function cancelActivePreview() {
  if (S.previewPollTimer) { clearTimeout(S.previewPollTimer); S.previewPollTimer = null; }
  S.token++;
  const active = S.previewActiveJob;
  S.previewActiveJob = null;
  if (active) api('DELETE', '/jobs/' + active).catch(() => {});
}

function onLinkInput() {
  const raw = $('linkInput').value;
  const res = validateLink(raw);
  if (!res.ok && (raw.trim() || linkTouched)) showLinkError(res.err);
  else hideLinkError();
  renderLinkUI();
}

async function handleParse() {
  clearTimeout(S.debounceTimer); S.debounceTimer = null;
  cancelActivePreview();
  linkTouched = true;

  const raw = $('linkInput').value.trim();
  const res = validateLink(raw);
  if (!res.ok) { showLinkError(res.err); renderLinkUI(); return; }
  hideLinkError();

  const my = ++S.parseToken;
  clearPreviewState();
  S.parseState = 'parsing';
  S.parseError = null;
  S.parsed = false;
  S.video = null;
  S.videoRef = null;
  S.exportCfg.nameEdited = false;
  renderAll();

  try {
    const data = await api('POST', '/resolve', { url: raw });
    if (my !== S.parseToken) return;
    onVideoResolved(data, 'x');
  } catch (err) {
    if (my !== S.parseToken) return;
    S.parseState = 'error';
    S.parseError = { code: err.code || 'E-06', message: err.message, retryable: err.retryable !== false };
    renderAll();
  }
}

/* ---------------- 本地视频上传 ---------------- */
function uploadMaxMB() {
  return (S.settings && S.settings.uploadMaxMB) ? S.settings.uploadMaxMB : 500;
}
function renderLocalUI() {
  const local = S.sourceMode === 'local';
  document.querySelectorAll('#sourceSeg .seg-btn').forEach(b => {
    const on = b.dataset.source === S.sourceMode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('sourceX').hidden = local;
  $('sourceLocal').hidden = !local;
  $('linkHint').textContent = local ? '本地上传，支持 MP4 / MOV / M4V / WebM' : 'X 链接或本地视频';
  $('uploadLimitText').textContent = uploadMaxMB() + ' MB';
  const uploading = !!(S.local && S.local.xhr);
  $('localDrop').hidden = uploading;
  $('localUploadPanel').hidden = !uploading;
  if (uploading) {
    $('localUploadName').textContent = S.local.name || '视频';
    $('localUploadPct').textContent = S.local.percent + '%';
    $('localUploadBar').style.width = S.local.percent + '%';
    $('localUploadSub').textContent = '正在上传本地视频（' + S.local.percent + '%）…';
  }
  const showErr = local && S.parseState === 'error' && S.parseError;
  if (showErr) {
    $('localErrorText').textContent = errTitle(S.parseError.code, S.parseError.message) + '：' + errDesc(S.parseError);
    $('localError').hidden = false;
  } else {
    $('localError').hidden = true;
  }
}
function updateUploadUI() {
  const uploading = !!(S.local && S.local.xhr);
  $('localUploadPct').textContent = S.local.percent + '%';
  $('localUploadBar').style.width = S.local.percent + '%';
  $('localUploadSub').textContent = '正在上传本地视频（' + S.local.percent + '%）…';
  const p = $('localPreviewDesc');
  if (p) p.textContent = '正在上传 ' + S.local.name + '（' + S.local.percent + '%），完成后将自动探测并生成预览';
  void uploading;
}
function openLocalPicker() {
  if (S.local && S.local.xhr) return;
  $('localFileInput').click();
}
function cancelLocalUpload(silent) {
  if (!S.local || !S.local.xhr) return;
  const xhr = S.local.xhr;
  S.parseToken++;
  S.local.xhr = null;
  S.local.uploading = false;
  try { xhr.abort(); } catch (e) { /* ignore */ }
  S.parseState = S.video ? 'parsed' : 'empty';
  S.parseError = null;
  renderAll();
  if (!silent) toast('已取消上传', 'warn');
}
function failLocal(err) {
  S.local.uploading = false;
  S.local.xhr = null;
  S.parseState = 'error';
  S.parseError = { code: err.code || 'E-20', message: err.message || '', retryable: err.retryable !== false };
  renderAll();
}
function startLocalUpload(file) {
  if (!file) return;
  clearTimeout(S.debounceTimer); S.debounceTimer = null;
  if (S.local && S.local.xhr) {
    S.parseToken++;
    try { S.local.xhr.abort(); } catch (e) { /* ignore */ }
    S.local.xhr = null;
    S.local.uploading = false;
  }
  cancelActivePreview();
  S.parseToken++;
  const my = S.parseToken;
  clearPreviewState();
  S.video = null; S.videoRef = null; S.parsed = false;
  S.exportCfg.nameEdited = false;
  S.parseError = null;

  const name = file.name || '本地视频.mp4';
  const ext = (name.lastIndexOf('.') >= 0 ? name.slice(name.lastIndexOf('.')).toLowerCase() : '');
  if (!UPLOAD_EXT.includes(ext)) {
    S.parseState = 'error';
    S.parseError = { code: 'E-19', message: '仅支持 MP4、MOV、M4V、WebM 格式的本地视频文件', retryable: false };
    renderAll();
    return;
  }
  const maxBytes = uploadMaxMB() * 1024 * 1024;
  if (file.size === 0) {
    S.parseState = 'error';
    S.parseError = { code: 'E-20', message: '文件为空，请重新选择视频文件', retryable: false };
    renderAll();
    return;
  }
  if (file.size > maxBytes) {
    const sizeMB = (file.size / 1048576).toFixed(1);
    S.parseState = 'error';
    S.parseError = {
      code: 'E-18',
      message: '文件大小 ' + sizeMB + ' MB 超过当前上限 ' + uploadMaxMB() + ' MB，可在右上角「设置」中调高上传上限',
      retryable: false
    };
    renderAll();
    return;
  }

  S.parseState = 'parsing';
  S.local.uploading = true;
  S.local.percent = 0;
  S.local.name = name;
  renderAll();

  const xhr = new XMLHttpRequest();
  S.local.xhr = xhr;
  xhr.open('POST', '/api/v1/local/upload', true);
  xhr.setRequestHeader('X-File-Name', encodeURIComponent(name));
  xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
  xhr.timeout = 0;
  xhr.upload.onprogress = e => {
    if (my !== S.parseToken || !S.local.xhr) return;
    if (e.lengthComputable) {
      S.local.percent = Math.min(99, Math.round(e.loaded / e.total * 100));
      updateUploadUI();
    }
  };
  xhr.onload = () => {
    if (my !== S.parseToken) return;
    S.local.xhr = null;
    S.local.uploading = false;
    let json = null;
    try { json = JSON.parse(xhr.responseText); } catch (e) { json = null; }
    if (xhr.status >= 200 && xhr.status < 300 && json && json.videoRef) {
      S.local.percent = 100;
      onVideoResolved(json, 'local');
    } else {
      const e = (json && json.error) || {};
      failLocal({ code: e.code || 'E-20', message: e.message || ('上传失败（HTTP ' + xhr.status + '）'), retryable: e.retryable !== undefined ? e.retryable : true });
    }
  };
  xhr.onerror = () => {
    if (my !== S.parseToken) return;
    failLocal({ code: 'E-20', message: '上传失败，请检查网络连接后重试', retryable: true });
  };
  xhr.ontimeout = () => {
    if (my !== S.parseToken) return;
    failLocal({ code: 'E-20', message: '上传超时，请检查网络连接后重试', retryable: true });
  };
  xhr.onabort = () => {
    if (my !== S.parseToken) return;
    S.local.xhr = null;
    S.local.uploading = false;
    S.parseState = S.video ? 'parsed' : 'empty';
    S.parseError = null;
    renderAll();
  };
  xhr.send(file);
}
function onVideoResolved(data, source) {
  cancelActivePreview();
  S.videoRef = data.videoRef;
  S.video = data.video;
  if (!S.video.source) S.video.source = source || 'x';
  S.parsed = true;
  S.parseState = 'parsed';
  S.parseError = null;
  S.local.xhr = null;
  S.local.uploading = false;
  S.local.percent = 100;
  S.frames = []; S.failedFrames = []; S.framesState = 'empty'; S.previewError = null; S.overLimit = null;
  const d = (S.settings && S.settings.defaults && S.settings.defaults.sampling)
    ? S.settings.defaults.sampling
    : { mode: 'seconds', seconds: 5, percent: 10, includeTail: true };
  S.mode = d.mode === 'percent' ? 'pct' : 'sec';
  S.sec = Number(d.seconds) || 5; S.secLast = S.sec;
  S.pct = Number(d.percent) || 10; S.pctLast = S.pct;
  S.tail = d.includeTail !== false;
  const spec = getSpec();
  if (spec.length > MAX_FRAMES) {
    if (S.mode === 'sec') {
      const sug = suggestSec(S.video.durationSec);
      S.sec = sug; S.secLast = sug;
      setTimeout(() => toast('默认秒间隔已自动调整为 ' + trimNum(sug) + ' 秒，以满足 ' + MAX_FRAMES + ' 帧上限', 'warn'), 30);
    } else {
      const sug = suggestPct(S.video.durationSec);
      S.pct = sug; S.pctLast = sug;
      setTimeout(() => toast('默认百分比间隔已自动调整为 ' + trimNum(sug) + '%，以满足 ' + MAX_FRAMES + ' 帧上限', 'warn'), 30);
    }
  }
  renderAll();
  startSampling();
}
function switchSource(mode) {
  if (mode === S.sourceMode) return;
  if (S.sourceMode === 'local' && S.local && S.local.xhr) cancelLocalUpload(true);
  S.sourceMode = mode;
  hideLinkError();
  if (S.parseState === 'error') { S.parseState = 'empty'; S.parseError = null; }
  renderAll();
}

/* ---------------- 预览截取（真实任务） ---------------- */
function applyPreviewDone(job) {
  const r = job.result || {};
  const frames = Array.isArray(r.frames) ? r.frames : [];
  S.frames = frames;
  S.failedFrames = Array.isArray(r.failed) ? r.failed : [];
  S.framesState = 'ready';
  S.previewError = null;
  S.sampleProgress = { done: frames.length, total: frames.length };
  renderAll();
  if (S.failedFrames.length) toast('有 ' + S.failedFrames.length + ' 帧截取失败，已用占位图代替', 'warn');
}
function applyPreviewFailure(err) {
  S.framesState = 'failed';
  S.previewError = { code: err.code || 'E-11', message: err.message || '', retryable: err.retryable !== false };
  renderAll();
}

function startSampling() {
  clearTimeout(S.debounceTimer); S.debounceTimer = null;
  if (!S.video) return;
  if (S.previewPollTimer) { clearTimeout(S.previewPollTimer); S.previewPollTimer = null; }
  S.token++;
  const token = S.token;
  const oldJob = S.previewActiveJob;
  S.previewActiveJob = null;
  if (oldJob) api('DELETE', '/jobs/' + oldJob).catch(() => {});

  const spec = getSpec();
  const N = spec.length;
  refreshOverLimit();
  if (S.overLimit) {
    S.framesState = S.frames.length ? 'ready' : 'empty';
    S.previewError = null;
    renderAll();
    return;
  }
  if (!N) return;

  S.framesState = 'sampling';
  S.previewError = null;
  S.sampleProgress = { done: 0, total: N };
  renderAll();

  const sample = { mode: S.mode === 'sec' ? 'seconds' : 'percent', value: S.mode === 'sec' ? S.sec : S.pct, includeTail: S.tail };
  api('POST', '/jobs/preview', { videoRef: S.videoRef, sample }).then(job => {
    if (token !== S.token) { api('DELETE', '/jobs/' + job.jobId).catch(() => {}); return; }
    if (job.state === 'done') { S.previewActiveJob = null; applyPreviewDone(job); return; }
    if (job.state === 'failed') { S.previewActiveJob = null; applyPreviewFailure(job.error || { code: 'E-11' }); return; }
    S.previewActiveJob = job.jobId;
    S.sampleProgress = { done: job.progress.done, total: job.progress.total };
    updateSamplingOverlayUI();
    pollPreview(job.jobId, token);
  }).catch(err => {
    if (token !== S.token) return;
    S.previewActiveJob = null;
    if (S.framesState === 'sampling') applyPreviewFailure({ code: err.code || 'E-11', message: err.message, retryable: err.retryable !== false });
  });
}

function pollPreview(jobId, token) {
  S.previewPollTimer = setTimeout(() => {
    S.previewPollTimer = null;
    if (token !== S.token) return;
    api('GET', '/jobs/' + jobId).then(job => {
      if (token !== S.token) return;
      if (job.state === 'queued' || job.state === 'running') {
        S.sampleProgress = { done: job.progress.done, total: job.progress.total };
        updateSamplingOverlayUI();
        pollPreview(jobId, token);
        return;
      }
      if (S.previewActiveJob === jobId) S.previewActiveJob = null;
      if (job.state === 'done') applyPreviewDone(job);
      else if (job.state === 'failed') applyPreviewFailure(job.error || { code: 'E-11' });
      else if (job.state === 'cancelled') {
        if (S.framesState === 'sampling') { S.framesState = S.frames.length ? 'ready' : 'cancelled'; renderAll(); }
      }
    }).catch(err => {
      if (token !== S.token) return;
      if (S.previewActiveJob === jobId) S.previewActiveJob = null;
      if (S.framesState === 'sampling') applyPreviewFailure({ code: err.code || 'E-13', message: err.message, retryable: true });
    });
  }, 220);
}

function cancelSampling() {
  if (S.framesState !== 'sampling') return;
  cancelActivePreview();
  if (S.frames.length) S.framesState = 'ready';
  else S.framesState = 'cancelled';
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

/* ---------------- 导出（真实任务） ---------------- */
let exportLastFocus = null;
let drawerLastFocus = null;
function getFocusable(root) {
  return Array.from(root.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'))
    .filter(el => el.offsetParent !== null);
}
function openExportModal() {
  if ($('exportBackdrop').hidden) exportLastFocus = document.activeElement;
  $('exportSuccessView').hidden = true;
  $('exportFailView').hidden = true;
  $('exportProgressView').hidden = false;
  $('exportBackdrop').hidden = false;
}
function closeExportModal() {
  $('exportBackdrop').hidden = true;
  S.pendingAllowFailed = false;
  let el = exportLastFocus;
  exportLastFocus = null;
  if (!el || el === document.body || !el.isConnected || typeof el.focus !== 'function') el = $('exportBtn');
  if (el && el.isConnected && typeof el.focus === 'function') { try { el.focus(); } catch (e) { /* ignore */ } }
}

function updateExportUI(percent, done, total, stage) {
  const pct = clamp(Math.round(percent), 0, 100);
  $('exportBar').style.width = pct + '%';
  $('exportPct').textContent = pct + '%';
  const idx = stage === 'frames' ? 0 : stage === 'compose' ? 1 : 2;
  $('exportStageText').textContent = ['正在截取高清帧', '正在合成大图', '正在编码输出'][idx];
  const rows = document.querySelectorAll('#exportProgressView .stage-row');
  rows.forEach((row, i) => {
    const doneRow = i < idx;
    row.classList.toggle('active', i === idx && pct < 100);
    row.classList.toggle('done', doneRow);
    row.querySelector('.dot').textContent = doneRow ? '✓' : '';
    const r = row.querySelector('.r');
    if (i === 0) r.textContent = (done || 0) + '/' + (total || 0) + ' 帧';
    else if (i === 1) r.textContent = i < idx ? '完成' : (i === idx ? '进行中…' : '');
    else r.textContent = i < idx ? '完成' : (i === idx ? (S.exportCfg.format === 'jpeg' ? 'JPEG' : 'PNG') : '');
  });
}
function updateExportFromJob(job) {
  const p = job.progress || { done: 0, total: S.frames.length, percent: 0, stage: 'frames' };
  updateExportUI(p.percent, p.done, p.total, p.stage);
}
function clearExportTimers() {
  if (S.exportPollTimer) { clearTimeout(S.exportPollTimer); S.exportPollTimer = null; }
}
function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function finishExportFromJob(job) {
  clearExportTimers();
  S.exporting = false; S.exportToken++; S.exportJobId = null; S.pendingAllowFailed = false;
  const res = job.result;
  $('resultName').textContent = res.filename;
  $('resultDims').textContent = res.width + ' × ' + res.height + ' px（单元 ' + res.cellWidth + ' px' + (res.adjusted ? '，已自动降档' : '') + '）';
  $('resultSize').textContent = fmtBytes(res.bytes) + ' · ' + res.format.toUpperCase() + (res.format === 'jpeg' ? ' · 质量 ' + S.exportCfg.quality.toFixed(2) : '');
  $('openResultLink').href = res.downloadUrl;
  $('exportProgressView').hidden = true;
  $('exportFailView').hidden = true;
  $('exportSuccessView').hidden = false;
  $('exportDoneBtn').focus();
  triggerDownload(res.downloadUrl, res.filename);
  toast('已导出 ' + res.filename, 'ok');
  renderSummary();
}
function showExportFailure(err) {
  clearExportTimers();
  S.exporting = false; S.exportToken++; S.exportJobId = null;
  const code = err.code || 'E-15';
  const confirmPh = code === 'E-11' && err.action === 'confirm_placeholders';
  S.pendingAllowFailed = confirmPh;
  if (confirmPh) {
    const n = (err.details && Array.isArray(err.details.failedFrames)) ? err.details.failedFrames.length : 0;
    $('exportFailTitle').textContent = '有 ' + n + ' 帧画面截取失败';
    $('exportFailDesc').textContent = '继续导出时，失败画面将以占位格代替（保留时间戳）。是否继续导出？';
    $('exportRetryBtn').textContent = '继续导出（占位）';
    $('exportFailCloseBtn').textContent = '取消';
  } else {
    $('exportFailTitle').textContent = errTitle(code, err.message);
    $('exportFailDesc').textContent = errDesc(err);
    $('exportRetryBtn').textContent = '重试';
    $('exportFailCloseBtn').textContent = '关闭';
  }
  $('exportProgressView').hidden = true;
  $('exportSuccessView').hidden = true;
  $('exportFailView').hidden = false;
  $('exportRetryBtn').focus();
  renderSummary();
}
function failExportFromJob(jobError) {
  showExportFailure(jobError || { code: 'E-15', message: '' });
}
function pollExport(jobId, token) {
  S.exportPollTimer = setTimeout(() => {
    S.exportPollTimer = null;
    if (token !== S.exportToken || !S.exporting) return;
    api('GET', '/jobs/' + jobId).then(job => {
      if (token !== S.exportToken || !S.exporting) return;
      updateExportFromJob(job);
      if (job.state === 'queued' || job.state === 'running') { pollExport(jobId, token); return; }
      if (job.state === 'done') finishExportFromJob(job);
      else if (job.state === 'failed') failExportFromJob(job.error);
      else if (job.state === 'cancelled') { S.exporting = false; S.exportJobId = null; closeExportModal(); renderSummary(); }
    }).catch(err => {
      if (token !== S.exportToken || !S.exporting) return;
      showExportFailure({ code: err.code || 'E-15', message: err.message });
    });
  }, 300);
}

async function startExport(allowFailed = false) {
  if (!S.video || S.overLimit || S.framesState !== 'ready' || S.exporting) return;
  const plan = computePlan(S.frames.length);
  if (!plan || !plan.feasible) return;
  S.pendingAllowFailed = false;

  S.exporting = true;
  S.exportToken++;
  const token = S.exportToken;
  $('exportBtn').disabled = true;
  $('mobileExportBtn').disabled = true;
  openExportModal();
  updateExportUI(0, 0, S.frames.length, 'frames');
  $('exportCancelBtn').focus();

  const sample = { mode: S.mode === 'sec' ? 'seconds' : 'percent', value: S.mode === 'sec' ? S.sec : S.pct, includeTail: S.tail };
  const layout = {
    colsMode: S.layout.colsMode,
    cols: S.layout.colsMode === 'manual' ? S.layout.cols : null,
    cellW: S.layout.cellW,
    gap: S.layout.gap,
    background: S.layout.bg,
    label: { show: S.layout.labelShow, format: S.layout.labelFmt },
    header: S.layout.header,
    lastRowAlign: S.layout.lastRow
  };
  const filenameBase = sanitizeBase($('fileNameInput').value) || autoBase();
  const exportBody = {
    videoRef: S.videoRef, sample, layout,
    export: {
      format: S.exportCfg.format,
      quality: S.exportCfg.format === 'jpeg' ? S.exportCfg.quality : null,
      filenameBase,
      allowFailedFrames: allowFailed === true
    }
  };
  try {
    const job = await api('POST', '/jobs/export', exportBody);
    if (token !== S.exportToken) { api('DELETE', '/jobs/' + job.jobId).catch(() => {}); return; }
    S.exportJobId = job.jobId;
    if (Array.isArray(job.warnings)) job.warnings.forEach(w => toast(w.message || '输出尺寸已自动调整', 'warn'));
    updateExportFromJob(job);
    if (job.state === 'done') finishExportFromJob(job);
    else if (job.state === 'failed') failExportFromJob(job.error);
    else pollExport(job.jobId, token);
  } catch (err) {
    if (token !== S.exportToken) return;
    showExportFailure(err);
  }
}

function cancelExport() {
  if (!S.exporting) return;
  const jobId = S.exportJobId;
  S.exportJobId = null;
  S.pendingAllowFailed = false;
  clearExportTimers();
  S.exporting = false;
  S.exportToken++;
  if (jobId) api('DELETE', '/jobs/' + jobId).catch(() => {});
  closeExportModal();
  toast('已取消导出', 'warn');
  renderSummary();
}

/* ---------------- 演示链接与健康检查 ---------------- */
function renderDemoLinks() {
  const wrap = $('demoLinks'), chips = $('demoChips');
  const h = S.health;
  if (h.resolverMode !== 'demo') { wrap.hidden = true; return; }
  wrap.hidden = false;
  chips.innerHTML = '';
  const items = h.demoScenarios.map(s => ({ label: s.label, url: 'https://x.com/' + s.author + '/status/' + s.id }));
  DEMO_ERROR_LINKS.forEach(e => items.push({ label: e.label, url: 'https://x.com/demo/status/' + e.id }));
  items.forEach(it => {
    const b = el('button', 'chip');
    b.type = 'button';
    b.textContent = it.label;
    b.title = it.url;
    b.addEventListener('click', () => {
      $('linkInput').value = it.url;
      linkTouched = true;
      hideLinkError();
      renderLinkUI();
      handleParse();
    });
    chips.appendChild(b);
  });
}
/* ---------------- 全局设置与主题 ---------------- */
function applyTheme(mode, backgroundUrl) {
  const m = ['dark', 'light', 'custom'].includes(mode) ? mode : 'dark';
  const root = document.documentElement;
  root.setAttribute('data-theme', m);
  if (backgroundUrl) root.style.setProperty('--custom-bg-image', 'url("' + String(backgroundUrl).replace(/"/g, '%22') + '")');
  else root.style.removeProperty('--custom-bg-image');
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify({ theme: m, backgroundUrl: backgroundUrl || '' }));
  } catch (e) { /* ignore */ }
}
function applyDefaultsToControls() {
  if (!S.settings) return;
  const d = S.settings.defaults;
  S.mode = d.sampling.mode === 'percent' ? 'pct' : 'sec';
  S.sec = Number(d.sampling.seconds) || 5; S.secLast = S.sec;
  S.pct = Number(d.sampling.percent) || 10; S.pctLast = S.pct;
  S.tail = d.sampling.includeTail !== false;
  S.layout.cellW = d.layout.cellW;
  S.layout.gap = d.layout.gap;
  S.layout.bg = d.layout.background;
  S.exportCfg.format = d.export.format;
  S.exportCfg.quality = d.export.quality;
}
function applySettingsPayload(payload, { applyControlsIfEmpty = false } = {}) {
  if (!payload || !payload.settings) return;
  S.settings = payload.settings;
  S.settingsMeta = payload;
  applyTheme(payload.settings.theme.mode, payload.backgroundUrl);
  if (applyControlsIfEmpty && !S.parsed && !S.video) applyDefaultsToControls();
  $('uploadLimitText').textContent = uploadMaxMB() + ' MB';
  if (S.settingsOpen) populateSettingsForm(S.settings);
}
async function loadSettings() {
  try {
    const payload = await api('GET', '/settings');
    applySettingsPayload(payload, { applyControlsIfEmpty: true });
    renderAll();
  } catch (e) {
    // 使用前端默认值；服务不可用时 loadHealth 已给出提示
  }
}
function showSettingsError(msg) {
  $('settingsErrorText').textContent = msg;
  $('settingsError').hidden = false;
}
function hideSettingsError() {
  $('settingsError').hidden = true;
}
function updateBgPreview(url) {
  const box = $('customBgPreview');
  if (url) {
    box.style.backgroundImage = 'url("' + String(url).replace(/"/g, '%22') + '")';
    box.classList.add('has-image');
  } else {
    box.style.backgroundImage = '';
    box.classList.remove('has-image');
  }
}
function populateSettingsForm(source) {
  const st = source || S.settings;
  if (!st || !S.settingsMeta) return;
  const lim = S.settingsMeta.limits || { uploadMinMB: 1, uploadHardMaxMB: 4096, themeBackgroundMaxMB: 5 };
  settingsDraft.theme = st.theme.mode;
  settingsDraft.bgFile = null;
  settingsDraft.bgRemove = false;
  settingsDraft.bgPreviewUrl = S.settingsMeta.backgroundUrl || '';
  document.querySelectorAll('.theme-card').forEach(c => {
    const on = c.dataset.themeChoice === st.theme.mode;
    c.classList.toggle('active', on);
    c.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('customBgBox').hidden = st.theme.mode !== 'custom';
  $('setUploadMax').min = String(lim.uploadMinMB);
  $('setUploadMax').max = String(lim.uploadHardMaxMB);
  $('setUploadMax').value = st.uploadMaxMB;
  $('uploadMaxHint').textContent = '默认 500 MB，可调高；当前服务器允许范围 ' + lim.uploadMinMB + '–' + lim.uploadHardMaxMB + ' MB。超过上限的本地视频会在上传前被拦截。';
  $('setSampleMode').value = st.defaults.sampling.mode;
  $('setSampleSeconds').value = trimNum(st.defaults.sampling.seconds);
  $('setSamplePercent').value = trimNum(st.defaults.sampling.percent);
  setSwitch($('setIncludeTail'), st.defaults.sampling.includeTail);
  $('setCellW').value = String(st.defaults.layout.cellW);
  $('setGap').value = String(st.defaults.layout.gap);
  document.querySelectorAll('#settingsDrawer [data-set-bg]').forEach(b => b.classList.toggle('active', b.dataset.setBg === st.defaults.layout.background));
  $('setFormat').value = st.defaults.export.format;
  $('setQuality').value = Number(st.defaults.export.quality).toFixed(2);
  updateBgPreview(settingsDraft.bgPreviewUrl);
  hideSettingsError();
}
function selectThemeDraft(mode) {
  settingsDraft.theme = mode;
  document.querySelectorAll('.theme-card').forEach(c => {
    const on = c.dataset.themeChoice === mode;
    c.classList.toggle('active', on);
    c.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('customBgBox').hidden = mode !== 'custom';
}
function readSettingsForm() {
  const lim = (S.settingsMeta && S.settingsMeta.limits) || { uploadMinMB: 1, uploadHardMaxMB: 4096 };
  const max = Number($('setUploadMax').value);
  if (!Number.isInteger(max) || max < lim.uploadMinMB || max > lim.uploadHardMaxMB) {
    showSettingsError('上传上限需为 ' + lim.uploadMinMB + '–' + lim.uploadHardMaxMB + ' MB 的整数');
    return null;
  }
  const seconds = Number($('setSampleSeconds').value);
  if (!Number.isFinite(seconds) || seconds < 0.5 || seconds > 3600) { showSettingsError('默认秒间隔需在 0.5–3600 秒之间'); return null; }
  const percent = Number($('setSamplePercent').value);
  if (!Number.isFinite(percent) || percent < 0.5 || percent > 50) { showSettingsError('默认百分比需在 0.5%–50% 之间'); return null; }
  const quality = Number($('setQuality').value);
  if (!Number.isFinite(quality) || quality < 0.70 || quality > 0.98) { showSettingsError('默认 JPEG 质量需在 0.70–0.98 之间'); return null; }
  const bgBtn = document.querySelector('#settingsDrawer [data-set-bg].active');
  return {
    theme: { mode: settingsDraft.theme || 'dark' },
    uploadMaxMB: max,
    defaults: {
      sampling: {
        mode: $('setSampleMode').value,
        seconds: Math.round(seconds * 10) / 10,
        percent: Math.round(percent * 2) / 2,
        includeTail: $('setIncludeTail').classList.contains('on')
      },
      layout: { cellW: Number($('setCellW').value), gap: Number($('setGap').value), background: bgBtn ? bgBtn.dataset.setBg : 'dark' },
      export: { format: $('setFormat').value, quality: Math.round(quality * 100) / 100 }
    }
  };
}
function openSettings() {
  if (S.settingsOpen) return;
  settingsLastFocus = document.activeElement;
  if ($('helpDrawer').classList.contains('open')) closeHelp();
  S.settingsOpen = true;
  if (S.settings) populateSettingsForm(S.settings);
  $('settingsDrawer').classList.add('open');
  $('settingsDrawer').setAttribute('aria-hidden', 'false');
  $('settingsBackdrop').classList.add('open');
  $('settingsCloseBtn').focus();
}
function closeSettings() {
  if (!S.settingsOpen) return;
  S.settingsOpen = false;
  $('settingsDrawer').classList.remove('open');
  $('settingsDrawer').setAttribute('aria-hidden', 'true');
  $('settingsBackdrop').classList.remove('open');
  const el = settingsLastFocus || $('settingsBtn');
  settingsLastFocus = null;
  if (el && el.isConnected && typeof el.focus === 'function') { try { el.focus(); } catch (e) { /* ignore */ } }
}
function resetSettingsForm() {
  const f = S.settingsMeta && S.settingsMeta.factory;
  if (!f) return;
  populateSettingsForm(f);
  settingsDraft.bgFile = null;
  settingsDraft.bgRemove = true;
  settingsDraft.bgPreviewUrl = '';
  updateBgPreview('');
}
async function saveSettings() {
  hideSettingsError();
  const st = readSettingsForm();
  if (!st) return;
  const btn = $('settingsSaveBtn');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '保存中…';
  try {
    if (settingsDraft.bgFile) {
      const fd = settingsDraft.bgFile;
      const res = await fetch('/api/v1/settings/background', { method: 'POST', headers: { 'Content-Type': fd.type || 'image/png' }, body: fd });
      let j = null;
      try { j = await res.json(); } catch (e) { j = null; }
      if (!res.ok) {
        const e = (j && j.error) || {};
        const err = new Error(e.message || '底图上传失败'); err.code = e.code || 'E-20';
        throw err;
      }
    } else if (settingsDraft.bgRemove) {
      const res = await fetch('/api/v1/settings/background', { method: 'DELETE' });
      if (!res.ok) {
        let j = null; try { j = await res.json(); } catch (e) { j = null; }
        throw new Error((j && j.error && j.error.message) || '移除底图失败');
      }
    }
    const saved = await api('PUT', '/settings', st);
    applySettingsPayload(saved, { applyControlsIfEmpty: true });
    if (!S.video && !S.parsed) renderAll();
    else { $('uploadLimitText').textContent = uploadMaxMB() + ' MB'; }
    closeSettings();
    toast('设置已保存', 'ok');
  } catch (err) {
    showSettingsError(err.message || '保存失败，请重试');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

async function loadHealth() {
  try {
    const h = await api('GET', '/health');
    S.health = h;
    if (h.resolverMode === 'demo') {
      $('modeBadge').textContent = '演示解析模式';
      renderDemoLinks();
    } else {
      $('modeBadge').textContent = '真实 X 解析';
      $('demoLinks').hidden = true;
    }
  } catch (err) {
    const badge = $('modeBadge');
    badge.title = err.message;
    if (location.protocol === 'file:') {
      badge.textContent = '需通过服务访问';
      const body = $('previewBody');
      if (body) {
        body.innerHTML = '';
        body.appendChild(stateBox({
          tone: 'warn',
          title: '不能直接双击打开这个 HTML 页面',
          desc: 'web/index.html 需要本地服务端支持。请双击项目根目录的 start.bat（Windows 一键启动，会自动打开浏览器并访问 http://127.0.0.1:3000）。若只想看静态交互原型，可直接打开 prototype/index.html。'
        }));
      }
    } else {
      badge.textContent = '服务未连接';
      badge.style.color = '#FCA5A5';
    }
  }
}

/* ---------------- 帮助抽屉 & Toast ---------------- */
function openHelp() {
  if (S.settingsOpen) closeSettings();
  if (S.sourceMode !== 'x') {
    // 帮助抽屉与来源无关，保持当前来源
  }
  drawerLastFocus = document.activeElement;
  $('helpDrawer').classList.add('open');
  $('helpDrawer').setAttribute('aria-hidden', 'false');
  $('drawerBackdrop').classList.add('open');
  $('helpCloseBtn').focus();
}
function closeHelp() {
  $('helpDrawer').classList.remove('open');
  $('helpDrawer').setAttribute('aria-hidden', 'true');
  $('drawerBackdrop').classList.remove('open');
  const el = drawerLastFocus || $('helpBtn');
  drawerLastFocus = null;
  if (el && el.isConnected && typeof el.focus === 'function') { try { el.focus(); } catch (e) { /* ignore */ } }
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
    const r = validateLink(linkInput.value);
    if (!r.ok) showLinkError(r.err);
    renderLinkUI();
  });
  linkInput.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    linkTouched = true;
    const r = validateLink(linkInput.value);
    if (r.ok) { if (!linkInput.disabled) handleParse(); }
    else { showLinkError(r.err); renderLinkUI(); }
  });
  $('parseBtn').addEventListener('click', handleParse);
  $('pasteBtn').addEventListener('click', async () => {
    let text = '';
    try {
      if (navigator.clipboard && navigator.clipboard.readText) text = (await navigator.clipboard.readText()).trim();
    } catch (e) { text = ''; }
    if (!text) {
      const sc = S.health.demoScenarios && S.health.demoScenarios[0];
      if (S.health.resolverMode === 'demo' && sc) text = 'https://x.com/' + sc.author + '/status/' + sc.id;
    }
    if (!text) { toast('未读取到剪贴板内容，请手动粘贴 X 视频链接', 'warn'); linkInput.focus(); return; }
    linkInput.value = text;
    linkTouched = true;
    onLinkInput();
    linkInput.focus();
  });

  /* 截取设置 */
  document.querySelectorAll('#modeSeg .seg-btn').forEach(b => {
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
  $('exportBtn').addEventListener('click', () => { S.pendingAllowFailed = false; startExport(false); });
  $('mobileExportBtn').addEventListener('click', () => { S.pendingAllowFailed = false; startExport(false); });

  /* 导出模态 */
  $('exportCancelBtn').addEventListener('click', cancelExport);
  $('exportDoneBtn').addEventListener('click', closeExportModal);
  $('exportFailCloseBtn').addEventListener('click', closeExportModal);
  $('exportRetryBtn').addEventListener('click', () => {
    if (!S.video || S.framesState !== 'ready' || S.exporting) { closeExportModal(); return; }
    const allow = S.pendingAllowFailed;
    S.pendingAllowFailed = false;
    $('exportSuccessView').hidden = true;
    $('exportFailView').hidden = true;
    $('exportProgressView').hidden = false;
    startExport(allow);
  });
  $('exportBackdrop').addEventListener('click', e => {
    if (e.target === $('exportBackdrop') && !S.exporting) closeExportModal();
  });

  /* 来源切换与本地视频上传 */
  $('sourceSeg').addEventListener('click', e => {
    const b = e.target.closest('.seg-btn');
    if (!b || !b.dataset.source) return;
    switchSource(b.dataset.source);
  });
  const localDrop = $('localDrop');
  localDrop.addEventListener('click', openLocalPicker);
  localDrop.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLocalPicker(); }
  });
  localDrop.addEventListener('dragover', e => { e.preventDefault(); localDrop.classList.add('dragover'); });
  localDrop.addEventListener('dragenter', e => { e.preventDefault(); localDrop.classList.add('dragover'); });
  localDrop.addEventListener('dragleave', e => { e.preventDefault(); localDrop.classList.remove('dragover'); });
  localDrop.addEventListener('drop', e => {
    e.preventDefault();
    localDrop.classList.remove('dragover');
    if (S.local && S.local.xhr) return;
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) startLocalUpload(f);
  });
  $('localFileInput').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) startLocalUpload(f);
  });
  $('localCancelBtn').addEventListener('click', () => cancelLocalUpload(false));

  /* 全局设置抽屉 */
  $('settingsBtn').addEventListener('click', openSettings);
  $('settingsCloseBtn').addEventListener('click', closeSettings);
  $('settingsCancelBtn').addEventListener('click', closeSettings);
  $('settingsBackdrop').addEventListener('click', closeSettings);
  $('settingsResetBtn').addEventListener('click', resetSettingsForm);
  $('settingsSaveBtn').addEventListener('click', saveSettings);
  $('settingsDrawer').addEventListener('click', e => {
    const card = e.target.closest('.theme-card');
    if (card && card.dataset.themeChoice) { selectThemeDraft(card.dataset.themeChoice); hideSettingsError(); return; }
    const bg = e.target.closest('[data-set-bg]');
    if (bg) {
      document.querySelectorAll('#settingsDrawer [data-set-bg]').forEach(b => b.classList.toggle('active', b === bg));
    }
  });
  $('setIncludeTail').addEventListener('click', () => {
    setSwitch($('setIncludeTail'), !$('setIncludeTail').classList.contains('on'));
  });
  $('bgChooseBtn').addEventListener('click', () => $('bgFileInput').click());
  $('bgFileInput').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const lim = (S.settingsMeta && S.settingsMeta.limits) || { themeBackgroundMaxMB: 5 };
    const byExt = /\.(jpe?g|png|webp)$/i.test(f.name || '');
    const byType = ['image/jpeg', 'image/png', 'image/webp'].includes(f.type);
    if (!byExt && !byType) { showSettingsError('底图仅支持 JPG / PNG / WebP 图片'); return; }
    if (f.size > (lim.themeBackgroundMaxMB || 5) * 1024 * 1024) {
      showSettingsError('底图大小超过上限 ' + (lim.themeBackgroundMaxMB || 5) + ' MB');
      return;
    }
    hideSettingsError();
    settingsDraft.bgFile = f;
    settingsDraft.bgRemove = false;
    settingsDraft.bgPreviewUrl = URL.createObjectURL(f);
    updateBgPreview(settingsDraft.bgPreviewUrl);
  });
  $('bgRemoveBtn').addEventListener('click', () => {
    settingsDraft.bgFile = null;
    settingsDraft.bgRemove = true;
    settingsDraft.bgPreviewUrl = '';
    updateBgPreview('');
  });

  /* 帮助抽屉 */
  $('helpBtn').addEventListener('click', openHelp);
  $('helpCloseBtn').addEventListener('click', closeHelp);
  $('drawerBackdrop').addEventListener('click', closeHelp);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!$('exportBackdrop').hidden && !S.exporting) { closeExportModal(); return; }
      if (S.settingsOpen) { closeSettings(); return; }
      if ($('helpDrawer').classList.contains('open')) closeHelp();
      return;
    }
    if (e.key === 'Tab') {
      let container = null;
      if (!$('exportBackdrop').hidden) container = document.querySelector('#exportBackdrop .modal');
      else if (S.settingsOpen) container = $('settingsDrawer');
      else if ($('helpDrawer').classList.contains('open')) container = $('helpDrawer');
      if (!container) return;
      const f = getFocusable(container);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !container.contains(active)) { e.preventDefault(); last.focus(); }
      } else if (active === last || !container.contains(active)) {
        e.preventDefault(); first.focus();
      }
    }
  });
}

/* ---------------- 启动 ---------------- */
function init() {
  bindEvents();
  renderAll();
  loadHealth();
  loadSettings();
}
init();
