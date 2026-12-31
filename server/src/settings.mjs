// 全局设置：主题、本地上传上限、默认截取/排版/导出参数（持久化到 DATA_DIR/settings.json）
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.mjs';
import { HttpError } from './util.mjs';

export function factorySettings() {
  const hardMax = CONFIG.uploadHardMaxMB;
  const defMax = Math.min(hardMax, Math.max(CONFIG.uploadMinMB, CONFIG.uploadMaxMB));
  return {
    theme: { mode: 'dark' },
    uploadMaxMB: defMax,
    defaults: {
      sampling: { mode: 'seconds', seconds: 5, percent: 10, includeTail: true },
      layout: { cellW: 480, gap: 8, background: 'dark' },
      export: { format: 'png', quality: 0.92 }
    }
  };
}

function bad(message, field) {
  return new HttpError('E-10', message, { field: field || 'settings' });
}

export function validateSettings(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const themeMode = r.theme && r.theme.mode !== undefined ? r.theme.mode : 'dark';
  if (!['dark', 'light', 'custom'].includes(themeMode)) {
    throw bad('主题仅支持 dark / light / custom', 'settings.theme.mode');
  }
  const uploadMaxMB = Number(r.uploadMaxMB);
  if (!Number.isInteger(uploadMaxMB) || uploadMaxMB < CONFIG.uploadMinMB || uploadMaxMB > CONFIG.uploadHardMaxMB) {
    throw bad(`本地上传上限需为 ${CONFIG.uploadMinMB}–${CONFIG.uploadHardMaxMB} MB 的整数`, 'settings.uploadMaxMB');
  }
  const d = (r.defaults && typeof r.defaults === 'object') ? r.defaults : {};
  const s = (d.sampling && typeof d.sampling === 'object') ? d.sampling : {};
  const smMode = s.mode === undefined ? 'seconds' : s.mode;
  if (smMode !== 'seconds' && smMode !== 'percent') throw bad('默认截取模式仅支持 seconds / percent', 'settings.defaults.sampling.mode');
  const seconds = s.seconds === undefined ? 5 : Number(s.seconds);
  if (!Number.isFinite(seconds) || seconds < 0.5 || seconds > 3600) throw bad('默认秒间隔需在 0.5–3600 秒之间', 'settings.defaults.sampling.seconds');
  const percent = s.percent === undefined ? 10 : Number(s.percent);
  if (!Number.isFinite(percent) || percent < 0.5 || percent > 50) throw bad('默认百分比间隔需在 0.5%–50% 之间', 'settings.defaults.sampling.percent');
  const includeTail = s.includeTail === undefined ? true : s.includeTail;
  if (typeof includeTail !== 'boolean') throw bad('默认补采末尾帧需为布尔值', 'settings.defaults.sampling.includeTail');

  const l = (d.layout && typeof d.layout === 'object') ? d.layout : {};
  const cellW = l.cellW === undefined ? 480 : Number(l.cellW);
  if (![240, 360, 480, 720].includes(cellW)) throw bad('默认单元宽度仅支持 240 / 360 / 480 / 720', 'settings.defaults.layout.cellW');
  const gap = l.gap === undefined ? 8 : Number(l.gap);
  if (![0, 8, 16].includes(gap)) throw bad('默认间距仅支持 0 / 8 / 16', 'settings.defaults.layout.gap');
  const bg = l.background === undefined ? 'dark' : l.background;
  if (bg !== 'dark' && bg !== 'light') throw bad('默认排版背景仅支持 dark / light', 'settings.defaults.layout.background');

  const e = (d.export && typeof d.export === 'object') ? d.export : {};
  const format = e.format === undefined ? 'png' : e.format;
  if (format !== 'png' && format !== 'jpeg') throw bad('默认导出格式仅支持 png / jpeg', 'settings.defaults.export.format');
  const quality = e.quality === undefined ? 0.92 : Number(e.quality);
  if (!Number.isFinite(quality) || quality < 0.70 || quality > 0.98) throw bad('默认 JPEG 质量需在 0.70–0.98 之间', 'settings.defaults.export.quality');

  return {
    theme: { mode: themeMode },
    uploadMaxMB,
    defaults: {
      sampling: {
        mode: smMode,
        seconds: Math.round(seconds * 10) / 10,
        percent: Math.round(percent * 2) / 2,
        includeTail
      },
      layout: { cellW, gap, background: bg },
      export: { format, quality: Math.round(quality * 100) / 100 }
    }
  };
}

