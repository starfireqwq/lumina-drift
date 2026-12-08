# Lumina Drift Paint `v1.6.2` 演進規劃書（全生態格式互通、自動化 CI／Linux 發行、指令列工作流與核心體質優化）

> **文件用途**：作為 `v1.6.1` 全平台正式發布（`35b4298` / `ac13844`）後，進入 **`v1.6.2`（方案一）** 的正式工程規劃書與跨聊天室打勾追蹤清單（每完成一小項即勾選 `[x]` 並記錄實測結果與 commit）。
> **核心目標**：在 `v1.6.1` 建立的跨軟體互通基礎上，進一步補齊全生態格式互通（`.clip` 進階軌道與四語系摘要、`.svg` 向量雙向、`.ora` OpenRaster 雙向、`.procreate` 潔淨室唯讀匯入），補全 GitHub Actions 自動化 CI 測試矩陣與 Linux 桌面正式發行版圖，推出 `Ctrl+K` 全域快速指令列與自動動作批次套用工作流，並針對核心巨型模組進行漸進式拆解與互動重繪優化，為後續 `v1.7.0` 大版本打下穩健工程底座。
> **工作規範**：嚴格遵守 [AGENTS.md](../AGENTS.md)（先定位再讀取修改、雙模型 Orchestrator + Codex CLI 協作、保護 Port 3000、PowerShell 禁用 `&&`、隔離式 Electron 自動化測試、實測後回報）。

---

## 一、合規與潔淨室（Clean-Room）開發紅線

延續 `v1.6.1` 合規準則，本版本新增外部檔案格式解析器與自動化管線時須嚴格遵守：

1. **純潔淨室唯讀解析私有專案格式（`.clip` / `.procreate`）**：僅針對使用者自有檔案之公開容器與資料結構（ZIP、Apple binary plist / `NSKeyedArchiver`、標準 LZ4/LZO/zlib 瓦片、SQLite 3）自研解析器；**嚴禁反組譯原廠執行檔／函式庫、嚴禁內嵌任何第三方二進位樣板、筆刷、字型或商標圖像**。
2. **開放標準優先達成雙向互通**：`.svg`（W3C SVG 1.1）與 `.ora`（OpenRaster 規格）均為 100% 開放標準，實作完整雙向讀寫；`.procreate` 與 `.clip` 一律採唯讀匯入並安全回退預渲染快取／縮圖，不實作未授權私有打包器。
3. **ZIP 與外部輸入安全護欄**：所有新增匯入器（`.svg` / `.ora` / `.procreate`）一律接入 [zipSafeGuard.ts](../apps/client/src/engine/zipSafeGuard.ts)（防 ZIP 炸彈、路徑遍歷與單檔解壓上限）並防範 XML/SVG 實體注入與異常超大座標。
4. **商標中立標示**：UI、四語系文案與文件一律以客觀副檔名標示（如「`.procreate` 專案匯入（非官方相容）」），不宣稱原廠授權或合作關係。

---

## 二、總覽進度表（跨聊天室追蹤）

| 階段 | 優先級 | 核心主題 | 目標版本 | 狀態 | 備註／實測基準 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Phase 0** | **P0 工程底座** | GitHub Actions 自動化 CI 測試矩陣（PR/Push 全倉回歸）＋ Linux 桌面正式發行打包管線（`AppImage` / `.deb`） | `v1.6.2` | `已完成` | `.github/workflows/ci.yml`（`0dc186c`）與 `linux-packages.yml`（`6c8b98a`）均於 GitHub Actions 綠燈通過 |
| **Phase 1** | **P0 互通深化** | `.clip` 進階軌道（2D 攝影機／音軌資訊／多時間軸）與 `clipImportSummary` 四語系化 ＋ `.svg` 向量圖層雙向讀寫 | `v1.6.2` | `已完成` | `.clip` 多時間軸／2D 攝影機／音軌與四語系摘要（`b286c22`）＋ `.svg` 向量雙向編解碼（`783c94e`）已實測通過 |
| **Phase 2** | **P0 生態互通** | `.ora`（OpenRaster）完整雙向讀寫 ＋ `.procreate` 潔淨室唯讀專案匯入 ＋ 批次專案遷移支援全格式 | `v1.6.2` | `已完成` | `.ora` 雙向讀寫（`3e76673`）＋ `.procreate` 潔淨室匯入與全格式跨平台／批次遷移（`2128bba`）＋ 合成測試（`ed1b0ef`）已實測通過 |
| **Phase 3** | **P1 效率工作流** | 全域快速指令列（Command Palette `Ctrl+K`）＋ 自動動作（Auto Action）步驟擴充與多檔／多圖層批次套用 | `v1.6.2` | `已完成` | 指令列／批次自動動作（`6b67e92`）＋ P2P 白話防呆引導（`eacfb54`）＋ 測試驗收（`c3035bd`）已實測通過 |
| **Phase 4** | **P1 體質與發布** | `CanvasWorkspace.tsx` / `LayerManager.ts` 漸進式拆解與繪圖期 Re-render 檢核、隔離式 Electron 煙霧測試與 `v1.6.2` 全平台發布 | `v1.6.2` | `待開始` | 涵蓋 Windows / macOS / Linux / Android / Web 全平台資產 |

