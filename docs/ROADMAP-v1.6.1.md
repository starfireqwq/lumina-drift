# Lumina Drift Paint `v1.6.1` 演進路線圖（跨軟體動畫專案無痛接手與檔案互通）

> **文件用途**：作為 `v1.6.0` 全平台發布後，進入 **`v1.6.1`** 的跨聊天室實作藍圖與進度追蹤表。
> **核心目標**：讓繪師在更換裝置或脫離訂閱制工具時，能把既有 `.clip`、`.kra`、`.psd` 動畫與插畫專案完整接手進 Lumina Drift（保留資料夾結構、資料夾與動畫資料夾標籤色、圖層著色、蒙版、3D 圖層自動轉點陣、可編輯向量筆畫轉換與時間軸賽璐珞指定），無痛轉存為永久可編輯的開放 `.lumina` 專案。
> **工作規範**：嚴格遵守 [AGENTS.md](../AGENTS.md)（先定位再讀取修改、雙模型 Orchestrator + Codex CLI 協作、保護 Port 3000、隔離式 Electron 自動化測試、實測後回報）。

---

## 一、總覽進度表（跨聊天室追蹤）

| 階段 | 優先級 | 核心主題 | 目標版本 | 狀態 | 備註／實測基準 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Phase 0** | **P0 收尾** | 清理 `apps/client/release/` 舊版殘留、全倉公開文件與 GitHub Releases 去比擬改寫、修正 `deploy-web-portal.yml` 觸發規則與補齊 Repo Homepage URL | `v1.6.1` | `已完成` | 2026-12-07 已完成驗證與同步 |
| **Phase 1** | **P0 互通** | `.psd` 圖層／資料夾標籤色（`sheetColor`）＋ `.kra` 標籤色（`colorlabel`）與動畫（`<animation>` + `*.keyframes.xml`）完整雙向讀寫 | `v1.6.1` | `待啟動` | 開放標準優先落地 |
| **Phase 2** | **P0 核心** | 原生 `.clip` 專案與動畫匯入器（`CSFCHUNK` + `CHNKSQLi` + `CHNKExta`）：圖層樹、一般／動畫資料夾、資料夾與圖層標籤色、圖層著色、蒙版、3D 圖層自動轉點陣、時間軸賽璐珞指定與 Hold | `v1.6.1` | `待啟動` | 復用 `@atelier/shared` `SqliteReader` |
| **Phase 3** | **P1 向量** | `.clip` 向量圖層（`VectorObjectList.VectorData`）轉為 Lumina Drift 原生可編輯 `VectorStroke[]`（含安全退回快取點陣雙保險） | `v1.6.1` | `待啟動` | 支援節點編輯、改線寬與向量橡皮擦 |
| **Phase 4** | **P1 遷移** | `.xdts` 動畫律表匯入／匯出、批次專案遷移精靈（`.clip` / `.kra` → `.lumina`）、四語系 100% 覆蓋、全平台回歸與 `v1.6.1` 發布 | `v1.6.1` | `待啟動` | 含真實動畫檔隔離式實測 |

---

## 二、真實 `.clip` 動畫樣本實測結構基準（2026-12-07 驗證）

已於本機以 `@atelier/shared` 現有零外部相依的 [sqlite-reader.ts](../packages/shared/src/brush/sqlite-reader.ts) 實測解析兩份真實 `.clip` 動畫專案（6.74 MB 與 12.55 MB），確認可直接跨瀏覽器、Electron 與 Android 本機讀取：

1. **容器結構（`CSFCHUNK`）**：
   - `CHNKHead`（40 B）→ 多組 `CHNKExta`（`ExternalID = extrnlid...`，儲存點陣瓦片 `Offscreen.BlockData`、向量資料 `VectorObjectList.VectorData`、時間軸軌道 `Track.TrackActionMixer` / `TrackActionMixer2`）→ `CHNKSQLi`（完整 SQLite 3 資料庫）→ `CHNKFoot`。
