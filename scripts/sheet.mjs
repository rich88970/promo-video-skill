#!/usr/bin/env node
// 素材總覽圖：把資料夾裡每段影片抽幾格、每張圖片縮小，排成一張（或幾張）有標籤的總覽圖，方便一次看完、挑選、檢查畫面夠不夠多樣。
// 用法：node sheet.mjs <資料夾或檔案...> [--out=footage-sheet] [--frames=3] [--cols=6] [--per-page=48]
//   影片每段抽 --frames 格（平均分布在 10%～90%），標籤是「檔名 @秒數」，寫分鏡時 start 就填那個秒數附近。
//   輸出：<out>-1.png、<out>-2.png⋯（看完用 Read 打開）
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { launch, findFfmpeg } from './cdp.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const inputs = args.filter((a) => !a.startsWith('--'));
if (!inputs.length) { console.error('用法：node sheet.mjs <資料夾或檔案...> [--out=footage-sheet]'); process.exit(2); }
const OUT = path.resolve(opt('out', 'footage-sheet'));
const FRAMES = Number(opt('frames', 3));
const COLS = Number(opt('cols', 6));
const PER_PAGE = Number(opt('per-page', 48));
const FF = await findFfmpeg();
const VIDEO = /\.(mp4|webm|mov|mkv|avi|m4v|gif)$/i, IMAGE = /\.(png|jpe?g|webp)$/i;

const files = [];
const walk = (p) => {
  if (statSync(p).isDirectory()) {
    for (const f of readdirSync(p).sort()) {
      if (f.startsWith('.') || f.startsWith('_')) continue;
      walk(path.join(p, f));
    }
  } else if (VIDEO.test(p) || IMAGE.test(p)) files.push(p);
};
inputs.forEach((p) => walk(path.resolve(p)));
if (!files.length) { console.error('沒有找到影片或圖片'); process.exit(1); }

const work = path.join(tmpdir(), `promo-sheet-${process.pid}`);
mkdirSync(work, { recursive: true });
const tiles = [];
const common = path.dirname(OUT);
for (const f of files) {
  const label = path.relative(common, f).replace(/\\/g, '/');
  if (IMAGE.test(f)) { tiles.push({ src: pathToFileURL(f).href, label }); continue; }
  const r = spawnSync(FF, ['-hide_banner', '-i', f], { encoding: 'utf8' });
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(r.stderr || '');
  const dur = d ? (+d[1]) * 3600 + (+d[2]) * 60 + (+d[3]) : 1;
  for (let k = 0; k < FRAMES; k++) {
    const t = dur * (FRAMES === 1 ? 0.5 : 0.1 + 0.8 * k / (FRAMES - 1));
    const out = path.join(work, `${tiles.length}.jpg`);
    spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', t.toFixed(2), '-i', f, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', out]);
    if (existsSync(out)) tiles.push({ src: pathToFileURL(out).href, label: `${label} @${t.toFixed(1)}s`, dur });
  }
}

const pages = [];
for (let i = 0; i < tiles.length; i += PER_PAGE) pages.push(tiles.slice(i, i + PER_PAGE));
const W = COLS * 320 + 16;
const b = await launch({ w: W, h: 800, gpu: false });
const outs = [];
try {
  for (let p = 0; p < pages.length; p++) {
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;background:#111;font:600 13px/1.3 "Microsoft JhengHei","Noto Sans TC","PingFang TC",sans-serif;color:#eee}
      .g{display:grid;grid-template-columns:repeat(${COLS},1fr);gap:6px;padding:8px}
      .t{background:#000;border-radius:4px;overflow:hidden}.t img{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#222}
      .t div{padding:3px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style>
      <div class="g">${pages[p].map((t) => `<div class="t"><img src="${t.src}"><div>${t.label.replace(/</g, '&lt;')}</div></div>`).join('')}</div>`;
    const file = path.join(work, `page${p}.html`);
    writeFileSync(file, html);
    await b.page.goto(pathToFileURL(file).href);
    await b.page.eval('Promise.all([...document.images].map((i) => i.decode().catch(() => {})))');
    const h = await b.page.eval('document.body.scrollHeight');
    await b.page.send('Emulation.setDeviceMetricsOverride', { width: W, height: Math.ceil(h), deviceScaleFactor: 1, mobile: false });
    const out = `${OUT}-${p + 1}.png`;
    writeFileSync(out, await b.page.shot({ format: 'png' }));
    outs.push(out);
  }
} finally {
  await b.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(`· ${files.length} 個素材、${tiles.length} 格 → ${outs.join('、')}`);
