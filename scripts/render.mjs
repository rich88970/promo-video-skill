#!/usr/bin/env node
// 分鏡（storyboard.json）→ 推廣影片 mp4。
// 用法：
//   node render.mjs storyboard.json                 完整渲染（影片＋聲音）
//   node render.mjs storyboard.json --preview       每個場景截一張＋拼成一張總覽圖（快，先看這個）
//   node render.mjs storyboard.json --at=1.5,7.2    只截指定秒數的畫面
//   node render.mjs storyboard.json --no-audio      只出畫面
//   選項：--out=輸出.mp4  --fps=30  --scale=0.5（先用小尺寸試）
// 分鏡格式見 ../references/storyboard.md。
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setPriority, constants } from 'node:os';
import { launch, findFfmpeg } from './cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x === `--${k}` || x.startsWith(`--${k}=`)); if (!a) return d; return a.includes('=') ? a.slice(a.indexOf('=') + 1) : true; };
const sbPath = path.resolve(args.find((a) => !a.startsWith('--')) || 'storyboard.json');
if (!existsSync(sbPath)) { console.error('找不到分鏡檔：' + sbPath); process.exit(2); }
const SBDIR = path.dirname(sbPath);
const sb = JSON.parse(readFileSync(sbPath, 'utf8'));
const FF = await findFfmpeg();
const WORK = path.join(SBDIR, '.promo-work');
mkdirSync(WORK, { recursive: true });
const log = (...a) => console.log('·', ...a);

// ---------- 尺寸 ----------
const ASPECTS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] };
let [W, H] = Array.isArray(sb.size) ? sb.size : (() => { const [a, b] = ASPECTS[sb.size || '16:9']; const base = sb.resolution || 1080; return a >= b ? [Math.round(base * a / b), base] : [base, Math.round(base * b / a)]; })();
const scale = Number(opt('scale', 1));
W = Math.round(W * scale / 2) * 2; H = Math.round(H * scale / 2) * 2;
const FPS = Number(opt('fps', sb.fps || 30));

// ---------- 素材 ----------
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|avi|m4v|gif)$/i;
const resolveP = (p) => (p ? path.resolve(SBDIR, p) : p);
const probeCache = new Map();
function probe(file) {
  if (probeCache.has(file)) return probeCache.get(file);
  const r = spawnSync(FF, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = /Stream[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(r.stderr || '');
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(r.stderr || '');
  const info = { w: m ? +m[1] : 0, h: m ? +m[2] : 0, duration: d ? (+d[1]) * 3600 + (+d[2]) * 60 + (+d[3]) : 0 };
  probeCache.set(file, info);
  return info;
}
function hashOf(...parts) { return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12); }

// 影片片段先抽成 jpg 序列（合成頁一格換一張，畫面跟時間完全對得上）
function prepMedia(m, need) {
  if (!m) return null;
  if (typeof m === 'string') m = { src: m };
  m = { ...m };
  const file = resolveP(m.src);
  if (!existsSync(file)) throw new Error('找不到素材：' + file);
  const info = probe(file);
  if (info.w && info.h) m.aspect = info.w / info.h;
  if (VIDEO_EXT.test(file)) {
    const start = m.start || 0, speed = m.speed || 1;
    const len = Math.min(need * speed + 0.3, Math.max(0.1, (info.duration || 1e9) - start));
    if (info.duration && start + need * speed > info.duration + 0.05) console.warn(`  ⚠ 片段不夠長：${path.basename(file)} 從 ${start}s 起需要 ${(need * speed).toFixed(1)}s，只有 ${(info.duration - start).toFixed(1)}s（最後一格會停住）`);
    const fps = FPS / speed;
    const key = hashOf(file, statSync(file).mtimeMs, start, len.toFixed(2), fps, W, H);
    const dir = path.join(WORK, 'frames', key);
    if (!existsSync(path.join(dir, 'done'))) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-ss', String(start), '-t', String(len), '-i', file,
        '-vf', `fps=${fps},scale='min(${W},iw)':-2`, '-q:v', '3', path.join(dir, '%06d.jpg')], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error('抽影格失敗：' + file);
      writeFileSync(path.join(dir, 'done'), '');
    }
    const count = readdirSync(dir).filter((f) => f.endsWith('.jpg')).length;
    m.frames = { dir: pathToFileURL(dir).href, count, fps };
    m.speed = speed;
  } else {
    m.src = pathToFileURL(file).href;
  }
  return m;
}