2. **畫布與圖層樹（`Canvas` / `Layer`）**：
   - `Canvas`：`CanvasWidth`、`CanvasHeight`、`CanvasResolution`（DPI）、`CanvasRootFolder`、洋蔥皮設定。
   - `Layer` 鏈結串列階層：`LayerFirstChildIndex` / `LayerNextIndex`、`LayerName`、`LayerOpacity`（0–256）、`LayerComposite`、`LayerVisibility`、`LayerLock`、`LayerClip`、`LayerMasking`。
   - **資料夾與動畫資料夾區分**：`LayerFolder = 1` 為一般資料夾，`LayerFolder = 17`（且關聯 `AnimationFolder`）為**動畫資料夾**；`LayerType = 1584` 為紙張背景層。
   - **資料夾／動畫資料夾／圖層標籤色**：`LayerUsePaletteColor = 1` 時讀取 32-bit 無號整數 `LayerPaletteRed`、`LayerPaletteGreen`、`LayerPaletteBlue`（高 8 位即 0–255 RGB），可直接無損映射為 Lumina Drift `meta.paletteColor`（Hex）。
   - **圖層著色（草稿／線稿染色）**：`DrawColorEnable` ＋ `DrawColorMainRed/Green/Blue` ＋ `DrawColorSubRed/Green/Blue`，可直接映射為 Lumina Drift `meta.layerColor`。
3. **點陣與 3D 圖層轉點陣（`Mipmap` / `MipmapInfo` / `Offscreen`）**：
   - 每個點陣圖層與 **3D 圖層**（即使含 `Canvas3DModelBank` / `DessinDollInfo` / `Manager3DOd`）皆具備 `LayerRenderMipmap` → `MipmapInfo`（取 `ThisScale = 100` 原始倍率）→ `Offscreen`（`Attribute` + 指向 `CHNKExta` 的 `BlockData` 256×256 zlib 瓦片）。
   - 3D 圖層無須 3D 引擎即可直接從 `LayerRenderMipmap` 無損轉為點陣圖層，完整保留視角、姿勢與構圖。
4. **動畫時間軸與軌道（`TimeLine` / `Track`）**：
   - `TimeLine`：`TimeLineName`、`FrameRate`（如 24 fps）、`StartFrame`、`EndFrame`、`CurrentFrame`。
   - `Track`：以 `LayerUuidWithTrack` 關聯對應圖層／動畫資料夾，`TrackKind` 區分一般軌道、動畫資料夾賽璐珞軌道、2D 攝影機等，具體賽璐珞指定與 Hold 格數存於 `TrackActionMixer` / `TrackActionMixer2` 對應的 `CHNKExta` 區塊。

---

## 三、分階段實作規格

### Phase 1（P0 互通）：`.psd` 標籤色 ＋ `.kra` 標籤色與動畫完整雙向互通

#### 任務清單
- [ ] **1.1 PSD 圖層與資料夾標籤色保留**
  - 更新 [ExternalProjectImporter.ts](../apps/client/src/engine/ExternalProjectImporter.ts) 的 `unpackPsdProject`：讀取 `ag-psd` 的 `node.color`（`red`/`orange`/`yellow`/`green`/`blue`/`violet`/`gray`），映射到標準 Hex 並寫入 `meta.paletteColor`。
  - 匯出 PSD 時（[psdCodec.ts](../apps/client/src/engine/psdCodec.ts)）同步將 `meta.paletteColor` 映射回最近似 PSD 標籤色。
- [ ] **1.2 Krita `.kra` 圖層／資料夾標籤色與動畫匯入**
  - 擴充 [kraDecoder.ts](../apps/client/src/engine/kraDecoder.ts) 與 `unpackKraProject`：
    - 讀取 `maindoc.xml` 節點屬性 `colorlabel`（Krita 0–8 色標索引）映射到 `meta.paletteColor`。
    - 解析 `maindoc.xml` `<animation>`（`framerate`、`range`）與各具 `keyframes="*.keyframes.xml"` 屬性之圖層。
    - 解析 `*.keyframes.xml` 的 `content` 通道（各關鍵幀 `time`、`frame` 瓦片檔名、`colorlabel`）與空幀（blank frame），自動建立對應的 Lumina Drift **動畫資料夾＋賽璐珞圖層＋時間軸軌道與 Hold 格數**，保留原本的資料夾階層與色標。
