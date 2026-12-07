# Lumina Drift（流光）v1.5.0 → v1.5.5 完整更新總結

> **基準版本**：`v1.5.0`（`250da9e`）
> **目標版本**：`v1.5.5`（依專案規劃，最終發布版號定為 `v1.5.5`；本文件涵蓋 Phase 0 ～ Phase 6 含 Phase 5.5 熱修之全部變更與實測驗證紀錄）
> **明確排除項目**：本版本**不包含**「3D 基礎幾何／3D 人偶參考」功能。

---

## 一、安全加固、WebGL 斷線自癒與資料完整性防護（Phase 0）

- **Electron IPC 權限閉環與沙盒強化**：補齊全部主程序 IPC handlers 的 `isAuthorizedMainSender(event)` 檢查；建立工作階段授權路徑白名單 `authorizedProjectPaths`，未授權舊路徑優雅降級彈出另存新檔；`BrowserWindow` 顯式啟用 `sandbox: true`、攔截外部跳轉並於 `index.html` 注入嚴格 Content-Security-Policy（保留 `'wasm-unsafe-eval'` 供 QuickJS 外掛沙盒執行）及 `pixi.js/unsafe-eval` 相容層。
- **伺服端安全加固**：嚴格化 CORS 政策（`CORS_ORIGIN=*` 時關閉 `credentials: true`，信任來源／區網／Android App 來源維持相容）；新增滑動視窗 Rate Limiter（登入、註冊、訪客、密碼房驗證）與 Socket 令牌桶限流；過期訪客自動清理；強化頭像與輸入驗證。
- **全平台 WebGL Context Lost 復原**：監聽 `webglcontextlost` / `webglcontextrestored`，於 GPU 復原時自動重建 `TileAtlas` 與圖層紋理並重新上傳瓦片快取，消除黑屏或白屏遺失。
- **ZIP 安全防護與 IndexedDB 剪貼簿**：導入 `zipSafeGuard` 防止 ZIP 炸彈／目錄穿越；剪貼簿圖片改存 IndexedDB 避免 `localStorage` 配額爆裂。

---

## 二、記憶體防線、Worker 化架構與渲染隔離（Phase 1）

- **動態 Undo Byte Budget 與記憶體壓力監控**：依裝置記憶體動態設定上限（128 MB / 256 MB / 768 MB），支援 `trimToByteBudget`、`emergencyTrim`（保底 5 步）與 `lumina-memory-pressure` 事件自動釋放冷資源；新增設定頁效能分頁與底部效能監控列。
- **Web Worker 離執行緒計算**：
  - `project-io.worker.ts`：承接 `.lumina`（`ltiles-v1`）／`.psd`／`.kra` 封裝與解碼，大檔開存不卡 UI。
  - `geometry-fill.worker.ts`：大範圍（`> 1024×1024 px`）油漆桶、圍住塗抹、間隙填充筆與操控變形網格自動移至 Worker 並支援 `AbortSignal` 取消，小區域維持主執行緒極低延遲。
  - 適配 Electron `file://` 沙盒環境的 inline Blob Worker 載入。
- **`WorkspaceRuntimeStore` 狀態切片隔離**：將高頻繪圖／存檔進度／效能讀數自 `CanvasWorkspace` React 狀態樹剝離，大幅降低作畫期間無關元件重繪。

---

## 三、行動端與觸控大躍進（Phase 2＋Phase 5.5 熱修）

- **Android 原生層重構**：
  - `LocalBridgeServer.java` 僅綁 `127.0.0.1:0` 搭配 256-bit 隨機權杖與同源檢核；`android-bridge.js` 以 `fetch(Blob)` 二進位串流 `PUT` 存檔，徹底移除 `prompt()` 阻塞與 Base64 33% 記憶體膨脹，並回報 `receive`／`write` 兩段進度。
  - `LuminaWebView` + `PalmRejectionFilter` 原生攔截 `TOOL_TYPE_PALM` 與觸控筆活動 500ms 內 >38dp 單指誤觸（保留 2/3/4 指手勢與 coalesced 歷史點）；`onTrimMemory`／`onPause` 轉發至網頁層安全釋放與存檔。
