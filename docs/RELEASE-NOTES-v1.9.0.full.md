# Lumina Drift v1.9.0

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.9.0.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.9.0.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.9.0.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.9.0.full.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.9.0.md) [![詳細版](images/notes-buttons/full-zh-TW-on.svg)](RELEASE-NOTES-v1.9.0.full.md)

**線上房間請全員更新**：主持人和所有畫者都要用 1.9.0，避免骨架、變形、調色檔與新圖層附件在舊版房間中同步異常。

### 1. 2D 骨架、變形關鍵影格與動態模糊
- **2D 骨架動畫**：可在畫布上直接建立骨架（含人形與四足範本），支援整層綁定或平滑權重彎曲、權重筆刷修正、反向運動（IK）與關節角度限制，並附姿勢庫（儲存、左右鏡射、套用到其他角色）及切換部件支援。
- **變形關鍵影格**：圖釘與網格點皆可打關鍵影格並套用緩動曲線；網格與權重以圖層附件保存，播放時由顯示卡即時變形，可一鍵烘焙成逐格畫面再細修。
- **動態模糊與殘影**：依關鍵影格、群組、骨架與攝影機的移動量自動計算快門動態模糊與殘影（可調張數、間隔、淡出與顏色）；預覽輕量、輸出高品質，並於匯出視窗顯示額外耗時倍率。

| ![2D 骨架與變形關鍵影格時間軸](images/release-1.9.0/rig-deform.jpg)<br>**2D 骨架與變形關鍵影格時間軸** |
| :---: |

### 2. 長鏡頭音畫同步、多層景深、直接錄音與字幕
- **長鏡頭音畫同步**：修正播放途中每格重啟音訊節點與長幀卡頓造成的永久脫鉤，改以硬體音訊時鐘主導同步，並補齊循環折返預排程與原地音量更新。
- **多層景深**：圖層與群組新增距離值與關鍵影格，提供側面示意圖拖曳遠近、移動時自動補償大小、焦點距離模糊與邊緣露出提示。
- **時間軸直接錄音**：可從目前格邊播放邊錄音，支援倒數、音量表、延遲校正與保留多組錄音嘗試（takes），並於麥克風與語音聊天同時使用時主動提醒。
- **字幕與對白**：支援匯入與匯出 SRT／VTT 字幕、建立字幕軌並對應分鏡，提供安全框渲染與影片燒錄或外掛字幕檔匯出。

| ![多層景深、錄音字幕與長片快取時間軸](images/release-1.9.0/animation-suite.jpg)<br>**多層景深、錄音字幕與長片快取時間軸** |
| :---: |

### 3. 高品質影片輸出與長片磁碟播放快取
- **高品質影片與中介輸出**：桌面版新增零內嵌系統 FFmpeg 橋接（選用偵測），並提供純前端無損透明 MOV（PNG-RGBA）、雙編碼器透明 WebM、連號圖片＋16/24-bit WAV 打包、位元率與色彩標記設定。
- **多鏡頭匯出佇列**：支援多鏡頭依序輸出、暫停、續傳、重試與錯誤影格定位，取消時不留殘檔。
- **長片磁碟播放快取**：記憶體裝不下的影格以壓縮形式溢出寫入本機磁碟，支援容量上限設定與手動清除、方向感知預載、閒置預熱下一鏡頭、依圖層版本局部失效，以及時間軸「記憶體／磁碟／未快取」三態狀態條。

