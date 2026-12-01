# promo-video（Claude Code skill）

幫任何產品做宣傳短片（mp4）的 Claude Code skill：找賣點、寫腳本和鏡頭清單、錄產品畫面、排版動畫、配樂，最後渲染成影片。適用遊戲、App、網站、SaaS、實體商品、活動、課程、服務。

詳細流程和規則見 [SKILL.md](SKILL.md)。

## 安裝

```bash
git clone <這個倉庫的網址> ~/.claude/skills/promo-video
```

Windows 是 `C:\Users\<你>\.claude\skills\promo-video`。之後在 Claude Code 裡說「幫我做宣傳影片」，或輸入 `/promo-video`。

## 需要

- Node.js 18 以上（不用裝 npm 套件）
- Chrome 或 Edge
- ffmpeg（找不到時會用 Python `imageio-ffmpeg` 內附的那支）
- Python＋numpy（產生配樂用；scipy 有的話更快）

## 檔案

```
SKILL.md                 流程與原則（賣點、鏡頭清單、證據規則、多樣性規則）
scripts/capture.mjs      照步驟檔操作網頁，截圖、錄影
scripts/sheet.mjs        素材總覽圖（盤點、挑片、檢查多樣性）
scripts/render.mjs       分鏡 → 逐場景預覽檢查表或 mp4（會自動檢查分鏡）
scripts/music.py         產生沒有版權問題的配樂（5 種風格，對齊剪接點）
scripts/tts.mjs          作業系統內建語音念旁白
scripts/cdp.mjs          用 --remote-debugging-pipe 控制 Chrome 的共用模組
assets/player.html       影片版型、轉場
references/              copywriting.md 腳本、storyboard.md 分鏡格式、capture.md 錄素材
```

## 快速試用

```bash
node scripts/render.mjs promo/storyboard.json --preview   # 逐場景檢查表 storyboard-preview/sheet.png
node scripts/render.mjs promo/storyboard.json             # 輸出 mp4
```
