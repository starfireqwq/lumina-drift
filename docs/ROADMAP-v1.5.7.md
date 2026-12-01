# Lumina Drift（流光）v1.5.7 優化、行動端無損加速與動畫分鏡表規劃藍圖（Phase 0 ～ Phase 5）

> **文件用途**：作為 `v1.5.7` 跨聊天室接續開發的唯一事實來源（Single Source of Truth）。每次開始或完成一個 Phase 時，請更新本文件的「總覽進度表」、對應 Phase 的核取方塊（`- [x]`）與交接紀錄。
>
> **基準版本**：`v1.5.5`（`main` 分支 commit `2041246`，tag `v1.5.5`）
> **適用專案**：`C:\Users\KHUser\Downloads\lumina-drift-open-source`
> **適用平台**：桌面端（Windows / macOS / Linux Electron）、Web 瀏覽器、行動端（Android 原生 WebView App / iPadOS & 手機觸控瀏覽器）
> **明確排除項目**：本藍圖**不包含**「3D 基礎幾何／3D 人偶參考」功能（依專案方向刻意略過，請勿自行加回）。

---

## 一、總覽進度表（跨聊天室追蹤）

| 階段 | 優先級 | 主題 | 對應目標 | 建議執行模式 | 狀態 | 最後更新 / Commit |
| :--- | :---: | :--- | :---: | :---: | :---: | :--- |
| **Phase 0** | **P0 穩定防呆** | 全域圖片／檔案／多人房間載入操作鎖定屏障（Loading Input Guard，嚴防載入中誤操作導致檔案異常） | `v1.5.7` | 單聊天室 | `已完成` | 2026-12-01 / `09ddda3`、`5da2ec4`、`2ad9ae8` |
| **Phase 1** | **P0 載入瘦身** | 首屏與前端 Bundle 瘦身（四語系動態按需載入、修復混合匯入警告、外掛與重型面板分包） | `v1.5.7` | 單聊天室 | `已完成` | 2026-12-01 / `d1e2701`、`4f85633` |
| **Phase 2** | **P0 行動端效能** | 行動端**本機 vs. 多人雙軌無損 GPU 渲染方案**（本機 Sandwich Cache／冷瓦片磁碟交換／遮色片休眠／1,600 格×400 張去重滑動視窗 RAM Proxy；多人視口優先串流／遠端筆畫隔離批次合併與大畫布串流優化） | `v1.5.7` | `/teamwork` 或單聊天室 | `已完成` | 2026-12-02 / `e126bbd`、`b025ccb`、`e3a371b` |
| **Phase 2.5** | **P0 行動端聯機** | **四語系聯機教學防呆改寫 ＋ 純手機無伺服器 WebRTC P2P 一鍵開房（路線 A 強化版）**（6 位房間碼星狀直連、64KB 分片重組、ICE Restart 與斷線自動保檔） | `v1.5.7` | `/teamwork` 或單聊天室 | `已完成` | 2026-12-02 / `5731c15`、`4dbe0c4` |
| **Phase 3** | **P1 動畫分鏡** | 動畫分鏡表（Storyboard）＋律表（X-Sheet）視圖、時間軸進階片段剪輯，以及**說明中心「動畫與繪圖實戰知識／工作流技巧與推薦做法」專章** | `v1.5.7` | `/teamwork` | `已完成` | 2026-12-02 / `a2b9021`、`0ea51d4`、`1abd689` |
| **Phase 4** | **P1 寫出與瘦身** | CSP 影像寫出預設集／批次寫出，以及 `CanvasWorkspace`、`LayerManager`、`room-manager` 漸進式架構拆解 | `v1.5.7` | `/teamwork` | `已完成` | 2026-12-02 / `3804ce0`、`2ea2e0a` |
| **Phase 5** | **P2 驗證發布** | 全平台回歸、`4000×4000`／`8000×4500`／`8000×8000` 單機與多人大畫布串流極限壓測、`4000×3000`（1,600 格時間軸×400 張圖）長動畫壓測、四語系 100% 覆蓋與 `v1.5.7` 發布收尾 | `v1.5.7` | 單聊天室 | `已完成` | 2026-12-02 / `0927311`、`074e446`（升版 `v1.5.7` 發布） |

---

## 二、共通開發與驗證紀律（所有 Phase 皆須遵守）

1. **遵守 [AGENTS.md](../AGENTS.md)**：先定位再讀取（單次最多 150 行，禁止從頭到尾或連續分段讀取大型檔案）、禁止任何丟棄工作樹的 git 指令、絕對保留本機 `AGENTS.md` 修改與 `apps/server/data/` 且禁止納入 `git add`、嚴格保護 Port 3000 常駐伺服器、PowerShell 禁止使用 `&&`（改用 `; if ($LASTEXITCODE -eq 0) { ... }`）。
2. **無損畫質原則**：行動端優化**不得在作畫（下筆／繪製）時降低筆觸或像素解析度**；所有預設啟用的效能優化皆以「1:1 原始像素無損快取與記憶體管理」為優先，任何會短暫降採樣（例如超大畫布極速縮放預覽）的選項皆須為**可選設定且預設關閉**。
3. **四語系同步**：凡新增 UI 文案，須同步補齊 `zh-TW`、`zh-CN`、`en-US`、`ja-JP` 並通過 `i18n-coverage.check.ts`。
4. **分批驗證與提交**：每個 Phase 完成後執行對應單測、建置與隔離式 Electron 煙霧測試（獨立 `APPDATA` / `LOCALAPPDATA` / `--user-data-dir` / `PORT=0`），以無 BOM UTF-8 訊息檔分批提交。

---

## 三、分階段詳細實作規格

### Phase 0（P0 穩定防呆）：全域圖片／專案／多人房間載入操作鎖定屏障（Loading Input Guard）
> **痛點背景**：目前 `CanvasWorkspace.tsx` 僅在自動動作（`autoActionBusyRef`）、WebGL 復原（`webglRecoveryCanvasIdRef`）與 `!isCanvasPresented` 時攔截畫布指標；在開檔（`.lumina`/`.psd`/`.kra`）、拖放匯入圖片、切換畫布或多人房間初始同步／瓦片水合期間，使用者仍可能觸發繪製、圖層操作、快捷鍵或存檔，存在檔案損毀或狀態分歧風險。

#### 任務清單
- [x] **0.1 統一載入鎖定狀態機（`CanvasBusyLock`）**
  - 建立集中式鎖定管理器，支援可重入的 reason token（如 `project-open`、`image-import`、`room-hydrate`、`export-critical`、`canvas-switch`），附帶進度百分比（0–100%）、狀態訊息鍵與開始時間。
- [x] **0.2 全介面輸入攔截（畫布 + 工具列 + 圖層面板 + 時間軸 + 快捷鍵）**
  - 鎖定生效時：
    - 攔截畫布 `pointerdown` / `pointermove` / `wheel` / `drop` 與右鍵快顯輪盤。
    - 攔截全域鍵盤快捷鍵（含 `Ctrl+Z`/`Ctrl+Y`、`Ctrl+S`、筆刷工具切換、空白鍵平移與動畫播放鍵）。
    - 停用圖層面板（新增／刪除／排序／合併）、時間軸面板（新增膠片／移動片段）與存檔按鈕，防止寫入未就緒的圖層樹或像素資料。
- [x] **0.3 明確視覺回饋與防卡死逃生機制**
  - 顯示半透明防誤觸遮罩（`pointer-events-auto`）＋進度條與目前階段提示（例如「正在載入圖片與圖層瓦片… 68%」）。
  - 針對網路同步逾時或異常中斷提供「逾時提醒＋安全重試／取消返回」按鈕，確保不會因網路抖動永久鎖死畫面。
