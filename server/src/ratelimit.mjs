// 简易滑动窗口限流器（按 key 维度计数，内存实现；单实例部署适用）
export class RateLimiter {
  constructor() {
    this.map = new Map(); // key -> number[] 时间戳
  }
  /** 检查并消耗一次配额；超限返回 { allowed:false, retryAfterSec }，不消耗配额 */
  check(key, limit, windowMs) {
    const now = Date.now();
    let arr = this.map.get(key);
    if (!arr) { arr = []; this.map.set(key, arr); }
    while (arr.length && now - arr[0] >= windowMs) arr.shift();
    if (arr.length >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
      return { allowed: false, retryAfterSec };
    }
    arr.push(now);
    return { allowed: true };
  }
  sweep(windowMs) {
    const now = Date.now();
    for (const [k, arr] of this.map) {
      while (arr.length && now - arr[0] >= windowMs) arr.shift();
      if (!arr.length) this.map.delete(k);
    }
  }
}
