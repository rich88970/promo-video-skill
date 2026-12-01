// 最小的 Chrome DevTools Protocol 客戶端：用 --remote-debugging-pipe（不需要 WebSocket、不需要任何 npm 套件）。
// 每次用一個暫時的瀏覽器設定檔，關閉後刪掉，不會碰到使用者平常的 Chrome。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, setPriority, constants } from 'node:os';
import path from 'node:path';

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function findBrowser() {
  const list = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const exe = list.find((p) => existsSync(p));
  if (!exe) throw new Error('找不到 Chrome 或 Edge（可用環境變數 CHROME_PATH 指定）');
  return exe;
}

/**
 * 開一個無頭瀏覽器，回傳 { send, on, page, close }。
 * opts.gpu：true 時嘗試用顯示卡畫 WebGL（錄遊戲畫面用），false 時用軟體繪製。
 * opts.headful：true 時開出視窗（無頭模式拿不到顯示卡時的備案）。
 */
export async function launch({ w = 1280, h = 720, gpu = true, headful = false, lowPriority = true } = {}) {
  const profile = mkdtempSync(path.join(tmpdir(), 'promo-video-chrome-'));
  const args = [
    '--remote-debugging-pipe',
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio',
    `--window-size=${w},${h}`,
  ];
  if (!headful) args.push('--headless=new');
  if (gpu) args.push('--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--use-angle=default');
  else args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  args.push('about:blank');

  const proc = spawn(findBrowser(), args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  if (lowPriority) try { setPriority(proc.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  proc.stderr.on('data', () => {});
  const toChrome = proc.stdio[3];
  const fromChrome = proc.stdio[4];

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  let buf = Buffer.alloc(0);
  fromChrome.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    let i;
    while ((i = buf.indexOf(0)) >= 0) {
      const msg = JSON.parse(buf.subarray(0, i).toString('utf8'));
      buf = buf.subarray(i + 1);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`)) : resolve(msg.result);
      } else if (msg.method) {
        for (const fn of listeners.get(msg.method) ?? []) fn(msg.params, msg.sessionId);
      }
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    toChrome.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  const on = (method, fn) => { if (!listeners.has(method)) listeners.set(method, []); listeners.get(method).push(fn); };

  const { targetInfos } = await send('Target.getTargets');
  const t = targetInfos.find((x) => x.type === 'page');
  const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  const S = (method, params) => send(method, params, sessionId);
  await S('Page.enable');
  await S('Runtime.enable');
  await S('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });

  on('Runtime.exceptionThrown', (p, sid) => { if (sid === sessionId) console.error('網頁例外：', p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text); });
  on('Runtime.consoleAPICalled', (p, sid) => {
    if (sid === sessionId && p.type === 'error') console.error('網頁錯誤：', p.args.map((a) => a.value ?? a.description).join(' '));
  });

  const page = {
    send: S,
    async goto(url) {
      const loaded = new Promise((r) => on('Page.loadEventFired', (_, sid) => sid === sessionId && r()));
      await S('Page.navigate', { url });
      await Promise.race([loaded, wait(30000)]);
    },
    async eval(expr) {
      const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expr, timeout = 15000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try { if (await page.eval(`!!(${expr})`)) return true; } catch {}
        await wait(150);
      }
      throw new Error(`等不到條件：${expr}`);
    },
    async shot({ format = 'png', quality } = {}) {
      const r = await S('Page.captureScreenshot', { format, ...(quality ? { quality } : {}) });
      return Buffer.from(r.data, 'base64');
    },
    async key(key, { type = 'press', code } = {}) {
      const k = { key, code: code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key), windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : undefined };
      if (type === 'press' || type === 'down') await S('Input.dispatchKeyEvent', { type: 'keyDown', ...k, text: key.length === 1 ? key : undefined });
      if (type === 'press' || type === 'up') await S('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
    },
    async mouse(x, y, { type = 'click', button = 'left' } = {}) {
      if (type === 'move') return S('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      if (type === 'click' || type === 'down') await S('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
      if (type === 'click' || type === 'up') await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
    },
  };

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await Promise.race([send('Browser.close'), wait(2000)]); } catch {}
    await Promise.race([new Promise((r) => proc.once('exit', r)), wait(3000)]);
    try { proc.kill(); } catch {}
    await wait(300);
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  };
  return { send, on, page, close, sessionId };
}

/** 找 ffmpeg：環境變數 FFMPEG_PATH → Python imageio-ffmpeg 內附的 → PATH 上的 ffmpeg。 */
export async function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const { spawnSync } = await import('node:child_process');
  for (const py of ['python', 'python3', 'py']) {
    const r = spawnSync(py, ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim() && existsSync(r.stdout.trim())) return r.stdout.trim();
  }
  return 'ffmpeg';
}