// ---------- 對拍子 ----------
const audioCfg = sb.audio || {};
const gen = audioCfg.music && typeof audioCfg.music === 'object' ? audioCfg.music.generate : null;
const bpm = gen?.bpm || audioCfg.bpm || null;
const scenes = sb.scenes.map((s) => ({ ...s }));
if (sb.snapToBeat && bpm) {
  const beat = 60 / bpm, unit = beat * (sb.snapBeats || 1);
  let acc = 0, snappedAcc = 0;
  for (const s of scenes) {
    acc += s.duration;
    const target = Math.max(snappedAcc + unit, Math.round(acc / unit) * unit);
    s.duration = +(target - snappedAcc).toFixed(4);
    snappedAcc = target;
  }
  log(`對齊拍子（${bpm} BPM，每 ${sb.snapBeats || 1} 拍）：總長 ${snappedAcc.toFixed(2)} 秒`);
}

// ---------- 分鏡檢查（只警告，不擋；正式渲染前應該把警告處理掉） ----------
function plainText(x) { return String(x || '').replace(/\*\*/g, '').replace(/\n/g, ' / '); }
{
  const warn = [];
  const srcOf = (m) => (m ? (typeof m === 'string' ? m : m.src) : null);
  const mediaList = (s) => (Array.isArray(s.media) ? s.media : s.media ? [s.media] : []).map(srcOf).filter(Boolean);
  const plain = (x) => String(x || '').replace(/\*\*/g, ''); // 保留換行（下面要算每行字數）
  // 5. 每個介紹賣點的場景都要寫 shows（這段畫面一定要看得到什麼），預覽檢查表會拿它來對
  scenes.forEach((s, i) => {
    if (!['hook', 'cta', 'list', 'stat', 'quote'].includes(s.type) && !s.shows) warn.push(`第 ${i + 1} 個場景沒有寫 shows（標題說的東西，畫面裡要看得到什麼）`);
  });
  // 1. 同一個素材檔用在好幾個場景、或相鄰場景用同一個檔：畫面會看起來一樣
  const uses = new Map();
  scenes.forEach((s, i) => mediaList(s).forEach((src) => uses.set(src, [...(uses.get(src) || []), i + 1])));
  for (const [src, idx] of uses) if (new Set(idx).size > 1) warn.push(`素材 ${src} 用在第 ${[...new Set(idx)].join('、')} 個場景：換別段畫面，或至少確定 start 差很多、畫面明顯不同`);
  scenes.forEach((s, i) => {
    if (i && mediaList(s).some((src) => mediaList(scenes[i - 1]).includes(src))) warn.push(`第 ${i} 和第 ${i + 1} 個場景用同一個素材，看起來會像沒換場景`);
  });
  // 2. 素材種類太少：整支片的不同來源檔數量
  const distinct = new Set(scenes.flatMap(mediaList));
  if (scenes.length >= 5 && distinct.size < Math.ceil(scenes.length * 0.7)) warn.push(`${scenes.length} 個場景只用了 ${distinct.size} 個不同的素材檔，畫面可能太單調`);
  // 3. 結尾要告訴觀眾去哪裡
  const last = scenes[scenes.length - 1];
  if (!scenes.some((s) => s.type === 'cta')) warn.push('沒有 cta（結尾行動呼籲）場景');
  else if (last.type !== 'cta') warn.push('最後一個場景不是 cta');
  const cta = scenes.filter((s) => s.type === 'cta').pop();
  if (cta && !cta.url) warn.push('cta 沒有 url：觀眾看完不知道去哪裡。填網址、商店名稱或搜尋關鍵字；不知道就問使用者');
  // 4. 字太多或停太短
  scenes.forEach((s, i) => {
    const lines = plain(s.headline).split('\n');
    if (lines.some((l) => l.length > 14)) warn.push(`第 ${i + 1} 個場景的大標有一行超過 14 個字：「${lines.find((l) => l.length > 14)}」`);
    if (lines.length > 2) warn.push(`第 ${i + 1} 個場景的大標超過兩行`);
    const chars = plain(s.headline).length + plain(s.sub).length * 0.5 + (s.items || []).reduce((a, it) => a + plain(it.title).length + plain(it.text).length * 0.5, 0);
    const need = 1.5 + chars / 9; // 約每秒 9 個字（小字算一半）
    if (s.duration < need - 0.05) warn.push(`第 ${i + 1} 個場景字比較多，${s.duration.toFixed(1)} 秒可能看不完（建議 ≥ ${need.toFixed(1)} 秒）`);
  });
  if (warn.length) { console.warn('⚠ 分鏡檢查：'); warn.forEach((w) => console.warn('  - ' + w)); }
  else log('分鏡檢查：沒有問題');
}

