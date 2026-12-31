// 契约测试向量自检（《接口契约》§5.1、§5.2）
import { computeFrames, suggestSec, suggestPct, planLayout, labelText, fmtDuration, sheetMeta, labelText as lt } from './lib.mjs';

const results = [];
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  results.push({ name, pass: a === e, actual, expected });
  if (a !== e) console.log('FAIL', name, '\n  actual  :', a, '\n  expected:', e);
}
function framesCase(name, D, mode, value, tail, expCount, expTimes, expSuggest) {
  const f = computeFrames(D, mode, value, tail);
  const got = { count: f.length, head: f.slice(0, 3), last: f[f.length - 1] };
  const exp = { count: expCount, head: expTimes.slice(0, 3), last: expTimes[expTimes.length - 1] };
  eq(name, got, exp);
  if (expSuggest !== undefined) {
    const s = mode === 'seconds' ? suggestSec(D) : suggestPct(D);
    eq(name + '.suggest', s, expSuggest);
  }
}
const S = (D, v, tail) => computeFrames(D, 'seconds', v, tail);
const P = (D, v, tail) => computeFrames(D, 'percent', v, tail);

// V-S*
let f = S(60, 5, true);
eq('V-S1', { n: f.length, first: f[0], last: f[12], t55: f[11] }, { n: 13, first: 0, last: 59.9, t55: 55 });
eq('V-S2', { n: S(60, 5, false).length, last: S(60, 5, false).slice(-1)[0] }, { n: 12, last: 55 });
eq('V-S3', { n: S(65, 5, true).length, last: S(65, 5, true).slice(-1)[0] }, { n: 14, last: 64.9 });
eq('V-S4', { n: S(60, 10, true).length, last: S(60, 10, true).slice(-1)[0] }, { n: 7, last: 59.9 });
eq('V-S5', S(60, 30, true), [0, 30, 59.9]);
eq('V-S6', S(60, 120, true), [0, 59.9]);
eq('V-S7', { n: S(60, 2, true).length, last: S(60, 2, true).slice(-1)[0] }, { n: 31, last: 59.9 });
// V-P*
eq('V-P1', P(60, 50, true), [0, 30, 59.9]);
eq('V-P2', P(60, 25, true), [0, 15, 30, 45, 59.9]);
eq('V-P3', P(60, 20, true), [0, 12, 24, 36, 48, 59.9]);
eq('V-P4', { n: P(60, 10, true).length, first3: P(60, 10, true).slice(0, 3), last: P(60, 10, true).slice(-1)[0] }, { n: 11, first3: [0, 6, 12], last: 59.9 });
eq('V-P5', { n: P(60, 5, true).length, last: P(60, 5, true).slice(-1)[0] }, { n: 21, last: 59.9 });
eq('V-P6', P(60, 25, false), [0, 15, 30, 45]);
// V-L* / V-O*
eq('V-L1.frames', S(3725, 5, true).length, 746);
eq('V-L2', { n: S(3725, 18.8, true).length, last: S(3725, 18.8, true).slice(-1)[0], suggest: suggestSec(3725) }, { n: 200, last: 3724.9, suggest: 18.8 });
eq('V-O1', { n: P(60, 0.5, true).length, suggest: suggestPct(60) }, { n: 201, suggest: 1 });
eq('V-O2', { n: P(60, 1, true).length, first3: P(60, 1, true).slice(0, 3), last: P(60, 1, true).slice(-1)[0] }, { n: 101, first3: [0, 0.6, 1.2], last: 59.9 });

// ---------- 排版向量 ----------
const v60 = { width: 1920, height: 1080, durationSec: 60, title: '如何用 5 分钟做出高转化落地页 · 完整拆解', author: 'demo_creator' };
const vVert = { width: 1080, height: 1920, durationSec: 30, title: '竖屏测试', author: 'coffee_lab' };
const vLongVert = { width: 1080, height: 1920, durationSec: 3725, title: '竖屏直播回放', author: 'craft_live' };
const baseLayout = { colsMode: 'auto', cols: null, cellW: 480, gap: 8, background: 'dark', label: { show: true, format: 'mmss' }, header: true, lastRowAlign: 'left' };
const L = (o) => Object.assign({}, baseLayout, o, o.label ? { label: Object.assign({}, baseLayout.label, o.label) } : {});
const pick = p => ({ cols: p.cols, rows: p.rows, cw: p.cellWidth, ch: p.cellHeight, hh: p.headerHeight, W: p.width, H: p.height, adj: p.adjusted, ok: p.feasible });

eq('V-LAY1', pick(planLayout(13, v60, L({}))), { cols: 4, rows: 4, cw: 480, ch: 270, hh: 80, W: 1976, H: 1216, adj: false, ok: true });
eq('V-LAY2', pick(planLayout(11, v60, L({}))), { cols: 3, rows: 4, cw: 480, ch: 270, hh: 80, W: 1488, H: 1216, adj: false, ok: true });
eq('V-LAY3', pick(planLayout(7, vVert, L({}))), { cols: 6, rows: 2, cw: 480, ch: 853, hh: 80, W: 2952, H: 1826, adj: false, ok: true });
eq('V-LAY4', pick(planLayout(101, v60, L({ colsMode: 'manual', cols: 5, header: false }))), { cols: 5, rows: 21, cw: 480, ch: 270, hh: 0, W: 2464, H: 5862, adj: false, ok: true });
eq('V-LAY5', pick(planLayout(200, vLongVert, L({ colsMode: 'manual', cols: 12, cellW: 720 }))), { cols: 12, rows: 17, cw: 360, ch: 640, hh: 60, W: 4440, H: 11100, adj: true, ok: true });
eq('V-LAY6', pick(planLayout(200, vLongVert, L({ colsMode: 'manual', cols: 1, cellW: 240 }))), { cols: 1, rows: 200, cw: 240, ch: 427, hh: 40, W: 272, H: 87064, adj: false, ok: false });
eq('V-LAY7', pick(planLayout(3, v60, L({ colsMode: 'manual', cols: 12 }))).cols, 3);

// V-LAY8 标签
const D60 = 60, DLong = 3725;
eq('V-LAY8.a', labelText(59.9, 12, D60, 'mmss'), '00:59');
eq('V-LAY8.b', labelText(59.9, 12, D60, 'tenths'), '00:59.9');
eq('V-LAY8.c', labelText(59.9, 12, D60, 'idx'), '#13  00:59');
eq('V-LAY8.d', labelText(3724.9, 0, DLong, 'mmss'), '1:02:04');
eq('V-LAY8.e', labelText(3724.9, 0, DLong, 'tenths'), '1:02:04.9');
eq('V-LAY8.f', fmtDuration(3725), '1:02:05');
eq('V-LAY8.meta', sheetMeta(13, v60, { mode: 'seconds', value: 5 }), '@demo_creator · 时长 01:00 · 每 5 秒截取 · 共 13 帧');

const failed = results.filter(r => !r.pass);
console.log(`vectors: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) { console.log('FAILED:', failed.map(r => r.name).join(', ')); process.exit(1); }
export default results;
