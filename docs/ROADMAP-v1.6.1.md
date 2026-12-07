# Lumina Drift Paint `v1.6.1` 演進規劃書（跨軟體動畫專案互通、色標保留與無痛接手）

> **文件用途**：作為 `v1.6.0` 全平台發布後，進入 **`v1.6.1`** 的正式工程規劃書與跨聊天室打勾追蹤清單（每完成一小項即勾選 `[x]` 並記錄實測結果與 commit）。
> **核心目標**：讓繪師在更換裝置或脫離訂閱制工具時，能把既有的 `.clip`、`.kra`、`.psd` 插畫與動畫專案完整接手進 Lumina Drift（保留資料夾階層、資料夾與動畫資料夾顏色、圖層著色、蒙版、3D 圖層轉點陣、可編輯向量筆畫與時間軸賽璐珞指定），同時提供安全、穩定、跨版本的雙端互通方案。
> **工作規範**：嚴格遵守 [AGENTS.md](../AGENTS.md)（先定位再讀取修改、雙模型 Orchestrator + Codex CLI 協作、保護 Port 3000、隔離式 Electron 自動化測試、實測後回報）。

---

## 一、合規與潔淨室（Clean-Room）開發紅線

為確保本開源專案在解析外部檔案格式時維持最低法律風險與長期可維護性，所有階段皆須遵守以下原則：

1. **純潔淨室唯讀解析 `.clip`**：僅針對使用者自有 `.clip` 檔案之未加密結構（`CSFCHUNK` 容器、公開領域 SQLite 3 資料表、標準 zlib 瓦片）自研解析器；**嚴禁反組譯原廠執行檔／函式庫、嚴禁內嵌任何原廠二進位樣板、字型、筆刷、3D 模型或 Logo**。
2. **尊重受保護素材**：若 `.clip` 內含加密或授權保護之付費素材資料，一律**不破解、直接略過原始模型／素材本體**，僅安全讀取畫布既有之預渲染點陣快取（`LayerRenderMipmap`）並於匯入摘要說明。
3. **不內建未授權原生 `.clip` 打包器（改採開放標準達成雙端互通）**：`.clip` 內部含 20+ 張私有索引表、多層 Mipmap 鏈與未公開二進位結構，寫出高機率在版本更新後損毀開檔，且複製空白樣板將衍生授權風險；因此改採**官方原生支援的開放標準組合**達成穩定雙端互通（見下表）。
4. **商標中立標示**：UI 與文件一律以客觀副檔名標示（如「`.clip` 專案匯入（非官方相容）」），不宣稱原廠授權或介面同款。

### 雙端互通架構總覽

| 互通方向 | 格式與方案 | 保留內容 | 風險與穩定度 |
| :--- | :--- | :--- | :--- |
| **Krita ↔ Lumina Drift** | 原生單檔 **`.kra` 雙向讀寫** | 圖層樹、資料夾、混合模式、蒙版、剪裁、**資料夾／圖層色標（`colorlabel`）**、**動畫資料夾＋時間軸賽璐珞＋Hold＋空白格** | 100% 開放標準、零侵權風險 |
| **Photoshop ↔ Lumina Drift** | 原生單檔 **`.psd` 雙向讀寫** | 圖層樹、群組、混合模式、剪裁、蒙版、調整層、CMYK、**資料夾／圖層標籤色（`sheetColor`）** | 成熟開放生態、零侵權風險 |
| **`.clip` → Lumina Drift** | 原生唯讀 **`.clip` 解析匯入** | 一般／動畫資料夾、**資料夾與圖層標籤色**、**圖層著色**、蒙版、剪裁、**3D 圖層自動轉點陣**、**向量圖層轉可編輯 `VectorStroke[]`**、時間軸賽璐珞與 Hold | 潔淨室自研解析、無需原軟體授權 |
| **Lumina Drift → 外部動畫軟體（含 CSP / OpenToonz）** | **動畫互通匯出包**（多圖層 `.psd`／賽璐珞 PNG 序列 ＋ 標準 **`.xdts` 律表 JSON**） | 動畫資料夾分層像素、完整時間軸幀順序、Hold 格數、空白格與軌道結構 | 100% 開放標準、不隨外部軟體改版失效 |

---

## 二、總覽進度表（跨聊天室追蹤）

