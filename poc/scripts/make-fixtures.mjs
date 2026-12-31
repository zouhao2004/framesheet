// 生成 PoC 本地测试素材（ffmpeg lavfi testsrc2）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FFMPEG, spawnCollect, probeVideo } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.resolve(__dirname, '../fixtures');
fs.mkdirSync(FIX, { recursive: true });

const specs = [
  { name: 'clip-60s.mp4',           w: 640, h: 360, fps: 30, dur: 60,   crf: 30 },
  { name: 'clip-65s.mp4',           w: 480, h: 270, fps: 30, dur: 65,   crf: 32 },
  { name: 'clip-30s-vertical.mp4',  w: 360, h: 640, fps: 30, dur: 30,   crf: 30 },
  { name: 'clip-long-3725s.mp4',    w: 320, h: 180, fps: 2,  dur: 3725, crf: 36 }
];

const force = process.argv.includes('--force');
const meta = {};
for (const s of specs) {
  const out = path.join(FIX, s.name);
  if (fs.existsSync(out) && !force) {
    meta[s.name] = await probeVideo(out);
    console.log('skip existing', s.name);
    continue;
  }
  const t0 = Date.now();
  await spawnCollect(FFMPEG, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=${s.w}x${s.h}:rate=${s.fps}`,
    '-t', String(s.dur), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(s.crf),
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out
  ]);
  meta[s.name] = await probeVideo(out);
  console.log('generated', s.name, JSON.stringify(meta[s.name]), 'in', ((Date.now() - t0) / 1000).toFixed(1) + 's');
}
fs.writeFileSync(path.join(FIX, 'fixtures.json'), JSON.stringify(meta, null, 2));
console.log('fixtures.json written');