- [x] **0.4 單元測試與隔離式 Electron 煙霧測試**
  - 驗證載入期間點擊畫布、按 `Ctrl+Z`、點新增圖層皆不會寫入任何筆畫或變更圖層數；載入完成後立刻恢復操作。

#### 驗收標準
- 圖片匯入、大檔開啟與多人進房水合期間，畫布與面板輸入 100% 被攔截，零誤觸筆畫、零圖層狀態競態，載入結束後 100ms 內順暢解鎖。

---

### Phase 1（P0 載入瘦身）：首屏與前端 Bundle 瘦身
> **現況數據（`v1.5.5` 建置實測）**：入口 `index-*.js` 為 **1,403.66 kB**（gzip `481.40 kB`）、`CanvasWorkspace-*.js` 為 **1,291.89 kB**（gzip `402.40 kB`）；`locales/index.ts` 靜態一次匯入四套語系共 **13,017 行**；`geometryFillWorkerClient.ts` 存在靜態／動態混合匯入警告。

#### 任務清單
- [x] **1.1 四語系動態按需載入（Locale Code-Splitting）**
  - 將 `apps/client/src/locales/index.ts` 改為動態載入目前語系 chunk（啟動僅下載 1 套語系，切換語系時非同步載入並快取），同步維持 `i18n-coverage.check.ts` 與測試環境相容性。
- [x] **1.2 修復混合匯入警告與重型模組拆包**
  - 統一 `geometryFillWorkerClient.ts` 匯入方式，消除 Vite 打包警告。
  - 檢查並延遲載入非首屏模組（外掛執行環境 QuickJS `runPlugin`、漫畫網點幾何、高階濾鏡與說明中心），縮減首屏 JS 解析時間。
- [x] **1.3 打包體積基準記錄**
  - 實際 `vite build` 體積對比（`v1.5.5` → Phase 0 後 `a64c6e5` → Phase 1 完成 `4f85633`）：
    - 入口 `index-*.js`：`1,403.66 kB`（gzip `481.40 kB`）→ `1,420.59 kB`（gzip `486.41 kB`）→ **`663.48 kB`（gzip `222.36 kB`）**（較 `v1.5.5` 減少 **-52.7% raw / -53.8% gzip**）。
    - `CanvasWorkspace-*.js`：`1,291.89 kB`（gzip `402.40 kB`）→ `1,294.78 kB`（gzip `403.34 kB`）→ **`1,241.79 kB`（gzip `387.44 kB`）**（較 `v1.5.5` 減少 **-3.9% raw / -3.7% gzip**），並徹底斷開對 `runPlugin-*.js`（`847.03 kB` / gzip `287.95 kB`）的靜態依賴。
    - 獨立按需語系 chunk：`zh-TW` `121.55 kB`（gzip `50.03 kB`）、`zh-CN` `121.75 kB`（gzip `49.85 kB`）、`en-US` `122.16 kB`（gzip `44.13 kB`）、`ja-JP` `154.80 kB`（gzip `52.05 kB`）；入口 `index-*.js` 亦已斷開 `vendor-pixi`（`665.18 kB` / gzip `185.35 kB`）與 `vendor-export`（`497.47 kB` / gzip `155.01 kB`）靜態依賴。

#### 驗收標準
- `pnpm -r build` 零 `geometryFillWorkerClient` 混合匯入警告；入口 `index-*.js` gzip 體積較 `v1.5.5` 明顯下降；四語系即時切換正常且離線／Electron `file://` 環境完全可用。

---

### Phase 2（P0 行動端效能）：行動端雙軌無損 GPU 渲染（本機 vs. 多人）與大畫布／1,600 格長動畫加速
> **架構現況與目標**：Lumina Drift 核心已採用 PixiJS 8 WebGL2 GPU 加速（256×256 `TileAtlas`、`BrushRenderer` GPU 蓋章、`MipmapView` WebGL2 Shader 降採樣與 `WebGLFilterEngine`）。考量行動端「單人本機作畫」與「多人連線開房」的寫入型態與記憶體瓶頸截然不同，本階段改採**雙軌渲染策略**，同時針對 **`4000×4000`、`8000×4500`、`8000×8000`** 極限大畫布與 **「1,600 格時間軸長度 × 約 400 張獨立圖片（`4000×3000`）」** 之極端長草稿／長動畫場景進行防禦性無損加速：

#### 任務清單
- [x] **2.1 行動端雙軌渲染架構分流（Local Mode vs. Multiplayer Mode）**
  - **軌道 A：行動端本機畫布方案（Local Mobile Pipeline）**：
    - 針對單人專注作畫、活動圖層固定且無外部並發寫入的特性，啟用完整 **上下靜態圖層合併快取（Sandwich Cache，100% 原始像素無損）**：將當前作畫層下方與上方靜態可見層各自合併快取為 GPU 紋理，作畫時每幀僅合成 **下快取 + 當前層 + 上快取**（將 50～90 層覆繪壓成 3 層）。
    - 搭配 **冷瓦片本機磁碟交換（OPFS / IndexedDB Swap）**，最大化單機大畫布（`8000×8000`／`8000×4500`）與 1,600 格長動畫草稿的流暢度與耐力。
  - **軌道 B：行動端多人開房方案（Multiplayer Mobile Pipeline）**：
    - 針對多人房內隊友會隨機於不同圖層／不同區域高頻落筆（容易頻繁打穿傳統上下靜態快取）的特性，改採專屬多人渲染策略：
      - **遠端筆畫隔離預覽層＋幀合併提交（Frame-Coalesced Remote Commit）**：隊友即時落筆隔離於獨立輕量預覽層，避免每一筆遠端封包都觸發底層快取重建；本機畫筆維持 1:1 零延遲即時渲染。
      - **視口優先瓦片串流與獨立 VRAM 配額**：優先拉取並水合目前視口與活躍圖層瓦片，預留專屬 Tile 配額給遠端活躍區，避免多人大畫布下瓦片頻繁冷熱抖動（thrashing）。
      - 與 Phase 0 `CanvasBusyLock` 嚴格銜接：進房初始關鍵結構與首屏可編輯資料完成同步前維持操作鎖定，避免載入未完成即寫入造成狀態分歧。
- [x] **2.2 隱藏動畫膠片遮色片休眠（修復 `LayerManager.ts:977` 已知捷徑）**
  - 讓非當前顯示影格的動畫膠片所掛載的遮色片（Mask）與主圖層一樣進入冷儲存（LZ4 壓縮／釋放 GPU 紋理），避免數百張含遮色片膠片耗盡行動端 VRAM。
- [x] **2.3 冷瓦片本機磁碟交換（OPFS / IndexedDB Tile Swap）**
  - 當行動端／受限記憶體裝置的 `coldTiles`（離屏或非當前膠片壓縮瓦片）總量超過 RAM 警戒線（例如行動端 256–384 MB）時，依 LRU 自動將最久未用到的冷瓦片非同步卸載至本機 OPFS（優先）或 IndexedDB 暫存檔，需要時再非同步回讀。
  - 確保 `4000×3000`（1,600 格時間軸 × 約 400 張獨立圖片）與 `8000×8000`／`8000×4500` 多層大檔在手機 WebView 下不觸發 OOM 閃退。
- [x] **2.4 動畫 RAM Proxy 停格去重＋滑動視窗預取（Hold-Frame Dedup + Sliding-Window Prefetch）**
  - **停格畫面去重**：在 1,600 格時間軸塞入約 400 張獨立圖片（一拍二／一拍三／一拍四或停格延伸）時，RAM Proxy 嚴格依「唯一可見膠片組合鍵（Unique Picture Key）」共用快取，不對連續相同畫面重複佔用記憶體，直接省下 60–75% 快取空間。
  - **滑動視窗預取**：針對行動端 64 MB RAM Proxy 預算無法一次裝下全部 400 張獨立畫面的限制，以播放頭為中心動態預快取前後視窗（例如前後 ±30～60 格對應之唯一畫面）並自動淘汰遠端舊畫面，確保 1,600 格長段動畫／分鏡草稿 24fps 順播不跳格，同時確保時間軸 UI 捲動與虛擬化在 1,600 格下依然流暢。