### 4. 向量進階筆刷、色彩工具、即時填充與 PDF／PSD 出版
- **向量線進階筆刷與局部粗細**：向量筆畫可綁定進階筆刷（固定種子確保重繪一致），支援節點獨立拖曳粗細控制點、起收筆曲線預設與局部快取重繪。
- **調色檔與頻率分離**：支援匯入／匯出 `.cube` 3D LUT（17／33／65 格）作為調整圖層並可調強度（錯誤時指出行號），並新增一鍵頻率分離（拆成色彩層與質感層群組，支援半徑預覽）。
- **和諧配色錨點、色盤萃取與色彩檢視**：主色輪直接顯示五種和諧配色錨點，支援從畫布／參考圖萃取主色、點綴色與暗部色，並新增三種色覺模擬與 3–7 階明度檢視（僅影響本地顯示，不影響匯出與他人）。
- **漸層／圖樣即時填充與路徑布林運算**：即時填充新增漸層與圖樣並可於畫布拖曳方向範圍；封閉路徑支援聯集、相減、交集與排除，保留可編輯組合並可確定合併。
- **多頁 PDF 與可編輯文字 PSD**：支援分頁串流匯出多頁 PDF（含出血、裁切標記、頁碼、單頁／跨頁）及分鏡表 PDF（含特效與音效欄自動換行）；PSD 匯出保留文字內容、字型、大小、顏色與位置並附點陣備用圖。

| ![向量進階筆刷、色輪和諧錨點與色彩檢視](images/release-1.9.0/vector-color.jpg)<br>**向量進階筆刷、色輪和諧錨點與色彩檢視** |
| :---: |

### 5. 整合參考圖、工作區與全畫面介面優化
- **參考圖系統整合**：統一參考圖管理，提供「畫布內貼圖／懸浮置頂／獨立視窗」三態切換，保留高清原圖、灰階檢視、獨立視窗跨窗吸色與多人房間共同參考；修正手機空狀態與畫布不透明度膠囊。
- **停筆成形升級**：重構愛心曲線為對稱平滑三次貝茲，修正拉長／拉寬產生折角問題，並新增 8 種形狀的「尖角圓滑度」與「愛心底部飽滿度」調整。
- **多格漸變緩動曲線**：多格批次修改的漸變模式支援線性、緩進、緩出、緩進緩出、階梯與自訂貝茲曲線，單次套用維持單步復原。
- **縮圖與分割副視口**：修正作品縮圖重開後還原舊圖的問題，改為正方形高畫質縮圖；分割副視口依縮放與 DPR 動態提高清晰度並補上窄版關閉鈕。
- **全畫面 UI 檢查與修正（U1）**：修復浮動視窗被側欄遮擋問題（`ToolWindow` 改為 portal 渲染），補回時間軸「順移」開關與右側固定匯出／關閉鈕、多鏡頭快速切換、單行色票防折行、精簡底部檢視列、調整預設工作站版面，並修正 3D HUD 避讓透視尺與四語系細節文字。

| ![整合參考圖視窗與高解析分割副視口](images/release-1.9.0/workspace-ref.jpg)<br>**整合參考圖視窗與高解析分割副視口** |
| :---: |

### 6. 透視對齊與 3D 基礎擴充
- **貼合透視橢圓與 3D 地板網格**：透視橢圓尺新增地面／左牆／右牆貼合模式並避開消失線；連動 3D 時透視地面網格可依公尺對齊 3D 地板。
- **周圍倒影與人偶手指關節基礎管線**：材質加入金屬／燙金／玻璃「周圍倒影」強度滑桿（預設 0，舊檔逐像素不變）；9 個人偶加入 30 節手指關節資料結構、關鍵影格與房間同步，並提供收合式手掌點擊展開與左右手獨立手勢預設介面。

### 7. 已知說明與未測範圍
- **3D 後續精修項目**：金屬／燙金／玻璃周圍倒影的物理質感融合、人偶手指綁定細節、馬克杯中空造型、四款新車輛（廂型車／跑車／速克達／檔車）與可動道具（雨傘開合、書與書櫃密度）已排入後續更新持續完善，不影響本版核心繪圖與動畫功能。
- **尚未在實機完整驗證的項目**：外部專業 GUI 剪輯軟體載入匯出檔、真實 iPhone／iPad Safari 引擎、真實數位繪圖板硬體、macOS 與 Linux 實機操作、從舊版本直接覆蓋安裝流程。

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Setup-1.9.0.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Portable-1.9.0.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg), [Lumina-Drift-Paint-Mac-1.9.0-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.9.0-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-amd64.deb), [Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.9.0.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Android-1.9.0.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.9.0.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Web-1.9.0.zip) |

可以直接覆蓋安裝 1.8.8，作品和設定都會保留。