| 階段 | 優先級 | 核心主題 | 目標版本 | 狀態 | 備註／實測基準 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Phase 0** | **P0 收尾** | 清理 `apps/client/release/` 舊版殘留、公開文件與 GitHub Releases 去比擬改寫、修正 `deploy-web-portal.yml`、補齊 Repo Homepage URL 與 `.clip` 樣本結構探勘 | `v1.6.1` | `已完成` | `3ab277f`、`08e735f`、`dc5d3a2` |
| **Phase 1** | **P0 互通** | `.psd` 圖層／資料夾標籤色（`sheetColor`）＋ `.kra` 標籤色（`colorlabel`）與動畫（`<animation>` + `*.keyframes.xml`）完整雙向讀寫 | `v1.6.1` | `已完成` | `3eb74ec`、`76d5156`（26/26 單元測試＋全區 build＋server test 全通過） |
| **Phase 2** | **P0 核心** | 原生 `.clip` 專案與動畫匯入器（`CSFCHUNK` + `CHNKSQLi` + `CHNKExta`）：圖層樹、一般／動畫資料夾、資料夾與圖層標籤色、圖層著色、蒙版、3D 圖層自動轉點陣、時間軸賽璐珞與 Hold | `v1.6.1` | `已完成` | `5f0733f`、`b2b4d04`、`73b30a5`（合成測試 19/19 ＋ 互通測試 26/26 ＝ 45/45 全過＋兩份真實樣本實測＋全區 build＋server test 全通過） |
| **Phase 3** | **P1 向量** | `.clip` 向量圖層（`VectorObjectList.VectorData`）轉為 Lumina Drift 原生可編輯 `VectorStroke[]`（含安全回退快取點陣雙保險） | `v1.6.1` | `已完成` | `ccf778a`、`454b531`（合成測試 23/23 ＋ 互通測試 26/26 ＝ 49/49 全過＋真實樣本核對＋全區 build＋server test 全通過） |
| **Phase 4** | **P1 雙向遷移** | 標準 `.xdts` 動畫律表雙向匯入／匯出、動畫互通匯出包（回傳外部動畫軟體）、批次專案遷移精靈（`.clip` / `.kra` → `.lumina`）、四語系與 `v1.6.1` 全平台回歸發布 | `v1.6.1` | `已完成` | `93512db`、`dd9467d`、`8ff1c37`、`52be604`、`9bf0df9`、`35b4298`（461/461 單元測試＋四語系 3,706 keys＋隔離式 Electron 煙霧測試 0 errors＋GitHub Release `v1.6.1` Latest 6/6 全平台資產就緒） |

---

## 三、真實 `.clip` 動畫樣本實測基準（2026-12-07 驗證）

已以 `@atelier/shared` 現有零外部相依的 [sqlite-reader.ts](../packages/shared/src/brush/sqlite-reader.ts) 唯讀實測兩份本機 `.clip` 樣本（6.74 MB 與 12.55 MB），驗證核心結構皆可直接跨瀏覽器、Electron 與 Android 解析：

- **容器**：`CSFCHUNK` → `CHNKHead` → 多組 `CHNKExta`（依 `ExternalChunk.ExternalID` 索引）→ `CHNKSQLi`（SQLite 3）→ `CHNKFoot`。
- **資料夾與動畫資料夾**：`LayerFolder = 1`（一般資料夾）、`LayerFolder = 17`（動畫資料夾）、`LayerType = 1584`（紙張底層）。
- **資料夾／圖層標籤色**：`LayerUsePaletteColor = 1` 時，32-bit 無號整數 `LayerPaletteRed/Green/Blue`（高 8 位為 0–255 RGB）直接對應 `meta.paletteColor`（已於樣本實測讀出 82 層色標如 `#C878FF`）。
- **圖層著色**：`DrawColorEnable` + `DrawColorMainRed/Green/Blue` + `DrawColorSubRed/Green/Blue` 直接對應 `meta.layerColor`。
- **3D 圖層轉點陣**：含 `Canvas3DModelBank` / `DessinDollInfo` / `Manager3DOd` 之 3D 圖層亦保存 `LayerRenderMipmap` → `MipmapInfo(ThisScale = 100)` → `Offscreen.BlockData`（256×256 zlib 瓦片），可直接無損轉點陣圖層。
- **時間軸與賽璐珞指定**：`TimeLine`（`FrameRate`、`StartFrame`、`EndFrame`）＋ `Track`（`LayerUuidWithTrack`、`TrackKind`）＋ `TrackActionMixer` / `TrackActionMixer2`（已驗證為標準 `78 01` zlib 壓縮流）。

---

## 四、分階段可打勾執行清單

### Phase 0（P0 收尾）：發布後整理與規劃啟動
- [x] **0.1 清理 `apps/client/release/` 舊版殘留**（移除 `1.6.0` 前 68 項，釋放約 4.82 GB，保留 `1.6.0` 與 `win-unpacked`）
- [x] **0.2 全倉公開文件與 GitHub Releases 去比擬清理**（19 份文件 `08e735f` ＋ GitHub 線上 `v1.3.0`～`v1.6.0` Releases 同步，0 殘留）
- [x] **0.3 修正 `deploy-web-portal.yml` 觸發規則與補齊 Repo Homepage URL**（`3ab277f`，移除 `push.tags: ['v*']`）
- [x] **0.4 兩份真實 `.clip` 樣本唯讀探勘與建立 `ROADMAP-v1.6.1.md`**（`dc5d3a2`）

---

### Phase 1（P0 互通）：`.psd` 標籤色 ＋ `.kra` 標籤色與動畫雙向讀寫