- [x] **2.5 可選超大畫布極速導航預覽（Opt-in Navigation Draft，預設關閉）**
  - 提供設定開關（預設關閉）：僅在超大畫布進行雙指／空白鍵極速拖曳縮放的那一瞬短暫使用 Mipmap 快取繪製，鬆手立即無縫切回 1:1；**作畫期間永不降畫質**。
- [x] **2.6 多人大畫布串流傳輸優化（`4000×4000` / `8000×4500` / `8000×8000`）**
  - 優化多人大畫布首次開房與匯入後的瓦片分批串流、LZ4/二進位壓縮與背壓控制，縮短外部網路（70ms RTT / 20M↓ 5M↑）等待時間並降低手機端解碼尖峰記憶體。

#### 驗收標準
- 本機模式 50+ 層大畫布繪製幀率顯著提升且像素比對 100% 一致（無畫質減損）；多人模式於隊友連續落筆期間本機畫筆不掉幀、不重複重建整疊快取。
- **`4000×4000`、`8000×4500`、`8000×8000`** 單機與多人串流測試，以及 **`4000×3000`（1,600 格時間軸 × 約 400 張獨立圖片）長動畫**於記憶體受限模式（constrained profile）實測零 OOM、VRAM 與 JS Heap 穩定受控於上限內、時間軸 1,600 格拖拉播放流暢。

---

### Phase 2.5（P0 行動端聯機）：聯機教學防呆改寫 ＋ 純手機無伺服器 WebRTC P2P 一鍵開房（路線 A 強化版）
> **使用者回饋背景（2026-12-01 群友「六月の雪狐」實測回報）**：純手機用戶依現有聯機教學下載 Tailscale／ZeroTier 後，才發現手機 App 沒有內建 Port 3000 伺服器而無法產生虛擬 IP 開房給朋友。考量不維護高成本公共中轉伺服器（排除路線 B），本階段基於既有 `P2PTileManager.ts` WebRTC DataChannel 基礎，打造**純手機免自架伺服器一鍵開房**並修正教學引導。

#### 任務清單
- [x] **2.5.1 四語系聯機教學與手機端防呆提示重寫**
  - 在 `ServerModal`、聯機教學彈窗與四語系 `locales/*.ts` 最上方明確分流三種情境：
    1. **純手機免伺服器快速開房（WebRTC P2P 房間碼）**：不需電腦、不需 Tailscale／ZeroTier，手機直接建立房間給朋友輸入 6 位碼加入。
    2. **自架／電腦當主機（完整常駐伺服器）**：明確標註「主持人需使用電腦桌面版或已部署伺服器」，純手機僅作為「加入端」輸入網址或掃 QR。
    3. **加入朋友的伺服器**：提供網址輸入、QR 掃描與常見連線排錯。
  - 在 Android／手機介面隱藏或標註僅限桌面主機的按鈕，避免純手機用戶誤下載虛擬區網工具白忙一場。
- [x] **2.5.2 零畫布流量雙軌信令層（Signaling）**
  - **免費輕量信令（推薦預設）**：規劃極簡 Cloudflare Worker（含 Durable Object 免費額度）或可自填信令網址，僅傳遞數 KB 的純文字 SDP／ICE 握手資料（**完全不經手畫布像素與筆畫流量，零儲存與頻寬成本**），房主按「建立 P2P 房間」立即產生 **6 位房間碼／分享連結／QR Code**。
  - **零外部伺服器離線保底模式**：支援將壓縮後之 SDP 邀請碼／應答碼複製貼上或掃 QR Code 完成純離線 WebRTC 握手，即便無信令伺服器也能直連。
- [x] **2.5.3 星狀拓撲（Host-Authoritative Star）＋ 64 KB 瓦片分片重組器**
  - 採**房主手機為權威節點之星狀拓撲**（建議 2～6 人即時同畫）：每位成員僅與房主維護 1 條雙向加密 `RTCDataChannel`，由房主統一序列化圖層編號、新增／刪除與筆畫順序，省電且避免全網狀（Mesh）狀態衝突。
  - 擴充 `P2PTileManager` 新增 **64 KB 分片重組器（Chunker / Reassembler）＋ LZ4 壓縮 ＋ `bufferedAmountLowThreshold` 背壓流控**，突破現有 240 KB 單包上限，讓新加入的朋友也能完整接收初始畫布與圖層瓦片（載入過程與 Phase 0 `CanvasBusyLock` 整合，防載入未完成即誤觸）。
- [x] **2.5.4 行動網路穿透強化、斷線重連與防白畫保檔**
  - 內建多組公共 STUN ＋ **Trickle ICE** 加速握手，並於設定頁開放進階自填 TURN（如免費額度 Cloudflare Calls / Metered TURN）；遇到嚴格對稱 NAT 阻擋時顯示清晰中文診斷與建議（如切換 Wi-Fi 或由另一人開房）。
  - 支援房主切背景短暫斷線後的 **15 秒 ICE Restart 自動重連**；若房主徹底離開，成員端自動將目前畫布保留於本機並提示「一鍵另存為本機 `.lumina` 檔案」，絕不丟失作品。
- [x] **2.5.5 單元測試與雙端 P2P 隔離驗證**
  - 補齊 64 KB 分片重組、亂序／背壓、權威序號同步與離線 SDP 編解碼單元測試；於雙開隔離式 Electron 實測「零後端伺服器純 P2P 建房 → 6 位碼／SDP 加入 → 初始畫布同步（含載入鎖定）→ 雙方即時繪製與圖層同步 → 房主離線自動保檔」。

#### 驗收標準
- 純手機／純前端在**完全未連接 Port 3000 後端伺服器**的情況下，可透過 P2P 房間碼建立房間並讓 2 名以上成員即時同畫（含筆畫、橡皮擦、基本圖層增刪與初始畫布同步），初始同步期間由 Phase 0 `CanvasBusyLock` 全程防誤觸，且四語系聯機教學 100% 清晰無誤導。

---

### Phase 3（P1 動畫分鏡）：動畫分鏡表（Storyboard）、律表（X-Sheet）與時間軸進階剪輯
> **目標**：補齊動畫前製到中割的完整 2D 動畫工作流，從「分鏡構思 → 轉時間軸動起來 → 律表管理 → 片段精修」一條龍串聯。

#### 任務清單
- [x] **3.1 動畫分鏡表（Storyboard）資料模型與面板**
  - 擴充專案動畫中繼資料（完全向下相容舊 `.lumina` 檔），新增 `storyboard` 結構：
    - 每張分鏡卡（Cut / Shot）包含：`cutNumber`（卡號，如 `C001`）、`sceneNumber`（場次）、`title`、預覽縮圖（可從當前畫布／指定幀擷取，或直接於分鏡卡開小型草稿畫布繪製）、`durationFrames`（同步換算顯示「秒 + 格」，如 `2+12` @ 24fps）、`actionNotes`（畫面／運鏡指示）、`dialogue`（台詞）、`sfxNotes`（音效／BGM 備註）、`cameraHint`（PAN / ZOOM / FIX 等鏡頭標籤）與色標。
  - 新增獨立可停靠／彈出之**分鏡表面板（Storyboard View）**，支援網格卡片檢視與直式劇本表格檢視（仿日本動畫分鏡表／故事板格式）。
  - 支援拖曳重排卡號、插入／複製／刪除分鏡卡、依場次或關鍵字篩選，以及一鍵自動重編卡號（`C001`, `C002`…）。
