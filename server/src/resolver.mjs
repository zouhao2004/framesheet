// 解析适配层：链接规范化 + 演示解析器（demo）+ 真实 X 解析器（x）
// 真实解析说明：X 官方 API 需凭证（匿名调用 401）、官方公开页面为 JS 壳/嵌入接口 403，
// 当前数据源采用可配置的公开解析服务（默认 api.fxtwitter.com，RESOLVER_SOURCE=fx），
// 仅获取公开帖子元数据与视频直链，不绕过登录/私密/地区限制；后续可替换为官方 API 数据源。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONFIG } from './config.mjs';
import { HttpError, newId } from './util.mjs';
import { generateCover, probeVideo } from './media.mjs';
import { fmtDuration } from './sampling.mjs';
import { resolveProxy, maskProxy, createFetch, downloadToFile } from './http.mjs';

// 演示场景：正常视频与错误场景（ID 避免与常见真实帖子冲突）
export const DEMO_SCENARIOS = [
  { id: '1834567890123456789', label: '横屏 60 秒', author: 'demo_creator', title: '如何用 5 分钟做出高转化落地页 · 完整拆解', file: 'clip-60s.mp4' },
  { id: '1834567890123456790', label: '竖屏 30 秒', author: 'coffee_lab', title: '竖屏 30 秒：手工咖啡拉花全过程', file: 'clip-30s-vertical.mp4' },
  { id: '1834567890123456791', label: '超长 1 小时 02 分', author: 'design_class', title: '产品设计系统公开课（完整回放）', file: 'clip-long-3725s.mp4' },
  { id: '1834567890123456792', label: '竖屏超长 1 小时 02 分', author: 'craft_live', title: '竖屏直播回放：手作木工全过程', file: 'clip-vlong-3725s.mp4' }
];

export const DEMO_ERRORS = {
  '1000000000000000003': { code: 'E-03', message: '无法访问该帖子，可能已被删除、设为私密或仅关注者可见。请更换公开帖子链接。' },
  '1000000000000000004': { code: 'E-04', message: '该帖子不包含可截取的视频（仅有图片、文字或其他内容）。请更换包含视频的帖子链接。' },
  '1000000000000000005': { code: 'E-05', message: '该视频需要登录或受地区/年龄限制，无法截取受限内容。请更换可直接观看的公开视频。' },
  '1000000000000000006': { code: 'E-06', message: '解析超时，请检查网络连接后重试。' }
};

const MSG_E03 = '无法访问该帖子，可能已被删除、设为私密或仅关注者可见。请更换公开帖子链接。';
const MSG_E04 = '该帖子不包含可截取的视频（仅有图片、文字或其他内容）。请更换包含视频的帖子链接。';
const MSG_E05 = '该视频需要登录或受地区/年龄限制，无法截取受限内容。请更换可直接观看的公开视频。';

export function parseXUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) throw new HttpError('E-01', '请输入完整的 X 视频链接', { field: 'url' });
  let u;
  try { u = new URL(v); } catch (e) { throw new HttpError('E-01', '请输入完整的 X 视频链接', { field: 'url' }); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError('E-01', '请输入完整的 X 视频链接', { field: 'url' });
  const host = u.hostname.toLowerCase().replace(/^(www\.|mobile\.)/, '');
  if (host !== 'x.com' && host !== 'twitter.com') {
    throw new HttpError('E-02', '当前仅支持 X（x.com / twitter.com）平台的视频链接', { field: 'url' });
  }
  const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
  if (!m) throw new HttpError('E-01', '请输入完整的 X 视频链接（需要包含 /用户名/status/帖子ID）', { field: 'url' });
  return { handle: m[1], id: m[2], canonicalUrl: 'https://x.com/' + m[1] + '/status/' + m[2] };
}

function buildTitle(text, fallback) {
  let t = String(text || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) t = fallback || '未命名视频';
  if (t.length > 120) t = t.slice(0, 119) + '…';
  return t;
}