- **120Hz 高頻採樣、筆觸預測與智慧防誤觸**：支援 `getCoalescedEvents`／`getPredictedEvents` 獨立預覽疊層（不干擾多人同步），提供智慧防誤觸與僅限觸控筆模式。
- **ColorDrop、滑桿記憶刻度與行動端純粹模式**：支援從色球拖曳至畫布即時滑動調容差填色（滑鼠與觸控雙支援）、筆刷大小／不透明度刻度釘選、左右手工具島翻轉與 91%+ 畫布佔比的純粹模式（Simple Mode）。
- **Phase 5.5 Android 平板畫線閃爍熱修**：根治低縮放倍率下（`< 85%`）多頁圖集 Mipmap 延遲生成與部分頁面 `mipmap` 暫時停用造成的線條週期性碎裂／閃爍（`30ceebf`），於 Android 16 WebView（`lumina_pixel8`）4096×4096 連續作畫回歸驗證 `screenWithDisabledMip = 0/40`。

---

## 四、高頻工作流效率 UI（Phase 3）

- **圖層搜尋與多維篩選（`Ctrl+Shift+F`）**：即時模糊搜尋（自動展開命中資料夾）、類型／可見／草稿／參考／僅看我的圖層篩選晶片、篩選期間自動鎖定拖曳重排。
- **同畫布獨立檢視窗 New View / Mirror View（`Alt+Shift+M`）**：純本機低解析度代理檢視窗，支援獨立縮放平移、水平翻轉、Rec.709 灰階明度檢查、紙紋／參考線切換、停靠／浮動／縮為膠囊小球，且與主視口與多人房間完全隔離。
- **可視化歷史面板（`Alt+Shift+H`）與 Dock 工作區預設集**：呈現操作標籤、目標圖層、時間與記憶體用量，支援單擊跨步復原／重做；內建預設工作區（逐格動畫、多人繪茶等）並支援自訂儲存與 `.lumina-workspace.json` 匯入匯出。

---

## 五、筆觸手感與視覺專業化（Phase 4）

- **起收筆收尖與筆畫後修正**：整合式單一開關（預設關閉），於收筆時依 ping-pong 緩衝平滑消除抖動並精準收細起訖端點。
- **非破壞性用紙紋理**：純檢視即時疊加（支援多種紙紋、縮放、強度與混合模式），不污染圖層合成，並支援於匯出時高精準烘焙（實測螢幕與烘焙差異 `maxDiff <= 1`）。
- **色域遮罩（Gamut Mask）、即時直方圖與濾鏡分屏**：色輪支援三色／互補等色域遮罩與自動吸附；色階面板內建 `< 3ms` 即時 L/R/G/B 直方圖與 `Before | After` 畫布分屏對比（支援 `Home`/`End` 鍵移動分界線）。
- **作品防盜匯出保護**：匯出視窗新增平鋪文字浮水印、角落簽名標記與微幅不可見干擾噪點（Noise Shield），支援預設記憶與一鍵套用。

---

## 六、逐格動畫與向量深化（Phase 5）

- **RAM Proxy 24fps 播放預快取**：純本機動畫影格快取與閒置背景預渲染（含綠色快取進度條、圖層編輯自動失效與記憶體預算管理），不干擾多人隊友。
- **透光台 Out-of-Pegs 離位描繪**：支援對洋蔥皮前後參考格獨立平移、旋轉（含自訂軸心拖曳）與縮放，切換「釘回定位」保留數值並支援一鍵重設。
- **繪圖感知高速翻頁鍵**：按住 `Shift+\`` 搭配指標拖曳或滾輪高速翻閱鄰近原畫格（放開即回原格，不誤落筆），行動端提供翻頁拖曳按鈕。
- **向量線簡化與自動接線**：新增向量線錨點簡化（單步復原，實測平滑手繪線減少 55%～88% 錨點且誤差低於容差）、端點連接與繪製時自動接線。

---

## 七、多人匯入同步、公開／私人切換、房主管理權與分頁修復（Phase 6.2）

