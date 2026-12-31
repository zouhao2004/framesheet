// 任务管理：预览/导出任务、进度与取消、临时资源 TTL 清理
import fs from 'node:fs';
import path from 'node:path';
import {
  HttpError, newId, sha1Hex, sanitizeBase, timestampNow, isoNow
} from './util.mjs';
import {
  computeFrames, suggestSec, suggestPct, planLayout, trimNum, MAX_FRAMES
} from './sampling.mjs';
import { extractBatch, extractPerFrameWithRetry, createPlaceholderCell, composeSheet } from './media.mjs';
import { CONFIG } from './config.mjs';

const TTL = CONFIG.ttlMs;

// QA 故障注入：FAIL_FRAMES="1,3"（按输出帧序号强制失败）；生产环境未设置时为空集合
function parseFailSet() {
  const raw = process.env.FAIL_FRAMES || '';
  const set = new Set();
  raw.split(',').map(s => s.trim()).filter(Boolean).forEach(s => {
    const n = Number(s);
    if (Number.isInteger(n) && n >= 0) set.add(n);
  });
  return set;
}
// 容错阈值（项目文档 §6.4 / §7.4）：失败帧 ≤ 3 且 ≤ 10%
function failuresTolerable(failedCount, total) {
  return failedCount <= 3 && failedCount <= total * 0.10;
}

/* ---------------- 入参校验 ---------------- */
function bad(code, message, opts = {}) {
  return new HttpError(code, message, opts);
}

export function validateSample(raw, D) {
  const s = (raw && typeof raw === 'object') ? raw : {};
  const mode = s.mode;
  if (mode !== 'seconds' && mode !== 'percent') {
    throw bad('E-10', '截取模式无效，仅支持按秒间隔（seconds）或按总时长百分比（percent）', { field: 'sample.mode' });
  }
  const isSec = mode === 'seconds';
  const min = 0.5, max = isSec ? 3600 : 50, step = isSec ? 0.1 : 0.5;
  let value = Number(s.value);
  if (!Number.isFinite(value) || value < min || value > max) {
    const sug = isSec ? suggestSec(D) : suggestPct(D);
    throw bad('E-10', `截取参数超出范围（${isSec ? '0.5–3600 秒' : '0.5%–50%'}）`, {
      field: 'sample.value', details: { suggest: { mode, value: sug } }
    });
  }
  value = isSec ? Math.round(value * 10) / 10 : Math.round(value * 2) / 2;
  if (s.includeTail !== undefined && typeof s.includeTail !== 'boolean') {
    throw bad('E-10', 'includeTail 必须为布尔值', { field: 'sample.includeTail' });
  }
  const includeTail = s.includeTail !== false;
  const times = computeFrames(D, mode, value, includeTail);
  if (times.length > MAX_FRAMES) {
    const sug = isSec ? suggestSec(D) : suggestPct(D);
    const hint = isSec ? `秒间隔不小于 ${trimNum(sug)} 秒` : `百分比间隔不小于 ${trimNum(sug)}%`;
    throw bad('E-10', `当前设置将生成 ${times.length} 帧，超过上限 ${MAX_FRAMES} 帧。建议${hint}。`, {
      field: 'sample.value',
      details: { frames: times.length, maxFrames: MAX_FRAMES, suggest: { mode, value: sug } }
    });
  }
  return { mode, value, includeTail, times };
}