---

## 三、分階段可打勾執行清單

### Phase 0（P0 工程底座）：GitHub Actions 自動化 CI 與 Linux 桌面發行管線

> **現況基準**：`.github/workflows/` 目前僅有 `deploy-web-portal.yml` 與 `macos-packages.yml`；`apps/client/electron-builder.json5` 僅具初步 `linux` 段落（`AppImage` / `tar.gz`），尚未建立自動化測試 CI 與 Linux 正式打包驗證流程。

#### 任務清單
- [x] **0.1 新增 PR / Push 自動化 CI 工作流（`.github/workflows/ci.yml`）**
  - 於 `push`（`main`）與 `pull_request` 自動觸發（含 `concurrency` 取消重複佇列）。
  - 驗證項目：
    - `pnpm -r build`
    - `pnpm --filter @atelier/client exec tsc -p tsconfig.electron.json --noEmit`
    - 全倉客戶端單元測試（涵蓋 `apps/client/src/**/*.test.mts` / `tests`）
    - 四語系覆蓋率檢查：`npx tsx apps/client/scripts/i18n-coverage.check.ts`
    - 前端邏輯自檢：`npx tsx apps/client/scripts/ui-logic.check.ts`
    - 後端完整測試：`pnpm --filter @atelier/server test`
- [x] **0.2 補齊 Linux 桌面正式打包與 CI 工作流（`.github/workflows/linux-packages.yml`）**
  - 更新 [electron-builder.json5](../apps/client/electron-builder.json5) 的 `linux` 設定：支援 `AppImage` 與 `deb`（`x64`），統一產物命名為 `${productName}-Linux-${version}-${arch}.${ext}`，確認圖示路徑與 `.lumina` MIME／檔案關聯設定。
  - 檢核 [bundle-server.mjs](../apps/client/scripts/bundle-server.mjs) 於 Linux runner 正確打包 `better-sqlite3` 與 `@node-rs/argon2` 原生模組，並視平台提供安全 `cloudflared` 處理（不因缺檔導致打包失敗）。
  - 新增 `.github/workflows/linux-packages.yml`（比照 `macos-packages.yml` 支援 `workflow_dispatch` 與 `push.tags: ['v*']`）：於 `ubuntu-24.04` 建置、驗證原生模組可於隔離 Electron 環境載入、產出 SHA256SUMS，並於 tag 發布時自動附加至 GitHub Release。
- [x] **0.3 Phase 0 驗證與收尾**
  - 確認 `ci.yml` 與 `linux-packages.yml` 語法與本地對應檢核指令全數通過，推送後確認 GitHub Actions `CI` 綠燈（並可透過 `workflow_dispatch` 驗證 Linux 打包流程）。

---

### Phase 1（P0 互通深化）：`.clip` 進階軌道與四語系摘要 ＋ `.svg` 向量圖層雙向讀寫

> **現況基準**：`v1.6.1` 已完成 `.clip` 圖層樹／色標／3D 轉點陣／賽璐珞時間軸與向量筆畫匯入，但 [clipProjectImporter.ts](../apps/client/src/engine/clipProjectImporter.ts) 與 [clipTimelineDecoder.ts](../apps/client/src/engine/clipTimelineDecoder.ts) 尚略過多時間軸切換、2D 攝影機軌道與音訊軌道資訊，且 `summary.skipped` 部分文字為硬編碼中文；現有 [VectorEngine.ts](../apps/client/src/engine/VectorEngine.ts) 已具備完整 `VectorStroke[]` 模型，但尚缺標準 `.svg` 雙向讀寫。

#### 任務清單
- [x] **1.1 `.clip` 匯入摘要四語系結構化與進階軌道強化**
  - 將 `clipImportSummary` 內原硬編碼中文摘要項目改為結構化代碼／參數，由四語系翻譯表（`zh-TW` / `zh-CN` / `en-US` / `ja-JP`）渲染，確保所有語系顯示一致。
  - 擴充 `clipTimelineDecoder.ts` 與 `clipProjectImporter.ts`：
    - 支援解析 `.clip` 內多組 `TimeLine` 清單（提供主時間軸自動選擇與多時間軸檢視／選擇提示）。
    - 解析 `.clip` 2D 攝影機資料夾軌道（`Camera` 平移／縮放／旋轉關鍵影格）並映射至 Lumina Drift 既有 2D 攝影機軌道（`AnimationEngine`）。
    - 安全辨識 `.clip` 音訊軌道起訖幀與中繼資訊（無法直接提取的外部參考音檔以四語系摘要明確提示，不報錯）。