#### 任務清單
- [x] **1.1 PSD 匯入／匯出保留資料夾與圖層標籤色（`sheetColor`）**（已完成：`psdTileExporter.ts`、`ExportEngine.ts`、`ExternalProjectImporter.ts` 支援 `ag-psd` `layerColor` ↔ `meta.paletteColor` 11 色雙向映射，通過 `@atelier/client` build 與既有 20 項 `external-project-import.test.mts`）
  - [ExternalProjectImporter.ts](../apps/client/src/engine/ExternalProjectImporter.ts)：於 `unpackPsdProject` 讀取 `ag-psd` 的 `node.layerColor`（`red`/`orange`/`yellow`/`green`/`blue`/`violet`/`gray`/`seafoam`/`indigo`/`magenta`/`fuchsia`），映射到對應 Hex 存入 `meta.paletteColor`。
  - [psdTileExporter.ts](../apps/client/src/engine/psdTileExporter.ts) 與 [ExportEngine.ts](../apps/client/src/engine/ExportEngine.ts)：匯出 PSD 時將 `meta.paletteColor` 映射回最近似 PSD `layerColor` 標籤色。
- [x] **1.2 Krita `.kra` 標籤色（`colorlabel`）與動畫匯入**（已完成：`kraDecoder.ts` 新增 `colorlabel` 0–8 映射、`<animation>` 與 `*.keyframes.xml` 安全解析及空瓦片偵測；`ExternalProjectImporter.ts` 完整還原色標、動畫資料夾、賽璐珞、Hold、空白格、重複引用與關鍵幀色標）
  - [kraDecoder.ts](../apps/client/src/engine/kraDecoder.ts) 與 `unpackKraProject`：
    - 解析 `maindoc.xml` 節點 `colorlabel`（0–8 色標索引）→ `meta.paletteColor`。
    - 解析 `<animation>`（`framerate`、`range`）與具 `keyframes="*.keyframes.xml"` 之圖層。
    - 解析 `*.keyframes.xml` 的 `content` 通道（時間點 `time`、對應瓦片檔 `frame`、空白幀、關鍵幀色標），自動轉換為 Lumina Drift **動畫資料夾＋賽璐珞圖層＋時間軸軌道與 Hold 格數**。
- [x] **1.3 Krita `.kra` 標籤色與動畫無損匯出（雙向互通）**（已完成：`kraEncoder.ts`、`ExportEngine.ts`、`projectIoWorkerCore.ts`、`projectIoWorkerClient.ts` 全面支援 `colorlabel`、`<animation>`、`*.keyframes.xml`、各幀瓦片、Hold、空白格、多層賽璐珞合成與第 0 幀預覽，已通過 `@atelier/client` build 與既有 20 項測試）
  - 擴充 `.kra` 匯出器：將 `meta.paletteColor` 寫入 `colorlabel`，並將 Lumina Drift 動畫資料夾與時間軸輸出為標準 `<animation>` 與 `*.keyframes.xml`（含各賽璐珞瓦片檔與 Hold）。
- [x] **1.4 Phase 1 測試與建置驗收**（已完成：`76d5156` 新增 6 項測試，`external-project-import.test.mts` 26/26 通過、`pnpm -r build` 0 錯誤、`ui-logic.check.ts` 全部通過、`pnpm --filter @atelier/server test` 全部通過）
  - 擴充 `external-project-import.test.mts` 驗證 PSD 標籤色 round-trip、`.kra` 標籤色與多軌動畫（含 Hold、空白格、巢狀資料夾）雙向無損互通。
  - 通過 `pnpm -r build`、`apps/client/scripts/ui-logic.check.ts`、`pnpm --filter @atelier/server test`。

---

### Phase 2（P0 核心）：原生 `.clip` 專案與動畫匯入器（含 3D 自動轉點陣）

#### 任務清單
- [x] **2.1 `CSFCHUNK` 容器與 `CHNKExta` 串流瓦片解碼器**（已完成：新增 `clipContainer.ts` 與 `clipTileDecoder.ts` 並接入 `projectIoWorkerCore.ts` / `projectIoWorkerClient.ts`，支援延遲零拷貝索引、5B 雙平面 BGRA+Alpha / 4B / 2B 灰階+Alpha / 1B 蒙版串流解碼與縮放偏移直出 LZ4 瓦片，已通過 `@atelier/client` `tsc --noEmit` 0 錯誤）
  - 新增 `clipContainer.ts` 與 `clipTileDecoder.ts`：建立 `ExternalChunk` 索引表（延遲按需讀取，控管大檔記憶體），解碼 `Offscreen.Attribute` + `BlockData`（zlib 256×256 區塊，支援 RGBA / 灰階+Alpha / 蒙版單通道）直出 256×256 LZ4 瓦片，並接入 Web Worker 與 `CanvasBusyLock`。
