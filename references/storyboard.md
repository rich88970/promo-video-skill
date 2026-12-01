# 分鏡格式（storyboard.json）

路徑都相對於分鏡檔所在的資料夾。

```json
{
  "size": "16:9",                 // "16:9"、"9:16"、"1:1"、"4:5"，或 [寬, 高]
  "resolution": 1080,             // 短邊像素（預設 1080）
  "fps": 30,
  "output": "promo.mp4",          // 預設：分鏡檔名.mp4
  "transition": "fade",           // 預設轉場：cut、fade、flash、slide、slide-up、zoom、wipe
  "snapToBeat": true,             // 剪接點對齊配樂拍子（要有 bpm）
  "snapBeats": 2,                 // 對齊到每幾拍（1＝每拍，2＝每兩拍，4＝每小節）
  "theme": {
    "accent": "#4de3f0",          // 強調色（標籤底色、**重點字**、按鈕）：用產品的品牌色
    "accent2": "#ff6a3d",         // 第二色（背景光暈）
    "bg": "#0b0d14",              // 沒有畫面時的背景
    "font": "\"Noto Sans TC\", \"Microsoft JhengHei\", sans-serif",
    "fontUrl": "https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@600;900&display=swap",
    "watermark": "logo.png",      // 右上角浮水印：圖片路徑或文字（可省略）
    "progressBar": false
  },
  "audio": {
    "music": { "generate": { "mood": "energetic", "bpm": 126, "seed": 7 } },  // 或 "music": "我的音樂.mp3"，或 null（不要音樂）
    "musicVolume": 0.8,
    "voice": { "name": "Microsoft Hanhan Desktop", "rate": 0 },               // 內建語音（場景有 voice 才會用）
    "sfx": [ { "src": "boom.wav", "at": 12.5, "volume": 0.8 } ]               // 整支影片的音效（秒數是絕對時間）
  },
  "scenes": [ ... ]
}
```

## 場景共通欄位

| 欄位 | 說明 |
|---|---|
| `type` | 場景種類（見下） |
| `duration` | 秒數（開了 snapToBeat 會微調） |
| `media` | 畫面：`"圖或影片路徑"` 或 `{ "src": "...", "start": 3.2, "speed": 1, "fit": "cover", "position": "50% 30%" }`。影片用 `start` 挑從第幾秒開始；`speed` 0.5＝慢動作；`fit: "contain"` 不裁切；`position` 決定裁切時保留哪一塊；`focus`（例如 `"30% 20%"`）是鏡頭往哪裡推近（framed 場景裡也有效，用來把大截圖推近到重點） |
| `shows` | **這段畫面一定要看得到什麼**（例如「首領本人」「4 個玩家同時在畫面裡開槍」「匯出按鈕被按下、檔案出現」）。介紹賣點的場景必填；預覽檢查表會把它寫在每列旁邊，用來確認開頭、中間、結尾三格都看得到 |
| `headline` | 大標。`\n` 換行，`**字**` 變強調色。≤ 12 個字最好 |
| `sub` | 小字說明（可省略） |
| `kicker` | 大標上面的小標籤，例如「01 · 連線合作」 |
| `size` | 大標大小：`xl`、（預設）、`md` |
| `motion` | 畫面的鏡頭運動：`zoom-in`、`zoom-out`、`pan-left`、`pan-right`、`pan-up`、`pan-down`、`punch`、`none`（圖片預設 zoom-in，影片預設 none）。`motionStrength` 調強弱（預設 1） |
| `textStyle` | 字出現的方式：`pop`（跳出來）、`rise`（往上浮）、`type`（打字） |
| `transition` | 這個場景怎麼「進來」（覆蓋全域預設）；`transitionDuration` 秒數 |
| `voice` | 這段的旁白：文字（用內建語音念），或 `{ "src": "我錄的.wav", "at": 0.2, "volume": 1 }` |
| `sfx` | 這段的音效：`[ { "src": "hit.wav", "at": 0.3, "volume": 0.7 } ]`（秒數從場景開始算） |
| `drop` | `true`：配樂的主段從這個場景開始（預設第 2 個場景） |