- [x] **1.2 `.svg` 向量圖層雙向編解碼（`svgVectorCodec.ts`）**
  - **SVG 匯入（`.svg` → `VectorStroke[]` 向量圖層）**：
    - 安全解析純 XML/SVG（無外部實體與腳本執行，控管最大節點／路徑數防 DoS）。
    - 支援 `viewBox` / `width` / `height`、巢狀 `<g>` 分組與 `transform` 矩陣合成、`stroke` / `stroke-width` / `stroke-opacity` / `opacity`、`M/L/H/V/C/S/Q/T/A/Z` 路徑指令以及 `<line>` / `<polyline>` / `<polygon>` / `<rect>` / `<circle>` / `<ellipse>` 幾何圖形轉換為可編輯 `VectorStroke[]`。
    - 遇到未支援的複合濾鏡／漸層／填色時安全記錄於結構化匯入摘要（並提供可選之輔助點陣參考底層）。
  - **SVG 匯出（`VectorStroke[]` → 標準 SVG 1.1）**：
    - 支援從目前向量圖層或全部可見向量圖層匯出標準 `.svg`，保留圖層／資料夾 `<g>` 階層、名稱、不透明度、顏色與貝茲曲線；提供「中心線（定寬／平均線寬）」與「變寬輪廓（保留筆壓粗細）」兩種輸出模式。
  - 接入 [ExternalProjectImporter.ts](../apps/client/src/engine/ExternalProjectImporter.ts)、[ExportEngine.ts](../apps/client/src/engine/ExportEngine.ts)、[projectFileFormat.ts](../apps/client/src/utils/projectFileFormat.ts)、`App.tsx`、Electron 原生開／存檔篩選器與 Android `ProjectFiles.java`。
- [x] **1.3 Phase 1 測試與建置驗收**
  - 擴充 `clip-project-import.test.mts`（覆蓋四語系結構化摘要、多時間軸與 2D 攝影機軌道解析）與新增 `svg-vector-codec.test.mts`（覆蓋基本形狀、路徑指令、群組變換、雙模式匯出、round-trip 與向量編輯工具相容性）。
  - 通過 `pnpm -r build`、`i18n-coverage.check.ts`、`ui-logic.check.ts`、`pnpm --filter @atelier/server test`。

---

### Phase 2（P0 生態互通）：`.ora`（OpenRaster）雙向讀寫 ＋ `.procreate` 潔淨室唯讀匯入

> **現況基準**：目前支援 `.lumina`、`.psd`、`.kra`（雙向）與 `.clip`（唯讀）；補齊開源繪圖界通用交換格式 `.ora`（MyPaint / Krita / GIMP / FireAlpaca 通用）與行動平板主流創作格式 `.procreate`（唯讀遷移）後，將覆蓋桌面與平板絕大多數既有專案遷移需求。

#### 任務清單
- [x] **2.1 `.ora`（OpenRaster）完整雙向讀寫（`oraCodec.ts`）**
  - **匯入**：透過 `zipSafeGuard.ts` 安全解包 `.ora`，解析 `stack.xml`（畫布尺寸、巢狀 `<stack>` 資料夾、`composite-op` SVG/OpenRaster 混合模式映射、`opacity`、`visibility`、`x`/`y` 偏移、`edit-locked`）並將 `data/*.png` 串流切塊為 256×256 LZ4 瓦片（於 Web Worker 執行，控管大圖記憶體）。
  - **匯出**：依 OpenRaster 規範寫入首項無壓縮（`STORE`）`mimetype`（`image/openraster`）、`stack.xml`、各圖層裁切最小外接矩形 `data/*.png`、`mergedimage.png` 與 `Thumbnails/thumbnail.png`（≤ 256×256）。
  - 接入 `projectIoWorkerCore.ts`、`projectIoWorkerClient.ts`、`ExternalProjectImporter.ts`、`ExportEngine.ts`、`ExportModal` 與 `Ctrl+S` 原格式回存流程。
- [x] **2.2 `.procreate` 潔淨室唯讀專案匯入（`procreateImporter.ts`）**
  - 實作零外部相依之最小化 Apple Binary Plist（`bplist00`）與 `NSKeyedArchiver` 解碼模組（`bplistReader.ts`），純潔淨室解析 `.procreate` ZIP 內的 `Document.archive`。
  - 還原畫布尺寸、DPI、背景色、方向翻轉、圖層與群組樹、圖層名稱、不透明度、可見性、混合模式、剪裁遮色片與圖層遮色片；實作 `.chunk` 瓦片解壓縮（支援標準 LZ4 與 LZO1X 瓦片格式）直出 Lumina Drift 256×256 LZ4 瓦片。
  - **雙保險回退**：遇到不支援的進階圖層／壓縮變體或破損區塊時，安全略過或回退讀取 `QuickLook/Thumbnail.png` 作為參考點陣層，並以四語系結構化摘要通知，不崩潰、不卡死。
- [x] **2.3 統一入口與批次專案遷移擴充**
  - 將 `.ora`、`.procreate`（及 `.svg`）接入 `projectFileFormat.ts`（含 magic-byte／ZIP 結構自動識別）、`App.tsx`、Electron 原生檔案選取器與 Android `ProjectFiles.java`。
  - 擴充 [batchProjectMigrator.ts](../apps/client/src/engine/batchProjectMigrator.ts) 與 `BatchMigrateModal.tsx`，支援一次將 `.clip` / `.kra` / `.ora` / `.procreate` 批次遷移轉存為開放 `.lumina`。
