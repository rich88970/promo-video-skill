#!/usr/bin/env node
// 錄網頁產品的畫面（網站、網頁 App、網頁遊戲）：照步驟檔操作，邊做邊截圖或錄影。
// 用法：node capture.mjs 步驟.json
// 步驟檔：
// { "w": 1920, "h": 1080, "fps": 30, "gpu": true, "outDir": "footage",
//   "steps": [
//     { "goto": "http://localhost:4000/" },
//     { "waitFor": "!!document.querySelector('#start')", "timeout": 15000 },
//     { "waitFor": "window.__bossOnScreen", "timeout": 600000, "optional": true }   等某件事發生再錄（optional：等不到就跳過，不中斷）
//     { "click": "#start" },                      CSS 選擇器，或 [x, y] 座標
//     { "key": "F" },                             按一下（"Digit1"、"Space"、"Enter"、"ArrowUp" 都可以）
//     { "keyDown": "KeyW" }, { "keyUp": "KeyW" },  按住、放開
//     { "mouse": [960, 540], "type": "move" },    move／down／up／click
//     { "type": "hello" },                        打字（送到目前的輸入框）
//     { "eval": "window.game.speed = 2" },        在網頁裡跑 JS（可以回傳 Promise）
//     { "evalFile": "director.js" },              跑一個 JS 檔（例如在背景自動玩遊戲、自動操作的小腳本）
//     { "wheel": [960, 540, 300], "repeat": 4 }, 滾輪（正數往下）；很多網頁一次事件只動一格，要拉很近就 repeat
//     { "wait": 1500 },
//     { "shot": "lobby.png" },
//     { "record": "fight.mp4", "seconds": 8 },    錄 8 秒（期間不做別的步驟）
//     { "recordStart": "tour.mp4" }, ...其他步驟..., { "recordStop": true }   邊操作邊錄
//     { "log": "document.title" }                 印出一個值（除錯用）
//     { "writeFile": "room.txt", "value": "document.querySelector('#code').textContent" }
//                                                 把網頁裡的值寫成檔案，給同時在跑的其他程式用（例如測試機器人照房號加入）
//   ] }
// 錄影用 DevTools 的 screencast，再補成固定的 fps。WebGL 預設用顯示卡畫（gpu:false 改軟體繪製，很慢）。
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setPriority, constants } from 'node:os';
import { launch, findFfmpeg, wait } from './cdp.mjs';

const file = process.argv[2];
if (!file) { console.error('用法：node capture.mjs 步驟.json'); process.exit(2); }
const plan = JSON.parse(readFileSync(file, 'utf8'));
const base = path.dirname(path.resolve(file));
const outDir = path.resolve(base, plan.outDir || '.');
mkdirSync(outDir, { recursive: true });
const W = plan.w || 1920, H = plan.h || 1080, FPS = plan.fps || 30;
const FF = await findFfmpeg();

const b = await launch({ w: W, h: H, gpu: plan.gpu !== false, headful: !!plan.headful });
const page = b.page;
const renderer = await page.eval(`(() => { try { const g = document.createElement('canvas').getContext('webgl'); const e = g.getExtension('WEBGL_debug_renderer_info'); return g.getParameter(e.UNMASKED_RENDERER_WEBGL); } catch { return '（沒有 WebGL）'; } })()`).catch(() => '?');
console.log(`· 瀏覽器 ${W}×${H}，繪圖：${renderer}`);