- [x] **2.2 SQLite 圖層樹、標籤色、圖層著色、蒙版與 3D 轉點陣還原**（已完成：`5f0733f` 新增 `clipProjectImporter.ts` 與 `LuminaProjectEngine.ts` `clipImportSummary`，復用 `SqliteReader` 完整還原圖層樹、一般／動畫資料夾、紙張層、3D 層 `LayerRenderMipmap` `ThisScale = 100` / 最高可用 Mipmap 轉點陣、無快取 3D 層安全佔位不誤拉伸縮圖圖集、標籤色、圖層著色、混合模式、不透明度、可見性、剪裁、鎖定與蒙版）
  - 新增 `clipProjectImporter.ts`（復用 `SqliteReader`）：
    - 依 `CanvasRootFolder` → `LayerFirstChildIndex` / `LayerNextIndex` 完整重建圖層與巢狀資料夾。
    - 正確區分一般資料夾（`LayerFolder = 1`）、動畫資料夾（`LayerFolder = 17`）、紙張層（`LayerType = 1584`）、一般點陣層與 **3D 圖層（自動取 `LayerRenderMipmap` `ThisScale = 100` 轉點陣圖層）**。
    - 完整還原 `LayerUsePaletteColor` + `LayerPaletteRed/Green/Blue` → `meta.paletteColor`、`DrawColorEnable` + `DrawColorMain/Sub` → `meta.layerColor`、混合模式（`LayerComposite`）、不透明度、剪裁遮色片（`LayerClip`）、透明鎖定、圖層鎖定與圖層蒙版（`LayerLayerMaskMipmap`）。
- [x] **2.3 `.clip` 動畫時間軸與賽璐珞指定解碼**（已完成：新增 `clipTimelineDecoder.ts`，完整支援 `cmt 0100binc` / `cmt 0110binc` 節點樹、`ActionNodeClip` `TimeClip`/`MotionClip` 座標映射與 `ImageCelName` `FCurve`；實測兩份真實樣本精準還原 24 FPS 5+5 條動畫軌、多片段 `clips=3`、Hold、重複引用與 `3D 軌道（3）` 精簡略過摘要，通過 `tsc --noEmit` 0 錯誤）
  - 新增 `clipTimelineDecoder.ts`：解析 `TimeLine`（FPS、起訖幀、名稱）、`Track`（`LayerUuidWithTrack` 關聯動畫資料夾）與 zlib 壓縮之 `TrackActionMixer` / `TrackActionMixer2`，還原各幀賽璐珞指定、Hold 延展、空白格、重複引用與片段區間；不支援的特殊軌道安全略過並彙整摘要。
- [x] **2.4 統一開啟入口與匯入轉換摘要彈窗**（已完成：`.clip` 接入 `projectFileFormat.ts`、`ExternalProjectImporter.ts`（含 `CSFCHUNK` magic-byte 偵測）、`App.tsx`（拖曳／選單／`Ctrl+O`／`AtelierModal` 四語系摘要彈窗）、Electron `main.ts` 與 Android `ProjectFiles.java`；四語系 3,658 keys 通過 `i18n-coverage.check.ts` 100% 覆蓋驗證）
  - 將 `.clip` 接入 `ExternalProjectImporter.ts`（`unpackSupportedProject`）、`App.tsx`（拖曳／選單／`Ctrl+O`）、Electron 原生檔案選取器與 Android `ProjectFiles.java`。
  - 若有 3D 轉點陣或略過項目，匯入完成後以 `AtelierModal` 顯示精簡友善的四語系摘要通知。
- [x] **2.5 Phase 2 實測驗收**（已完成：`73b30a5` 新增 `clip-project-import.test.mts` 19/19 合成單元測試，連同 `external-project-import.test.mts` 26/26 合計 45/45 全過；兩份真實 `.clip` 動畫樣本唯讀實測驗證通過、`pnpm -r build` 0 錯誤、Electron `tsc --noEmit` 0 錯誤、`ui-logic.check.ts` 全部通過、`i18n-coverage.check.ts` 四語系 3,658 keys 100% 通過、`pnpm --filter @atelier/server test` 全部通過）
  - 撰寫合成 `.clip` 單元測試（提交入庫）＋ 以本機真實動畫樣本實測驗證（圖層數、資料夾與動畫資料夾標籤色、3D 轉點陣渲染像素、時間軸播放幀率與賽璐珞切換）。

---

### Phase 3（P1 向量）：`.clip` 向量圖層轉為可編輯 `VectorStroke[]`

#### 任務清單
- [x] **3.1 `VectorObjectList.VectorData` 貝茲筆畫解析與轉換**（已完成：`ccf778a` 新增純潔淨室 `clipVectorDecoder.ts` 並接入 `clipProjectImporter.ts`，支援外部 `CHNKExta` 與內聯 Big-Endian 向量筆畫解析、錨點／控制柄與顯式切線方向對齊、逐點筆壓寬度與 `widthScale`、顏色、透明度、閉合旗標與零錨點略過、尺規向量隔離，以及 `CanvasUnit` 物理單位換算；建立 `layerType: 'vector'` 並填入 `vectorStrokes[layerId]`）
  - 新增 `clipVectorDecoder.ts`：解析 `.clip` 向量圖層的 `VectorObjectList` 與對應 `CHNKExta` 二進位資料（錨點、控制柄、逐點筆壓寬度、筆畫顏色、透明度、閉合旗標），轉換為 Lumina Drift 原生 `VectorStroke[]`（[VectorEngine.ts](../apps/client/src/engine/VectorEngine.ts)）。