- [x] **2.4 Phase 2 測試與建置驗收**
  - 新增合成單元測試 `ora-codec.test.mts`（雙向 round-trip、巢狀資料夾、偏移裁切、混合模式、`mimetype` 無壓縮驗證）與 `procreate-import.test.mts`（合成 `bplist00` + `NSKeyedArchiver` + `.chunk` 瓦片解碼、遮色片／剪裁／群組與異常回退測試），並擴充 `batch-project-migrator.test.mts`。
  - 通過全區 build、全倉客戶端單元測試、四語系覆蓋率檢查、`ui-logic.check.ts` 與後端測試。

---

### Phase 3（P1 效率工作流）：全域快速指令列（`Ctrl+K`）＋ 自動動作擴充與批次套用

> **現況基準**：[ActionRecorder.ts](../apps/client/src/engine/ActionRecorder.ts) 與 [AutoActionsPanel.tsx](../apps/client/src/components/AutoActionsPanel.tsx) 已支援單畫布錄製、回放與 `.lumina-action` 匯入／匯出（12 種步驟），但尚未支援高頻畫布／匯出步驟與多檔／多圖層批次套用；全站亦尚無 `Ctrl+K` 全域快速指令列。

#### 任務清單
- [x] **3.1 全域快速指令列（`commandPaletteRegistry.ts` ＋ `CommandPaletteModal.tsx`）**
  - 支援 `Ctrl+K`（macOS `Cmd+K`）全域喚起，於輸入框／文字編輯中不劫持按鍵，於 `CanvasBusyLock` 鎖定中自動停用。
  - 實作輕量多語系模糊搜尋（支援中／英／日顯示名稱、英文別名、分類標籤與快捷鍵比對）及最近使用（MRU）置頂記憶。
  - 統一接入五大指令源：
    1. 核心畫布／檔案／圖層／選區／視圖操作（含即時權限與單機／多人可用性過濾）
    2. 全部內建與外掛濾鏡（`filterRegistry`）與調整圖層建立
    3. 工作區版面預設切換與獨立面板開關
    4. 已建立的自動動作（`AutoAction`）一鍵回放
    5. 已啟用外掛註冊之選單指令（`manifest.commands`）
- [x] **3.2 自動動作步驟擴充與多檔／多圖層批次執行（`batchAutoActionRunner.ts`）**
  - 於 `ActionRecorder.ts`、`autoActionHost.ts` 與 `autoActionLabels.ts` 向後相容擴充 7 種高頻步驟：`canvas.flip`、`canvas.resize`、`layer.rename`、`layer.set_palette_color`、`layer.rasterize`、`layer.flatten_visible`、`export.preset`（既有 `.lumina-action` 100% 相容）。
  - 新增「批次套用自動動作」精靈（整合 `CanvasBusyLock` 進度回報與即時中止取消）：
    - **模式 A（多圖層批次）**：對目前畫布中多選的圖層逐一套用選定動作（單一復原群組可一鍵 `Ctrl+Z` 回退）。
    - **模式 B（多檔案批次）**：拖放或選取多份本機作品（`.lumina` / `.psd` / `.kra` / `.ora` / `.png` / `.jpg` / `.webp`），離屏逐檔套用選定動作並選擇匯出格式／寫出預設集輸出至指定資料夾（Electron）或打包 ZIP 下載（Web），單檔錯誤隔離並輸出逐檔結果摘要。
- [x] **3.3 Phase 3 測試與建置驗收**
  - 新增 `command-palette.test.mts`（模糊排序、MRU、權限過濾、四語系搜尋）、擴充 `ActionRecorder` 與 `batch-auto-action.test.mts`（新步驟驗證、單檔失敗隔離、取消中止與 `.lumina-action` 舊版相容性）。
  - 通過全區 build、四語系 100% 覆蓋檢查、`ui-logic.check.ts` 與後端測試。

---

### Phase 4（P1 體質強化與發布）：核心大模組拆解、重繪優化與 `v1.6.2` 全平台回歸發布

> **現況基準**：[CanvasWorkspace.tsx](../apps/client/src/components/CanvasWorkspace.tsx)（11,253 行）與 [LayerManager.ts](../apps/client/src/engine/LayerManager.ts)（6,445 行）承載過多跨職責邏輯；本階段以零行為回歸為前提進行高內聚拆解，並完成全平台回歸與 `v1.6.2` 正式發布。

#### 任務清單
- [x] **4.1 `CanvasWorkspace.tsx` 與 `LayerManager.ts` 漸進式模組抽離與 Re-render 檢核**
  - 自 `CanvasWorkspace.tsx` 抽離獨立職責模組至 `apps/client/src/components/workspace/`（如外部檔案拖放與剪貼簿貼上協調、指令列與快捷鍵派發橋接、匯入轉換摘要彈窗狀態），目標將 `CanvasWorkspace.tsx` 行數減少 ≥ 15% 且維持完整型別安全。
  - 自 `LayerManager.ts` 抽離獨立服務模組（如批次快照／瓦片序列化輔助與圖層狀態查詢輔助），並檢核繪圖 `pointermove` 熱路徑不觸發無關 React 元件重繪。