- [ ] **1.3 Krita `.kra` 動畫與色標無損匯出**
  - 更新 `.kra` 匯出器，將 Lumina Drift 動畫資料夾與時間軸輸出為標準 `*.keyframes.xml` 與 `colorlabel`，達成 `.kra` 動畫雙向互通。
- [ ] **1.4 單元測試與回歸驗證**
  - 補齊 `external-project-import.test.mts`：涵蓋 PSD `sheetColor`、`.kra` `colorlabel`、多軌 `.kra` 動畫（含 Hold、空白格、巢狀資料夾與色標）雙向 round-trip 驗證。

---

### Phase 2（P0 核心）：原生 `.clip` 專案與動畫匯入器（含 3D 轉點陣）

#### 任務清單
- [ ] **2.1 `CSFCHUNK` 容器與 `CHNKExta` 瓦片解碼器（`packages/shared` / `apps/client`）**
  - 新增獨立模組 `clipContainer.ts` 與 `clipTileDecoder.ts`：
    - 解析 `CSFCHUNK` 標頭、`CHNKExta`（依 `ExternalChunk.ExternalID` 建立索引表，支援延遲按需讀取以控管大檔記憶體）與 `CHNKSQLi`。
    - 串流解碼 `Offscreen` `Attribute`＋`BlockData`（zlib 壓縮 256×256 區塊，支援 RGBA / Grayscale+Alpha / 蒙版單通道格式），直接轉換為 Lumina Drift 256×256 LZ4 瓦片（復用現有 Web Worker 與 `CanvasBusyLock` 機制）。
- [ ] **2.2 SQLite 圖層樹、標籤色、圖層著色與 3D 轉點陣還原（`clipProjectImporter.ts`）**
  - 復用 `SqliteReader` 讀取 `Canvas`、`Layer`、`Mipmap`、`MipmapInfo`、`Offscreen`：
    - 依 `CanvasRootFolder` → `LayerFirstChildIndex` / `LayerNextIndex` 精準重建圖層與巢狀資料夾順序。
    - 識別一般資料夾（`LayerFolder = 1`）、動畫資料夾（`LayerFolder = 17`）、紙張層（`LayerType = 1584` → 畫布底色或底層）、一般點陣層、**3D 圖層（自動取 `LayerRenderMipmap` `ThisScale = 100` 轉為點陣圖層）**。
    - 完整還原 `LayerUsePaletteColor` + `LayerPaletteRed/Green/Blue` → `meta.paletteColor`，以及 `DrawColorEnable` + `DrawColorMain/Sub` → `meta.layerColor`。
    - 還原混合模式（`LayerComposite` 完整對照表）、不透明度（`LayerOpacity / 256`）、剪裁遮色片（`LayerClip`）、透明鎖定、圖層鎖定與圖層蒙版（`LayerLayerMaskMipmap`）。
- [ ] **2.3 `.clip` 動畫時間軸與賽璐珞指定解析（`clipTimelineDecoder.ts`）**
  - 解析 `TimeLine`（FPS、起訖幀、名稱）與 `Track`（依 `LayerUuidWithTrack` 綁定動畫資料夾）。
  - 解析 `TrackActionMixer` / `TrackActionMixer2` 對應的 `CHNKExta` 二進位資料，還原各動畫資料夾每一格指定之賽璐珞（依 `LayerUuid`／賽璐珞名稱對應）、連續 Hold 延展、空白格（停格）、重複引用與基本片段切分；不支援的特殊軌道（如 3D 攝影機曲線）自動安全略過並彙整於匯入摘要彈窗。
- [ ] **2.4 整合統一開啟入口與 UI 回饋**
  - `App.tsx`、Electron 檔案對話框、`ProjectFiles.java`（Android）與 `ExternalProjectImporter.ts` 的 `unpackSupportedProject` 加入 `.clip` 支援（拖曳、選單、`Ctrl+O`、檔案關聯）。
  - 匯入完成若有降級項目（如「已將 2 個 3D 圖層轉為點陣圖層」），以 `AtelierModal` 顯示精簡友善的轉換摘要（四語系齊全）。

