# Lumina Drift（流光）v1.5.5 → v1.5.7 完整更新總結

> **基準版本**：`v1.5.5`（`2041246`）
> **目標版本**：`v1.5.7`（本文件涵蓋 Phase 0 ～ Phase 5 之全部功能實作、架構拆解與全平台實測壓測數據）
> **明確排除項目**：本版本**不包含**「3D 基礎幾何／3D 人偶參考」功能。

---

## 一、全域載入操作鎖定屏障（Phase 0：`CanvasBusyLock`）

- **可重入狀態機與防誤觸遮罩**：建立 `CanvasBusyLock`（`apps/client/src/services/CanvasBusyLock.ts`）、`useCanvasBusyLock` / `useIsCanvasBusyLocked` Hook 與 `CanvasBusyOverlay` 進度遮罩，於開檔（`.lumina`/`.psd`/`.kra`）、拖放或匯入圖片、切換畫布、多人房間初始同步／瓦片水合、專案存檔與匯出（含動畫與批次寫出）期間鎖定輸入，解鎖實測僅 **`5.0 ~ 9.2 ms`**（遠低於 `100 ms` 目標）。
- **全域輸入攔截與安全逃生機制**：鎖定期間同步封鎖畫布指標／滾輪／拖放／右鍵輪盤、捕獲層全域快捷鍵、圖層面板、時間軸、頂部選單與分頁列，確保 **0 誤觸筆畫／圖層／Undo／縮放**；若長耗時任務異常逾時，提供不破壞畫布狀態的安全重試／取消逃生按鈕。

---

## 二、首屏與前端 Bundle 瘦身（Phase 1）

- **四語系動態按需載入**：改造 `apps/client/src/locales/index.ts` 為動態 `import()` 按需載入與記憶體快取，並由 `main.tsx` 啟動前預載單一套活躍語系，實現零首繪白屏／閃爍與四語系即時無縫切換。
- **修復混合匯入警告與重型模組分包**：統一 `PuppetWarpEngine.ts` 的 `geometryFillWorkerClient` 匯入徹底消除 Vite 混合匯入警告；將 `pixi.js/unsafe-eval` 移至 `CanvasWorkspace.tsx`、將 `vite/preload-helper` 導向 `vendor-react`、將 `@msgpack` 移出 `vendor-export` 至 `vendor-socket`、動態載入 `qrcode`／`LuminaProjectEngine`／`batchExport`、將非首屏重型面板與彈窗（`StoryboardPanel`、`XSheetDrawer`、`ExportModal`、`SettingsModal`、`HelpCenter` 等）改為 `React.lazy`，並透過 `lazyPluginToolSession.ts` 延遲載入 QuickJS `runPlugin`。

### 首屏 Bundle 體積對比（`v1.5.5` vs `v1.5.7` 最終建置）

| Chunk / 資源 | `v1.5.5`（raw / gzip） | `v1.5.7` 最終（raw / gzip） | 變化幅度 |
| :--- | :---: | :---: | :---: |
| **`index-*.js`（入口首屏）** | `1,403.66 kB` / `481.40 kB` | **`742.35 kB` / `244.83 kB`** | **`-47.1%` raw / `-49.1%` gzip** |
| **`CanvasWorkspace-*.js`** | `1,291.89 kB` / `402.40 kB` | **`1,266.46 kB` / `394.90 kB`** | **`-2.0%` raw / `-1.9%` gzip** |
| **四語系獨立按需 Chunk** | 靜態全部打包進入口 | `en-US` `140.12 kB` / `zh-TW` `141.03 kB` / `zh-CN` `141.29 kB` / `ja-JP` `178.49 kB` | 首屏僅下載單一套活躍語系 |
| **`vendor-pixi` / `vendor-export` / `runPlugin`** | 部分耦合至入口或過早載入 | `665.18 kB` / `497.47 kB` / `847.03 kB`（嚴格隔離按需載入） | 入口首屏完全斷開，工作區亦不預載 QuickJS |

> 註：Phase 1 完成當下入口曾降至 `663.48 kB`（gzip `222.36 kB`）；在納入 Phase 2～4 全部新功能（行動端雙軌渲染、無伺服器 WebRTC P2P 星狀連線、分鏡表／律表與寫出預設集／批次寫出）後，`v1.5.7` 最終入口仍維持 **`742.35 kB`（gzip `244.83 kB`）**，較 `v1.5.5` 縮減近半。

