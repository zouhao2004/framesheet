// 通用工具：错误模型、请求解析、文件命名
import crypto from 'node:crypto';

const ERR_META = {
  'E-01': { status: 400, retryable: false },
  'E-02': { status: 400, retryable: false },
  'E-03': { status: 404, retryable: false },
  'E-04': { status: 422, retryable: false },
  'E-05': { status: 403, retryable: false },
  'E-06': { status: 504, retryable: true },
  'E-07': { status: 429, retryable: true },
  'E-08': { status: 422, retryable: true },
  'E-09': { status: 422, retryable: false },
  'E-10': { status: 422, retryable: false },
  'E-11': { status: 422, retryable: true },
  'E-12': { status: 415, retryable: false },
  'E-13': { status: 504, retryable: true },
  'E-14': { status: 422, retryable: false },
  'E-15': { status: 500, retryable: true },
  'E-17': { status: 410, retryable: false },
  'E-18': { status: 413, retryable: false },
  'E-19': { status: 415, retryable: false },
  'E-20': { status: 400, retryable: true }
};

export class HttpError extends Error {
  constructor(code, message, opts = {}) {
    super(message || code);
    const meta = ERR_META[code] || { status: 500, retryable: false };
    this.code = code;
    this.status = opts.status || meta.status;
    this.retryable = opts.retryable !== undefined ? opts.retryable : meta.retryable;
    this.field = opts.field || null;
    this.details = opts.details || null;
    this.action = opts.action || null;
    this.retryAfter = opts.retryAfter || null;
  }
  toBody() {
    const error = { code: this.code, message: this.message, retryable: this.retryable };
    if (this.field) error.field = this.field;
    if (this.action) error.action = this.action;
    if (this.details) error.details = this.details;
    return { error };
  }
}

export function newId(prefix) {
  return prefix + '_' + crypto.randomBytes(9).toString('hex');
}

export function sha1Hex(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

export function sanitizeBase(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '')
    .slice(0, 60);
}

export function timestampNow(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}

export function isoNow() {
  return new Date().toISOString();
}

export function sendJson(res, status, obj, headers = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  }, headers));
  res.end(body);
}

export function sendError(res, err) {
  if (err instanceof HttpError) {
    const headers = {};
    if (err.code === 'E-07') headers['Retry-After'] = String(err.retryAfter || 60);
    return sendJson(res, err.status, err.toBody(), headers);
  }
  console.error('[server] unexpected error:', err);
  return sendJson(res, 500, new HttpError('E-15', '服务内部错误，请稍后重试').toBody());
}

export function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError('E-10', '请求体过大', { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return reject(new HttpError('E-01', '请求格式无效'));
        resolve(obj);
      } catch (e) {
        reject(new HttpError('E-01', '请求格式无效（JSON 解析失败）'));
      }
    });
    req.on('error', reject);
  });
}