---

### Phase 3（P1 向量）：`.clip` 向量圖層轉為可編輯 `VectorStroke[]`

#### 任務清單
- [ ] **3.1 `VectorObjectList.VectorData` 結構解析與貝茲筆畫轉換**
  - 新增 `clipVectorDecoder.ts`：解析 `.clip` 向量圖層的 `VectorObjectList` 與對應 `CHNKExta` 二進位筆畫資料（錨點座標、切線控制柄、逐點筆壓線寬、筆畫顏色、透明度、閉合旗標）。
  - 將解析出的筆畫轉換為 Lumina Drift 原生 `VectorStroke[]`（[VectorEngine.ts](../apps/client/src/engine/VectorEngine.ts)），匯入後可直接以節點編輯、捏拉、調整線寬、自動接線與向量橡皮擦繼續編修。
- [ ] **3.2 雙保險點陣回退與匯入選項**
  - 遇到含不支援之特殊筆尖紋理／筆刷效果的向量筆畫或解析異常時，自動安全回退讀取該層的 `LayerRenderMipmap` 轉為點陣圖層（保證畫面零遺失、不崩潰），並於匯入摘要清楚告知。

---

### Phase 4（P1 遷移與發布）：`.xdts` 律表互通、批次遷移精靈與 `v1.6.1` 收尾

#### 任務清單
- [ ] **4.1 `.xdts` 動畫律表（JSON）匯入／匯出**
  - 支援讀寫標準 OpenToonz `.xdts`（`exchangeDigitalTimeSheet`）JSON 格式，讓繪師可用「多圖層 PSD／賽璐珞資料夾 + `.xdts`」作為萬用時間軸互通退路。
- [ ] **4.2 批次專案遷移工具（`.clip` / `.kra` → `.lumina`）**
  - 提供「批次轉換為 `.lumina`」入口（支援單檔或多檔選取），協助繪師一次將大量既有動畫／插畫專案無痛轉存為開放 `.lumina` 格式。
- [ ] **4.3 四語系、完整測試與隔離式 Electron 實測**
  - 補齊 `zh-TW`、`zh-CN`、`en-US`、`ja-JP` 100% 翻譯覆蓋（通過 `i18n-coverage.check.ts`）。
  - 執行 `pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`pnpm --filter @atelier/server test`、合成與真實 `.clip`/`.kra` 匯入單元測試，以及隔離式 Electron 煙霧測試（驗證 0 console errors / 0 page errors、圖層色標／動畫播放／3D 轉點陣／向量編輯全過）。
  - 更新 `CHANGELOG.md` 與四語系 `RELEASE-NOTES-v1.6.1.md`，準備 `v1.6.1` 全平台打包與發布。

---

## 四、交接與執行紀錄

- **2026-12-07（Phase 0 啟動與 `.clip` 實測探勘）**：
  - 清理 `apps/client/release/` `1.6.0` 以前舊版殘留（移除 68 項，釋放約 4.82 GB，保留 `1.6.0` 成品與 `win-unpacked`）。
  - 修正 `.github/workflows/deploy-web-portal.yml`（移除 `push.tags: ['v*']`，改純手動 `workflow_dispatch` 避免撞上 `github-pages` 環境保護紅燈），並將 GitHub Repo `homepageUrl` 設為 `https://starfireqwq.github.io/lumina-drift/`。
  - 以專案現有 `SqliteReader` 實測解析兩份真實 `.clip` 動畫檔，確認 `LayerFolder=17` 動畫資料夾、`LayerPaletteRed/Green/Blue` 標籤色、`DrawColorMain/Sub` 圖層著色、3D 圖層 `LayerRenderMipmap` 點陣快取與 `TimeLine`/`Track` 結構皆可直接無外掛讀取。
  - 全面清理公開文件與 GitHub Releases 中之第三方軟體比擬字眼，建立本 `ROADMAP-v1.6.1.md`。