// ---------- 錄影 ----------
let rec = null;
b.on('Page.screencastFrame', (p, sid) => {
  if (sid !== b.sessionId) return;
  page.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
  if (rec) rec.frames.push({ ts: p.metadata.timestamp, buf: Buffer.from(p.data, 'base64') });
});
async function recordStart(name) {
  rec = { name, frames: [], t0: Date.now() / 1000 };
  await page.send('Page.startScreencast', { format: 'jpeg', quality: plan.quality || 90, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
}
async function recordStop() {
  await page.send('Page.stopScreencast');
  const r = rec; rec = null;
  const tEnd = Date.now() / 1000;
  if (!r.frames.length) { console.warn('  ⚠ 沒錄到任何畫面：' + r.name); return; }
  const out = path.resolve(outDir, r.name);
  const ff = spawn(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=pc:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-color_range', 'tv', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  try { setPriority(ff.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  const first = r.frames[0].ts;
  const n = Math.max(1, Math.round((tEnd - first) * FPS));
  let j = 0, dup = 0;
  for (let i = 0; i < n; i++) {
    const tt = first + i / FPS;
    while (j + 1 < r.frames.length && r.frames[j + 1].ts <= tt) j++;
    if (i > 0 && r.frames[j].ts < tt - 1.5 / FPS) dup++;
    if (!ff.stdin.write(r.frames[j].buf)) await new Promise((res) => ff.stdin.once('drain', res));
  }
  ff.stdin.end();
  await new Promise((res) => ff.on('exit', res));
  const realFps = r.frames.length / Math.max(0.01, tEnd - first);
  console.log(`· 錄好 ${r.name}：${(n / FPS).toFixed(1)} 秒，實際每秒 ${realFps.toFixed(0)} 格${realFps < FPS * 0.8 ? '（⚠ 比目標 fps 低。畫面沒變化時瀏覽器本來就不送新格，沒關係；如果畫面一直在動，影片會頓，可以降解析度或關掉其他程式）' : ''}`);
}

// ---------- 步驟 ----------
const KEYMAP = { Space: ' ', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Shift: 'Shift', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Minus: '-', Equal: '=' };
const VK = { Space: 32, Enter: 13, Escape: 27, Tab: 9, Shift: 16, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Minus: 189, Equal: 187 };
function keyInfo(k) {
  // 接受 "F"、"KeyF"、"Digit1"、"1"、"Space"、"ArrowUp"
  let code = k, key = k;
  if (/^[a-z]$/i.test(k)) { code = 'Key' + k.toUpperCase(); key = k.toLowerCase(); }
  else if (/^[0-9]$/.test(k)) { code = 'Digit' + k; key = k; }
  else if (/^Key[A-Z]$/.test(k)) key = k.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(k)) key = k.slice(5);
  else key = KEYMAP[k] ?? k;
  const vk = /^Key[A-Z]$/.test(code) ? code.charCodeAt(3) : /^Digit/.test(code) ? 48 + +code.slice(5) : VK[code];
  return { code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text: key.length === 1 ? key : undefined };
}
async function keyEvent(k, type) {
  const info = keyInfo(k);
  if (type !== 'up') await page.send('Input.dispatchKeyEvent', { type: info.text ? 'keyDown' : 'rawKeyDown', ...info });
  if (type !== 'down') await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...info, text: undefined });
}
async function clickAt(x, y) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function run(steps) {
  for (const s of steps) {
    if (s.goto) await page.goto(s.goto);
    else if (s.wait != null) await wait(s.wait);
    else if (s.waitFor) { try { await page.waitFor(s.waitFor, s.timeout || 15000); } catch (e) { if (!s.optional) throw e; console.warn('  ⚠ 等不到（略過）：' + s.waitFor); } }
    else if (s.writeFile) { writeFileSync(path.resolve(base, s.writeFile), String(await page.eval(s.value))); console.log('· 寫入 ' + s.writeFile); }
    else if (s.eval) await page.eval(s.eval);
    else if (s.evalFile) await page.eval(readFileSync(path.resolve(base, s.evalFile), 'utf8'));
    else if (s.wheel) { const [x, y, dy] = s.wheel; for (let i = 0; i < (s.repeat || 1); i++) { await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy }); await wait(40); } }
    else if (s.log) { try { console.log('  ', s.label || s.log.slice(0, 60), '→', JSON.stringify(await page.eval(s.log))); } catch (e) { console.warn('  ⚠ log 失敗：' + String(e.message).split(String.fromCharCode(10))[0]); } }
    else if (s.click) {
      if (Array.isArray(s.click)) await clickAt(...s.click);
      else {
        const r = await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(s.click)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
        if (!r) throw new Error('找不到要點的東西：' + s.click);
        await clickAt(...r);
      }
    } else if (s.key) { for (let i = 0; i < (s.repeat || 1); i++) await keyEvent(s.key, 'press'); }
    else if (s.keyDown) await keyEvent(s.keyDown, 'down');
    else if (s.keyUp) await keyEvent(s.keyUp, 'up');
    else if (s.mouse) {
      const [x, y] = s.mouse, type = s.type || 'move';
      if (type === 'move') await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      else if (type === 'click') await clickAt(x, y);
      else await page.send('Input.dispatchMouseEvent', { type: type === 'down' ? 'mousePressed' : 'mouseReleased', x, y, button: s.button || 'left', clickCount: 1 });
    } else if (s.type != null && typeof s.type === 'string') await page.send('Input.insertText', { text: s.type });
    else if (s.shot) {
      writeFileSync(path.resolve(outDir, s.shot), await page.shot({ format: 'png' }));
      console.log('· 截圖 ' + s.shot);
    } else if (s.record) { await recordStart(s.record); await wait((s.seconds || 5) * 1000); await recordStop(); }
    else if (s.recordStart) await recordStart(s.recordStart);
    else if (s.recordStop) await recordStop();
    else if (s.steps) { for (let i = 0; i < (s.loop || 1); i++) await run(s.steps); }
    else console.warn('  ⚠ 看不懂的步驟：' + JSON.stringify(s));
  }
}

try {
  await run(plan.steps || []);
  if (rec) await recordStop();
} catch (e) {
  console.error('✗ ' + e.message);
  try { writeFileSync(path.resolve(outDir, '_error.png'), await page.shot({ format: 'png' })); console.error('  出錯時的畫面：' + path.resolve(outDir, '_error.png')); } catch {}
  process.exitCode = 1;
} finally {
  await b.close();
}
