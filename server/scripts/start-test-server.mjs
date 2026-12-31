// 测试模式启动：放宽限流与并发配额、固定使用 demo 解析（内置演示链接），便于反复运行接口冒烟（生产请使用 npm start）
process.env.RATE_RESOLVE = process.env.RATE_RESOLVE || '1000';
process.env.RATE_JOBS = process.env.RATE_JOBS || '1000';
process.env.MAX_PREVIEW = process.env.MAX_PREVIEW || '10';
process.env.MAX_EXPORT = process.env.MAX_EXPORT || '10';
process.env.RESOLVER_MODE = process.env.RESOLVER_MODE || 'demo';
const { startServer } = await import('../src/server.mjs');
startServer().catch(err => { console.error('[server] 启动失败:', err.message || err); process.exit(1); });