## 場景種類

### hook — 開場鉤子
滿版畫面（調暗）＋正中間的大字。`dim`：畫面調暗程度（預設 0.45）。`media.blur`：模糊。
```json
{ "type": "hook", "duration": 2.5, "media": { "src": "footage/fight.mp4", "start": 4 }, "headline": "開槍，**還是蓋塔？**", "sub": "兩個都要。" }
```

### media — 滿版畫面＋標題
介紹一個賣點最常用的。`align: "left"`（橫式）：字放左邊、垂直置中。
```json
{ "type": "media", "duration": 3.5, "media": "footage/coop.mp4", "kicker": "01 · 四人連線", "headline": "找朋友**一起守**", "sub": "開瀏覽器就能玩，不用下載" }
```

### framed — 介面放進視窗框
App、網站、後台、設定頁。背景是同一張畫面的模糊版。框裡的畫面預設會慢慢推近（`motionStrength` 預設 0.6，畫面空白多時調到 2～3 並用 `media.focus` 對準重點）。介面截圖**一定用 framed**：用 media 滿版放的話，大標會壓在介面的字上。`chrome: false` 拿掉視窗上方的三個圓點。
```json
{ "type": "framed", "duration": 3.5, "media": "shots/dashboard.png", "headline": "一個畫面看完**所有數據**" }
```

### montage — 快速剪接
`media` 是陣列，平均分配時間（或用 `cutEvery` 指定每段秒數），每次切換會閃一下。適合「內容很多」「很熱鬧」。
```json
{ "type": "montage", "duration": 3, "media": ["a.mp4", { "src": "b.mp4", "start": 2 }, "c.png"], "headline": "**33** 把槍、6 種流派" }
```

### list — 重點列表
2～4 項，一項一項出現。`icon` 用 emoji 或一兩個字。`media` 當模糊背景（可省略）。
```json
{ "type": "list", "duration": 4, "headline": "為什麼選我們", "items": [
  { "icon": "⚡", "title": "三秒上手", "text": "不用設定" },
  { "icon": "🔒", "title": "資料不外流", "text": "全部在你的電腦" } ] }
```

### stat — 數字往上數
數字必須是真的。`decimals`、`prefix`、`suffix` 可選。
```json
{ "type": "stat", "duration": 3, "headline": "內容量", "stats": [
  { "value": 12, "label": "座塔" }, { "value": 33, "label": "把槍" }, { "value": 18, "label": "波敵人" } ] }
```

### quote — 評價
只放使用者給的真實評價；`sub` 是誰說的。

### cta — 結尾行動呼籲
`logo`（圖片）、`headline`（產品名）、`sub`（一句話）、`button`（按鈕字）、`url`。至少 3 秒。
```json
{ "type": "cta", "duration": 4, "media": "footage/wide.mp4", "headline": "射擊塔防", "sub": "1～4 人連線，瀏覽器就能玩", "button": "立即開玩", "url": "example.com" }
```
`url` 必填（網址、商店名稱或「搜尋 XXX」）。

## 渲染前的自動檢查

render.mjs 開頭會印「分鏡檢查」：介紹賣點的場景沒寫 shows、同一個素材檔用在多個場景、相鄰場景用同一個檔、素材種類太少、沒有 cta 或 cta 沒有 url、大標超過兩行或一行超過 14 個字、字多但停太短。警告要處理掉。它只看得出「檔案」重複，看不出「畫面長得像」，所以還是要用 sheet.mjs 和預覽圖親眼檢查。

## 時間怎麼算

場景首尾相接；轉場時新場景從邊界開始「疊進來」，舊場景多畫轉場那段時間（所以影片素材要比 `duration` 多一點，render 會自動多抽 0.5 秒）。影片素材不夠長時最後一格會停住，render 會警告。

## 加新樣式

場景樣式都在 `assets/player.html` 的 `BUILD.xxx`，每種是「建立 DOM」＋「update(場景內時間)」。所有動畫都必須只看時間 t（不能用 CSS transition、setTimeout、requestAnimationFrame），渲染才會一格一格對得上。