---

## 三、行動端雙軌無損 GPU 渲染與大畫布／1,600 格長動畫加速（Phase 2）

- **2.1 本機 vs. 多人雙軌無損渲染分流**：
  - **Local Mode（單機作畫）**：1:1 螢幕物理像素無損 Sandwich Cache，將活動層下方與上方大量靜態圖層合併快取（54 層覆繪壓縮為下 25 層＋當前層＋上 28 層共 3 層，真實 WebGL2 561,690 像素逐點比對 `diffPixels = 0`、`maxChannelDelta = 0`）；超過 GPU `maxTextureSize` 安全回退絕不降採樣。
  - **Multiplayer Mode（多人繪茶）**：遠端活躍期間自動 bypass Sandwich Cache；新增 `RemoteStrokeCoalescer` 幀合併提交，折疊同幀重複瓦片並於本機落筆中短暫順延；保留 20–22% 遠端活躍區獨立 VRAM 配額。
- **2.2 隱藏動畫膠片遮色片零 `readPixels` 休眠**：依可見圖層／裁切基底／編輯狀態精準追蹤 `activeMaskIds`，未顯示膠片之遮色片可零 `readPixels` 瞬間釋放 GPU 紋理進入冷儲存（120 格單測僅 1 活躍／119 休眠；60 遮色片實機壓測第 0 格僅 1 活躍／59 休眠，跳至無遮色片格全數 60 張休眠）。
- **2.3 冷瓦片本機磁碟交換（`ColdTileDiskSwap.ts`）**：支援 OPFS 優先、IndexedDB 自動降級；行動端受限記憶體預設 256 MiB 上限與 75% 低水位批次 LRU 非同步卸載（單批上限 64 瓦片防主執行緒卡頓）及 100% 位元組無損回讀。
- **2.4 1,600 格 × 400 張獨立膠片動畫 RAM Proxy 去重與滑動視窗**：於 `AnimationFrameCache.ts` 新增 `UniquePictureKey` 停格畫面去重（去重節省 **75%**）與 `computeSlidingWindowPlan` 自適應滑動視窗預取／淘汰；同步消除 `AnimationTimelineBar.tsx` 內 $O(N^2)$ 膠片起點計算並虛擬化快取條。
- **2.5 可選超大畫布極速導航預覽**：新增預設關閉之 `navigationDraftPreview` 設定，僅於 `4000×4000+` 超大畫布快速拖曳縮放瞬間使用快速 Mipmap、鬆手自動切回 1:1，作畫期間強制關閉。
- **2.6 多人大畫布串流優化**：實作視口優先瓦片排序、LZ4 分批串流、`TileStreamBackpressureController` 背壓滑動視窗，以及 `/snapshot?format=msgpack`（線路體積實測節省 **`72.5% ~ 72.9%`**）與 `/snapshot/manifest`＋`/snapshot/chunk` 二進位分塊串流。

---

## 四、四語系聯機教學防呆改寫 ＋ 純手機無伺服器 WebRTC P2P 一鍵開房（Phase 2.5）

- **四語系聯機教學與手機端防呆分流**：改寫 `ServerModal`、`ConnectGuideModal`、`ConnectionGateway` 與四語系文案，明確分流「純手機免伺服器快速開房（WebRTC P2P）」、「自架／電腦當主機（標註僅限桌面版 Port 3000 主機）」、「加入朋友的伺服器」，手機端隱藏本地伺服器啟停按鈕並引導避免誤裝 Tailscale／ZeroTier。
- **零畫布流量雙軌信令層**：新增 `p2pSignalingClient.ts`（6 位防混淆房間碼、分享連結、WebSocket 輕量純文字信令且強制單則 `<= 32 KB` 上限）與 `offlineSdpCodec.ts`（無任何伺服器亦可使用的精簡 `LD1O:`／`LD1A:` 離線邀請碼／應答碼，含 MessagePack＋LZ4＋CRC32 篡改校驗），並附 `infra/p2p-signaling-worker/` 免費額度 Cloudflare Worker + Durable Object 參考範本。
- **星狀拓撲＋64 KB 分片重組與防白畫保檔**：新增 `p2pChunker.ts`（`<= 64 KB` 二進位分片＋LZ4＋亂序／重複冪等保護＋背壓流控）、`p2pStarProtocol.ts`（2～6 人星狀房主權威定序 `hostSeq` 與圖層 CRUD 同步）與 `P2PStarSession.ts`；內建 5 組公共 STUN ＋ Trickle ICE ＋ 自填 TURN 設定與嚴格對稱 NAT 診斷建議；支援 15 秒 ICE Restart 自動重連，房主徹底離線時成員端 100% 保留畫布像素並彈出「一鍵另存 `.lumina` 檔案」保檔橫幅。