- [x] **3.2 分鏡表 ↔ 時間軸雙向聯動**
  - **一鍵套用至時間軸**：依分鏡表各卡的 `durationFrames`，在時間軸上自動建立對應長度的卡號標記區間（Shot Markers）與動畫資料夾片段，並可選擇將分鏡草稿圖直接匯入為第一張底稿膠片。
  - **分鏡動畫預演（Animatic Preview）**：不需先切膠片即可直接在分鏡表內依每卡秒數＋音軌連續播放動態分鏡（Animatic）。
- [x] **3.3 分鏡表匯出**
  - 支援匯出標準多格排版之 **分鏡表長圖 / 分頁 PNG** 與 **可列印 PDF / HTML 排版**（含卡號、縮圖、畫面、台詞、秒數欄位），以及 **CSV 律表／分鏡清單**。
- [x] **3.4 時間軸進階片段剪輯與律表（X-Sheet）輔助**
  - 延續 `v1.5.5` 的動畫資料夾片段分割／組合與拖移：新增**多選片段批次平移**、**片段頭尾修剪（Trim）**、**動畫資料夾膠片編號一鍵重整**。
  - 新增精簡版**直式律表檢視（X-Sheet Drawer）**：與時間軸即時同步顯示影格號、各軌道膠片編號與秒數刻度。
- [x] **3.5 說明中心（Help Center）新增「動畫與繪圖基礎知識、技巧與工作流推薦」（四語系同步）**
  - 在 `HelpCenter` 增設獨立教學分類，涵蓋實務創作觀念與官方建議：
    - **動畫製作推薦工作流（依卡分檔＋後期合成）**：說明正式動畫一般建議依「卡（Cut）／鏡頭（Shot）」拆成多個獨立專案檔繪製（降低單檔體積與風險、方便多人分工），完成後匯出 PNG 序列或影片至剪輯／合成軟體進行總剪接與後期。
    - **長段草稿／動態分鏡（Animatic）單檔繪製技巧**：針對習慣在同一檔案裡一氣呵成畫完長段分鏡草稿或動畫草稿（例如 1,600 格以上）的使用者，提供實戰建議（例如先用較低草稿解析度如 1920×1080 畫動態分鏡、善用分鏡表與色標／一拍二或一拍三停格、啟用 RAM Proxy 預快取、定稿時再拆卡精繪）。
    - **繪圖與大畫布效能小技巧**：印刷尺寸與 PPI／DPI 基礎觀念（螢幕 72–96 PPI vs. 印刷 300–350 PPI 與 Bleed 出血觀念）、圖層群組／色標／搜尋篩選整理習慣、選區與參考圖層高效上色技巧，以及多人協作前的大畫布尺寸與權限規劃建議。

#### 驗收標準
- 分鏡卡 CRUD、排序、Animatic 預演、一鍵轉時間軸與 PNG/CSV 匯出皆有單元測試與隔離式 Electron 煙霧測試驗證；舊版 `.lumina` 專案開啟完全相容無報錯；說明中心新增之動畫與繪圖實戰教學完整支援四語系並通過 `i18n-coverage.check.ts`。

---

### Phase 4（P1 寫出與瘦身）：寫出預設集／批次寫出與核心巨石模組拆解
#### 任務清單
- [x] **4.1 CSP 寫出預設集與批次寫出**
  - 延續 `v1.5.5` CSP 風格影像寫出設定：允許使用者儲存／命名／套用／刪除常用寫出預設集（含格式、尺寸模式、PPI、品質、透明、浮水印設定）。
  - 支援「批次寫出」：一鍵依所選預設集批次輸出多個已開啟畫布或指定頂層圖層群組（自動套用命名規則，寫出中與 Phase 0 鎖定整合）。
- [x] **4.2 核心巨石模組漸進式拆解（僅重構、不改變既有功能）**
  - `apps/client/src/engine/LayerManager.ts`（`6,799` → **`6,433` 行**，-366 行）：抽出冷熱瓦片交換與 Sandwich Cache 模組（`SandwichCacheController.ts`）、動畫膠片管理子模組（`AnimationCelController.ts`）。
  - `apps/client/src/components/CanvasWorkspace.tsx`（`11,594` → **`11,041` 行**，-553 行）：抽出載入鎖定／快捷鍵分派／匯入匯出橋接 hooks（`useWorkspaceBusyLockGuard.ts`、`useWorkspaceKeyboardShortcuts.ts`、`useWorkspaceProjectBridge.ts`），降低主元件渲染耦合。
  - `apps/server/src/realtime/room-manager.ts`（`2,205` → **`2,025` 行**，-180 行）：抽出房間權限驗證與匯入廣播模組（`room-access.ts`、`room-broadcast.ts`）。

#### 驗收標準
- 寫出預設集持久化與批次寫出通過測試；核心重構後既有 **39+ 檔前端測試** 與 **21+ 套後端測試** 100% 全綠無退化。

---

