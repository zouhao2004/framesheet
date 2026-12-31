// 帧序拼图 FrameSheet · M2 MVP 服务端配置
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

export const CONFIG = {
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3000),
  dataDir: path.resolve(process.env.DATA_DIR || path.join(SERVER_ROOT, 'data')),
  webDir: process.env.WEB_DIR ? path.resolve(process.env.WEB_DIR) : path.join(PROJECT_ROOT, 'web'),
  resolverMode: process.env.RESOLVER_MODE || 'x',
  resolverSource: process.env.RESOLVER_SOURCE || 'fx',
  resolverFxBase: (process.env.RESOLVER_FX_BASE || 'https://api.fxtwitter.com').replace(/\/+$/, ''),
  trustProxy: process.env.TRUST_PROXY === '1',
  rate: {
    resolvePerMin: Number(process.env.RATE_RESOLVE || 10),
    jobsPerMin: Number(process.env.RATE_JOBS || 30),
    previewConcurrent: Number(process.env.MAX_PREVIEW || 2),
    exportConcurrent: Number(process.env.MAX_EXPORT || 1),
    windowMs: 60 * 1000
  },
  // 本地上传与主题底图限制（默认值可被全局设置覆盖；硬上限由环境变量控制）
  uploadMaxMB: Number(process.env.UPLOAD_MAX_MB || 500),
  uploadHardMaxMB: Number(process.env.UPLOAD_HARD_MAX_MB || 4096),
  uploadMinMB: 1,
  uploadAllowedExt: ['.mp4', '.mov', '.m4v', '.webm'],
  themeBackgroundMaxMB: Number(process.env.THEME_BG_MAX_MB || 5),
  // 契约常量
  maxFrames: 200,
  maxSide: 16384,
  maxPixels: 80000000,
  pad: 16,
  ttlMs: Number(process.env.TTL_MS || 30 * 60 * 1000),
  sweepIntervalMs: Number(process.env.SWEEP_INTERVAL_MS || 60 * 1000),
  previewTimeoutMs: Number(process.env.PREVIEW_TIMEOUT_MS || 30 * 1000),
  exportTimeoutMs: Number(process.env.EXPORT_TIMEOUT_MS || 120 * 1000),
  maxBodyBytes: 64 * 1024
};
