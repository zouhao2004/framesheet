// M1 PoC：排版合成与 PNG/JPEG 导出（尺寸、耗时、体积、内存）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { computeFrames, planLayout, extractBatch, composeSheet } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(ROOT, 'fixtures');
const OUT = path.join(ROOT, 'out');
const SHEETS = path.join(OUT, 'sheets');
fs.mkdirSync(SHEETS, { recursive: true });
const fixtures = JSON.parse(fs.readFileSync(path.join(FIX, 'fixtures.json'), 'utf8'));
const round = (v, d = 1) => +Number(v).toFixed(d);

const v60 = { width: 1920, height: 1080, durationSec: 60, title: '如何用 5 分钟做出高转化落地页 · 完整拆解', author: 'demo_creator' };
const vVert = { width: 1080, height: 1920, durationSec: 30, title: '竖屏 30 秒：手工咖啡拉花全过程', author: 'coffee_lab' };
const vLongVert = { width: 1080, height: 1920, durationSec: 3725, title: '竖屏直播回放：手作木工全过程', author: 'craft_live' };
const vLong = { width: 1280, height: 720, durationSec: 3725, title: '产品设计系统公开课（完整回放）', author: 'design_class' };

const baseLayout = { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' };
const L = o => Object.assign({}, baseLayout, o, o.label ? { label: Object.assign({}, baseLayout.label, o.label) } : {});

const cases = [
  { id: 'c1-60s-s5-13', fixture: 'clip-60s.mp4', video: v60, sample: { mode: 'seconds', value: 5, includeTail: true }, layout: L({}), formats: ['png', 'jpeg'], note: '默认配置（契约 V-LAY1 / AC-20 / AC-21）' },
  { id: 'c2-60s-p10-11', fixture: 'clip-60s.mp4', video: v60, sample: { mode: 'percent', value: 10, includeTail: true }, layout: L({}), formats: ['png'], note: '百分比模式（V-LAY2）' },
  { id: 'c3-vertical-s5-7', fixture: 'clip-30s-vertical.mp4', video: vVert, sample: { mode: 'seconds', value: 5, includeTail: true }, layout: L({}), formats: ['png'], note: '竖屏（V-LAY3）' },
  { id: 'c3b-vertical-light-7', fixture: 'clip-30s-vertical.mp4', video: vVert, sample: { mode: 'seconds', value: 5, includeTail: true }, layout: L({ background: 'light', label: { show: true, format: 'tenths' }, lastRowAlign: 'center' }), formats: ['png'], note: '竖屏浅色主题 + mm:ss.S + 末行居中' },
  { id: 'c4-long-200-vert360', fixture: 'clip-long-3725s.mp4', video: vLongVert, sample: { mode: 'seconds', value: 18.8, includeTail: true }, layout: L({ colsMode: 'manual', cols: 12, cellW: 720 }), formats: ['png', 'jpeg'], note: '200 帧大图压力用例（V-LAY5 几何降档至 360px；素材为 16:9 长视频拉伸至竖屏单元，仅验证合成性能与尺寸）' },
  { id: 'c5-60s-p1-101', fixture: 'clip-60s.mp4', video: v60, sample: { mode: 'percent', value: 1, includeTail: true }, layout: L({ colsMode: 'manual', cols: 5, gap: 8, header: false, label: { show: true, format: 'tenths' } }), formats: ['png', 'jpeg'], note: '101 帧（V-LAY4，无标题栏）' },
  { id: 'c6-long-200-auto', fixture: 'clip-long-3725s.mp4', video: vLong, sample: { mode: 'seconds', value: 18.8, includeTail: true }, layout: L({ label: { show: true, format: 'idx' } }), formats: ['png'], note: '200 帧 16:9 自动列数' }
];

const report = { generatedAt: new Date().toISOString(), sharp: sharp.versions.sharp, vips: sharp.versions.vips, cases: [] };

for (const c of cases) {
  const meta = fixtures[c.fixture];
  const total = meta.nbFrames || Math.round(meta.durationSec * meta.fps);
  const times = computeFrames(c.video.durationSec, c.sample.mode, c.sample.value, c.sample.includeTail);
  const plan = planLayout(times.length, c.video, c.layout);
  if (!plan.feasible) { report.cases.push({ id: c.id, error: 'infeasible E-14', plan }); continue; }
  const frames = times.map((t, idx) => ({ t, idx }));
  const cellDir = path.join(OUT, 'cells', c.id);
  fs.rmSync(cellDir, { recursive: true, force: true });
  console.log(`\n[case] ${c.id}: ${times.length} frames, plan ${plan.width}x${plan.height} cols=${plan.cols} rows=${plan.rows} cell=${plan.cellWidth}x${plan.cellHeight}${plan.adjusted ? ' (adjusted)' : ''}`);
  const ex = await extractBatch(path.join(FIX, c.fixture), times, meta.fps, total, plan.cellWidth, plan.cellHeight, cellDir, { format: 'jpg', quality: 2 });
  if (ex.files.length !== times.length) throw new Error(`${c.id}: extracted ${ex.files.length} != times ${times.length} (duplicate frame mapping)`);
  const rec = {
    id: c.id, note: c.note, fixture: c.fixture, sample: c.sample, layout: c.layout,
    frames: times.length, plan,
    extraction: { ms: round(ex.ms), outputCount: ex.files.length },
    outputs: []
  };
  for (const format of c.formats) {
    const outFile = path.join(SHEETS, c.id + '.' + (format === 'jpeg' ? 'jpg' : 'png'));
    const r = await composeSheet({ plan, frames, cellFiles: ex.files, video: c.video, sample: c.sample, layout: c.layout, format, quality: 0.92, outFile });
    rec.outputs.push({
      format, file: path.relative(ROOT, outFile).replace(/\\/g, '/'),
      width: r.width, height: r.height, bytes: r.bytes, sizeMB: round(r.bytes / 1048576, 2),
      composeMs: round(r.ms), totalMs: round(r.ms + ex.ms),
      rssBeforeMB: r.rssBeforeMB, rssAfterMB: r.rssAfterMB
    });
    console.log(`  ${format}: ${r.width}x${r.height}, ${round(r.bytes / 1048576, 2)} MB, compose ${round(r.ms)} ms, total ${round(r.ms + ex.ms)} ms, rss ${r.rssBeforeMB}→${r.rssAfterMB} MB`);
  }
  report.cases.push(rec);
}

fs.writeFileSync(path.join(OUT, 'export-results.json'), JSON.stringify(report, null, 2));
console.log('\nwritten out/export-results.json');
