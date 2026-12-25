# Lumina Drift v1.8.8

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.8.8.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.8.8.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.8.8.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.8.8.full.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.8.8.md) [![詳細版](images/notes-buttons/full-zh-TW-on.svg)](RELEASE-NOTES-v1.8.8.full.md)

**線上房間請全員更新**：主持人和所有畫者都要用 1.8.8，和舊版混用可能會漏筆畫。

### 1. 燙金卡片動畫
- 在燙金圖層的「傾斜預覽」按「做成動畫、匯出影片」，就能替卡片角度打關鍵影格、調速度曲線。
- 五種現成動作：左右輕擺、上下輕擺、繞圈、慢慢掃光、翻一下再回正。
- 影片可選 1080p、2K、4K 和 24、30、60 FPS，最長 30 秒；GIF 和 APNG 最大 1080p、最長 10 秒，可以是透明背景。
- 動作會跟著作品存檔，房間裡的人也看得到。

| ![燙金卡片：打關鍵影格，直接匯出影片](images/release-1.8.8/foil-motion.jpg)<br>**燙金卡片：打關鍵影格，直接匯出影片** |
| :---: |

### 2. 圖片、影片與變形
- 匯入的圖片是「檔案物件」，永遠從原檔重畫；可以回到原始大小、更換、連結外部檔案或點陣化。
- 影片是一個圖層，加上連動的音軌：可移動、剪頭尾、0.25 到 4 倍速，也能轉成動畫格。
- 變形有清晰、銳利、柔和、硬邊四種，同一圖層連續變形不會越變越糊。
- 48 MB 以內的原檔會存進作品；更大的影片留在你的裝置，別人看到的是小尺寸版本。

| ![變形：清晰、銳利、柔和、硬邊](images/release-1.8.8/transform.jpg)<br>**變形：清晰、銳利、柔和、硬邊** |
| :---: |

### 3. 動畫與自動上色
- 時間軸可調軌道高度、收合、拖曳排序，並跨軌道框選多格一起移動、改長度、複製或刪除。
- 用資料夾做的膠片現在有縮圖；開啟有動畫的檔案會自動打開時間軸。
- 跨格自動上色把陰影、亮面和色線放在各自的圖層；色線可以隱藏、換成旁邊的顏色或單一顏色。
- 自動畫中割可以一起讀取多個線稿圖層。

| ![影片和動畫格放在同一條時間軸](images/release-1.8.8/timeline.jpg)<br>**影片和動畫格放在同一條時間軸** |
| :---: |

### 4. 顏色、筆刷與向量線
- 常用色票和顏色歷史是獨立面板，可以停靠、懸浮或開成視窗。
- 「鎖定灰度」時，吸色和點色票只換色相和鮮豔度，明暗不變。
- 向量線可以框選多個控制點，拖動也更順。
- 平板可以把觸控工具列放到畫布上方，並自己挑選工具。

### 5. 網頁版
- 固定網址可以選單機模式，開過一次就能離線使用。
- 有新版本時會出現按鈕，不會自己重新載入；也會提醒你備份作品。
- iPhone 和 iPad 還沒有在真機上完整測過，重要作品請記得存檔。

| ![平板上的網頁版](images/release-1.8.8/web.jpg)<br>**平板上的網頁版** |
| :---: |

### 6. 更快、更省記憶體
- 3 分鐘動畫（981 MB）開檔 23 → 3 秒；220 個圖層、8600×6000 的作品 13.5 → 6.5 秒。
- 濾鏡只計算選取範圍附近；8600×6000 整張高斯模糊套用 2.3 → 1.0 秒。
- 很多圖層時縮放、平移和拖時間軸都更順，筆刷庫和素材庫也開得更快。
- 資訊面板可以看效能數據、釋放記憶體，並匯出診斷檔。

### 7. 修正
- 兩人同時畫在很近的地方，不再漏掉其中一人的筆畫。
- 直連房間復原時，不再擦掉別人後來畫的筆畫；刪除自己的圖層可以復原；圖層順序、隱藏、鎖定和紙色會同步。
- 縮放時還沒載入的地方不再缺色。
- 素材庫的圖片不再因為總量超過約 5 MB 而在重開後消失。
- 圖層名稱和文字裡的 emoji 不再偶爾存壞；GIF 匯出的長度準確。

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Setup-1.8.8.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Portable-1.8.8.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg), [Lumina-Drift-Paint-Mac-1.8.8-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.8.8-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-amd64.deb), [Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.8.8.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Android-1.8.8.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.8.8.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Web-1.8.8.zip) |

可以直接覆蓋安裝 1.8.7，作品和設定都會保留。