- [x] **3.2 雙保險點陣快取回退機制**（已完成：`ccf778a` 實作 `isBrushStyleUnsupportedForVector` 與加密／特殊向量特性檢查，涵蓋 `PatternStyle` 自訂筆尖、`TexturePattern`/`TextureFlag` 材質紋理、`UseWaterColor`/`WaterEdgeFlag` 水彩、`SprayFlag`/`FixedSpray` 散布噴槍、`BlurKind`/`BlurBase` 模糊、`CompositeMode > 0` 非一般混合／擦除筆刷、漫畫對白框／向量填色、`BrushStyleReadProtect070` 加密保護與破損／缺漏二進位資料；無法完整解析時自動安全回退讀取 `LayerRenderMipmap`（`ThisScale = 100` 優先／最高可用 Mipmap）轉點陣圖層並於 `clipImportSummary.rasterizedFallback` 標註，無快取則安全記入 `skipped` 不報錯）
  - 若遇到含不支援特殊筆尖紋理／筆刷效果或無法解析之向量資料，自動回退讀取該層 `LayerRenderMipmap`（`ThisScale = 100`）轉點陣圖層，確保畫面零遺失、不報錯，並於匯入摘要標註。
- [x] **3.3 Phase 3 測試與編輯回歸**（已完成：`454b531` 擴充 `clip-project-import.test.mts` 新增 4 大組合成測試（23/23 全過，連同 `external-project-import.test.mts` 26/26 合計 49/49 全過），覆蓋節點編輯 `moveVectorAnchor`、捏拉 `pinchVectorStroke`、改線寬 `adjustVectorStrokeWidth`、自動接線 `connectVectorStrokes`、向量橡皮擦 `hitTestVectorStroke`／`eraseStrokePartial`／`eraseStrokeToIntersection`、`.lumina` `packProject`/`unpackProject` 無損 round-trip 與全部 100%／50% 快取回退及無快取略過情境；並通過 `pnpm -r build`、Electron `tsc --noEmit`、`ui-logic.check.ts`、`i18n-coverage.check.ts`（3,658 keys × 4 語系）與 `pnpm --filter @atelier/server test`）
  - 驗證匯入後的向量圖層可直接使用節點編輯、捏拉、調整線寬、自動接線與向量橡皮擦，且儲存為 `.lumina` 再重開無損。

---

### Phase 4（P1 雙向遷移與發布）：`.xdts` 律表、動畫互通匯出包、批次遷移與 `v1.6.1` 收尾

#### 任務清單
- [x] **4.1 標準 `.xdts`（OpenToonz 律表 JSON）雙向匯入／匯出**（已完成：新增 `xdtsCodec.ts`，實作標準 `.xdts` v5 雙向編解碼，支援多軌、Hold、`gapBefore`、空白格 `SYMBOL_NULL_CELL`、延續符號 `SYMBOL_TICK_1`/`2`/`HYPHEN`、重複引用與關鍵格 `OPTION_KEYFRAME`，並支援多圖層 `.psd`／賽璐珞影像序列／`.zip` 組合匯入與 `xdtsImportSummary`；`xdts-codec.test.mts` 10/10 全過、`@atelier/client` `tsc --noEmit` 0 錯誤）
  - 新增 `xdtsCodec.ts`：支援匯出目前時間軸為標準 `.xdts`，並支援「多圖層 `.psd`／賽璐珞資料夾 + `.xdts`」組合匯入重建動畫時間軸。
- [x] **4.2 動畫互通匯出包（Lumina Drift → 外部動畫軟體）**（已完成：新增 `animationInteropBundle.ts` 與 `ExportEngine.exportAnimationInteropBundle`，支援「多圖層 `.psd` + `.xdts`」、「分層 PNG 賽璐珞 + `.xdts`」與「兩者皆含」三模式打包及四語系商標中立 `README-import.txt`；於 `AnimationExportModal.tsx` 新增 `interop` 選項、於 `XSheetDrawer.tsx` 新增 `.xdts` 匯出按鈕、於 `ExternalProjectImporter.ts`/`App.tsx`/`electron/main.ts` 支援互通 `.zip` 自動識別與還原；`animation-interop-bundle.test.mts` 7/7 ＋ `xdts-codec.test.mts` 10/10 ＝ 17/17 全過、四語系 3,669 keys 100% 覆蓋、`ui-logic.check.ts` 與前端 `tsc` 全通過）
  - 於 [AnimationExportModal.tsx](../apps/client/src/components/AnimationExportModal.tsx) 新增「動畫互通匯出包（`.zip`）」選項：一鍵打包各動畫資料夾分層賽璐珞（PNG 序列／多圖層 `.psd`）＋ 對應 `.xdts` 律表與簡明匯入步驟，達成零侵權風險、跨版本穩定的雙端動畫互通。