### Phase 5（P2 驗證發布）：全平台壓測、四語系對齊與 `v1.5.7` 發布收尾
#### 任務清單
- [x] **5.1 全工作區建置與自動化測試矩陣**
  - 執行 `pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`ui-logic.check.ts`、`i18n-coverage.check.ts`、`pnpm --filter @atelier/server test` 與新增之 `v157-*` 隔離式 Electron 煙霧測試。
- [x] **5.2 極限大畫布、400 幀動畫與多人大畫布串流基準壓測**
  - **單機大畫布壓力矩陣**（桌面 Electron ＋ 行動端受限模式／Android）：
    - `4000×4000`（1,600 萬像素，多圖層繪製與開關檔基準）
    - `8000×4500`（3,600 萬像素，16:9 寬幅大圖繪製、縮放平移與 Sandwich Cache 基準）
    - `8000×8000`（6,400 萬像素，極限高壓大畫布：驗證稀疏瓦片、OPFS/IndexedDB 冷瓦片磁碟交換、VRAM／JS Heap 峰值與零 OOM）
  - **長動畫壓力測試**：
    - `4000×3000`（**1,600 格時間軸長度 × 約 400 張獨立圖片**，模擬一氣呵成長段分鏡／動畫草稿極端場景）：驗證停格畫面去重、遮色片休眠、冷瓦片磁碟交換、滑動視窗 RAM Proxy 24fps 播放與 1,600 格時間軸捲動流暢度。
  - **多人大畫布串流壓力實測**（區網 IP ＋ `net-proxy.ts` 外部網路 70ms RTT / 20M↓ 5M↑ 條件，桌面＋Android）：
    - 分別針對 `4000×4000`、`8000×4500`、`8000×8000` 實測多人開房初始串流耗時、Phase 0 載入鎖定期間零誤操作、視口優先瓦片水合時間、多端並發落筆往返延遲（`p50`/`p95`）、行動端多人雙軌渲染 FPS／`maxGap`、伺服器 CPU／Peak RSS 與行動端記憶體（Total PSS / JS Heap）。
  - 同步記錄首屏 Bundle 體積對比（`v1.5.5` vs `v1.5.7`）。
- [x] **5.3 發布文件與升版（須經使用者明確確認）**
  - 已產出 `docs/CHANGELOG-v1.5.5-to-v1.5.7.md`、`docs/RELEASE-NOTES-v1.5.7.md`、更新 `docs/CHANGELOG.md` 與四語系 `README*.md`，經使用者明確確認後完成升版至 `1.5.7`、本機多平台打包（Windows Setup/Portable、Android APK、Web ZIP）、建立 `v1.5.7` tag 並推送至 GitHub（觸發 macOS CI 自動附掛）。

---

## 四、交接與啟動紀錄

- **2026-12-01**：於 `v1.5.5` 正式推送後建立並修訂本規劃藍圖，目標版本定名為 **`v1.5.7`**；納入「全域載入操作鎖定屏障、首屏 Bundle 瘦身、行動端本機 vs. 多人雙軌無損 GPU 渲染方案、**Phase 2.5 四語系聯機教學防呆改寫與純手機無伺服器 WebRTC P2P 一鍵開房（路線 A 強化版）**、`4000×4000`／`8000×4500`／`8000×8000` 單機與多人大畫布串流極限壓測、`4000×3000`（1,600 格時間軸 × 400 張獨立圖片）長動畫去重快取與記憶體防護、動畫分鏡表＋律表、說明中心動畫與繪圖實戰教學專章、寫出預設集／批次寫出與核心架構瘦身」。待使用者指示後啟動 Phase 0。
- **2026-12-01（Phase 0 完成）**：完成 **Phase 0.1～0.4 全域載入操作鎖定屏障（`CanvasBusyLock`）**（commits `09ddda3`、`5da2ec4`、`2ad9ae8`）。建立可重入狀態機 `CanvasBusyLock`、`useCanvasBusyLock` / `useIsCanvasBusyLocked` Hook、`CanvasBusyOverlay` 防誤觸進度遮罩與逾時重試／取消逃生機制，並串接至開檔（`.lumina`/`.psd`/`.kra`）、拖放／匯入圖片、切換畫布、多人房間初始同步／瓦片水合、專案存檔與匯出（含動畫匯出），且同步鎖定畫布指標／滾輪／拖放／右鍵輪盤、捕獲層全域快捷鍵、圖層面板、時間軸、頂部選單與分頁列。實際驗證全數通過：`v157-phase0-busy-lock.checks.ts`、`i18n-coverage.check.ts`（四語系各 3,048 keys 100% 覆蓋）、`ui-logic.check.ts`、`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`、隔離式 Electron 煙霧測試 `v157-phase0-busy-lock-electron-smoke.check.cjs`（解鎖耗時 `11.3 ms` < `100 ms`，鎖定中 0 誤觸筆畫／圖層／Undo／縮放，逾時安全重試／取消與真實圖片拖放匯入皆通過，0 console errors / 0 page errors）。可接續啟動 **Phase 1（首屏與前端 Bundle 瘦身）**。
- **2026-12-01（Phase 1 完成）**：完成 **Phase 1.1～1.3 首屏與前端 Bundle 瘦身**（commits `d1e2701`、`4f85633`）。將 `apps/client/src/locales/index.ts` 改為動態按需載入與快取並由 `main.tsx` 啟動前預載單套活躍語系（零首繪白屏／閃爍）；統一 `PuppetWarpEngine.ts` 的 `geometryFillWorkerClient` 匯入消除 Vite 混合匯入警告；透過將 `pixi.js/unsafe-eval` 移至 `CanvasWorkspace.tsx`、將 `vite/preload-helper` 導向 `vendor-react`、將 `@msgpack` 移出 `vendor-export` 至 `vendor-socket`、動態載入 `qrcode` 與 `LuminaProjectEngine`（抽離輕量 `projectFileFormat.ts`）、以及將非首屏彈窗／抽屜／重型面板改為 `React.lazy` 並以 `lazyPluginToolSession.ts` 延遲載入 QuickJS `runPlugin`，使入口 `index-*.js` 由 `v1.5.5` 的 `1,403.66 kB`（gzip `481.40 kB`）降至 **`663.48 kB`（gzip `222.36 kB`，-52.7% raw / -53.8% gzip）**、`CanvasWorkspace-*.js` 由 `1,291.89 kB`（gzip `402.40 kB`）降至 **`1,241.79 kB`（gzip `387.44 kB`）**，且入口首屏徹底斷開 `vendor-pixi`（`665.18 kB`）與 `vendor-export`（`497.47 kB`），進入工作區亦不提前下載 `runPlugin`（`847.03 kB`）。實際驗證全數通過：`i18n-coverage.check.ts`（四語系各 3,048 keys 100% 覆蓋＋動態載入／快取／零靜態匯入驗證）、`v157-phase0-busy-lock.checks.ts`、`ui-logic.check.ts`、`v16-phase0-zip-clipboard-quota.test.mts`（9/9）、`pnpm -r build`（零 `geometryFillWorkerClient` 混合匯入警告）、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`、隔離式 Electron 煙霧測試 `v157-phase1-bundle-i18n-electron-smoke.check.cjs`（啟動僅載入單套語系且未載入 `vendor-pixi`/`vendor-export`/`runPlugin`，四語系即時切換與快取命中零白屏，0 console/page errors）與 `v157-phase0-busy-lock-electron-smoke.check.cjs`（`unlock=9.4ms`，無回歸）。可接續啟動 **Phase 2（行動端雙軌無損 GPU 渲染與大畫布／1,600 格長動畫加速）**。
- **2026-12-02（Phase 2 完成）**：完成 **Phase 2.1～2.6 行動端雙軌無損 GPU 渲染與大畫布／1,600 格長動畫加速**（commits `e126bbd`、`b025ccb`、`e3a371b`）。
  - **2.1 雙軌渲染分流**：於 `LayerManager.ts` 與 `RemoteStrokeCoalescer.ts` 落地 Local Mode（1:1 螢幕物理像素無損 Sandwich Cache，超過 `maxTextureSize` 安全回退不降採樣，54 層覆繪壓縮為下 25 層＋當前層＋上 28 層共 3 層）與 Multiplayer Mode（遠端活動自動 bypass Sandwich Cache、幀合併提交 `RemoteStrokeCoalescer` 摺疊同幀重複瓦片與作畫中短暫順延、20–22% 遠端活躍區獨立 VRAM 配額與視口優先水合，並銜接 `CanvasBusyLock`）。
  - **2.2 隱藏動畫膠片遮色片休眠**：修復 `LayerManager.ts` 遮色片全域常駐捷徑，改依可見圖層／裁切基底／編輯狀態精準追蹤 `activeMaskIds`，未編輯之隱藏膠片遮色片可零 `readPixels` 瞬間釋放 GPU 紋理進入冷儲存（實測 120 格含遮色片膠片僅 1 張活躍、119 張休眠）。
  - **2.3 冷瓦片本機磁碟交換**：新增 `ColdTileDiskSwap.ts`（OPFS 優先、IndexedDB 自動降級），行動端受限記憶體預設 256 MiB 上限與 75% 低水位 LRU 非同步卸載及 100% 位元組無損回讀；`8000×8000` 受限壓測 RAM 冷瓦片穩定受控、零 OOM。
  - **2.4 動畫 RAM Proxy 停格去重＋滑動視窗預取**：升級 `AnimationFrameCache.ts` 新增 `UniquePictureKey` 去重統計、`computeSlidingWindowPlan`（依預算自適應唯一畫面容量）與視窗感知淘汰 `putWithWindow`，實測 `4000×3000`（1,600 格 × 400 張獨立圖）於 64 MiB 行動端預算下峰值 **`60.9 MiB / 64 MiB`**、去重節省 **75%**、全段 1,600 格命中 **`1600/1600`**（0 跳格、`uniqueRenders=408`）；同時消除 `AnimationTimelineBar.tsx` 內 $O(N^2)$ 膠片起點計算並虛擬化快取條。
  - **2.5 可選超大畫布極速導航預覽**：於 `performanceSettings.ts`、`SettingsModal.tsx` 與四語系（各 3,050 keys）新增預設關閉的 `navigationDraftPreview` 開關，僅於 `4000×4000+` 超大畫布快速拖曳縮放瞬間使用快速 Mipmap、鬆手自動切回 1:1，作畫期間強制關閉。
  - **2.6 多人大畫布串流優化**：於 `packages/shared/src/tiles/tile-stream.ts`、`apps/server/src/routes/canvas.routes.ts`、`api.ts`、`SocketContext.tsx` 與 `CanvasWorkspace.tsx` 實作視口優先瓦片排序、LZ4 分批串流、`TileStreamBackpressureController` 背壓滑動視窗，以及 `/snapshot?format=msgpack`（實測 `106,058 B` vs JSON `385,999 B`，**-72.5%**）與 `/snapshot/manifest`＋`/snapshot/chunk` 二進位分塊串流。
  - **實測驗證全數通過**：`i18n-coverage.check.ts`（四語系各 3,050 keys 100% 覆蓋）、`v157-phase0-busy-lock.checks.ts`、`ui-logic.check.ts`、`v157-phase2-mobile-render-anim.checks.ts`（2.1～2.6 全過）、`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`（22/22 全過，含 `test-v157-phase2-snapshot-stream.ts`）、隔離式 Electron 煙霧測試 `v157-phase2-mobile-render-electron-smoke.check.cjs`（54 層真實 WebGL2 561,690 像素比對 `diffPixels=0` / `maxChannelDelta=0`，多人 bypass 與設定聯動通過，0 console/page errors）、`v157-phase0-busy-lock-electron-smoke.check.cjs`（`unlock=6.8ms`，無回歸）與 `v157-phase1-bundle-i18n-electron-smoke.check.cjs`（無回歸）。可接續啟動 **Phase 2.5（四語系聯機教學防呆改寫 ＋ 純手機無伺服器 WebRTC P2P 一鍵開房）**。
