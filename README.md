# Lumina Drift Paint

**繁體中文** · [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md)

Lumina Drift Paint 是一款免費開源的專業繪圖與多人即時繪茶軟體。你可以離線作畫，也可以跨裝置在同一張畫布上同步創作。支援數位筆壓感、進階圖層、筆刷匯入與插件。

[下載最新版本](https://github.com/starfireqwq/lumina-drift/releases/latest) · [版本更新紀錄](docs/CHANGELOG.md) · [插件說明](docs/PLUGINS.md)

![Lumina Drift Paint 的多人繪茶與畫布介面](docs/images/screenshot.jpg)

## 核心功能

- **專業工具組、筆刷引擎與圖層系統**。14 個主工具分類（含獨立文字、漫畫、動畫與橡皮擦工具集）與輔助工具集支援經典展開模式、重複按快捷鍵循環切換，並記住各子工具設定；填充組整合單一油漆桶、智能填色（圍住塗抹／間隙補塗）與套索塗抹，橡皮擦提供 5 款獨立預設與四段抗鋸齒。筆刷引擎支援雙筆刷、色彩動態、水彩濕邊、減色顏料混色、多筆尖輪播、手抖修正、`.sut`／`.brushset` 深度還原匯入與 `.abr`（v6.2）筆刷組匯出。提供 8 色圖層色標、非破壞性草稿染色、「用紙」底色切換、快速遮色片（`Q`）、色域選取、向量橡皮擦，以及 4K～8K+ 大畫布 Tile GPU LRU 記憶體池化與高畫素大圖保護機制。
- **尺規系統、效率面板與變形工具**。內建集中線／放射狀尺規、曲線／貝茲特殊尺規、圖層綁定尺規與純 2D 1/2/3 點透視空間網格。浮動工具面板可縮為圖標小球並磁吸合併成橫／直向膠囊 Dock；提供圖層搜尋多維篩選（`Ctrl+Shift+F`）、同畫布獨立鏡像檢視窗（`Alt+Shift+M`）、可視化歷史面板（`Alt+Shift+H`）與工作區預設集（`.lumina-workspace.json`），另有即時畫布導覽器、子視圖（Sub View）、色域遮罩、色彩歷史（`.aco`／`.gpl`）、迷你混色盤、快顯輪盤、ColorDrop 拖色填色、快速形狀（QuickShape）、操控變形（Puppet Warp）與四方連續平鋪（Wrap-Around）。
- **非破壞性調整、筆觸質感、自動動作與專業 2D 動畫**。提供 6 種即時調整圖層（含即時直方圖與濾鏡分屏對比）、4 種非破壞性圖層樣式、起收筆收尖／後修正、非破壞性用紙紋理，以及剪裁遮色片與圖層／群組蒙版。全域快速指令列可用 `Ctrl+K`（macOS `Cmd+K`）開啟並模糊搜尋指令。自動動作（`.lumina-action`）新增 7 種步驟，批次精靈支援多圖層套用與單次復原，以及多檔案批次處理。富文本支援本機字型檢索與直橫排標點避頭尾；2D 動畫內建**分鏡表（Storyboard）**（卡片／日系直式分鏡、草稿畫布、Animatic 預演、PNG／HTML／CSV 匯出與一鍵套用時間軸）與**直式律表（X-Sheet）**，時間軸支援片段分割／組合、頭尾非破壞性修剪、Ctrl 多選批次平移、圖層色標聯動、1,600 格停格去重 24fps 滑動視窗 RAM Proxy、隱藏膠片遮色片休眠、洋蔥皮 Out-of-Pegs、高速翻頁鍵（`Shift+\` `）、音訊波形與 MP4／WebM 混音匯出，另有向量線簡化／自動接線、漫畫分格與對話氣泡。
- **商業印刷色彩管理、防盜保護與檔案互通**。本機即時預覽 CMYK 軟校樣與超色域警告（支援自訂 `.icc`／`.icm`），支援真 4 通道 CMYK 分色匯出（Baseline TIFF 6.0 與 CMYK PSD，含 GCR／UCR 與 TAC 警告限墨）。支援 Web Worker 離執行緒加速與全域載入防誤觸鎖定（`CanvasBusyLock`）讀寫 `.lumina`／`.kra`／`.psd`，其中 `.psd` 與 `.kra` 可保留圖層色標，`.kra` 動畫支援讀寫。支援 `.clip` 唯讀匯入（非官方相容，採潔淨室獨立實作），可匯入圖層、色標、多組時間軸、2D 攝影機、音訊軌道資訊與可編輯向量，並將 3D 內容轉為點陣。`.svg` 支援可編輯向量匯入與中心線／變寬輪廓匯出，`.ora`（OpenRaster）支援雙向讀寫，`.procreate` 提供潔淨室唯讀匯入（非官方相容）。另支援標準 `.xdts` 律表、動畫互通匯出包（`.zip`），以及將 `.clip`／`.kra`／`.ora`／`.procreate` 專案批次遷移至 `.lumina`。提供專業影像寫出設定、**可儲存自訂寫出預設集與批次寫出**（多畫布／頂層群組自動命名打包、可選存檔位置、自訂縮放／尺寸與嵌入 PPI／DPI、浮水印／Noise Shield 保護）以及多圖層 PNG ZIP、BMP、TGA、WebP、PNG 與 JPEG（可嵌入 RGB ICC）。
- **縮時回放、無伺服器 P2P 與多人繪茶 2.0、跨裝置無損加速**。可用 1×～64× 回放作畫並匯出 WebM／MP4 縮時影片。支援**純手機無伺服器 WebRTC P2P 一鍵開房**（6 位房間碼星狀直連、64 KB 分片、離線 SDP 邀請碼、斷線重連與房主離線自動保檔）以及桌面版一鍵本機開房，並透過 MessagePack 與視口優先分塊串流加速 4K～8K 多人大畫布同步；提供公開邀請／房間密碼／白名單切換、跟隨繪師視角、接龍分格、共用色票盤與共用參考圖板。P2P 提供跨網路連線與離線交換碼的白話引導，並提示交換碼貼錯欄位。針對行動端打造單機／多人雙軌無損 GPU 渲染（Sandwich Cache、OPFS／IndexedDB 冷瓦片磁碟交換與稀疏瓦片 8K 零 OOM 防護），完整支援 Android 原生串流存檔與手掌防誤觸、純粹模式、120Hz 筆觸預測、數位筆壓感、六大介面材質、四語系動態按需載入與說明中心實戰工作流指南。

## 下載與安裝

- **Windows**（安裝版 Setup、免安裝可攜版 Portable）
- **macOS**（Apple Silicon `arm64`、Intel `x64` 的 `.pkg` 安裝包）
- **Linux**（`x64` AppImage、`.deb`）
- **Android**（APK）
- **Web**（網頁版 ZIP）

請到 [GitHub Releases](https://github.com/starfireqwq/lumina-drift/releases/latest) 下載適合你裝置的版本。

## 插件支援

開啟畫布後，在上方選單選擇 **插件 → 管理插件…**，即可安裝和管理 `.lumina-plugin` 插件。請參閱[插件說明](docs/PLUGINS.md)。

## 自架伺服器與 Docker 快速啟動

```bash
docker compose up -d
docker compose logs -f
docker compose down
```

啟動後，在瀏覽器開啟 `http://localhost:3000`。

## 隱私權聲明與授權

[隱私權聲明](apps/client/installer/LICENSE.txt)說明離線作品與協作資料如何處理。

原始碼採用 [MIT 授權](LICENSE)。第三方元件的授權請見 [THIRD_PARTY_NOTICES.txt](apps/client/public/THIRD_PARTY_NOTICES.txt)。使用者作品的權利歸創作者所有。
