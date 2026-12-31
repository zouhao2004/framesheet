// 解析器出网工具：代理探测（环境变量 / Windows 系统代理）与带超时的 fetch/下载
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ProxyAgent, fetch as undiciFetch } from 'undici';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export function detectWindowsSystemProxy() {
  if (process.platform !== 'win32') return null;
  try {
    const reg = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const enable = execFileSync('reg', ['query', reg, '/v', 'ProxyEnable'], { encoding: 'utf8', windowsHide: true });
    if (!/REG_DWORD\s+0x1\b/i.test(enable)) return null;
    const server = execFileSync('reg', ['query', reg, '/v', 'ProxyServer'], { encoding: 'utf8', windowsHide: true });
    const m = server.match(/ProxyServer\s+REG_SZ\s+(.+)/);
    if (!m) return null;
    const raw = m[1].trim();
    let host = raw;
    if (raw.includes('=')) {
      const parts = {};
      for (const seg of raw.split(';')) {
        const i = seg.indexOf('=');
        if (i > 0) parts[seg.slice(0, i).trim().toLowerCase()] = seg.slice(i + 1).trim();
      }
      host = parts.https || parts.http || parts.socks || '';
    }
    if (!host) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) host = 'http://' + host;
    return host;
  } catch (e) {
    return null;
  }
}

/** 解析代理地址：RESOLVER_PROXY / HTTPS_PROXY / HTTP_PROXY / ALL_PROXY（大小写）→ Windows 系统代理 */
export function resolveProxy() {
  const keys = ['RESOLVER_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  for (const k of keys) {
    const v = process.env[k];
    if (v && String(v).trim()) return { url: String(v).trim(), source: 'env:' + k };
  }
  if (process.env.RESOLVER_NO_PROXY === '1') return { url: null, source: 'disabled' };
  const sys = detectWindowsSystemProxy();
  if (sys) return { url: sys, source: 'windows-system' };
  return { url: null, source: 'none' };
}

export function maskProxy(url) {
  if (!url) return '(direct)';
  try {
    const u = new URL(url);
    if (u.username || u.password) { u.username = u.username ? '***' : ''; u.password = u.password ? '***' : ''; }
    return u.toString();
  } catch (e) { return '(invalid proxy url)'; }
}

export class HttpErrorStatus extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

/** 创建带代理与超时的请求函数（undici fetch + ProxyAgent） */
export function createFetch(proxyUrl) {
  const agent = proxyUrl ? new ProxyAgent(proxyUrl) : null;
  async function fetchWithTimeout(url, opts = {}) {
    const { timeoutMs = 15000, headers = {}, ...rest } = opts;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await undiciFetch(url, {
        ...rest,
        headers: Object.assign({ 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8' }, headers),
        dispatcher: agent || undefined,
        redirect: 'follow',
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
  }
  return fetchWithTimeout;
}

/** 下载到本地文件（先写 .part，完成后由调用方校验并重命名） */
export async function downloadToFile(fetchFn, url, dest, { headers = {}, timeoutMs = 120000, maxBytes = 512 * 1024 * 1024 } = {}) {
  const res = await fetchFn(url, { timeoutMs, headers });
  if (!res.ok) {
    const err = new Error('download HTTP ' + res.status);
    err.status = res.status;
    try { await res.body?.cancel(); } catch (e) { /* ignore */ }
    throw err;
  }
  const lenHeader = res.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > maxBytes) {
    try { await res.body?.cancel(); } catch (e) { /* ignore */ }
    throw new Error('视频文件超过下载大小上限');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const body = res.body ? Readable.fromWeb(res.body) : null;
  if (!body) throw new Error('empty response body');
  await pipeline(body, fs.createWriteStream(dest));
  const size = fs.statSync(dest).size;
  if (size > maxBytes) {
    try { fs.rmSync(dest, { force: true }); } catch (e) { /* ignore */ }
    throw new Error('视频文件超过下载大小上限');
  }
  return size;
}
