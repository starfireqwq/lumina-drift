# Lumina Drift v1.9.0

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.9.0.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.9.0.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.9.0.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.9.0.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW-on.svg)](RELEASE-NOTES-v1.9.0.md) [![詳細版](images/notes-buttons/full-zh-TW.svg)](RELEASE-NOTES-v1.9.0.full.md)

- **2D 骨架與變形動畫**：在畫布上建立角色骨架（含反向運動與姿勢庫），圖釘與網格點皆可打關鍵影格與緩動曲線，並新增動態模糊與殘影。
- **長鏡頭動畫與錄音字幕**：音畫改由硬體音訊時鐘主導大幅降低脫鉤，新增多層景深、時間軸直接錄音、SRT/VTT 字幕與磁碟壓縮長片播放快取。
- **高品質影片與出版輸出**：支援無損透明 MOV、透明 WebM、連號圖＋24-bit WAV 打包、系統 FFmpeg 橋接、多鏡頭匯出佇列，以及多頁 PDF 與可編輯文字 PSD。
- **插畫向量與色彩升級**：向量線可套用進階筆刷並個別調整節點粗細；新增 `.cube` 3D 調色檔、頻率分離、色輪和諧錨點、色覺檢視、漸層／圖樣填充圖層與路徑布林運算。
- **整合參考圖與工作區全面優化**：參考圖整合「畫布內／懸浮置頂／獨立視窗」三態切換；高解析分割副視口、停筆成形愛心平滑與圓角、多格漸變緩動曲線，以及全畫面 UI 細節與四語系打磨。
- **透視與 3D 基礎擴充**：新增貼合透視平面的橢圓與 3D 地板公尺對齊網格，並加入金屬／玻璃周圍倒影強度與人偶手指關節控制介面（精修與新模型將於後續版本持續完善）。

**線上房間請全員更新**：主持人和所有畫者都要用 1.9.0，避免骨架、變形、調色檔與新圖層附件在舊版房間中同步異常。

| ![2D 骨架與變形關鍵影格時間軸](images/release-1.9.0/rig-deform.jpg)<br>**2D 骨架與變形關鍵影格時間軸** | ![多層景深、錄音字幕與長片快取時間軸](images/release-1.9.0/animation-suite.jpg)<br>**多層景深、錄音字幕與長片快取時間軸** |
| :---: | :---: |
| ![向量進階筆刷、色輪和諧錨點與色彩檢視](images/release-1.9.0/vector-color.jpg)<br>**向量進階筆刷、色輪和諧錨點與色彩檢視** | ![整合參考圖視窗與高解析分割副視口](images/release-1.9.0/workspace-ref.jpg)<br>**整合參考圖視窗與高解析分割副視口** |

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

#### [![查看詳細更新內容](images/notes-buttons/more-zh-TW.svg)](RELEASE-NOTES-v1.9.0.full.md)