- **2026-12-02（Phase 2.5 完成）**：完成 **Phase 2.5.1～2.5.5 四語系聯機教學防呆改寫 ＋ 純手機無伺服器 WebRTC P2P 一鍵開房（路線 A 強化版）**（commits `5731c15`、`4dbe0c4`）。
  - **2.5.1 四語系聯機教學與手機防呆分流**：改寫 `ServerModal.tsx`、`ConnectGuideModal.tsx`、`ConnectionGateway.tsx` 與四套語系檔（`zh-TW` / `zh-CN` / `en-US` / `ja-JP`，各 **3,136 keys** 100% 覆蓋），最上方明確分流「純手機免伺服器快速開房（WebRTC P2P）」、「自架／電腦當主機（明確標註僅限桌面版 Port 3000 主機）」、「加入朋友的伺服器」，手機端隱藏本地伺服器啟停按鈕並顯示防呆引導避免誤裝 Tailscale／ZeroTier。
  - **2.5.2 零畫布流量雙軌信令層**：新增 `p2pSignalingClient.ts`（6 位防混淆房間碼、分享連結、WebSocket 輕量信令且強制上限 `<= 32 KB` 純文字）、`offlineSdpCodec.ts`（DataChannel SDP 精簡化＋MessagePack＋LZ4＋CRC32 校驗之離線 `LD1O:` / `LD1A:` 邀請碼／應答碼），並於 `infra/p2p-signaling-worker/` 提供免費額度 Cloudflare Worker + Durable Object 參考範本。
  - **2.5.3 星狀拓撲 ＋ 64 KB 瓦片分片重組器**：新增 `p2pChunker.ts`（`<= 64 KB` 二進位分片＋LZ4＋亂序／遲到重複分片冪等保護＋`bufferedAmountLowThreshold` 背壓流控）、`p2pStarProtocol.ts`（`HostAuthoritySequencer`，2～6 人上限、嚴格遞增 `hostSeq` 與圖層 CRUD 權威定序）與 `P2PStarSession.ts`（每條 Peer 具備嚴格 FIFO `inboundQueue`/`outboundQueue`/`signalQueue`，並與 `OfflineSessionStore`、`SocketContext`、`App.tsx` 及 Phase 0 `CanvasBusyLock` 整合）；同步升級既有 `P2PTileManager.ts` 突破 240 KB 單包限制。
  - **2.5.4 行動網路穿透強化、斷線重連與防白畫保檔**：於 `p2pSettings.ts`、`SettingsModal.tsx`、`P2PRoomPanel.tsx` 與 `P2PRoomStatusBanner.tsx` 內建 5 組公共 STUN ＋ Trickle ICE ＋ 自填 TURN 設定與嚴格對稱 NAT 診斷建議；支援 15 秒 ICE Restart 自動重連與背景切回前景自動重試，房主徹底離線時成員端完整保留本機畫布並彈出「一鍵另存 `.lumina` 檔案」保檔橫幅。
  - **2.5.5 實測驗證全數通過**：`i18n-coverage.check.ts`（四語系各 3,136 keys 100% 覆蓋）、`v157-phase0-busy-lock.checks.ts`、`v157-phase2-mobile-render-anim.checks.ts`、`ui-logic.check.ts`、`v157-phase25-p2p-star.checks.ts`（64 KB 8 片亂序重組＋背壓＋離線 SDP＋32 KB 信令上限＋6 人星狀權威定序＋NAT 診斷＋四語系防呆全過）、`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`；以及 4 支隔離式 Electron 煙霧測試全過：`v157-phase25-p2p-star-electron-smoke.check.cjs`（零 Port 3000 雙開 Electron，Host 初始 `6,536 px` 經 Phase 0 `CanvasBusyLock` 鎖定與自動解鎖無損同步至 Guest `6,536 px`，房主權威新增圖層 2 層同步、雙向即時繪製 Region B `6,976 px` / Region C `7,416 px`、零畫布信令 26 則最大 `631 B`、房主離線自動保檔 `.lumina` 橫幅與像素 100% 完好、關閉信令後離線 SDP `LD1O:`/`LD1A:` 直連成功，0 console/page errors）、`v157-phase0-busy-lock-electron-smoke.check.cjs`（`unlock=7.3ms`，無回歸）、`v157-phase1-bundle-i18n-electron-smoke.check.cjs`（無回歸）與 `v157-phase2-mobile-render-electron-smoke.check.cjs`（54 層 `diffPixels=0`，無回歸）。可接續啟動 **Phase 3（動畫分鏡表 Storyboard、律表 X-Sheet、時間軸進階剪輯與說明中心實戰教學專章）**。