- [x] **4.2 隔離式 Electron 端對端煙霧測試（`v162-interop-command-electron-smoke.check.cjs`）**
  - 嚴格遵守 `AGENTS.md` 第 5 條隔離環境（獨立 `APPDATA`、`LOCALAPPDATA`、`--user-data-dir`、`PORT=0`），端對端驗證：
    1. `.svg` 向量匯入 → 向量編輯 → `.svg` 匯出回讀
    2. `.ora` 雙向讀寫與 `.procreate` 合成樣本匯入與四語系摘要顯示
    3. `Ctrl+K` 全域指令列開啟、搜尋、執行濾鏡／動作與 `Esc` 關閉
    4. 自動動作批次套用（含進度鎖定與摘要）
    5. 驗證全程 `0 console errors, 0 page errors`。
- [x] **4.3 四語系 100% 覆蓋、全平台建置與 `v1.6.2` 正式發布**
  - 通過 GitHub Actions `CI`、全倉客戶端單元測試、`i18n-coverage.check.ts`、`ui-logic.check.ts`、`pnpm -r build`、`pnpm --filter @atelier/client build:electron` 與 `pnpm --filter @atelier/server test`。
  - 更新 `docs/CHANGELOG.md`、四語系 `docs/RELEASE-NOTES-v1.6.2.md`、四語系 README 與各 `package.json` 版本號至 `1.6.2`，建置並發布全平台資產（Windows Setup/Portable、macOS arm64/x64、Linux AppImage/deb、Android APK、Web ZIP）與 GitHub Pages。

---

## 四、交接與執行紀錄

- **2026-12-08（`v1.6.2` 正式立項）**：
  - 基於 `v1.6.1` 全平台正式發布（`35b4298` / `ac13844`）後之現況盤點與使用者確認（方案一），完成本 `v1.6.2` 演進規劃書定稿，準備自 **Phase 0（自動化 CI 測試矩陣與 Linux 桌面發行管線）** 開始依序打勾推進。
- **2026-12-08（Phase 0 完成：`0dc186c`、`6c8b98a`）**：
  - **0.1（`0dc186c`）**：新增 `.github/workflows/ci.yml`（`push` `main` / `pull_request` 觸發、具 `concurrency` 去重），於 `ubuntu-24.04`（Node 22 / `pnpm@12.18.0`）依序執行 `pnpm -r build`、`tsc -p tsconfig.electron.json --noEmit`、全倉客戶端單元測試（58 檔／461 項）、`i18n-coverage.check.ts`、`ui-logic.check.ts` 與 `pnpm --filter @atelier/server test`。
  - **0.2（`6c8b98a`）**：
    - 更新 `apps/client/electron-builder.json5` 與 `apps/client/package.json`：補齊 `homepage` / `author` / `linux.maintainer`、`executableName`、`deb.packageName`、`.lumina` `mimeType: "application/x-lumina-project"`、`icon-source.png`、`AppImage` + `deb`（`x64`）目標、統一 `${productName}-Linux-${version}-${arch}.${ext}` 命名與可選 `cloudflared` 過濾規則。
    - 修正 `apps/client/scripts/bundle-server.mjs`：支援 Linux `@node-rs/argon2-linux-<arch>-gnu`/`-musl` 原生套件解析與舊 `@node-rs` 目錄清理，保留 `better-sqlite3` Linux N-API prebuild，並新增 20 秒下載逾時、ELF 驗證與不中斷建置的安全 Linux `cloudflared` 處理。
    - 新增 `.github/workflows/linux-packages.yml`：支援 `workflow_dispatch` 與 `v*` tag 自動附加至 GitHub Release，於 `ubuntu-24.04` 建置 `AppImage` 與 `.deb`，以隔離環境（`ELECTRON_RUN_AS_NODE=1` + 獨立 profile）雙重實測兩者內嵌 `better-sqlite3` 與 `@node-rs/argon2`、驗證 `.desktop`／MIME 關聯並產出 `SHA256SUMS-Linux-x64.txt`。
  - **0.3 驗證結果**：
    - 本地全量驗收通過：`node --check bundle-server.mjs`、YAML/JSON5 驗證、`pnpm -r build`、`tsc -p tsconfig.electron.json --noEmit`、`pnpm --filter @atelier/client bundle:server`（Windows `win32-x64` 無回歸）、客戶端單元測試 58 檔 461/461、`i18n-coverage.check.ts`、`ui-logic.check.ts`、`@atelier/server` 全部 25 組後端測試。
    - GitHub Actions 實測綠燈：`CI`（Run `#47884826557`，2m3s）與 `Linux packages`（Run `#47884826488`，3m21s）一次全數通過。