// ---------- 組合成合成頁要的分鏡 ----------
const trOf =(s, i) => (i === 0 ? 0 : (s.transition || sb.transition || 'fade') === 'cut' ? 0 : (s.transitionDuration ?? ((s.transition || sb.transition) === 'flash' ? .3 : .45)));
const out = { size: [W, H], theme: { ...(sb.theme || {}) }, transition: sb.transition, scenes: [] };
if (out.theme.watermark && /\.(png|jpe?g|svg|webp)$/i.test(out.theme.watermark)) out.theme.watermark = pathToFileURL(resolveP(out.theme.watermark)).href;
let starts = [], t = 0;
scenes.forEach((s, i) => {
  const need = s.duration + trOf(scenes[i + 1] || {}, i + 1) + 0.1;
  const o = { ...s };
  delete o.voice; delete o.sfx;
  if (s.type === 'montage') {
    const list = Array.isArray(s.media) ? s.media : [s.media];
    const per = s.cutEvery || s.duration / list.length;
    o.media = list.map((m, j) => prepMedia(m, j === list.length - 1 ? need - per * j : per + 0.1));
  } else o.media = prepMedia(s.media, need);
  if (s.logo) o.logo = pathToFileURL(resolveP(s.logo)).href;
  out.scenes.push(o);
  starts.push(t);
  t += s.duration;
});
const TOTAL = t;
writeFileSync(path.join(WORK, 'sb.js'), 'window.__SB = ' + JSON.stringify(out, null, 1) + ';\n');
copyFileSync(path.join(HERE, '..', 'assets', 'player.html'), path.join(WORK, 'player.html'));
log(`${scenes.length} 個場景，${TOTAL.toFixed(2)} 秒，${W}×${H} @ ${FPS}fps`);
scenes.forEach((s, i) => log(`  ${String(i + 1).padStart(2)}. ${starts[i].toFixed(2).padStart(6)}s  ${s.type.padEnd(8)} ${s.duration.toFixed(2)}s  ${(s.headline || '').replace(/\n/g, ' / ').replace(/\*\*/g, '')}`));

// ---------- 開瀏覽器 ----------
const browser = await launch({ w: W, h: H, gpu: true });
const page = browser.page;
await page.goto(pathToFileURL(path.join(WORK, 'player.html')).href);
await page.waitFor('window.__ready', 30000);
const seekShot = async (time, format = 'jpeg') => { await page.eval(`window.__seek(${time})`); return page.shot(format === 'jpeg' ? { format: 'jpeg', quality: 92 } : { format: 'png' }); };

const name = path.basename(sbPath, '.json');
const outFile = path.resolve(SBDIR, opt('out', sb.output || `${name}.mp4`));