export function validateLayout(raw) {
  const l = (raw && typeof raw === 'object') ? raw : {};
  const colsMode = l.colsMode === undefined ? 'auto' : l.colsMode;
  if (colsMode !== 'auto' && colsMode !== 'manual') throw bad('E-10', '列数模式无效', { field: 'layout.colsMode' });
  let cols = null;
  if (colsMode === 'manual') {
    if (!Number.isInteger(l.cols) || l.cols < 1 || l.cols > 12) throw bad('E-10', '手动列数必须为 1–12 的整数', { field: 'layout.cols' });
    cols = l.cols;
  }
  const cellW = l.cellW === undefined ? 480 : l.cellW;
  if (![240, 360, 480, 720].includes(cellW)) throw bad('E-10', '单元宽度仅支持 240 / 360 / 480 / 720 px', { field: 'layout.cellWidth' });
  const gap = l.gap === undefined ? 8 : l.gap;
  if (![0, 8, 16].includes(gap)) throw bad('E-10', '间距仅支持 0 / 8 / 16 px', { field: 'layout.gap' });
  const background = l.background === undefined ? 'dark' : l.background;
  if (background !== 'dark' && background !== 'light') throw bad('E-10', '背景仅支持 dark / light', { field: 'layout.background' });
  const rawLabel = (l.label && typeof l.label === 'object') ? l.label : {};
  const labelShow = rawLabel.show === undefined ? true : rawLabel.show;
  if (typeof labelShow !== 'boolean') throw bad('E-10', 'label.show 必须为布尔值', { field: 'layout.label.show' });
  const labelFmt = rawLabel.format === undefined ? 'mmss' : rawLabel.format;
  if (!['mmss', 'tenths', 'idx'].includes(labelFmt)) throw bad('E-10', '时间戳格式无效', { field: 'layout.label.format' });
  const header = l.header === undefined ? true : l.header;
  if (typeof header !== 'boolean') throw bad('E-10', 'header 必须为布尔值', { field: 'layout.header' });
  const lastRowAlign = l.lastRowAlign === undefined ? 'left' : l.lastRowAlign;
  if (lastRowAlign !== 'left' && lastRowAlign !== 'center') throw bad('E-10', '末行对齐仅支持 left / center', { field: 'layout.lastRowAlign' });
  return {
    colsMode, cols, cellW, gap, background,
    label: { show: labelShow, format: labelFmt },
    header, lastRowAlign
  };
}

function validateExport(raw) {
  const e = (raw && typeof raw === 'object') ? raw : {};
  const format = e.format === undefined ? 'png' : e.format;
  if (format !== 'png' && format !== 'jpeg') throw bad('E-10', '导出格式仅支持 png / jpeg（webp 尚未开放）', { field: 'export.format' });
  let quality = null;
  if (format === 'jpeg') {
    quality = e.quality === undefined || e.quality === null ? 0.92 : Number(e.quality);
    if (!Number.isFinite(quality) || quality < 0.70 || quality > 0.98) throw bad('E-10', 'JPEG 质量需在 0.70–0.98 之间', { field: 'export.quality' });
  }
  const filenameBase = typeof e.filenameBase === 'string' ? sanitizeBase(e.filenameBase) : '';
  const allowFailedFrames = e.allowFailedFrames === true;
  return { format, quality, filenameBase, allowFailedFrames };
}

/* ---------------- 任务管理器 ---------------- */
export class JobManager {
  constructor({ dataDir, resolver }) {
    this.dataDir = dataDir;
    this.resolver = resolver;
    this.jobs = new Map();        // jobId -> entry { job, createdAtMs, expiresAtMs, abort, timer, child }
    this.files = new Map();       // fileId -> { path, filename, contentType, expiresAt }
    this.thumbCache = new Map();  // cacheKey -> { dir, frames, expiresAt }
    this.dirs = {
      thumbs: path.join(dataDir, 'thumbs'),
      cells: path.join(dataDir, 'cells'),
      exports: path.join(dataDir, 'exports')
    };
    for (const d of Object.values(this.dirs)) fs.mkdirSync(d, { recursive: true });
    this.sweepTimer = setInterval(() => this.sweep(), CONFIG.sweepIntervalMs);
    this.sweepTimer.unref?.();
  }

  /* ---------- 公共读取 ---------- */
  publicJob(job) {
    return {
      jobId: job.jobId, type: job.type, state: job.state,
      progress: Object.assign({}, job.progress),
      createdAt: job.createdAt, updatedAt: job.updatedAt, expiresAt: job.expiresAt,
      plan: job.plan, warnings: job.warnings, result: job.result, error: job.error
    };
  }