- **2026-12-08（Phase 1 完成：`b286c22`、`783c94e`）**：
  - **1.1（`b286c22`）**：
    - 將 `ClipImportSummary` 與 `ClipTimelineDecodeResult.skippedTracks` 全面結構化（移除硬編碼中文），新增四語系格式化器與批次轉檔 note 編解碼，於 `App.tsx` 與 `BatchMigrateModal.tsx` 統一依 `zh-TW` / `zh-CN` / `en-US` / `ja-JP` 渲染。
    - 擴充 `clipTimelineDecoder.ts` 與 `clipProjectImporter.ts`：支援多組 `TimeLine` 鏈結解析、主時間軸自動選擇與 `timelineIndex`/`timelineId` 切換、2D 攝影機軌道（平移／縮放／變焦／旋轉角度轉弧度／緩動）映射至 `meta.camera` + `meta.keyframes`，以及安全辨識音訊軌道起訖幀／去路徑檔名並建置 `meta.audio` 與外部音檔四語系重連提示。
  - **1.2（`783c94e`）**：
    - 新增潔淨室純 TS 模組 [svgVectorCodec.ts](../apps/client/src/engine/svgVectorCodec.ts)：禁止 `<!ENTITY`（防 XXE / Billion Laughs）、剝離 `<script>`／`<foreignObject>`／`on*`／外部 URL、控管位元組／節點／深度／筆畫上限；支援 `viewBox`／尺寸單位、巢狀 `<g>` 與複合 2D `transform`、樣式繼承、`M/L/H/V/C/S/Q/T/A/Z` 全路徑指令與 6 種幾何圖形轉可編輯 `VectorStroke[]`、未支援特效結構化四語系摘要與可選點陣參考底層；提供標準 SVG 1.1 雙模式（`centerline` 中心線與 `outline` 變寬筆壓輪廓）與雙範圍（`all_visible` / `active_layer`）匯出。
    - 完整接入 `ExternalProjectImporter.ts`、`ExportEngine.ts`、`ExportModal.tsx`、`batchExport.ts`、`exportPresets.ts`、`projectFileFormat.ts`、`LuminaProjectEngine.ts`、`App.tsx`、四語系翻譯表、Electron 原生開／存檔篩選器（`electron/main.ts`）與 Android `ProjectFiles.java`。
  - **1.3 驗證結果**：
    - 擴充 `clip-project-import.test.mts` 並新增 `svg-vector-codec.test.mts`（20 項，涵蓋安全護欄、基本圖形、全路徑指令、群組變換、雙模式匯出、round-trip、共享向量編輯工具相容性、跨模組自動偵測與四語系渲染）。
    - 本地全量驗收通過：`pnpm -r build`、`tsc -p tsconfig.electron.json --noEmit`、全倉客戶端單元測試（59 檔 485/485 通過，0 失敗）、`i18n-coverage.check.ts`（四語系 3736 鍵完全對齊）、`ui-logic.check.ts` 與 `pnpm --filter @atelier/server test` 全數通過。
- **2026-12-08（Phase 2 完成：`3e76673`、`2128bba`、`ed1b0ef`）**：
  - **2.1（`3e76673`、`2128bba`）**：
    - 新增 [oraCodecCore.ts](../apps/client/src/engine/oraCodecCore.ts) 與 [oraCodec.ts](../apps/client/src/engine/oraCodec.ts)：實作零外部新相依純 JS PNG 編解碼（含色型 0/2/3/4/6、1–16 bit、Adam7 交錯與 tRNS）、安全 `stack.xml` 解析（禁止 `<!DOCTYPE`／`<!ENTITY` 與路徑遍歷）、SVG/OpenRaster 與 Krita `composite-op` 雙向混合模式映射、256×256 premultiplied LZ4 瓦片串流切塊，以及依 OpenRaster 規範寫入首項無壓縮（`STORE`）`mimetype`（`image/openraster`）、最小外接裁切 `data/*.png`、`mergedimage.png` 與 `Thumbnails/thumbnail.png`（≤ 256×256）。
    - 接入 `projectIoWorkerCore.ts`、`projectIoWorkerClient.ts`、`project-io.worker.ts`、`ExportEngine.ts`（`exportOpenRaster` / `exportOpenRasterFromTiles`）、`ExportModal.tsx`、`batchExport.ts`、`LuminaProjectEngine.ts`、`projectFileHandles.ts` 與 Electron `Ctrl+S` 原格式回存管線。
  - **2.2（`2128bba`）**：
    - 新增潔淨室零相依模組 [bplistReader.ts](../apps/client/src/engine/bplistReader.ts)（`bplist00` + `NSKeyedArchiver` 安全解碼，防循環 `$uid` 參照與物件配額溢位）與 [procreateImporter.ts](../apps/client/src/engine/procreateImporter.ts)（經 `zipSafeGuard.ts` 安全解包 `Document.archive`、還原畫布尺寸／DPI／背景色／旋轉與翻轉方向／巢狀群組／圖層屬性／混合模式／剪裁遮色片與圖層遮色片，並實作純潔淨室 LZO1X 與 LZ4 block `.chunk` 解壓直出 256×256 LZ4 瓦片）。
    - 實作雙保險回退：遇缺失／損毀 `Document.archive` 或不支援壓縮變體（如 LZFSE）／破損 `.chunk` 時安全略過或回退讀取 `QuickLook/Thumbnail.png` 作為參考點陣層，並以商標中立之四語系結構化摘要（`ProcreateImportSummary`）回報。
  - **2.3（`2128bba`）**：
    - 擴充 `projectFileFormat.ts`（支援 `.ora` / `.procreate` 與 magic-byte／ZIP 結構自動識別）、`ExternalProjectImporter.ts`、`App.tsx`、Electron 原生開／存檔篩選器（`electron/main.ts`）、Android `ProjectFiles.java`、四語系翻譯表（3,747 鍵），並擴充 `batchProjectMigrator.ts` 與 `BatchMigrateModal.tsx` 支援 `.clip` / `.kra` / `.ora` / `.procreate` 批次遷移轉存為開放 `.lumina`。
  - **2.4 驗證結果（`ed1b0ef`）**：
    - 新增合成單元測試 `ora-codec.test.mts`（8 項）與 `procreate-import.test.mts`（10 項），擴充 `batch-project-migrator.test.mts` 與 `external-project-import.test.mts`。
    - 本地全量驗收通過：`pnpm -r build`、`tsc -p tsconfig.electron.json --noEmit`、全倉客戶端單元測試（61 檔 504/504 通過，0 失敗）、`i18n-coverage.check.ts`（四語系 3,747 鍵 100% 對齊）、`ui-logic.check.ts` 與 `pnpm --filter @atelier/server test` 全數通過。