- **多人匯入即時可見與零短暫切房**：補齊 `canvas_created`、`canvas_updated`、`canvas_deleted` 全連線廣播；於多人模式匯入 `.lumina`、`.psd`、`.kra` 時，隊友分頁列無需重整即即時出現新房間，且群組結構、圖層名稱、不透明度與像素完全一致；修復大廳切房時 `handleGatewayResolve` 未先清除舊房 ID 導致的短暫進房路徑。
- **任意畫布公開／私人即時切換（`RoomAccessModal`）**：任何畫布（含匯入產生的畫布）建立後均可於分頁列開啟「房間存取設定」，即時切換 **公開邀請（`invite`）↔ 房間密碼（`password`）↔ 白名單限定（`whitelist`）**；補齊後端白名單驗證（REST `/layers`・`/join`・Socket `join_canvas` 與 `POST/DELETE /api/canvases/:id/members`），切換為私人或移除名單成員時即時驅逐未授權連線並隱藏公開分享預覽。
- **建立者房主權限邊界**：建立或匯入畫布者自動成為該畫布房主，權限僅次於伺服器管理員——可刪除畫布、切換公開／私人與管理白名單／成員角色；房間管理員與一般成員嘗試刪除畫布、修改存取模式或變更房主角色一律回傳 `403`；伺服器管理員可覆寫。
- **多人房間分頁關閉與重啟持久化（群友「六月の雪狐」回報修復）**：多人模式所有分頁（包含伺服器預設的「歡迎來到 Lumina Drift 流光畫室」分頁）皆提供非破壞性「關閉分頁（`×`）」按鈕，與房主／管理員的「永久刪除畫布」分離；關閉紀錄依伺服器來源持久化至 `localStorage`，關閉軟體重啟後不再殘留。

---

## 八、發布前寫出與動畫工作流微調：寫出影像細項設定、動畫資料夾片段分割平移與色標聯動

- **影像寫出設定與存檔位置選擇（`ExportModal` / `ExportImageSettingsPanel` / `imageExportMetadata.ts`）**：
  - 平面化寫出新增 **BMP（`.bmp` 24-bit）** 與 **Targa（`.tga` 24/32-bit）** 格式，與 PNG／透明 PNG／JPEG／WebP 統一提供「寫出細項設定」面板。
  - **選擇存檔位置**：Electron 桌面端新增安全工作階段權杖授權之 `atelier:export-pick-save-file`、`atelier:export-write-picked-file` 與 `atelier:export-save-file` IPC（原子寫檔、副檔名白名單）；可預先點「選擇存檔位置…」或按寫出時彈出系統原生另存新檔對話框；網頁端支援 `showSaveFilePicker` 並保留下載回退。
  - **輸出尺寸與 PPI / DPI 中繼資料**：支援三種尺寸模式——「依原圖縮放率（%）」「指定輸出尺寸（支援 `px`／`mm`／`cm`／`in` 與長寬比鎖定）」「依解析度重新取樣（PPI）」；自訂 PPI／DPI 實際寫入 **PNG `pHYs` chunk**、**JPEG JFIF APP0 標頭**、**BMP `biXPelsPerMeter`/`biYPelsPerMeter`**，並同步套用於 CMYK TIFF／CMYK PSD／KRA 匯出；支援平滑（插圖）／鄰近像素（像素畫）重採樣、JPEG／WebP 壓縮品質滑桿、透明背景開關與「輸出時預覽渲染結果」。
- **動畫時間軸資料夾片段分割、整段平移與圖層色標聯動（`AnimationEngine` / `AnimationTimelineBar`）**：
  - **整段動畫資料夾位置拖動與片段分割／組合**：擴充 `LayerMeta.cel` 選填欄位 `gapBefore` 與 `clipBreak`（100% 相容既有專案與多人同步），於時間軸軌道頂部新增可拖曳的片段橫條（`data-clip-drag-handle`），按住即可左右平移整個動畫資料夾（或分割後的單一片段）在時間軸上的位置，空檔區間自動隱藏不顯示；右鍵選單與工具列新增「**分割片段（Split Clip）**」與「**組合片段（Merge Clips）**」（支援在單一多格膠片中間切開並無縫合併還原）。
  - **時間軸色標聯動與新建動畫膠片自動繼承色標**：時間軸軌道標籤、片段橫條與膠片卡片同步呈現所屬動畫資料夾與圖層本身的標示色（完整尊重單機共用／多人個人覆寫模式）；「新建動畫膠片」「複製影格」「重複使用」「分割片段」皆自動繼承所屬動畫資料夾或來源膠片的圖層標示色（`paletteColor` 及啟用中的 `layerColor`）。

---

## 九、Phase 6 全平台回歸與實測效能基準對比