  getJobEntry(jobId) {
    const entry = this.jobs.get(jobId);
    if (!entry) throw new HttpError('E-17', '任务不存在或已过期', { status: 404 });
    if (Date.now() > entry.expiresAtMs) {
      this.disposeEntry(entry);
      throw new HttpError('E-17', '任务已过期，请重新解析链接后重试');
    }
    return entry;
  }
  getJob(jobId) {
    return this.publicJob(this.getJobEntry(jobId).job);
  }

  cancelJob(jobId) {
    const entry = this.getJobEntry(jobId);
    const job = entry.job;
    if (['done', 'failed', 'cancelled'].includes(job.state)) return this.publicJob(job);
    job.state = 'cancelled';
    job.result = null;
    job.error = null;
    job.updatedAt = isoNow();
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    if (entry.abort) entry.abort.abort();
    if (entry.child) { try { entry.child.kill(); } catch (e) { /* ignore */ } entry.child = null; }
    // 取消后清理中间产物（预览缓存若已完整生成则保留；本任务目录删除）
    if (job.type === 'preview') {
      const cacheKey = entry.cacheKey;
      if (cacheKey && !this.thumbCache.has(cacheKey)) {
        const dir = path.join(this.dirs.thumbs, cacheKey);
        if (dir.startsWith(this.dirs.thumbs)) fs.rm(dir, { recursive: true, force: true }, () => {});
      }
    } else {
      this.removeDir(path.join(this.dirs.cells, jobId));
      this.removeDir(path.join(this.dirs.exports, jobId));
    }
    return this.publicJob(job);
  }

  /* ---------- 并发配额（契约 §6） ---------- */
  checkConcurrency(ip, type) {
    if (!ip) return;
    const limit = type === 'preview' ? CONFIG.rate.previewConcurrent : CONFIG.rate.exportConcurrent;
    if (limit <= 0) return;
    let active = 0;
    for (const e of this.jobs.values()) {
      if (e.ip === ip && e.job.type === type && (e.job.state === 'queued' || e.job.state === 'running') && Date.now() <= e.expiresAtMs) active++;
    }
    if (active >= limit) {
      throw new HttpError('E-07',
        type === 'preview' ? '当前已有预览截取任务在运行，请等待完成或取消后再试' : '当前已有导出任务在运行，请等待完成或取消后再试',
        { retryAfter: 5 });
    }
  }

  /**
   * 统一抽帧入口：优先单遍批量 select；批量失败时回退逐帧 seek（单帧重试 2 次）以识别失败帧。
   * FAIL_FRAMES 环境变量用于 QA 故障注入（强制走逐帧路径并指定失败帧）。
   */
  async runFrameExtraction(entry, ref, times, cellW, cellH, outDir, { format = 'jpg', quality = 2, onProgress = null } = {}) {
    const base = {
      file: ref.file, times, fps: ref.meta.fps, totalFrames: ref.meta.totalFrames,
      cellW, cellH, outDir, format, quality,
      signal: entry.abort.signal,
      onSpawn: cp => { entry.child = cp; },
      onProgress
    };
    const failSet = parseFailSet();
    if (failSet.size > 0) {
      return await extractPerFrameWithRetry(Object.assign({}, base, { failSet }));
    }
    try {
      const r = await extractBatch(base);
      return { files: r.files, failed: [], ms: r.ms };
    } catch (e) {
      if (entry.abort && entry.abort.signal.aborted) throw e;
      console.warn('[extract] batch failed, fallback to per-frame:', e.message);
      return await extractPerFrameWithRetry(Object.assign({}, base, { outDir: path.join(outDir, 'fallback') }));
    }
  }

  /* ---------- 预览任务 ---------- */
  createPreview(body, ip = null) {
    const ref = this.resolver.getVideoRef(body.videoRef);
    const sample = validateSample(body.sample, ref.video.durationSec);
    const total = sample.times.length;
    const cacheKey = sha1Hex([ref.videoId, ref.meta.fps, ref.meta.totalFrames, ref.meta.width, ref.meta.height, sample.mode, sample.value, sample.includeTail].join('|'));

    const now = Date.now();
    const expiresAt = new Date(now + TTL).toISOString();
    const jobId = newId('pv');
    const job = {
      jobId, type: 'preview', state: 'queued',
      progress: { done: 0, total, percent: 0, stage: 'frames' },
      createdAt: isoNow(), updatedAt: isoNow(), expiresAt,
      plan: null, warnings: [], result: null, error: null
    };
    const entry = { job, createdAtMs: now, expiresAtMs: now + TTL, ip, cacheKey };

    const cached = this.thumbCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt && fs.existsSync(cached.dir)) {
      job.state = 'done';
      job.progress = { done: total, total, percent: 100, stage: 'frames' };
      job.result = { frames: cached.frames, failed: cached.failed || [], cached: true };
      job.updatedAt = isoNow();
      this.jobs.set(jobId, entry);
      return this.publicJob(job);
    }