function parseResFromUrl(url) {
  const m = String(url || '').match(/\/(\d{2,5})x(\d{2,5})\//);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 0, h: 0 };
}

function pickMp4Variant(video, { preferMaxBytes = 100 * 1024 * 1024, maxBytes = 512 * 1024 * 1024 } = {}) {
  const variants = Array.isArray(video.variants) ? video.variants : [];
  const duration = Number(video.duration) || 0;
  let list = variants.filter(v => typeof v.url === 'string'
    && /^https?:\/\//i.test(v.url)
    && /\.mp4(\?|#|$)/i.test(v.url)
    && !/\.m3u8/i.test(v.url)).map(v => {
    const fromUrl = parseResFromUrl(v.url);
    const w = Number(v.width) || fromUrl.w || 0;
    const h = Number(v.height) || fromUrl.h || 0;
    const bitrate = Number(v.bitrate) || 0;
    const estBytes = (bitrate > 0 && duration > 0) ? bitrate * duration / 8 : 0;
    return { url: v.url, bitrate, width: w, height: h, estBytes };
  });
  if (!list.length) {
    if (video.url && /\.mp4(\?|#|$)/i.test(video.url)) {
      return { url: video.url, bitrate: 0, width: video.width || 0, height: video.height || 0, estBytes: 0 };
    }
    return null;
  }
  // 质量策略：优先 ≤1080p，且在软上限内的最高码率；否则在软上限内选最高；再否则选体积最小（保证尽量可下载）
  const byBitrateDesc = (a, b) => (b.bitrate - a.bitrate) || ((b.width * b.height) - (a.width * a.height));
  const withinPrefer = list.filter(v => !v.estBytes || v.estBytes <= preferMaxBytes);
  const pool = withinPrefer.length ? withinPrefer : [list.slice().sort((a, b) => (a.estBytes || a.bitrate) - (b.estBytes || b.bitrate))[0]];
  const hd = pool.filter(v => v.height > 0 && v.height <= 1080);
  const chosen = (hd.length ? hd : pool).slice().sort(byBitrateDesc)[0];
  if (chosen.estBytes && chosen.estBytes > maxBytes) {
    const err = new Error('视频文件预计超过下载大小上限');
    err.tooLarge = true;
    throw err;
  }
  return chosen;
}

export class Resolver {
  constructor({ dataDir, mediaMeta, mode, source }) {
    this.dataDir = dataDir;
    this.mediaMeta = mediaMeta;       // 演示素材文件名 -> probe meta
    this.mode = mode;
    this.source = source || 'fx';
    this.videoRefs = new Map();       // videoRef -> { videoId, file, meta, video, expiresAt }
    this.coversDir = path.join(dataDir, 'covers');
    this.mediaDir = path.join(dataDir, 'media');
    fs.mkdirSync(this.coversDir, { recursive: true });
    fs.mkdirSync(this.mediaDir, { recursive: true });
    this.scenarioById = new Map(DEMO_SCENARIOS.map(s => [s.id, s]));
    if (mode === 'x') {
      const proxy = resolveProxy();
      this.proxyUrl = proxy.url;
      this.proxySource = proxy.source;
      this.fetchFn = createFetch(proxy.url);
    } else {
      // 演示模式不需要出网，避免无谓的代理探测
      this.proxyUrl = null;
      this.proxySource = 'demo';
      this.fetchFn = null;
    }
    this.timeoutMs = Number(process.env.RESOLVER_TIMEOUT_MS || 15000);
    this.downloadTimeoutMs = Number(process.env.RESOLVER_DOWNLOAD_TIMEOUT_MS || 120000);
    this.maxDownloadBytes = Number(process.env.RESOLVER_MAX_BYTES || 512 * 1024 * 1024);
    this.preferMaxBytes = Number(process.env.RESOLVER_PREFER_MAX_BYTES || 40 * 1024 * 1024);
  }

  proxyLabel() {
    return this.proxyUrl ? `${maskProxy(this.proxyUrl)}（${this.proxySource}）` : '直连（未检测到代理）';
  }

  async resolve(rawUrl) {
    const link = parseXUrl(rawUrl);
    if (this.mode === 'demo') return this.resolveDemo(link);
    if (this.mode === 'x') return this.resolveX(link);
    throw new HttpError('E-06', '未知的解析模式（RESOLVER_MODE 仅支持 demo / x）');
  }

  /* ---------------- 演示解析 ---------------- */
  async resolveDemo(link) {
    const err = DEMO_ERRORS[link.id];
    if (err) throw new HttpError(err.code, err.message);
    const sc = this.scenarioById.get(link.id);
    if (!sc) {
      throw new HttpError('E-03', '演示模式下仅支持内置演示链接（当前未配置真实 X 解析服务）。请点击页面上的演示链接进行体验。');
    }
    const meta = this.mediaMeta[sc.file];
    if (!meta) throw new HttpError('E-08', '演示素材缺失，无法读取视频时长');
    const file = path.join(this.dataDir, 'demo', sc.file);
    const coverName = sc.id + '.jpg';
    const coverFile = path.join(this.coversDir, coverName);
    if (!fs.existsSync(coverFile)) await generateCover(file, coverFile, 480, 1);
    return this.issueRef({
      videoId: sc.id, canonicalUrl: link.canonicalUrl, title: sc.title,
      author: { handle: sc.author, displayName: sc.author },
      file, meta, coverName
    });
  }

  /* ---------------- 真实 X 解析（x 模式） ---------------- */
  async resolveX(link) {
    if (this.source !== 'fx') {
      throw new HttpError('E-06', `不支持的解析数据源（RESOLVER_SOURCE=${this.source}），当前支持 fx`);
    }
    const apiUrl = CONFIG.resolverFxBase + '/status/' + link.id;
    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await this.fetchFn(apiUrl, { timeoutMs: this.timeoutMs, headers: { Accept: 'application/json' } });
        break;
      } catch (e) {
        if (attempt === 1) throw new HttpError('E-06', '解析超时或网络异常，请检查网络/代理后重试');
        await new Promise(r => setTimeout(r, 400));
      }
    }
    if (res.status === 404) throw new HttpError('E-03', MSG_E03);
    if (res.status === 401 || res.status === 403) throw new HttpError('E-05', MSG_E05);
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after')) || 60;
      throw new HttpError('E-07', '请求过于频繁，请稍后再试（建议等待 1 分钟）', { retryAfter: ra });
    }
    if (!res.ok) throw new HttpError('E-06', '解析服务暂时不可用（HTTP ' + res.status + '），请稍后重试');
    const rawText = await res.text();
    let data = null;
    try { data = JSON.parse(rawText); } catch (e) { data = null; }
    if (!data) {
      // 数据源对不存在/不可访问的帖子可能返回 HTML 说明页（HTTP 200）
      if (/doesn.?t exist|not found|deleted|unavailable|suspended/i.test(rawText)) throw new HttpError('E-03', MSG_E03);
      throw new HttpError('E-06', '解析返回格式异常，请重试');
    }
    const code = data && data.code;
    if (code === 404) throw new HttpError('E-03', MSG_E03);
    if (code === 401 || code === 403) throw new HttpError('E-05', MSG_E05);
    const tw = data && data.tweet;
    if (code !== 200 || !tw) {
      const msg = (data && data.message) ? String(data.message) : '';
      if (/not found|deleted|suspended|private|protected/i.test(msg)) throw new HttpError('E-03', MSG_E03);
      throw new HttpError('E-06', '无法解析该帖子，请稍后重试' + (msg ? '（' + msg.slice(0, 80) + '）' : ''));
    }
    const videos = (tw.media && Array.isArray(tw.media.videos)) ? tw.media.videos : [];
    if (!videos.length) throw new HttpError('E-04', MSG_E04);
    const primary = videos[0];
    let chosen;
    try {
      chosen = pickMp4Variant(primary, { preferMaxBytes: this.preferMaxBytes, maxBytes: this.maxDownloadBytes });
    } catch (e) {
      if (e && e.tooLarge) throw new HttpError('E-12', '视频文件过大（超过下载大小上限），暂不支持截取，请更换其他帖子');
      throw e;
    }
    if (!chosen || !chosen.url) throw new HttpError('E-12', '当前视频为流媒体（HLS）格式，暂不支持直接截取，请更换其他帖子');

    // 媒体文件缓存：同帖子二次解析复用已下载文件；异常文件重新下载
    const mediaFile = path.join(this.mediaDir, link.id + '.mp4');
    let meta = null;
    if (fs.existsSync(mediaFile) && fs.statSync(mediaFile).size > 0) {
      try { meta = await probeVideo(mediaFile); } catch (e) { try { fs.rmSync(mediaFile, { force: true }); } catch (e2) { /* ignore */ } meta = null; }
    }
    if (!meta) {
      let downloaded = false;
      let lastErrMsg = '';
      for (let attempt = 0; attempt < 3 && !downloaded; attempt++) {
        const tmp = mediaFile + '.' + crypto.randomBytes(4).toString('hex') + '.part';
        try {
          await downloadToFile(this.fetchFn, chosen.url, tmp, {
            timeoutMs: this.downloadTimeoutMs,
            maxBytes: this.maxDownloadBytes,
            headers: { Referer: 'https://x.com/', Accept: '*/*' }
          });
          downloaded = true;
          // 下载成功后立即 probe（在循环内处理，避免临时文件变量超出作用域）
          try {
            meta = await probeVideo(tmp);
          } catch (e) {
            try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* ignore */ }
            throw new HttpError('E-12', '视频编码或封装格式不受支持，无法截取');
          }
          if (!meta || !(meta.width > 0) || !(meta.height > 0) || !(meta.totalFrames > 0)) {
            try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* ignore */ }
            throw new HttpError('E-08', '无法读取视频时长，暂时无法按频次截取');
          }
          try {
            if (fs.existsSync(mediaFile)) fs.rmSync(mediaFile, { force: true });
            fs.renameSync(tmp, mediaFile);
          } catch (e) {
            try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* ignore */ }
            throw new HttpError('E-06', '缓存视频文件失败，请重试');
          }
        } catch (e) {
          if (!downloaded) {
            try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* ignore */ }
            if (e instanceof HttpError) throw e;
            if (e && e.status === 429) throw new HttpError('E-07', '请求过于频繁，请稍后再试（建议等待 1 分钟）', { retryAfter: 60 });
            lastErrMsg = e && e.message ? e.message : '';
            if (attempt < 2) await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
          } else {
            // 已下载但 probe/重命名阶段抛出的 HttpError 直接向上传递
            throw e;
          }
        }
      }
      if (!meta || !downloaded) {
        console.warn('[resolver] video download failed after retries:', lastErrMsg);
        throw new HttpError('E-06', '视频下载失败或超时，请检查网络/代理后重试');
      }
    }
    const D = meta.durationSec;
    if (!(D >= 1) || D > 7200) {
      // 超范围视频不保留本地缓存，避免占用磁盘
      try { if (fs.existsSync(mediaFile)) fs.rmSync(mediaFile, { force: true }); } catch (e) { /* ignore */ }
      throw new HttpError('E-09', `当前仅支持 1 秒至 2 小时（7200 秒）的视频（该视频时长 ${fmtDuration(D)}）`);
    }

    const handle = (tw.author && tw.author.screen_name) ? String(tw.author.screen_name) : link.handle;
    const displayName = (tw.author && tw.author.name) ? String(tw.author.name) : handle;
    const title = buildTitle(tw.text, displayName + ' 的视频');
    const coverName = link.id + '.jpg';
    const coverFile = path.join(this.coversDir, coverName);
    if (!fs.existsSync(coverFile)) {
      try {
        await generateCover(mediaFile, coverFile, 480, Math.min(1, Math.max(0, D / 2)));
      } catch (e) {
        try { await generateCover(mediaFile, coverFile, 480, 0); } catch (e2) { console.warn('[resolver] cover generation failed:', e2.message); }
      }
    }
    return this.issueRef({
      videoId: link.id, canonicalUrl: link.canonicalUrl, title,
      author: { handle, displayName },
      file: mediaFile, meta, coverName,
      hasMultipleVideos: videos.length > 1
    });
  }

  /** 注册本地上传的视频（文件已由上传接口写入并完成 probe） */
  async registerLocalVideo({ file, originalName, meta }) {
    const D = meta.durationSec;
    const videoId = newId('lc');
    const ext = path.extname(originalName || '') || '.mp4';
    let base = path.basename(originalName || '本地视频', ext)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    if (!base) base = '本地视频';
    const coverName = videoId + '.jpg';
    const coverFile = path.join(this.coversDir, coverName);
    try {
      await generateCover(file, coverFile, 480, Math.min(1, Math.max(0, D / 2)));
    } catch (e) {
      try { await generateCover(file, coverFile, 480, 0); } catch (e2) { console.warn('[resolver] local cover generation failed:', e2.message); }
    }
    return this.issueRef({
      videoId,
      canonicalUrl: 'local://' + videoId,
      title: base,
      author: { handle: '本地文件', displayName: '本地文件' },
      file, meta, coverName,
      source: 'local'
    });
  }

  issueRef({ videoId, canonicalUrl, title, author, file, meta, coverName, hasMultipleVideos = false, source = 'x' }) {
    const expiresAt = new Date(Date.now() + CONFIG.ttlMs).toISOString();
    const videoRef = newId('vt');
    const video = {
      videoId,
      source,
      canonicalUrl,
      title,
      author,
      durationSec: Math.round(meta.durationSec * 1000) / 1000,
      width: meta.width,
      height: meta.height,
      aspectRatio: Number((meta.width / meta.height).toFixed(4)),
      coverUrl: '/api/v1/files/covers/' + coverName,
      hasMultipleVideos,
      expiresAt
    };
    this.videoRefs.set(videoRef, { videoId, file, meta, video, expiresAt: Date.parse(expiresAt) });
    return { videoRef, video };
  }

  getVideoRef(videoRef) {
    if (!videoRef || typeof videoRef !== 'string') throw new HttpError('E-17', '视频数据已过期，请重新解析链接');
    const ref = this.videoRefs.get(videoRef);
    if (!ref) throw new HttpError('E-17', '视频数据已过期，请重新解析链接');
    if (Date.now() > ref.expiresAt) {
      this.videoRefs.delete(videoRef);
      throw new HttpError('E-17', '视频数据已过期，请重新解析链接');
    }
    return ref;
  }

  sweep() {
    const now = Date.now();
    for (const [k, v] of Array.from(this.videoRefs.entries())) {
      if (now > v.expiresAt) this.videoRefs.delete(k);
    }
    // 清理未被引用且超过 TTL 的解析视频缓存（演示素材位于 demo/ 不受影响）
    try {
      if (fs.existsSync(this.mediaDir)) {
        const used = new Set(Array.from(this.videoRefs.values()).map(v => v.file));
        for (const f of fs.readdirSync(this.mediaDir)) {
          const p = path.join(this.mediaDir, f);
          if (used.has(p)) continue;
          try {
            const st = fs.statSync(p);
            if (st.isFile() && now - st.mtimeMs > CONFIG.ttlMs) fs.rmSync(p, { force: true });
          } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
  }
}