try {
  if (opt('preview') || opt('at')) {
    const dir = path.join(SBDIR, `${name}-preview`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    if (opt('at') && opt('at') !== true) {
      // 指定秒數：一秒一張
      let k = 0;
      for (const tm of String(opt('at')).split(',').map(Number)) {
        k++;
        writeFileSync(path.join(dir, `${String(k).padStart(2, '0')}.png`), await seekShot(tm, 'png'));
      }
      log(`預覽圖：${dir}`);
    } else {
      // 逐場景檢查表：每個場景一列，開頭（轉場剛結束）、中間、結尾各一格，旁邊寫大標和 shows（這段一定要看得到什麼）。
      // 用來確認「標題說的東西，整段都真的在畫面裡、看得清楚」。
      const rows = [];
      for (let i = 0; i < scenes.length; i++) {
        const s = scenes[i], st = starts[i], tr = trOf(s, i);
        const ts = [st + Math.min(tr + 0.15, s.duration * 0.3), st + s.duration * 0.55, st + s.duration - 0.12];
        const imgs = [];
        for (let j = 0; j < 3; j++) {
          const f = path.join(dir, `s${String(i + 1).padStart(2, '0')}_${j + 1}.png`);
          writeFileSync(f, await seekShot(ts[j], 'png'));
          imgs.push({ src: pathToFileURL(f).href, t: ts[j] });
        }
        rows.push({ i, s, st, imgs });
      }
      const esc = (x) => String(x ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      const tw = W >= H ? 420 : 200;
      const html = `<!doctype html><meta charset="utf-8"><style>
        body{margin:0;background:#111;color:#eee;font:600 14px/1.4 "Microsoft JhengHei","Noto Sans TC","PingFang TC",sans-serif}
        .r{display:flex;gap:8px;align-items:stretch;padding:6px 8px;border-bottom:1px solid #333}
        .m{width:300px;flex:none}.m b{display:block;font-size:16px;color:#fff}.m i{display:block;font-style:normal;color:#ffd24d;margin-top:6px}
        .m .no{color:#ff6b6b}.m small{display:block;color:#999;margin-top:4px}
        figure{margin:0;width:${tw}px}figure img{display:block;width:100%}figcaption{color:#888;font-size:12px}</style>
        ${rows.map(({ i, s, st, imgs }) => `<div class="r"><div class="m"><b>${i + 1}. ${esc(plainText(s.headline))}</b>
          ${s.shows ? `<i>要看得到：${esc(s.shows)}</i>` : (['hook', 'cta', 'list', 'stat', 'quote'].includes(s.type) ? '' : '<i class="no">沒寫 shows：這段要讓人看到什麼？</i>')}
          <small>${s.type}・${st.toFixed(1)}～${(st + s.duration).toFixed(1)} 秒・${esc([].concat(s.media || []).map((m) => (typeof m === 'string' ? m : m?.src)).filter(Boolean).join('、'))}</small></div>
          ${imgs.map((im) => `<figure><img src="${im.src}"><figcaption>${im.t.toFixed(2)} 秒</figcaption></figure>`).join('')}</div>`).join('')}`;
      const sheetHtml = path.join(dir, 'sheet.html');
      writeFileSync(sheetHtml, html);
      await page.goto(pathToFileURL(sheetHtml).href);
      await page.eval('Promise.all([...document.images].map((i) => i.decode().catch(() => {})))');
      const sw = 300 + tw * 3 + 48;
      await page.send('Emulation.setDeviceMetricsOverride', { width: sw, height: 600, deviceScaleFactor: 1, mobile: false });
      const sh = await page.eval('document.body.scrollHeight');
      await page.send('Emulation.setDeviceMetricsOverride', { width: sw, height: Math.ceil(sh), deviceScaleFactor: 1, mobile: false });
      writeFileSync(path.join(dir, 'sheet.png'), await page.shot({ format: 'png' }));
      log(`預覽圖：${dir}（逐場景檢查表：sheet.png，每列是一個場景的開頭、中間、結尾）`);
    }
  } else {
    // ---------- 一格一格渲染 ----------
    const silent = path.join(WORK, 'video.mp4');
    const enc = spawn(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
      '-vf', 'scale=in_range=pc:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-color_range', 'tv', '-movflags', '+faststart', silent], { stdio: ['pipe', 'inherit', 'inherit'] });
    try { setPriority(enc.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    const frames = Math.round(TOTAL * FPS);
    const t0 = Date.now();
    for (let f = 0; f < frames; f++) {
      const buf = await seekShot(f / FPS);
      if (!enc.stdin.write(buf)) await new Promise((r) => enc.stdin.once('drain', r));
      if (f % FPS === 0 || f === frames - 1) process.stdout.write(`\r  渲染 ${f + 1}/${frames} 格（${((Date.now() - t0) / 1000).toFixed(0)} 秒）   `);
    }
    enc.stdin.end();
    await new Promise((r) => enc.on('exit', r));
    process.stdout.write('\n');
    await browser.close();

    // ---------- 聲音 ----------
    if (opt('no-audio') || audioCfg.music === null && !scenes.some((s) => s.voice || s.sfx)) {
      copyFileSync(silent, outFile);
    } else {
      const inputs = [], filters = [], mixLabels = [];
      let voiceLabels = [];
      const add = (file) => { inputs.push('-i', file); return inputs.length / 2; }; // 0 號是影片
      // 旁白
      for (let i = 0; i < scenes.length; i++) {
        const s = scenes[i];
        if (!s.voice) continue;
        const vo = typeof s.voice === 'string' ? { text: s.voice } : s.voice;
        let file;
        if (vo.src) file = resolveP(vo.src);
        else {
          file = path.join(WORK, 'voice', hashOf(vo.text, JSON.stringify(audioCfg.voice || {})) + '.wav');
          if (!existsSync(file)) {
            mkdirSync(path.dirname(file), { recursive: true });
            const r = spawnSync(process.execPath, [path.join(HERE, 'tts.mjs'), '--out=' + file, '--text=' + vo.text, ...(audioCfg.voice?.name ? ['--voice=' + audioCfg.voice.name] : []), ...(audioCfg.voice?.rate != null ? ['--rate=' + audioCfg.voice.rate] : [])], { stdio: 'inherit' });
            if (r.status !== 0) { console.warn('  ⚠ 旁白產生失敗，略過：' + vo.text); continue; }
          }
        }
        const vlen = probe(file).duration;
        const at = starts[i] + (vo.at ?? 0.15);
        if (vlen && at + vlen > starts[i] + s.duration + 0.4) console.warn(`  ⚠ 第 ${i + 1} 段旁白 ${vlen.toFixed(1)}s，比場景長（${s.duration}s）`);
        const idx = add(file);
        const lab = `v${idx}`;
        filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${Math.round(at * 1000)}|${Math.round(at * 1000)},volume=${vo.volume ?? 1}[${lab}]`);
        voiceLabels.push(lab);
      }
      // 音效
      const sfxList = [...(audioCfg.sfx || []).map((x) => ({ ...x }))];
      scenes.forEach((s, i) => (s.sfx || []).forEach((x) => sfxList.push({ ...x, at: starts[i] + (x.at || 0) })));
      for (const x of sfxList) {
        const idx = add(resolveP(x.src));
        filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${Math.round(x.at * 1000)}|${Math.round(x.at * 1000)},volume=${x.volume ?? 0.8}[s${idx}]`);
        mixLabels.push(`s${idx}`);
      }
      // 音樂
      let musicFile = null;
      if (typeof audioCfg.music === 'string') musicFile = resolveP(audioCfg.music);
      else if (gen) {
        const dropIdx = Math.max(0, scenes.findIndex((s) => s.drop));
        const dropAt = dropIdx > 0 ? starts[dropIdx] : (starts[1] ?? 0);
        const cuts = starts.slice(1);
        musicFile = path.join(WORK, `music-${hashOf(JSON.stringify(gen), TOTAL.toFixed(3), dropAt, cuts.join(','))}.wav`);
        if (!existsSync(musicFile)) {
          const py = ['python', 'python3', 'py'].find((p) => spawnSync(p, ['-c', 'import numpy'], { encoding: 'utf8' }).status === 0);
          if (!py) throw new Error('產生音樂需要 Python＋numpy（或在分鏡 audio.music 指定音樂檔）');
          const r = spawnSync(py, [path.join(HERE, 'music.py'), '--out', musicFile, '--duration', TOTAL.toFixed(3), '--bpm', String(bpm || 120),
            '--mood', gen.mood || 'energetic', '--drop', dropAt.toFixed(3), '--cuts', cuts.map((c) => c.toFixed(3)).join(','), ...(gen.seed != null ? ['--seed', String(gen.seed)] : []),
            ...(gen.key ? ['--key', gen.key] : [])], { stdio: 'inherit' });
          if (r.status !== 0) throw new Error('音樂產生失敗');
        }
      }
      if (musicFile) {
        const idx = add(musicFile);
        const mv = audioCfg.musicVolume ?? 0.8;
        filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${TOTAL.toFixed(3)},volume=${mv},afade=t=out:st=${Math.max(0, TOTAL - 1.2).toFixed(3)}:d=1.2[mraw]`);
        if (voiceLabels.length) {
          filters.push(`${voiceLabels.map((l) => `[${l}]`).join('')}amix=inputs=${voiceLabels.length}:normalize=0,apad=whole_dur=${TOTAL.toFixed(3)}[vmix]`, `[vmix]asplit=2[vside][vout]`,
            `[mraw][vside]sidechaincompress=threshold=0.03:ratio=6:attack=15:release=350[mduck]`);
          mixLabels.push('mduck', 'vout');
        } else mixLabels.push('mraw');
      } else mixLabels.push(...voiceLabels);
      if (!mixLabels.length) copyFileSync(silent, outFile);
      else {
        filters.push(`${mixLabels.map((l) => `[${l}]`).join('')}amix=inputs=${mixLabels.length}:normalize=0:duration=longest,apad=whole_dur=${TOTAL.toFixed(3)},atrim=0:${TOTAL.toFixed(3)},loudnorm=I=-14:TP=-2:LRA=11,aresample=48000[aout]`);
        const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-i', silent, ...inputs, '-filter_complex', filters.join(';'),
          '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', outFile], { stdio: 'inherit' });
        if (r.status !== 0) throw new Error('混音失敗');
      }
    }
    log(`完成：${outFile}（${(statSync(outFile).size / 1e6).toFixed(1)} MB）`);
  }
} finally {
  await browser.close().catch(() => {});
}