- [x] **4.3 批次專案遷移工具（`.clip` / `.kra` → `.lumina`）**（已完成：新增 `batchProjectMigrator.ts` 與 `BatchMigrateModal.tsx`，接入 `TopNavbar.tsx`／`App.tsx` 與 `CanvasBusyLock`（含 `batchMigrate` 階段進度與即時中止取消），支援多檔拖放／選取、Electron 資料夾輸出與網頁 ZIP 下載、同名自動去重、單檔錯誤隔離及逐檔成功／含回退／略過／失敗／已取消摘要報告；`batch-project-migrator.test.mts` 7/7 通過，累計跨軟體互通與遷移測試 73/73 全過、四語系 3,706 keys 100% 覆蓋、前端 `tsc` 0 錯誤）
  - 提供多檔批次轉檔入口（接入 `CanvasBusyLock` 進度與中止取消），讓繪師一次將大量舊動畫／插畫專案無損轉存為開放 `.lumina`。
- [x] **4.4 四語系 100% 覆蓋、全平台驗證與 `v1.6.1` 發布準備**（已完成：`i18n-coverage.check.ts` 四語系 3,706 keys 100% 通過、全倉 58 份客戶端單元測試 461/461 全過（含 v1.6.1 專項 73/73）、`ui-logic.check.ts` 全過、`pnpm -r build` 0 錯誤、`pnpm --filter @atelier/client build:electron` 0 錯誤、`pnpm --filter @atelier/server test` 全過；新增並通過隔離式 Electron 煙霧測試 `apps/client/scripts/v161-cross-app-animation-electron-smoke.check.cjs`（5 大端對端場景，`0 console errors, 0 page errors`）；已更新 `docs/CHANGELOG.md` 與四語系 `docs/RELEASE-NOTES-v1.6.1.md`）
  - 通過 `i18n-coverage.check.ts`、`ui-logic.check.ts`、`pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`。
  - 撰寫並通過 `v161-cross-app-animation-electron-smoke.check.cjs` 隔離式 Electron 煙霧測試（`0 console errors, 0 page errors`）。
  - 更新 `CHANGELOG.md`、四語系 `RELEASE-NOTES-v1.6.1.md` 並準備 `v1.6.1` 全平台打包發布。

---

## 五、交接與執行紀錄

- **2026-12-07（Phase 0 完成與規劃書定稿）**：
  - 完成 `apps/client/release/` 舊版清理（釋放 ~4.82 GB）、全倉 19 份文件＋GitHub 線上 6 筆 Releases 去比擬清理、`deploy-web-portal.yml` 修復與 Repo Homepage URL 補齊（commits `3ab277f`、`08e735f`、`dc5d3a2`）。
  - 完成兩份真實 `.clip` 動畫樣本唯讀探勘，並定稿本 `v1.6.1` 合規潔淨室＋雙端互通規劃書，準備自 **Phase 1** 開始逐項打勾推進。
- **2026-12-07（Phase 1 完成：1.1～1.4 雙向互通落地與驗收）**：
  - **1.1 PSD 標籤色**：補齊 `psdTileExporter.ts`、`ExportEngine.ts`、`ExternalProjectImporter.ts` 的 `ag-psd` `layerColor` ↔ `meta.paletteColor` 11 色雙向映射（資料夾、調整層、點陣層全支援）。
  - **1.2 & 1.3 Krita `.kra` 色標與動畫雙向讀寫**：擴充 `kraDecoder.ts`、`kraEncoder.ts`、`ExternalProjectImporter.ts`、`ExportEngine.ts` 與 `projectIoWorkerCore.ts`/`projectIoWorkerClient.ts`，支援 `colorlabel` 0–8 雙向映射、`<animation>` 與 `*.keyframes.xml`（各幀瓦片、開頭 `gapBefore`、Hold、空白格、重複引用 `ref`、關鍵幀色標、多層群組賽璐珞合成、短軌尾端截斷哨兵與第 0 幀預覽），commits `3eb74ec`、`76d5156`。
  - **1.4 驗收結果**：`external-project-import.test.mts` 26/26 全過、`pnpm -r build` 0 錯誤、`ui-logic.check.ts` 全部通過、`pnpm --filter @atelier/server test` 全部通過，準備進入 **Phase 2（原生 `.clip` 專案與動畫唯讀匯入器）**。