- **2026-12-08（Phase 3 完成：`6b67e92`、`eacfb54`、`c3035bd`）**：
  - **3.1（`6b67e92`）**：
    - 新增 [commandPaletteRegistry.ts](../apps/client/src/utils/commandPaletteRegistry.ts) 與 [CommandPaletteModal.tsx](../apps/client/src/components/CommandPaletteModal.tsx)：支援全域 `Ctrl+K`（macOS `Cmd+K`）喚起、輸入框／`contenteditable` 編輯中不劫持、`CanvasBusyLock` 鎖定自動停用與關閉、鍵盤 `↑`/`↓`/`Home`/`End`/`Enter`/`Esc` 導覽、輕量中／英／日多語系模糊搜尋（支援英文別名、分類標籤與快捷鍵比對）及 `localStorage` 持久化 MRU 置頂記憶。
    - 整合至 `App.tsx`、`CanvasWorkspace.tsx`（`CanvasCommandPaletteBridge`）、`TopNavbar.tsx` 與 `useWorkspaceKeyboardShortcuts.ts`，統一接入五大指令源（核心畫布／檔案／圖層／選區／視圖含即時權限與單機／多人過濾、`filterRegistry` 全內建與外掛濾鏡＋6 種調整圖層、內建／自訂工作區版面與獨立面板開關、共用 `AutoAction` 清單一鍵回放、已啟用外掛 `manifest.commands`）。
  - **3.2（`6b67e92`）**：
    - 於 `ActionRecorder.ts`、`autoActionHost.ts`、`autoActionLabels.ts`、`packages/shared/src/types/tiles.ts`（`LayerPropsSnapshot.meta` 支援色標復原）向後相容擴充 7 種高頻步驟：`canvas.flip`、`canvas.resize`、`layer.rename`、`layer.set_palette_color`、`layer.rasterize`、`layer.flatten_visible`、`export.preset`（既有 v1 `.lumina-action` 100% 相容）。
    - 新增 [batchAutoActionRunner.ts](../apps/client/src/engine/batchAutoActionRunner.ts) 與 [BatchAutoActionModal.tsx](../apps/client/src/components/BatchAutoActionModal.tsx)，整合至 `AutoActionsPanel.tsx`、`CanvasWorkspace.tsx`、`App.tsx` 與 `canvasBusyLock.ts`（`batchAutoAction`）：支援模式 A（多圖層單一復原群組批次套用，一鍵 `Ctrl+Z` 回退、逐層進度與取消回滾）與模式 B（`.lumina`/`.psd`/`.kra`/`.ora`/`.png`/`.jpg`/`.webp` 離屏多檔案批次套用、匯出格式／預設集輸出至 Electron 指定資料夾或 Web ZIP 下載、單檔錯誤隔離與逐檔結果摘要）。
  - **額外體驗優化（`eacfb54`）**：
    - 於 [P2PRoomPanel.tsx](../apps/client/src/components/P2PRoomPanel.tsx) 與四語系翻譯表新增跨網路白話新手指南（說明不需同 Wi-Fi、嚴格防火牆／手機網路建議優先改用桌面版內建 Cloudflare 一鍵公開連線免設 TURN）、離線交換碼三步驟說明、`LD1O:`/`LD1A:` 貼反防呆攔截，並將右上角 `TURN` 按鈕改為「進階網路」。
  - **3.3 驗證結果（`c3035bd`）**：
    - 新增 `command-palette.test.mts`（13 項）與 `batch-auto-action.test.mts`（16 項），並同步擴充 `phase7-auto-actions-ui.checks.ts` 驗證全部 19 種步驟與 17 種錯誤碼。
    - 本地全量驗收通過：`pnpm -r build`、`tsc -p tsconfig.electron.json --noEmit`、全倉客戶端單元測試（63 檔 533/533 通過，0 失敗）、`i18n-coverage.check.ts`（四語系 3,953 鍵 100% 對齊）、`ui-logic.check.ts` 與 `pnpm --filter @atelier/server test` 全數通過。
