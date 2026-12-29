# Lumina Drift v1.10.5

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.10.5.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.5.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.5.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.5.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW-on.svg)](RELEASE-NOTES-v1.10.5.md) [![詳細版](images/notes-buttons/full-zh-TW.svg)](RELEASE-NOTES-v1.10.5.full.md)

- **中低階平板燙金「傾斜預覽」流暢度大幅加速。** 導入靜態底層一次 GPU 烘焙、凸起高度圖快取、純 GPU 柔和陰影直出（移除軟體模糊與額外讀回），並針對受限平板提供拖曳降解析度與停手自動銳化，百層燙金作品轉動更跟手。
- **物件選取模式支援 2D 畫布點選、穿透多選、框選與直接拖動。** 點擊畫布顏色即可自動切換至該圖層並原地拖動，工具屬性新增「穿透選取（多圖層）」與「框選模式」，並保留一步復原／重做與 3D 物件相容切換。
- **清空圖層內容按鈕全面升級（全模式與簡單模式可用）。** 有選區時僅清空選區、無選區時清空圖層內容，支援多選圖層、向量圖層、一般資料夾與動畫資料夾（安全區分「僅清空目前影格」與「清空整個動畫資料夾」），於圖層面板、批次列、手機口袋模式與極簡膠囊皆可一鍵操作。
- **新手教學新增 4 門互動課程並接入設定搜尋。** 補齊「2D 骨骼動畫」、「2D 攝影機」、「透視尺規」與「3D 透視聯動」專屬互動練習板，在設定搜尋欄輸入關鍵字即可直達。
- **自動偵測系統主題與系統語言。** 新增「跟隨系統」深淺色主題與「跟隨系統（自動）」語言偵測，修正行動裝置簡繁體辨識並即時監聽系統切換，一併納入跨裝置設定同步包。
- **本機 MCP 伺服器功能全開（53 項工具）與重啟自動重連。** 支援固定偏好連線埠、持久化驗證碼、啟動自動開啟與記住寫入權限，並開放防缺口油漆桶填色、像素與 PNG 讀寫、畫布預覽擷取、一鍵自動中割、一鍵防溢色跨格自動上色、2D 攝影機與圖層燙金效果。

**多人合繪請由主持人和所有畫者一同升級至 1.10.5。**

| ![物件選取 2D 穿透多圖層選取、外框顯示與圖層批次清空](images/release-1.10.5/object-select-pierce.png)<br>**物件選取 2D 穿透多圖層選取與外框顯示** | ![新手教學新增透視尺規、3D 透視、骨骼與 2D 攝影機互動練習](images/release-1.10.5/onboarding-perspective.png)<br>**新手教學：透視尺規與 3D 透視互動練習板** |
| :---: | :---: |
| ![外觀設定新增跟隨系統主題與自動偵測系統語言](images/release-1.10.5/system-theme-lang.png)<br>**跟隨系統主題與自動系統語言偵測** | ![手機口袋單手模式一鍵清空圖層按鈕](images/release-1.10.5/mobile-pocket-clear.png)<br>**手機口袋簡單模式一鍵清空圖層內容** |

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Setup-1.10.5.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Portable-1.10.5.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.5-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.5-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.5.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Android-1.10.5.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.10.5.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Web-1.10.5.zip) |

升級前請先備份作品、筆刷與設定。

#### [![查看詳細更新內容](images/notes-buttons/more-zh-TW.svg)](RELEASE-NOTES-v1.10.5.full.md)