- **2026-12-07（Phase 2 完成：2.1～2.5 原生 `.clip` 專案與動畫唯讀匯入器落地與驗收）**：
  - **2.1～2.3 核心解析與匯入（`5f0733f`）**：純潔淨室自研新增 `clipContainer.ts`（`CSFCHUNK` / `CHNKExta` 零拷貝延遲索引）、`clipTileDecoder.ts`（`Offscreen.Attribute` + `BlockDataBeginChunk` 串流瓦片解碼，支援 5B 雙平面 BGRA+Alpha 過濾橡皮擦殘留、4B BGRA、2B 灰階+Alpha、1B 蒙版單通道與偏移縮放，並接入 `projectIoWorkerCore.ts` / `projectIoWorkerClient.ts`）、`clipTimelineDecoder.ts`（`cmt 0100binc` / `cmt 0110binc` 節點樹解碼，`ActionNodeClip` `TimeClip`/`MotionClip` 換算與 `ImageCelName` `FCurve` 還原賽璐珞、Hold、空白格、重複引用與片段區間）及 `clipProjectImporter.ts`（復用 `@atelier/shared` `SqliteReader` 還原圖層樹、紙張層、一般／動畫資料夾、標籤色、圖層著色、混合模式、蒙版與 3D 圖層 `LayerRenderMipmap` 轉點陣／無快取安全佔位）。
  - **2.4 統一開啟入口與四語系提示（`b2b4d04`）**：接入 `projectFileFormat.ts`、`ExternalProjectImporter.ts`（含 `CSFCHUNK` magic-byte fallback）、`App.tsx`（拖曳／選單／`Ctrl+O`／`AtelierModal` 四語系摘要通知）、Electron `main.ts` 與 Android `ProjectFiles.java`，四語系同步補齊並維持商標中立標示。
  - **2.5 驗收結果（`73b30a5`）**：純合成單元測試 `clip-project-import.test.mts` 19/19 ＋ `external-project-import.test.mts` 26/26 ＝ 45/45 全過；真實樣本實測 `被打動畫.clip`（1920×1080、70 層、5 動畫資料夾、24 FPS / 240 幀、1,034 LZ4 瓦片）與 `分鏡第一段.clip`（1756×1240、92 層、8 動畫資料夾含 3 段片段區間與重複引用、66 層色標、640 LZ4 瓦片、3 層無快取 3D 層安全佔位與精簡摘要）全數通過；`pnpm -r build`、Electron `tsc --noEmit`、`ui-logic.check.ts`、`i18n-coverage.check.ts`（3,658 keys × 4 語系）、`pnpm --filter @atelier/server test` 全數 0 錯誤通過，準備進入 **Phase 3（`.clip` 向量圖層轉可編輯 `VectorStroke[]`）**。
- **2026-12-07（Phase 3 完成：3.1～3.3 `.clip` 向量圖層轉可編輯 `VectorStroke[]` 與雙保險快取回退落地與驗收）**：
  - **3.1 & 3.2 向量解析與雙保險回退（`ccf778a`）**：純潔淨室自研新增 `clipVectorDecoder.ts` 並接入 `clipProjectImporter.ts`，支援外部 `CHNKExta` 與內聯 Big-Endian `VectorObjectList.VectorData` 筆畫解析（錨點、Catmull-Rom 與顯式切線自動對齊控制柄、逐點筆壓寬度與 `widthScale`、顏色、透明度、閉合迴路尾點對齊、零錨點略過、尺規向量排除）及 `CanvasUnit` 物理單位換算；針對自訂筆尖、材質紋理、水彩、散布噴槍、模糊、非一般混合／擦除筆刷（如實測 `CompositeMode = 27`）、向量填色／對白框、加密保護旗標與破損資料，自動安全回退讀取 `LayerRenderMipmap`（`ThisScale = 100` 優先或最高可用 Mipmap）轉點陣並標註於 `clipImportSummary.rasterizedFallback`（無快取則記入 `skipped`）。
  - **3.3 測試與驗收結果（`454b531`）**：擴充 `clip-project-import.test.mts` 至 23/23（連同 `external-project-import.test.mts` 26/26 合計 49/49 全過），覆蓋節點編輯／捏拉／改線寬／自動接線／三模式向量橡皮擦、`.lumina` 存檔重開無損 round-trip 與全情境 100%／50% 快取回退；並唯讀實測本機真實樣本 `海報_0.clip`（21×29.7 cm @ 600 DPI → 4961×7016、25 條原始向量筆畫與 `CompositeMode = 27` 安全回退／無快取略過）；`pnpm -r build`、Electron `tsc --noEmit`、`ui-logic.check.ts`、`i18n-coverage.check.ts`（3,658 keys × 4 語系）、`pnpm --filter @atelier/server test` 全數 0 錯誤通過，準備進入 **Phase 4（`.xdts` 雙向律表、動畫互通匯出包、批次遷移精靈與 `v1.6.1` 全平台回歸發布）**。