### 1. 自動化測試與靜態檢查矩陣（全數通過）
- `pnpm -r build`、`pnpm --filter @atelier/client build:electron`：通過（0 錯誤）
- `apps/client/scripts/ui-logic.check.ts`：通過
- `apps/client/scripts/i18n-coverage.check.ts`：通過（`zh-TW`、`zh-CN`、`en-US`、`ja-JP` 各 **3,030 鍵** 100% 對齊）
- 前端單元測試（`apps/client/tests/*.test.mts`）：**39 檔 296/296 通過**（含新增 `v155-csp-export-timeline-clips.test.mts`）
- 後端整合測試（`pnpm --filter @atelier/server test`）：**21 套完整通過**（含 `test-v16-phase6-room-permissions.ts`）
- 隔離式 Electron 煙霧測試：**8 套全數通過（皆 `0 console errors, 0 page errors`）**：`v16-phase0` ～ `v16-phase5` + `v16-phase6-multiplayer-acceptance` + 本輪新增實測之 `v155-csp-export-timeline-electron-smoke.check.cjs`（以及 `v15-phase1-layer-colors` 回歸通過）

### 2. 大檔、Worker 與 Android 串流存檔對比（v1.5.0 vs v1.5.5）

| 項目 | v1.5.0 基準 | v1.5.5 實測 | 改善重點 |
| :--- | :--- | :--- | :--- |
| **5100×8500 / 93 層 `.lumina (ltiles-v1)` 封裝／開檔** | 主執行緒封裝與解碼 | 封裝 `725 ms`（`1,298.9 KB`）、開檔解包標頭 `10 ms`／讀取全部 1,232 張 LZ4 瓦片 `15 ms`；`.psd` 裁切匯出 `2,738 ms`（`3.59 MB`）；`.kra` 稀疏 93 層來回 `1,276 ms` | `project-io.worker` 離執行緒搬移，Electron 5100×8500 存檔 `maxGap = 17 ms`、重開 `maxGap = 67 ms` |
| **5100×8500 大區域（>1024×1024 px）間隙填充筆** | 主執行緒同步演算（易阻塞數百 ms 以上） | `geometry-fill.worker` 實測主執行緒 `maxGap = 17 ms`（`25 frames`，零長凍結） | 離執行緒計算＋可取消，UI 保持 60fps 響應 |
| **Android 本機存檔（3 MiB Blob）** | 同步 `prompt()` + Base64 切片（阻塞主執行緒＋33% 記憶體膨脹） | `LocalBridgeServer` 二進位串流 `PUT`：`151.6 ms`（~20 MB/s），`prompt()` 呼叫 **0 次**，逐位元組一致 | 零阻塞、零 Base64 膨脹、具 `receive`/`write` 進度回報 |

### 3. 外部網址多人效能與 Android `lumina_pixel8` 大畫布（`4096×3072`）實測
> 全程未採用 `127.0.0.1`／`localhost`；經區網 IP `192.168.0.3` 搭配 `apps/server/tests/net-proxy.ts`（單程 `35 ms`／RTT `70 ms`、±`5 ms` 抖動、下行 `20 Mbps`／上行 `5 Mbps`）實測（本網路環境下 Cloudflare Quick Tunnel 未配發網址）。

| 測試場景 | 關鍵實測數據 | 備註／瓶頸評估 |
| :--- | :--- | :--- |
| **桌面端 6 人同畫（`4096×3072`、9 圖層）** | 筆畫往返 `self p50 = 234.2 ms` / `p95 = 236.6 ms`；隊友廣播 `p50 = 234.4 ms` / `p95 = 236.2 ms`；即時預覽 `p50 = 125 ms` / `p95 = 126 ms`；冷加入首屏 `11,207–11,744 ms`；**6 人同畫 `59.9 FPS`**（`maxFrameGap = 45 ms`）；伺服器 **`CPU 23%` / `Peak RSS 218.1 MB`** | 60fps 滿幀穩定，伺服器資源餘裕充足 |
| **Android `lumina_pixel8`（API 36、SwiftShader 軟體 GLES、`4096×3072` 多人房）** | 開房載入 `12,289 ms`；真實觸控筆畫同步隊友 `7/8`（`p50 = 656.8 ms` / `p95 = 1,803.7 ms`）；繪製中 `7.2 FPS`（`maxFrameGap = 2,644 ms`）；**WebView 記憶體 Total PSS `72.0 MB`（Native `8.3 MB`）、JS Heap `42.6 MB / 64.8 MB`** | 記憶體控制極佳、零 OOM；模擬器 FPS 與提筆延遲主要受純 CPU SwiftShader 軟體光柵化與 `readPixels` 回讀影響，實機硬體 GPU 無此軟體開銷 |