- **2026-12-02（Phase 3 完成）**：完成 **Phase 3.1～3.5 動畫分鏡表（Storyboard）、直式律表（X-Sheet）、時間軸進階片段剪輯與說明中心實戰教學專章**（commits `a2b9021`、`0ea51d4`、`1abd689`）。
  - **3.1 分鏡表資料模型與面板**：於 `packages/shared/src/animation/storyboard.ts`、`models.ts`、`storyboardStore.ts` 與 `LuminaProjectEngine.ts` 新增 `StoryboardDocument` / `StoryboardCut` 結構、IndexedDB 本機持久化與 `.lumina` `animation.json` 讀寫（完全向下相容舊版無 `storyboard`／無 `animation.json` 之 `.lumina` 檔）；並新增按需分包 `StoryboardPanel.tsx`（`37.67 kB` / gzip `8.31 kB`）與 `StoryboardMiniSketchModal.tsx`，支援網格卡片檢視＋直式日系分鏡表檢視、停靠／彈出切換、拖曳重排、插入／複製／刪除、場次／色標／關鍵字篩選、一鍵自動重編卡號（`C001` 起）、當前畫布縮圖擷取與內建三分格線草稿畫布。
  - **3.2 分鏡表 ↔ 時間軸雙向聯動**：於 `CanvasWorkspace.tsx` 與 `StoryboardMiniSketchModal.tsx` 實作「一鍵套用至時間軸」（於 `CanvasBusyLock` 保護下依每卡 `durationFrames` 建立 Shot Markers、動畫資料夾片段，並可將分鏡草稿縮圖透過 `stampImportedImage` 匯入為各卡第一張底稿膠片）以及「分鏡動畫預演（Animatic Preview）」（依每卡秒數＋畫布音軌 `AudioTrackPlayer` 同步連續播放）。
  - **3.3 分鏡表多格式匯出**：新增 `apps/client/src/engine/storyboardExport.ts`，支援長圖 PNG、分頁 PNG（每頁 5 卡）、可列印 HTML／PDF（`@media print` 日系分鏡表格排版與 HTML 安全跳脫）以及含 UTF-8 BOM 與公式前綴防注入保護之 CSV 律表／分鏡清單。
  - **3.4 時間軸進階片段剪輯與直式律表（X-Sheet Drawer）**：於 `AnimationEngine.ts`、`AnimationTimelineBar.tsx`、`CanvasWorkspace.tsx` 與 lazy `XSheetDrawer.tsx` 新增 `planBatchMoveTrackClips`（Ctrl 多選片段批次平移＋批次微調工具列）、`planTrimTrackClip`（片段左右端點非破壞性頭尾修剪把柄）、膠片編號一鍵重整按鈕，以及與時間軸播放頭即時同步、支援原畫 `○`／中割 `●` 切換與 CSV 匯出之直式律表抽屜。
  - **3.5 說明中心四語系實戰教學專章**：於 `helpContent.ts`、`HelpCenter.tsx` 與四語系（`zh-TW` / `zh-CN` / `en-US` / `ja-JP`，各 **3,286 keys** 100% 覆蓋）新增獨立分類 `workflow`（「實戰工作流與技巧」／「实战工作流与技巧」／「Workflow & Pro Tips」／「実践ワークフローとコツ」），完整收錄依卡分檔＋後期合成、1,600+ 格長段草稿／Animatic 單檔繪製、印刷 DPI/Bleed 與圖層整理、大畫布效能與多人協作規劃、以及分鏡表／律表／片段修剪共 5 篇實戰指南。
  - **實測驗證全數通過**：`i18n-coverage.check.ts`（四語系各 3,286 keys 100% 覆蓋）、`v157-phase0-busy-lock.checks.ts`、`v157-phase2-mobile-render-anim.checks.ts`、`v157-phase25-p2p-star.checks.ts`、`ui-logic.check.ts`、`v157-phase3-storyboard-xsheet.checks.ts`（分鏡 CRUD／排序／篩選／秒+格／Animatic／轉時間軸／PNG 版面與 CSV/HTML 匯出／舊 `.lumina` 相容＋新版往復／多選批次平移／頭尾修剪／膠片重整編號／律表／四語系實戰專章全過）、`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`；以及 5 支隔離式 Electron 煙霧測試全過：`v157-phase3-storyboard-xsheet-electron-smoke.check.cjs`（分鏡 CRUD、卡片／日系表與停靠／彈出切換、草稿畫布繪製、Animatic 預演、CSV/長圖 PNG 匯出、一鍵套用時間軸產出 3 片段且首格底稿匯入 `230,400 px`、Ctrl 多選批次右移、片段結尾修剪、膠片一鍵重整為 `1,2,3`、X-Sheet 抽屜同步與說明中心 5 篇實戰專章，0 console/page errors）、`v157-phase0-busy-lock-electron-smoke.check.cjs`（`unlock=5.0ms`，無回歸）、`v157-phase1-bundle-i18n-electron-smoke.check.cjs`（無回歸）、`v157-phase2-mobile-render-electron-smoke.check.cjs`（54 層 `diffPixels=0`，無回歸）與 `v157-phase25-p2p-star-electron-smoke.check.cjs`（無回歸）。可接續啟動 **Phase 4（寫出預設集／批次寫出與核心巨石模組拆解）**。
- **2026-12-02（Phase 4 完成）**：完成 **Phase 4.1 CSP 寫出預設集／批次寫出** 與 **Phase 4.2 核心巨石模組漸進式拆解**（commits `3804ce0`、`2ea2e0a`）。
  - **4.1 CSP 寫出預設集與批次寫出**：新增 `apps/client/src/engine/exportPresets.ts`（內建 4 組常用預設集＋使用者自訂預設集 `localStorage` 持久化 CRUD，完整涵蓋格式、縮放／尺寸模式、PPI、品質、透明、用紙紋理烘焙、ICC／CMYK、浮水印與抗 AI 微擾設定與損毀防護）、`apps/client/src/engine/batchExport.ts`（支援「多個已開啟畫布」與「頂層圖層群組／圖層」雙來源模式、`{canvas}`／`{group}`／`{index}`／`{preset}`／`{date}` 自動命名與去重、已壓縮圖檔 `STORE` 零重壓 ZIP 打包優化、同尺寸浮水印快取、`AbortSignal` 取消與 Phase 0 `CanvasBusyLock` 進度鎖定整合）、`ExportPresetsBar.tsx`、`BatchExportPanel.tsx` 與 `ExportModal.tsx`／`App.tsx`（採動態 `import('./engine/batchExport')` 維持 Phase 1 首屏 Bundle 隔離）；四語系同步擴充至各 **3,316 keys**（100% 覆蓋）。
  - **4.2 核心巨石模組漸進式拆解（零行為變更）**：
    - `apps/client/src/engine/LayerManager.ts`：`6,799` → **`6,433` 行**（**-366 行**），抽出 `apps/client/src/engine/layerManager/SandwichCacheController.ts`（無損 Sandwich Cache、雙軌渲染、極速導航預覽與冷瓦片磁碟交換協調）與 `apps/client/src/engine/layerManager/AnimationCelController.ts`（洋蔥皮濾鏡快取、RAM 播放代理與隱藏膠片遮色片零 `readPixels` 休眠）。
    - `apps/client/src/components/CanvasWorkspace.tsx`：`11,594` → **`11,041` 行**（**-553 行**），抽出 `apps/client/src/components/workspace/useWorkspaceBusyLockGuard.ts`、`useWorkspaceKeyboardShortcuts.ts` 與 `useWorkspaceProjectBridge.ts`（專案存取匯出、剪貼簿貼圖與多圖匯入橋接）。
    - `apps/server/src/realtime/room-manager.ts`：`2,205` → **`2,025` 行**（**-180 行**），抽出 `apps/server/src/realtime/room-access.ts`（JWT／訪客驗證中介軟體、零微任務競態同步快路徑進房授權、角色判定與房間驅離）與 `apps/server/src/realtime/room-broadcast.ts`（房間狀態、圖層／畫布與操作廣播）。
  - **實測驗證全數通過**：`i18n-coverage.check.ts`（四語系各 3,316 keys 100% 覆蓋）、`v157-phase0-busy-lock.checks.ts`、`v157-phase2-mobile-render-anim.checks.ts`、`v157-phase25-p2p-star.checks.ts`、`v157-phase3-storyboard-xsheet.checks.ts`、`ui-logic.check.ts`、`v157-phase4-export-refactor.checks.ts`（預設集 CRUD／持久化、命名規則／去重、20×100KB 批次打包 `265.2 ms`、取消中止與拆解模組邊界檢查全過）、`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`（22/22 全過）；以及 **7 支隔離式 Electron 煙霧測試全過**（全數 0 console/page errors）：`v157-phase4-export-refactor-electron-smoke.check.cjs`（重構快捷鍵 `Ctrl+Shift+N` 與繪製、預設集 CRUD／持久化／套用／刪除、多畫布 2 張批次寫出 `263 ms` 產出 `400×300 @ 300 PPI` 且 `CanvasBusyLock` 解鎖、頂層圖層 2 目標批次寫出 `153 ms`、重構 `LayerManager` telemetry 全過）、`v155-csp-export-timeline-electron-smoke.check.cjs`（3/3 無回歸）、`v157-phase0-busy-lock-electron-smoke.check.cjs`（`unlock=5.1ms`，無回歸）、`v157-phase1-bundle-i18n-electron-smoke.check.cjs`（無回歸）、`v157-phase2-mobile-render-electron-smoke.check.cjs`（54 層 `diffPixels=0` / `maxChannelDelta=0`，無回歸）、`v157-phase25-p2p-star-electron-smoke.check.cjs`（無回歸）與 `v157-phase3-storyboard-xsheet-electron-smoke.check.cjs`（無回歸）。可接續啟動 **Phase 5（全平台壓測、四語系對齊與 `v1.5.7` 發布收尾）**。