---

## 五、動畫分鏡表（Storyboard）、直式律表（X-Sheet）、進階剪輯與實戰指南（Phase 3）

- **分鏡表（Storyboard）資料模型與面板**：於 `packages/shared/src/animation/storyboard.ts`、`storyboardStore.ts` 與 `LuminaProjectEngine.ts` 新增 `StoryboardDocument`／`StoryboardCut` 結構、IndexedDB 持久化與 `.lumina` `animation.json` 讀寫（100% 向下相容舊版 `.lumina`）；按需載入 `StoryboardPanel.tsx`（`37.67 kB`）與 `StoryboardMiniSketchModal.tsx`，支援網格卡片／直式日系分鏡表視圖、停靠／彈出切換、拖曳重排、場次／色標／關鍵字篩選、自動重編卡號（`C001` 起）、當前畫布擷取與內建三分格線草稿畫布。
- **分鏡表 ↔ 時間軸雙向聯動與多格式匯出**：支援在 `CanvasBusyLock` 保護下「一鍵套用至時間軸」（自動建立 Shot Markers、動畫資料夾片段與首格底稿膠片）與「分鏡動畫預演（Animatic Preview，同步 `AudioTrackPlayer` 音軌）」；`storyboardExport.ts` 支援長圖 PNG、分頁 PNG（每頁 5 卡）、可列印日系表格 HTML／PDF 與含 UTF-8 BOM 及公式注入防護之 CSV 匯出。
- **時間軸進階剪輯與直式律表（X-Sheet Drawer）**：新增 Ctrl 多選片段批次平移（`planBatchMoveTrackClips`）、片段頭尾非破壞性修剪把柄（`planTrimTrackClip`）、膠片編號一鍵重整按鈕，以及與播放頭即時同步、支援原畫 `○`／中割 `●` 切換與 CSV 匯出之直式律表抽屜。
- **說明中心四語系「實戰工作流與技巧」專章**：新增獨立分類 `workflow`，四語系完整收錄「依卡分檔＋後期合成」、「1,600+ 格長段草稿／Animatic 單檔實戰」、「印刷 DPI／出血與圖層整理」、「大畫布效能與多人協作規劃」、「分鏡表／律表／片段修剪」共 5 篇實戰指南。

---

## 六、CSP 寫出預設集／批次寫出與核心巨石模組拆解（Phase 4）

- **寫出預設集與批次寫出**：新增 `exportPresets.ts`（內建 4 組常用預設集＋使用者自訂預設集 `localStorage` 持久化 CRUD，完整涵蓋格式、縮放／尺寸模式、PPI、品質、透明、紙紋烘焙、ICC／CMYK、浮水印與抗 AI 微擾設定）與 `batchExport.ts`（支援「多個已開啟畫布」與「頂層圖層群組／圖層」雙來源、`{canvas}`／`{group}`／`{index}`／`{preset}`／`{date}` 自動命名去重、已壓縮圖檔 `STORE` 零重壓 ZIP 打包、同尺寸浮水印快取、`AbortSignal` 取消與 `CanvasBusyLock` 進度保護）。
- **核心巨石模組漸進式拆解（零行為變更）**：
  - `LayerManager.ts`：`6,799` → **`6,433` 行**（`-366 行`），抽離 `SandwichCacheController.ts` 與 `AnimationCelController.ts`。
  - `CanvasWorkspace.tsx`：`11,594` → **`11,041` 行**（`-553 行`），抽離 `useWorkspaceBusyLockGuard.ts`、`useWorkspaceKeyboardShortcuts.ts` 與 `useWorkspaceProjectBridge.ts`。
  - `room-manager.ts`：`2,205` → **`2,025` 行**（`-180 行`），抽離 `room-access.ts` 與 `room-broadcast.ts`。

---

## 七、Phase 5 全平台自動化回歸與極限壓測實測數據

### 1. 全工作區建置、靜態檢查與自動化測試矩陣（全數通過，0 錯誤）