- **2026-12-08（Phase 4.1／4.2 完成：`5fa5872`、`3a16ef3`、`b0f43f7`；4.3 發布待使用者確認）**：
  - **4.1（`5fa5872`、`3a16ef3`）**：
    - `CanvasWorkspace.tsx` 由 11,887 行降至 9,912 行（−16.6%），零行為回歸抽出 `workspace/` 下 8 個 hook：`useWorkspacePluginBridge`、`useCommandPaletteBridge`、`useWorkspaceAutoActions`、`useLayerClipboard`、`useCanvasImageDropTarget`、`useWorkspaceTextLayers`、`useWorkspaceAlign`、`useTimelineClipOps`；後宣告依賴一律以 getter／ref 於事件處理期間取值，避免 render 期 TDZ。
    - `LayerManager.ts` 由 6,445 行降至 6,035 行，抽出 `engine/layerManager/` 的 `tilePixelCodec`、`blendFilters`、`cssColor`、`layerStateQueries`、`snapshotTiles`，公開 API 不變。
    - 新增零成本重繪探針 [renderProbe.ts](../apps/client/src/components/workspace/renderProbe.ts)（`window.__atelierRenderProbe` 啟用才計數）。實測發現資訊面板在每次 `pointermove` 整面重繪，改由 `InfoCursorValue` 子元件以 selector 訂閱游標文字；畫一筆 60 次 `pointermove` 期間 `CanvasWorkspace`／`LayerPanel`／`ToolOptionsBar`／`InfoPanel`／`ToolRail` 重繪皆為 0 次，僅游標座標格更新。
  - **4.2（`b0f43f7`）**：新增 [v162-interop-command-electron-smoke.check.cjs](../apps/client/scripts/v162-interop-command-electron-smoke.check.cjs)（獨立 `APPDATA`／`LOCALAPPDATA`／`--user-data-dir`、`PORT=0`、封鎖 3000），`svg`／`ora`／`procreate`（四語系摘要）／`palette`（`Ctrl+K` 搜尋執行與 `Esc`）／`batch`（進度鎖定與摘要）／`probe` 六段全數通過，0 console errors、0 page errors。
  - **驗證結果**：`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、全倉客戶端單元測試（64 檔 539/539）、`i18n-coverage.check.ts`、`ui-logic.check.ts`（含新 Phase 4 檢查）與 `pnpm --filter @atelier/server test` 全數通過。
- **2026-12-08（Phase 4.3 完成：`v1.6.2` 正式發布）**：
  - **發布前追加（使用者要求一起進版）**：
    - **桌面版新版本主動通知（`547f071`）**：執行期間每 6 小時與回焦逾時重查 GitHub Releases；視窗在背景時由主程序跳出系統通知（點擊還原視窗、同版本只通知一次、只接受 `https://github.com/` 連結，Windows 設定 AppUserModelID）；依 preload 提供的 `arch`／`portable`／`linuxPackage` 挑選 Windows 免安裝版、macOS 架構與 Linux AppImage／`.deb` 下載檔。隔離 Electron 實測：最小化時通知送出並記錄版本、前景時只顯示橫幅、非 GitHub 網址被拒。
    - **筆刷清單預覽收尖（`54d3d24`）**：新增 [brushPreviewProfile.ts](../apps/client/src/engine/brushPreviewProfile.ts)，引擎預覽與清單縮圖共用模擬筆壓（兩端歸零）、筆壓曲線、最小尺寸、尺寸動態與入出筆收尖；隔離 Electron 量測「側落勾線筆」頭／中／尾寬 1／7／1 px。
  - **升版（`db4c5af`）**：版本號 11 處升至 `1.6.2`，更新 `docs/CHANGELOG.md`、四語系 [RELEASE-NOTES-v1.6.2.md](./RELEASE-NOTES-v1.6.2.md) 與四語系 README；另新增 [v1.5.0 → v1.6.2 更新總整理](./CHANGELOG-v1.5.0-to-v1.6.2.md)。
  - **驗證**：`pnpm -r build`、`build:electron`、全倉客戶端單元測試 66 檔 550/550、`i18n-coverage.check.ts`（四語系 3,954 鍵）、`ui-logic.check.ts`、`pnpm --filter @atelier/server test`、`v162-interop-command-electron-smoke` 六段全過（0 console errors、0 page errors）；`CI` Run `48073761801` 綠燈。
  - **GitHub Release（Latest）**：[Lumina Drift Paint 1.6.2](https://github.com/starfireqwq/lumina-drift/releases/tag/v1.6.2)（`publishedAt: 2026-12-08T14:05:03Z`），8/8 資產上傳完成：Windows Setup／Portable、macOS arm64／x64 `.pkg`、Linux AppImage／`.deb`（`macOS packages` Run `48074733449`、`Linux packages` Run `48074733294`）、Android APK、Web ZIP；GitHub Pages 由 `Deploy Static Web Portal` Run `48077261559` 部署。