function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

export class SettingsStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'settings.json');
    this.themeDir = path.join(dataDir, 'theme');
    fs.mkdirSync(this.themeDir, { recursive: true });
    this.data = this.load();
  }
  load() {
    try {
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        return validateSettings(parsed);
      }
    } catch (e) {
      console.warn('[settings] invalid settings.json, fallback to factory defaults:', e.message);
    }
    const f = factorySettings();
    this.save(f);
    return f;
  }
  save(data) {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  get() { return deepClone(this.data); }
  update(raw) {
    // 合并当前设置后整体校验（允许客户端只提交部分字段）
    const cur = this.data;
    const r = (raw && typeof raw === 'object') ? raw : {};
    const merged = {
      theme: Object.assign({}, cur.theme, r.theme && typeof r.theme === 'object' ? r.theme : (r.theme === undefined ? {} : {})),
      uploadMaxMB: r.uploadMaxMB !== undefined ? r.uploadMaxMB : cur.uploadMaxMB,
      defaults: {
        sampling: Object.assign({}, cur.defaults.sampling, r.defaults && r.defaults.sampling ? r.defaults.sampling : {}),
        layout: Object.assign({}, cur.defaults.layout, r.defaults && r.defaults.layout ? r.defaults.layout : {}),
        export: Object.assign({}, cur.defaults.export, r.defaults && r.defaults.export ? r.defaults.export : {})
      }
    };
    const next = validateSettings(merged);
    this.data = next;
    this.save(next);
    return this.get();
  }
  reset() {
    const f = factorySettings();
    this.data = f;
    this.save(f);
    return this.get();
  }
  backgroundUrl() {
    const found = this.findBackground();
    if (!found) return null;
    return '/api/v1/files/theme/background?v=' + Math.round(found.mtimeMs);
  }
  findBackground() {
    if (!fs.existsSync(this.themeDir)) return null;
    for (const ext of ['jpg', 'png', 'webp']) {
      const p = path.join(this.themeDir, 'background.' + ext);
      try {
        const st = fs.statSync(p);
        if (st.isFile()) return { path: p, ext, contentType: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext, mtimeMs: st.mtimeMs };
      } catch (e) { /* ignore */ }
    }
    return null;
  }
  setBackground(buffer, contentType) {
    const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
    const map = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
    const ext = map[ct];
    if (!ext) throw new HttpError('E-19', '底图仅支持 JPG / PNG / WebP 图片');
    if (!buffer || !buffer.length) throw new HttpError('E-20', '上传图片为空，请重试');
    if (buffer.length > CONFIG.themeBackgroundMaxMB * 1024 * 1024) {
      throw new HttpError('E-18', `底图大小超过上限 ${CONFIG.themeBackgroundMaxMB} MB`);
    }
    this.removeBackground();
    fs.writeFileSync(path.join(this.themeDir, 'background.' + ext), buffer);
  }
  removeBackground() {
    if (!fs.existsSync(this.themeDir)) return;
    for (const f of fs.readdirSync(this.themeDir)) {
      if (/^background\.(jpg|png|webp)$/.test(f)) {
        try { fs.rmSync(path.join(this.themeDir, f), { force: true }); } catch (e) { /* ignore */ }
      }
    }
  }
  payload() {
    return {
      settings: this.get(),
      factory: factorySettings(),
      backgroundUrl: this.backgroundUrl(),
      limits: {
        uploadMinMB: CONFIG.uploadMinMB,
        uploadHardMaxMB: CONFIG.uploadHardMaxMB,
        themeBackgroundMaxMB: CONFIG.themeBackgroundMaxMB
      }
    };
  }
}