- **2026-12-02（Phase 5 壓測與發布文件草擬完成，待使用者確認升版與推送）**：完成 **Phase 5.1 全工作區建置與自動化測試矩陣**、**Phase 5.2 單機 4K–8K／1,600 格長動畫／多人大畫布串流極限基準壓測**（新增 `v157-phase5-solo-anim-bench.check.cjs` 與 `v157-phase5-multiplayer-stream-bench.check.cjs`）與 **Phase 5.3 發布文件草擬**（產出 `docs/CHANGELOG-v1.5.5-to-v1.5.7.md`、`docs/RELEASE-NOTES-v1.5.7.md`，更新 `docs/CHANGELOG.md` 與四語系 `README*.md`）。
  - **5.1 建置與全套測試矩陣**：`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`i18n-coverage.check.ts`（四語系各 **3,316 keys** 100% 覆蓋＋動態載入驗證）、`ui-logic.check.ts`、全套 5 支 `v157-phase*.checks.ts` 單測、`pnpm --filter @atelier/server test`（**22/22** 全過）與 **6 支 `v157-*` 隔離式 Electron 煙霧測試**全數通過（0 console/page errors）。首屏 Bundle 對比：入口 `index-*.js` 由 `v1.5.5` 的 `1,403.66 kB`（gzip `481.40 kB`）降至最終 **`742.35 kB`（gzip `244.83 kB`，-47.1% raw / -49.1% gzip）**，`CanvasWorkspace-*.js` 由 `1,291.89 kB`（gzip `402.40 kB`）降至 **`1,266.46 kB`（gzip `394.90 kB`）**，且四語系、`vendor-pixi`（`665.18 kB`）、`vendor-export`（`497.47 kB`）與 `runPlugin`（`847.03 kB`）嚴格按需隔離。
  - **5.2a 單機大畫布與 1,600 格長動畫壓測（`v157-phase5-solo-anim-bench.check.cjs`，真實隔離 Electron WebGL2 + OPFS）**：
    - `4000×4000`（Desktop / Mobile 受限，20 層）：`panZoomFps = 61.6 / 60.8`（`maxGap = 19.4 / 21.6 ms`）、開關檔重載 `1,028 / 495 ms`、OPFS 冷瓦片交換 `64` 瓦片（`16 MiB`）無損回讀、GPU `68 / 45 MiB`、JS Heap `69.2 / 70.9 MiB`。
    - `8000×4500`（Desktop / Mobile 受限，24 層）：`panZoomFps = 60.8 / 62.6`（`maxGap = 18.0 / 19.1 ms`）、行動端強制禁用全畫布貼圖（`allowFullCanvasTextures=false`）、OPFS 冷瓦片交換 `64 / 88` 瓦片（`16 / 22 MiB`）無損回讀、GPU `68 / 62 MiB`、JS Heap `77.0 / 69.5 MiB`。
    - `8000×8000`（Desktop / Mobile 受限，20 層）：`textures = 0` 全程稀疏瓦片、OPFS 冷瓦片交換 `64` 瓦片（`16 MiB`）無損回讀、`panZoomFps = 59.9 / 60.9`（`maxGap = 18.4 / 22.7 ms`）、GPU `45 / 40 MiB`、JS Heap `102.6 / 98.8 MiB`、0 OOM。
    - `4000×3000` 長動畫（1,600 格 × 400 張獨立膠片 ＋ 60 張遮色片，Mobile 受限 64 MiB）：完整開檔 `811 ms`、停格去重節省 `75%`、遮色片休眠第 0 格 `1 活躍 / 59 休眠`（無遮色片格 `0 活躍 / 60 休眠`）、OPFS 卸載 `320` 冷瓦片（`80 MiB`）、24fps 播放 `60.5 FPS`（`maxGap = 20.7 ms`，RAM Proxy `0.72 MiB / 64 MiB`，單測滿載峰值 `60.9 MiB / 64 MiB` 命中 `1600/1600`）、全段 1,600 格大跳轉最大延遲 `3.2 ms`、`58,536 px` 寬時間軸實機捲動 **`61.5 FPS`（`maxGap = 18.8 ms`）**、GPU `6 MiB`、JS Heap `254 MiB`、0 OOM / 0 Errors。
  - **5.2b 多人大畫布串流壓力實測（`v157-phase5-multiplayer-stream-bench.check.cjs`，隔離伺服器 ＋ 模擬外網 70ms RTT / 20M↓ 5M↑ / ±5ms Jitter，Desktop Host + Mobile 受限 Guest）**：
    - `4000×4000`（6 層 / 96 瓦片）：MessagePack 節省 **`-72.9%`**（`122 KB` vs JSON `451 KB`，WAN `141 ms` vs `273 ms`）、分塊首塊 `11 ms` LAN / `189 ms` WAN、Mobile 進房水合 **`975 ms`**（Phase 0 鎖定 0 誤觸）、跨端 `TILE_PATCH`→`OP_BROADCAST` 往返 **`p50 = 93.2 ms / p95 = 109.7 ms`**、Mobile 多人雙軌 `59.8 FPS`（`maxGap = 33.4 ms`，Sandwich Cache 自動 bypass）、GPU `40 MiB` / JS Heap `27.9 MiB`、Server CPU `9.4%` / Peak RSS `157.6 MiB`。
    - `8000×4500`（6 層 / 120 瓦片）：MessagePack 節省 **`-72.9%`**（`153 KB` vs `564 KB`，WAN `154 ms` vs `310 ms`）、分塊首塊 `14 ms` LAN / `201 ms` WAN、Mobile 進房水合 **`1,020 ms`**、跨端落筆往返 **`p50 = 93.1 ms / p95 = 94.2 ms`**、Mobile 多人雙軌 `59.6 FPS`（`maxGap = 33.4 ms`）、GPU `56 MiB` / JS Heap `81.7 MiB`、Server CPU `7.4%` / Peak RSS `160.8 MiB`。
    - `8000×8000`（6 層 / 144 瓦片）：MessagePack 節省 **`-72.9%`**（`183 KB` vs `676 KB`，WAN `171 ms` vs `360 ms`）、分塊首塊 `13 ms` LAN / `202 ms` WAN、Mobile 進房水合 **`1,028 ms`**、跨端落筆往返 **`p50 = 93.3 ms / p95 = 95.1 ms`**、Mobile 多人雙軌 `59.7 FPS`（`maxGap = 33.4 ms`）、GPU `68 MiB` / JS Heap `27.9 MiB`、Server CPU `7.1%` / Peak RSS `179.5 MiB`。
  - **正式發布完成**：經使用者明確確認後升版全工作區至 `1.5.7`，完成本機 Windows Setup／Portable、Android APK 與 Web ZIP 打包，推送 `main` 與 `v1.5.7` tag 並建立 GitHub Release（同步觸發 macOS `arm64`/`x64` `.pkg` CI 附掛）。
