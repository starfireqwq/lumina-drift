# Lumina Drift v1.10.0

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.10.0.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.0.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.0.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.0.full.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.10.0.md) [![詳細版](images/notes-buttons/full-zh-TW-on.svg)](RELEASE-NOTES-v1.10.0.full.md)

多人合繪請由主持人和所有畫者一同升級至 1.10.0。

### 1. 在裝置間接續作品與設定

- 在「設定」開啟「雲端同步」，選擇已由雲端服務同步的資料夾，或填入 WebDAV 伺服器網址、帳密及選填的資料夾路徑。套用 WebDAV 設定後，先按「測試連線」。
- 按「掃描作品」查看本機與雲端的狀態，選擇要上傳或下載的作品。同一件作品在兩邊都修改時，會建立衝突副本，保留兩份供你比較。下載正在編輯的作品前，請先關閉畫布。協作房間的作品不在同步範圍內。
- 想在離開畫布時決定是否上傳，可勾選「關閉畫布時詢問是否同步」，再選「同步後關閉」或「直接關閉」。要帶走筆刷與偏好設定，請啟用「同步筆刷與設定包」，手動上傳，或下載並套用。套用不同的雲端設定前，可先匯出本機備份。
- 網頁版連 WebDAV 請使用 HTTPS，並在伺服器上允許來自應用程式網址的 CORS 請求。網頁版只在目前分頁的記憶體中保留密碼。原生應用程式會在裝置上加密儲存 WebDAV 密碼。雲端同步只在固定應用程式網址的網頁版開放，臨時通道及其他非固定站點會停用。
- 瀏覽器無法選取同步資料夾時，可透過「檔案」App 或系統檔案選擇器手動匯出及匯入 `.lumina` 作品，也能用檔案搬移筆刷與設定包。

### 2. 無限畫布、32K 固定尺寸與高色深

- 在單機作畫工作區按「新建畫布」，可選「無限畫布」向四周延伸作畫，或設定固定寬高，單邊最高 32K 像素。大範圍填色和大型匯出仍可能耗用大量記憶體。
- 用無限畫布頂端的「輸出框」拖出要匯出的範圍。填色、魔術棒及全畫布濾鏡需要有限範圍，可先建立選區。動畫時間軸使用固定尺寸，可用輸出框轉成固定畫布。
- 建立單機畫布時，在「色深」選擇「16-bit 高色深」。在支援的螢幕上開啟 Display P3 寬色域顯示，這項顯示設定只影響預覽。匯出 PNG 或 PSD 時可選 16 位元輸出。此輸出僅處理原尺寸的點陣圖層，合成時不套用圖層特效或混合模式。部分行動裝置的 16 位元畫布尺寸上限較低。
- 裝置不支援 RGBA16F 時會以 8 位元顯示。16 位元多人房需要所有成員的裝置支援 RGBA16F，否則會暫停編輯。

### 3. 公開大廳與區域網路快速開房

- 透過 HTTPS 開啟公開大廳，可瀏覽房間並直接加入，或按「敲門加入」等候房主或管理員核准。開房時可設定可見性、密碼、加入方式和新成員是否可畫。房主或管理員可審核敲門申請、管理編輯權限、移出並封鎖成員，也可將房間下架。跨站刊登房間需伺服器支援。
- 大家連上同一區網時，在 Android 應用程式或電腦版的直連面板選「區域網路快速開房」。同一區網支援乙太網路與 Wi-Fi 混用。區網內的朋友可掃描附近房間、掃房主的 QR Code，或輸入房主網址和房號。區網快速房不會刊登在公開大廳，Android 應用程式可直接開房。網頁版可掃房主的 QR Code 加入，開房與搜尋附近房間須用應用程式。HTTPS 網頁若擋下區網連線，可改用 6 位房號的信令方式或交換離線邀請碼。
- 要使用由電腦主持的區網協作，請在主持電腦上開啟流光桌面版，再讓同網的畫者用該電腦分享的區網網址加入。

### 4. 自訂分鏡 PDF 與擷取範圍

- 在時間軸開啟「分鏡表」，按「畫面比例」選預設、輸入寬高比例，或輸入像素寬高。自訂比例可從 1 比 4 到 4.5 比 1。匯出 PDF 前，可選擇統一填滿版面，或讓各鏡次依自己的擷取比例顯示。
- 在鏡次按「擷取畫布」，可跟隨分鏡表比例、使用整張畫布，或對齊攝影機框。拖曳框內可移動位置，拖四角可在維持比例下改變大小，完成後按「確認擷取」。

### 5. 變形圖釘、3D 姿勢與材質

- 打開變形關鍵影格並選「圖釘變形」，在畫布空白處雙擊，或開啟「新增圖釘」後點按畫布。可以拖曳黃色圖釘，選取後也能用控制柄旋轉。要移除圖釘，可用刪除鈕或按右鍵，至少須保留一顆。
- 在 3D 人偶選取左手或右手手掌，展開手指關節逐節擺姿勢。選取四款可動載具中的一款，再到「車輛關節」調整車輪轉動、前輪轉向或龍頭方向，控制項依車型而定。
- 調整金屬材質的「周圍環境倒影」，就能讓附近的物體和地面映在表面。想做出隨視角變化的虹彩，可在 3D 材質調整「彩光」與「彩光模糊」。

### 6. 行動工作區、教學與效能

- 在「設定」開啟「新手教學」，可在練習板熟悉工具。手機和平板可在觸控設定編輯多條懸浮工具列，加入常用工具後拖曳把手排列。想留出更多作畫空間，可切到簡單模式（畫面中顯示為「純粹模式」）。
- 選區操作與快取管理有調整。想減少選區邊線動畫造成的重繪，可在「效能與記憶體」關閉選區邊線動畫，也可在同一處釋放快取記憶體。此版修正 Android 儲存流程與 Safari 的動態作品匯出。

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.10.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Setup-1.10.0.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.10.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Portable-1.10.0.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.0-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Mac-1.10.0-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.0-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Mac-1.10.0-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.0-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Linux-1.10.0-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.0-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Linux-1.10.0-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.0.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Android-1.10.0.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.10.0.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Web-1.10.0.zip) |

升級前請先備份作品、筆刷與設定。