- **2026-12-08（Phase 4 完成：4.1～4.4 雙向遷移與 `v1.6.1` 全平台驗證收尾）**：
  - **4.1 `.xdts` 雙向編解碼與組合匯入（`93512db`）**：新增 `xdtsCodec.ts` 與 `xdts-codec.test.mts`（10/10 全過），支援標準 `.xdts` v5 雙向編解碼（多軌、Hold、`gapBefore`、空白格 `SYMBOL_NULL_CELL`、延續符號、重複引用與關鍵格）以及多圖層 `.psd`／賽璐珞影像序列／`.zip` 組合匯入重建動畫資料夾與時間軸。
  - **4.2 動畫互通匯出包（`dd9467d`）**：新增 `animationInteropBundle.ts` 與 `animation-interop-bundle.test.mts`（7/7 全過），於 `AnimationExportModal.tsx` 新增 `interop` 模式（支援多圖層 `.psd`／分層 PNG 賽璐珞／兩者皆含 ＋ `.xdts` ＋ 四語系商標中立 `README-import.txt`），於 `XSheetDrawer.tsx` 新增 `.xdts` 一鍵匯出，並於 `ExternalProjectImporter.ts`／`App.tsx`／`electron/main.ts` 支援互通 `.zip` 自動識別回讀。
  - **4.3 批次專案遷移精靈（`8ff1c37`）**：新增 `batchProjectMigrator.ts`、`BatchMigrateModal.tsx` 與 `batch-project-migrator.test.mts`（7/7 全過），掛載於 `TopNavbar.tsx` 檔案選單並整合 `CanvasBusyLock`（`batchMigrate` 進度與即時中止），支援 `.clip`／`.kra` 多檔拖放選取、Electron 資料夾／網頁 ZIP 輸出、同名自動去重、單檔錯誤隔離及逐檔成功／含回退／略過／失敗／已取消摘要報告。
  - **4.4 驗收與發布準備**：全倉 58 份客戶端單元測試 **461/461** 全過（含 v1.6.1 專項 73/73）、四語系覆蓋率檢查 **3,706 keys × 4 語系** 100% 通過、`ui-logic.check.ts` 全過、`pnpm -r build` 與 `pnpm --filter @atelier/client build:electron` 0 錯誤通過、`pnpm --filter @atelier/server test` 全過；隔離式 Electron 煙霧測試 `apps/client/scripts/v161-cross-app-animation-electron-smoke.check.cjs` 5 大端對端場景全通過（`0 console errors, 0 page errors`）；已更新 `docs/CHANGELOG.md` 與四語系 `docs/RELEASE-NOTES-v1.6.1.md`，完成 `v1.6.1` 全功能開發與發布準備（commits `52be604`、`9bf0df9`）。
- **2026-12-08（`v1.6.1` 正式升版發布與發布後收尾）**：
  - **正式升版與 CI/CD 綠燈**：正式升版 commit `35b4298`（`chore(release): bump workspace and runtime versions to 1.6.1 and sync READMEs`）已推送至 `origin/main` 與 tag `v1.6.1`；GitHub Actions `Deploy Static Web Portal (GitHub Pages)`（run `47868486771`，1m0s）與 `macOS packages`（run `47868481680`，7m47s）皆為 `completed / success`。
  - **GitHub Release（Latest）**：[Lumina Drift Paint 1.6.1 (`v1.6.1`)](https://github.com/starfireqwq/lumina-drift/releases/tag/v1.6.1) 已公開並標記為 **Latest**（`publishedAt: 2026-12-07T16:44:16Z`），全平台 **6/6** 資產全數上傳就緒（`state: uploaded`）：
    1. `Lumina-Drift-Paint-Setup-1.6.1.exe`（Windows 安裝版，140,238,268 bytes / 133.74 MB）— `uploaded`
    2. `Lumina-Drift-Paint-Portable-1.6.1.exe`（Windows 免安裝版，127,859,032 bytes / 121.94 MB）— `uploaded`
    3. `Lumina-Drift-Paint-Mac-1.6.1-arm64.pkg`（macOS Apple Silicon，148,037,813 bytes / 141.18 MB）— `uploaded`
    4. `Lumina-Drift-Paint-Mac-1.6.1-x64.pkg`（macOS Intel x64，156,104,958 bytes / 148.87 MB）— `uploaded`
    5. `Lumina-Drift-Paint-Android-1.6.1.apk`（Android APK，3,218,831 bytes / 3.07 MB）— `uploaded`
    6. `Lumina-Drift-Paint-Web-1.6.1.zip`（Web 靜態包，6,904,130 bytes / 6.58 MB）— `uploaded`
  - **發布後本機清理**：已清除本機 `apps/client/release/` 內 `v1.6.0` 舊版打包殘留 5 項（`1.6.0/`、`Lumina-Drift-Paint-Portable-1.6.0.exe`、`Lumina-Drift-Paint-Setup-1.6.0.exe`、`Lumina-Drift-Paint-Setup-1.6.0.exe.blockmap`、`Lumina-Drift-Paint-Web-1.6.0.zip`），共釋放 **265.33 MB（278,219,517 bytes）**，保留 `1.6.1` 全平台建置產物與 `win-unpacked`。