- `pnpm -r build` & `pnpm --filter @atelier/client build:electron`：全數通過，零混合匯入警告。
- `i18n-coverage.check.ts`：**四語系（`zh-TW`、`zh-CN`、`en-US`、`ja-JP`）各 `3,316` 項翻譯鍵 100% 同步齊全**，動態按需載入與快取驗證通過。
- `ui-logic.check.ts`、全套 5 支 `v157-phase*.checks.ts` 單測與 `pnpm --filter @atelier/server test`（**22/22** 後端測試套件）：全數通過。
- **6 支隔離式 Electron 煙霧測試**（獨立 `APPDATA`/`LOCALAPPDATA`/`--user-data-dir`/`PORT=0`、封鎖 Port 3000，全數 **0 console errors / 0 page errors**）：
  - `v157-phase0-busy-lock-electron-smoke.check.cjs`：解鎖 `9.2 ms`，0 誤觸筆畫／圖層／Undo／縮放，逾時安全重試／取消與真實圖片拖放通過。
  - `v157-phase1-bundle-i18n-electron-smoke.check.cjs`：首屏僅載入單套活躍語系，未預載 `vendor-pixi`/`vendor-export`/`runPlugin`，四語系即時切換零白屏。
  - `v157-phase2-mobile-render-electron-smoke.check.cjs`：54 層真實 WebGL2 561,690 像素比對 `diffPixels = 0`、`maxChannelDelta = 0`，多人模式自動 bypass Sandwich Cache。
  - `v157-phase25-p2p-star-electron-smoke.check.cjs`：零 Port 3000 雙開 Electron，初始 `6,536 px` 同步、房主權威新增圖層、雙向即時繪製、零畫布純文字信令（26 則最大 `631 B`）、房主離線自動保檔 `.lumina` 與零伺服器離線 SDP 握手全過。
  - `v157-phase3-storyboard-xsheet-electron-smoke.check.cjs`：分鏡 CRUD／草稿／Animatic／匯出／套用時間軸（3 片段，首格 `230,400 px`）、批次平移、片段修剪、重整編號、X-Sheet 與說明中心 5 篇實戰指南全過。
  - `v157-phase4-export-refactor-electron-smoke.check.cjs`：重構快捷鍵、預設集 CRUD 持久化、多畫布批次寫出（`228 ms`，`400×300 @ 300 PPI`）與頂層群組批次寫出（`163 ms`）全過。

### 2. 單機極限大畫布壓力矩陣（`v157-phase5-solo-anim-bench.check.cjs`，真實隔離 Electron WebGL2 + OPFS）

| 畫布規格與裝置模式 | 圖層數 | 稀疏瓦片全畫布貼圖數 | OPFS 冷瓦片交換（無損回讀） | Sandwich Cache | 縮放平移 FPS / `maxGap` | 開關檔重載耗時 | GPU VRAM / JS Heap | OOM / 錯誤 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`4000×4000`（Desktop）** | 20 | `0`（144 活躍瓦片） | `opfs` 64 瓦片（16 MiB）✓ | 啟用（命中 3 次） | **`61.6 FPS` / `19.4 ms`** | `1,028 ms` | `68 MiB` / `69.2 MiB` | `0 / 0` |
| **`4000×4000`（Mobile 受限）** | 20 | `0`（126 活躍瓦片） | `opfs` 64 瓦片（16 MiB）✓ | 啟用（命中 3 次） | **`60.8 FPS` / `21.6 ms`** | `495 ms` | `45 MiB` / `70.9 MiB` | `0 / 0` |
| **`8000×4500`（Desktop）** | 24 | `0`（162 活躍瓦片） | `opfs` 64 瓦片（16 MiB）✓ | 啟用（命中 3 次） | **`60.8 FPS` / `18.0 ms`** | — | `68 MiB` / `77.0 MiB` | `0 / 0` |
| **`8000×4500`（Mobile 受限）** | 24 | `0`（強制禁用全畫布貼圖） | `opfs` 88 瓦片（22 MiB）✓ | 啟用（命中 3 次） | **`62.6 FPS` / `19.1 ms`** | — | `62 MiB` / `69.5 MiB` | `0 / 0` |
| **`8000×8000`（Desktop）** | 20 | `0`（108 活躍瓦片） | `opfs` 64 瓦片（16 MiB）✓ | 啟用（命中 3 次） | **`59.9 FPS` / `18.4 ms`** | — | `45 MiB` / `102.6 MiB` | `0 / 0` |
| **`8000×8000`（Mobile 受限）** | 20 | `0`（強制禁用全畫布貼圖） | `opfs` 64 瓦片（16 MiB）✓ | 啟用（命中 3 次） | **`60.9 FPS` / `22.7 ms`** | — | `40 MiB` / `98.8 MiB` | `0 / 0` |

