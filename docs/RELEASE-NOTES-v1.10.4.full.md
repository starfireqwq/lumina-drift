# Lumina Drift v1.10.4

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.10.4.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.4.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.4.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.4.full.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.10.4.md) [![詳細版](images/notes-buttons/full-zh-TW-on.svg)](RELEASE-NOTES-v1.10.4.full.md)

多人合繪請由主持人和所有畫者一同升級至 1.10.4。

### 1. 全平台 2D 攝影機操作與觸控升級

- 修正選中攝影機圖層時，外層橘色關鍵影格框、重複運動路徑與「原位作畫」提示條重疊並攔截觸控的問題。
- 整個藍色攝影機框內部皆可直接拖曳平移；在窄螢幕或縮小的攝影機框上會自動擴大觸控熱區、外推旋轉把手並調整 `CAM` 標籤位置避免重疊。
- 畫布底部新增可收合的攝影機控制列：支援「全部／移動／縮放／旋轉」模式隔離防誤觸、水平（X）／垂直（Y）鎖軸、縮放與旋轉微調滑桿、方向微移鈕、上／下關鍵幀切換、即時鏡內預覽與一鍵歸零。
- 新增「空白區手勢控鏡」開關：開啟後可在螢幕任意空白處單指平移攝影機、雙指捏合縮放與扭轉旋轉，手機上再也不怕手指遮擋小鏡頭框。

### 2. 工具與圖層分頁懸浮彈窗

- 平板極簡、手機口袋單手與電腦極簡模式的所有工具與圖層按鈕皆支援貼邊懸浮彈窗，並內建分頁切換（工具附帶「工具屬性」、圖層附帶「圖層屬性與效果」、色彩附帶色輪／色票／歷史色）。
- 設定頁的觸控與工作區分頁新增「工具懸浮彈窗開啟方式」三段選項：點擊開啟、長按開啟、關閉。

### 3. 全模式圖片／影片匯入與 iOS／iPadOS 修復

- 專業、平板與手機模式全面補齊「匯入圖片／影片到目前畫布」入口（檔案選單、圖層面板列與極簡膠囊皆可直接使用，不需依賴桌面拖放）。
- 修正 iOS／iPadOS Safari 檔案選取器無法勾選影片、未掛載 DOM 的 `<video>` 無法解碼首幀、以及非 HTTPS 區網缺少 `crypto.subtle` 導致匯入失敗的問題。

### 4. 自由變形分步復原、細虛線外框與視窗選單同步

- 自由變形內建獨立步進歷史（最多 100 步）：依序執行縮放、旋轉或翻轉後，按復原（`Ctrl+Z`、雙指點按或變形列復原鈕）只會退回上一步操作並留在變形介面，亦可逐步重做。
- 變形框外框改為銳利的 1 px 雙層 SVG 虛線，不再遮擋線稿細節。
- 極簡模式自訂膠囊新增「自由變形」、「向量」、「尺規」與「時間軸」捷徑。
- 修正頂部「視窗」選單與設定頁勾選「對齊」、「濾鏡」、「洋蔥皮與透光台」時視窗未彈出的同步問題。

### 5. 精簡動畫時間軸、橫向滑動提示與動畫資料夾強化

- 動畫時間軸兩排工具列全面去冗長文字、改為緊湊圖示與完整懸停提示，避免功能按鈕被擠出可視範圍。
- 將「新建動畫資料夾」與「新建動畫膠片」移至第二排最前端；即使畫布上僅有影片軌，也可直接一鍵建立動畫資料夾或首張膠片。
- 工具列橫向超出螢幕寬度時，左右邊緣會顯示漸層遮罩與可點擊的 `‹` / `›` 捲動提示箭頭。
- 強化 `.clip` 動畫資料夾的匯入容錯（支援非 1 的正整數旗標、無 CMT／空排格軌道與純 JS 解壓備援）；離線模式下圖層面板改以藍紫色膠片圖示盒與 `fps` 徽章清楚區分動畫資料夾，並新增「新增動畫資料夾」按鈕與右鍵「轉為動畫資料夾」。

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Setup-1.10.4.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Portable-1.10.4.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.4-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.4-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.4.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Android-1.10.4.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.10.4.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Web-1.10.4.zip) |

升級前請先備份作品、筆刷與設定。