    this.checkConcurrency(ip, 'preview');
    this.jobs.set(jobId, entry);
    setImmediate(() => this.runPreview(entry, ref, sample, cacheKey));
    return this.publicJob(job);
  }

  async runPreview(entry, ref, sample, cacheKey) {
    const job = entry.job;
    if (job.state === 'cancelled') return;
    job.state = 'running';
    job.updatedAt = isoNow();
    entry.abort = new AbortController();
    entry.timer = setTimeout(() => this.failJob(entry, 'E-13', '预览生成超时，请重试或减少截取帧数'), CONFIG.previewTimeoutMs);
    const total = sample.times.length;
    // 契约 §2.6：预览缩略图长边约 640px（横屏 640×H，竖屏 W×640）
    const ratio = ref.video.width / ref.video.height;
    const thumbW = ratio >= 1 ? 640 : Math.max(2, Math.round(640 * ratio));
    const thumbH = Math.max(2, Math.round(thumbW / ratio));
    const outDir = path.join(this.dirs.thumbs, cacheKey);
    try {
      if (fs.existsSync(outDir)) fs.rmSync(outDir, { recursive: true, force: true });
      const res = await this.runFrameExtraction(entry, ref, sample.times, thumbW, thumbH, outDir, {
        format: 'jpg', quality: 3,
        onProgress: (done) => {
          if (job.state !== 'running') return;
          const d = Math.min(total, done);
          job.progress = { done: d, total, percent: Math.round(d / total * 100), stage: 'frames' };
          job.updatedAt = isoNow();
        }
      });
      if (job.state !== 'running') return;
      const failed = res.failed || [];
      if (failed.length > 0 && !failuresTolerable(failed.length, total)) {
        this.failJob(entry, 'E-11', `有 ${failed.length} 帧画面截取失败（超过容错上限），无法生成预览，请重试`, { details: { failedFrames: failed } });
        return;
      }
      const frames = sample.times.map((t, i) => ({
        index: i, t, width: thumbW, height: thumbH,
        thumbUrl: res.files[i] ? ('/api/v1/files/thumbs/' + cacheKey + '/' + path.basename(res.files[i])) : null
      }));
      job.result = { frames, failed, cached: false, spec: { mode: sample.mode, value: sample.value, includeTail: sample.includeTail } };
      job.progress = { done: total, total, percent: 100, stage: 'frames' };
      job.state = 'done';
      job.updatedAt = isoNow();
      this.thumbCache.set(cacheKey, { dir: outDir, frames, failed, expiresAt: Date.now() + TTL });
    } catch (err) {
      if (job.state === 'running') {
        console.error('[preview] failed', job.jobId, err.message);
        this.failJob(entry, 'E-11', '预览截取失败，请重试');
      }
    } finally {
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      entry.child = null;
    }
  }

  /* ---------- 导出任务 ---------- */
  createExport(body, ip = null) {
    const ref = this.resolver.getVideoRef(body.videoRef);
    const sample = validateSample(body.sample, ref.video.durationSec);
    const layout = validateLayout(body.layout);
    const plan = planLayout(sample.times.length, ref.video, layout);
    if (!plan.feasible) {
      throw bad('E-14', `输出尺寸超出上限（${plan.width}×${plan.height} px）。请减少列数或帧数后重试。`, { details: { width: plan.width, height: plan.height } });
    }
    const exp = validateExport(body.export);
    const ext = exp.format === 'jpeg' ? '.jpg' : '.png';
    const author = sanitizeBase(String(ref.video.author.handle || 'unknown')).replace(/\s+/g, '_') || 'unknown';
    const tag = sample.mode === 'seconds' ? trimNum(sample.value) + 's' : trimNum(sample.value) + 'pct';
    const autoBase = sanitizeBase('x_' + author + '_' + ref.video.videoId + '_' + tag + '_' + timestampNow()) || 'framesheet';
    const base = exp.filenameBase || autoBase;
    const filename = base + ext;

    this.checkConcurrency(ip, 'export');
    const now = Date.now();
    const expiresAt = new Date(now + TTL).toISOString();
    const jobId = newId('ex');
    const job = {
      jobId, type: 'export', state: 'queued',
      progress: { done: 0, total: plan.frames, percent: 0, stage: 'frames' },
      createdAt: isoNow(), updatedAt: isoNow(), expiresAt,
      plan, warnings: plan.adjusted ? [{ code: 'W-01', message: `输出尺寸已自动调整为 ${plan.cellWidth} px/格（${plan.width}×${plan.height}）` }] : [],
      result: null, error: null
    };
    const entry = { job, createdAtMs: now, expiresAtMs: now + TTL, ip };
    this.jobs.set(jobId, entry);
    setImmediate(() => this.runExport(entry, ref, sample, layout, plan, exp, filename, ext));
    return this.publicJob(job);
  }

  async runExport(entry, ref, sample, layout, plan, exp, filename, ext) {
    const job = entry.job;
    if (job.state === 'cancelled') return;
    job.state = 'running';
    job.updatedAt = isoNow();
    entry.abort = new AbortController();
    entry.timer = setTimeout(() => this.failJob(entry, 'E-15', '导出超时，请重试或降低单元宽度/帧数，或改用 JPEG'), CONFIG.exportTimeoutMs);
    const N = plan.frames;
    const cellDir = path.join(this.dirs.cells, job.jobId);
    const outDir = path.join(this.dirs.exports, job.jobId);
    const outFile = path.join(outDir, filename);
    try {
      // 1) 截取高清帧（批量失败回退逐帧；失败帧按阈值与 allowFailedFrames 处理）
      const ex = await this.runFrameExtraction(entry, ref, sample.times, plan.cellWidth, plan.cellHeight, cellDir, {
        format: 'jpg', quality: 2,
        onProgress: (done) => {
          if (job.state !== 'running') return;
          const d = Math.min(N, done);
          job.progress = { done: d, total: N, percent: Math.round(d / N * 55), stage: 'frames' };
          job.updatedAt = isoNow();
        }
      });
      if (job.state !== 'running') return;
      const failed = ex.failed || [];
      if (failed.length > 0) {
        if (!failuresTolerable(failed.length, N)) {
          this.failJob(entry, 'E-11', `有 ${failed.length} 帧画面截取失败（超过容错上限），无法导出，请重试`, { details: { failedFrames: failed } });
          return;
        }
        if (!exp.allowFailedFrames) {
          this.failJob(entry, 'E-11', `有 ${failed.length} 帧画面截取失败，继续导出时将以占位格代替`, { details: { failedFrames: failed }, action: 'confirm_placeholders' });
          return;
        }
        // 生成失败帧占位格（背景色 + 居中 !；时间戳由 SVG 叠加层统一绘制）
        for (const f of failed) {
          const ph = path.join(cellDir, 'placeholder_' + f.index + '.jpg');
          await createPlaceholderCell(ph, plan.cellWidth, plan.cellHeight);
          ex.files[f.index] = ph;
        }
      }
      // 2) 合成 + 3) 编码
      job.progress = { done: N, total: N, percent: 58, stage: 'compose' };
      job.updatedAt = isoNow();
      const frames = sample.times.map((t, idx) => ({ t, idx }));
      const composed = await composeSheet({
        plan, frames, cellFiles: ex.files, video: ref.video, sample, layout,
        format: exp.format, quality: exp.quality === null ? 0.92 : exp.quality, outFile,
        onStage: stage => {
          if (job.state !== 'running') return;
          if (stage === 'svg') { job.progress = { done: N, total: N, percent: 62, stage: 'compose' }; }
          else if (stage === 'raster') { job.progress = { done: N, total: N, percent: 85, stage: 'encode' }; }
        }
      });
      if (job.state !== 'running') { fs.rmSync(outDir, { recursive: true, force: true }); return; }
      const fileId = newId('fl');
      const fileExpiresAt = Date.now() + TTL;
      this.files.set(fileId, {
        path: outFile, filename,
        contentType: exp.format === 'jpeg' ? 'image/jpeg' : 'image/png',
        expiresAt: fileExpiresAt
      });
      job.result = {
        downloadUrl: '/api/v1/files/' + fileId,
        filename, format: exp.format,
        width: plan.width, height: plan.height,
        cellWidth: plan.cellWidth, cellHeight: plan.cellHeight,
        cols: plan.cols, rows: plan.rows, adjusted: plan.adjusted,
        bytes: composed.bytes,
        expiresAt: new Date(fileExpiresAt).toISOString()
      };
      job.progress = { done: N, total: N, percent: 100, stage: 'encode' };
      job.state = 'done';
      job.updatedAt = isoNow();
    } catch (err) {
      if (job.state === 'running') {
        console.error('[export] failed', job.jobId, err.message);
        this.failJob(entry, 'E-15', '导出失败，可能是图片过大或处理异常。请重试，或降低单元宽度/帧数、改用 JPEG。');
      }
    } finally {
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      entry.child = null;
      this.removeDir(cellDir);
      if (job.state !== 'done') this.removeDir(outDir);
    }
  }

  failJob(entry, code, message, opts = {}) {
    const job = entry.job;
    if (['done', 'failed', 'cancelled'].includes(job.state)) return;
    job.state = 'failed';
    job.error = new HttpError(code, message, opts).toBody().error;
    job.updatedAt = isoNow();
    if (entry.abort) entry.abort.abort();
    if (entry.child) { try { entry.child.kill(); } catch (e) { /* ignore */ } entry.child = null; }
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    if (job.type === 'export') {
      this.removeDir(path.join(this.dirs.exports, job.jobId));
    } else if (job.type === 'preview' && entry.cacheKey && !this.thumbCache.has(entry.cacheKey)) {
      this.removeDir(path.join(this.dirs.thumbs, entry.cacheKey));
    }
  }

  /* ---------- 文件 ---------- */
  getFile(fileId) {
    const f = this.files.get(fileId);
    if (!f) throw new HttpError('E-17', '文件不存在或已过期，请重新导出', { status: 404 });
    if (Date.now() > f.expiresAt) {
      this.files.delete(fileId);
      fs.rm(f.path, { force: true }, () => {});
      throw new HttpError('E-17', '文件已过期，请重新导出');
    }
    return f;
  }

  /* ---------- 清理 ---------- */
  removeDir(dir) {
    try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  disposeEntry(entry) {
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.abort) { try { entry.abort.abort(); } catch (e) { /* ignore */ } }
    const jobId = entry.job.jobId;
    if (entry.job.type === 'export') {
      this.removeDir(path.join(this.dirs.cells, jobId));
      this.removeDir(path.join(this.dirs.exports, jobId));
    } else if (entry.job.type === 'preview' && entry.cacheKey && !this.thumbCache.has(entry.cacheKey)) {
      this.removeDir(path.join(this.dirs.thumbs, entry.cacheKey));
    }
    this.jobs.delete(jobId);
  }
  sweep() {
    const now = Date.now();
    for (const entry of Array.from(this.jobs.values())) {
      if (now > entry.expiresAtMs) this.disposeEntry(entry);
    }
    for (const [cacheKey, c] of Array.from(this.thumbCache.entries())) {
      if (now > c.expiresAt) {
        this.thumbCache.delete(cacheKey);
        this.removeDir(c.dir);
      }
    }
    for (const [fileId, f] of Array.from(this.files.entries())) {
      if (now > f.expiresAt) {
        this.files.delete(fileId);
        fs.rm(f.path, { force: true }, () => {});
      }
    }
    if (this.resolver.sweep) this.resolver.sweep();
  }
}