### 3. 長動畫極限壓測：`4000×3000`（1,600 格時間軸 × 400 張獨立膠片 ＋ 60 張遮色片，Mobile 受限 64 MiB）

| 實測指標 | 實測數據 | 驗收結論 |
| :--- | :--- | :---: |
| **1,600 格專案完整開檔耗時** | **`811 ms`**（IndexedDB 載入＋解鎖） | 通過 |
| **停格畫面去重（400 唯一圖 / 1,600 格）** | 節省 **`75.0%`** 重複渲染 | 通過 |
| **隱藏膠片遮色片休眠（60 張遮色片）** | 第 0 格 **`1` 活躍 / `59` 休眠**；無遮色片格 **`0` 活躍 / `60` 休眠** | 通過 |
| **OPFS 冷瓦片磁碟交換** | 卸載 **`320` 瓦片（`80 MiB`）** 至 OPFS | 通過 |
| **24fps 滑動視窗 RAM Proxy 播放** | **`60.5 FPS`**（`maxGap = 20.7 ms`，2 秒實播 49 格 / 13 唯一膠片）；RAM Proxy 峰值 `0.72 MiB / 64 MiB`（單測滿載 400 圖掃描峰值 `60.9 MiB / 64 MiB`、命中 `1600/1600`） | 通過 |
| **1,600 格跨段跳轉最大延遲** | **`3.2 ms`**（涵蓋 Frame 0 → 1599） | 通過 |
| **1,600 格時間軸（`58,536 px` 寬）實機橫向捲動** | **`61.5 FPS` / `maxGap = 18.8 ms`**（視口寬 `412 px`） | 通過 |
| **GPU VRAM / JS Heap / 錯誤數** | GPU **`6 MiB`** / JS Heap **`254 MiB`** / 0 OOM / 0 Errors | 通過 |

### 4. 多人大畫布串流壓力實測（`v157-phase5-multiplayer-stream-bench.check.cjs`，隔離伺服器 ＋ 模擬外網 70ms RTT / 20M↓ 5M↑ / ±5ms Jitter）

| 畫布規格（6 層 LZ4 種子瓦片） | 快照壓縮（JSON → MessagePack） | 分塊串流首塊／總耗時（LAN / 70ms WAN） | Mobile 端 WAN 進房水合 & Phase 0 鎖定 | 跨端落筆往返延遲（`TILE_PATCH`→`OP_BROADCAST` `p50`/`p95`） | Mobile 多人雙軌 FPS / `maxGap`（Bypass Sandwich） | Mobile GPU / JS Heap | Server CPU / Peak RSS |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`4000×4000`（96 瓦片）** | `451 KB` → **`122 KB`（-72.9%）** | LAN `11 / 35 ms`；WAN `189 / 674 ms`（整包 `141 ms` vs JSON `273 ms`） | **`975 ms`** / 0 誤觸 | **`93.2 ms` / `109.7 ms`** | **`59.8 FPS` / `33.4 ms`**（Bypass ✓） | `40 MiB` / `27.9 MiB` | `9.4%` / `157.6 MiB` |
| **`8000×4500`（120 瓦片）** | `564 KB` → **`153 KB`（-72.9%）** | LAN `14 / 77 ms`；WAN `201 / 1,272 ms`（整包 `154 ms` vs JSON `310 ms`） | **`1,020 ms`** / 0 誤觸 | **`93.1 ms` / `94.2 ms`** | **`59.6 FPS` / `33.4 ms`**（Bypass ✓） | `56 MiB` / `81.7 MiB` | `7.4%` / `160.8 MiB` |
| **`8000×8000`（144 瓦片）** | `676 KB` → **`183 KB`（-72.9%）** | LAN `13 / 86 ms`；WAN `202 / 1,222 ms`（整包 `171 ms` vs JSON `360 ms`） | **`1,028 ms`** / 0 誤觸 | **`93.3 ms` / `95.1 ms`** | **`59.7 FPS` / `33.4 ms`**（Bypass ✓） | `68 MiB` / `27.9 MiB` | `7.1%` / `179.5 MiB` |
