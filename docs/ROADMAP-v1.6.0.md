# Lumina Drift（流光）v1.6.0 全平台安全加固、效能優化與專業工作流實作藍圖（Phase 0 ～ Phase 6，含 Phase 5.5 熱修）

> **文件用途**：作為跨聊天室接續開發的唯一事實來源（Single Source of Truth）。每次切換聊天室開始或結束一個 Phase 時，請更新本文件的「總覽進度表」與對應 Phase 的核取方塊（`- [x]`）及交接紀錄，確保不會遺漏任何需求與已驗證脈絡。
>
> **基準版本**：`v1.5.0`（`main` 分支 commit `250da9e`，已包含 `238eacc` 的 `.ltiles`／離線儲存獨立緊密瓦片緩衝、4 GiB 分段直讀縮圖 DLL、`cleanCache` 存檔重用、`ExportModal` 與 `.kra` 瓦片串流及重複開檔防呆）
> **適用專案**：`C:\Users\KHUser\Downloads\lumina-drift-open-source`
> **適用平台**：桌面端（Windows / macOS / Linux Electron）、Web 瀏覽器、行動端（Android 原生 WebView App / iPadOS & 手機觸控瀏覽器）
> **明確排除項目**：本藍圖**不包含**「3D 基礎幾何／3D 人偶參考」功能（依專案方向刻意略過，請勿自行加回）。

---

## 一、總覽進度表（跨聊天室追蹤）

| 階段 | 優先級 | 主題 | 對應版本目標 | 建議執行模式 | 狀態 | 最後更新 / Commit |
| :--- | :---: | :--- | :---: | :---: | :---: | :--- |
| **Phase 0** | **P0 急件** | 安全加固、WebGL 斷線自癒與資料完整性防護（Electron IPC／後端安全／WebGL Context 復原／ZIP 與剪貼簿防護） | `v1.6.0-alpha.1` | 單聊天室 | `已完成` | `cc4f905`～`c98d06c`（已推送） |
| **Phase 1** | **P0 效能** | 記憶體防線、Worker 化架構瘦身與 `CanvasWorkspace` 渲染隔離（Undo Byte Budget／IO & 填色 Worker／單體拆解） | `v1.6.0-alpha.2` | `/teamwork` 或 `/swarm` | `已完成` | `9c8ad3c`～`c37d46c`（已推送） |
| **Phase 2** | **P0 行動端** | 行動端與觸控大躍進（Android 零阻塞串流存檔、高頻採樣＋筆觸預測、智慧防誤觸、ColorDrop 拖色調容差與純粹模式） | `v1.6.0-beta.1` | `/teamwork` | `已完成` | `a892859`～`5fba595`（已推送） |
| **Phase 3** | **P1 效率 UI** | 繪師高頻工作流三大件（圖層搜尋多維篩選、同畫布獨立檢視窗 New View、可視化歷史面板與 Dock 工作區預設集） | `v1.6.0-beta.2` | `/teamwork` | `已完成` | `de08b53`～`3d51afb`（已推送） |
| **Phase 4** | **P1 手感／調色** | 筆觸手感與視覺專業化（起收筆收尖／後修正、非破壞性用紙紋理、色域遮罩、即時直方圖、濾鏡分屏與防盜浮水印匯出） | `v1.6.0-rc.1` | `/teamwork` | `已完成` | `82990f3`～`38fc398`（已推送） |
| **Phase 5** | **P2 動畫專業** | TVPaint 級逐格動畫與向量深化（RAM Proxy 24fps 預快取、透光台 Out-of-Pegs 離位描繪、高速翻頁鍵與向量線簡化） | `v1.6.0-rc.2` | 單聊天室 或 `/teamwork` | `已完成` | `fcf33b5`～`7e569dc`（已本機驗證，待推送） |
| **Phase 5.5** | **P0 熱修** | Android 平板（友基 UGEE UT2 Pro）畫線一閃一閃：先用證據確認根因，再修正與回歸（使用者回報） | `v1.6.0`（是否另出 `v1.5.1` 由使用者決定） | 單聊天室 | `已完成` | `30ceebf`（已本機驗證，待推送） |
| **Phase 6** | **P2 收尾發布** | 全平台回歸驗證、效能壓測、多人匯入／房間權限／外部網址延遲與手機多人大畫布驗收、發布前 CSP 影像寫出／時間軸片段與色標聯動微調、四語系 100% 覆蓋與 `v1.5.5` 發布收尾 | `v1.5.5` | 單聊天室 | `待發布確認` | 6.1／6.2／發布前微調與 6.3 文件全數驗證完成（待使用者明確確認後升版／tag／push） |

---

## 二、共通開發與驗證紀律（所有 Phase 皆須遵守）

1. **遵守 [AGENTS.md](../AGENTS.md)**：先定位再讀取（單次最多 150 行，禁止從頭到尾或連續分段讀取大型檔案）、禁止任何丟棄工作樹的 git 指令、絕對保留本機 `AGENTS.md` 修改與 `apps/server/data/` 且禁止納入 `git add`、嚴格保護 Port 3000 常駐伺服器、PowerShell 禁止使用 `&&`（改用 `; if ($LASTEXITCODE -eq 0) { ... }`）。
2. **雙模型協作（Orchestrator + Codex CLI）**：
   - 主代理負責符號定位、依賴分析、拆解明確規格（Spec）、`git status` / `git diff` Code Review、隔離式 Electron 實測、更新本文件與分批提交。
   - 程式碼實作、重構、四語系翻譯與單元測試一律派發給 `codex exec -m gpt-6.2-sol -c project_doc_max_bytes=0 -c model_reasoning_effort="xhigh" -s workspace-write -C C:\Users\KHUser\Downloads\lumina-drift-open-source -o <暫存摘要檔> -`（Windows PowerShell 務必將 Prompt 寫入 UTF-8 暫存檔再以 `Get-Content -Raw -Encoding UTF8 $promptFile | codex exec ... -` 管線送入避免 stdin 卡住）。
   - **鐵律**：呼叫 `codex exec` 時務必在 Prompt 開頭明確聲明其為 **Worker 角色並禁止遞迴呼叫 codex CLI**，且僅輸出 5 行內精簡摘要避免燒額度。
3. **隔離 Electron 實測**：每次桌面端自動化測試必須設定獨立的 `APPDATA`、`LOCALAPPDATA` 與 `--user-data-dir`，以及 `PORT=0` 的臨時伺服器，絕不可影響本機日常環境。
4. **四語系同步**：所有新增 UI 文字與錯誤訊息必須同步補齊 `zh-TW`、`zh-CN`、`en-US`、`ja-JP`（`apps/client/src/locales/`），並通過 `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/i18n-coverage.check.ts`（或等效 `tsx` 指令）。
5. **單機與多人一致性**：所有畫布／圖層／工具狀態變更須明確區分離線單機（`offlineStore.ts`）與多人房間（Socket + Server ACL）；純本機檢視功能（New View、Predicted Stroke、紙紋預覽、色域遮罩、RAM Proxy）不得干擾多人房間隊友。
6. **公開操作前確認**：涉及遠端 `git push`、建立 tag 或公開發布前，必須先徵詢使用者同意。

---

## 三、分階段詳細實作規格

### Phase 0（P0 急件）：安全加固、WebGL 斷線自癒與資料完整性防護
> **建議執行模式**：單聊天室（主代理拆 4 張單一模組工單依序派發給 Codex `xhigh`，逐張審查與實測最穩）
> **目標**：徹底消除靜態稽核發現的 8 項高／中風險安全漏洞與穩定性隱患（Electron IPC 權限、後端 CORS／Rate Limit／頭像注入／Socket 封包上限、全平台 WebGL Context Lost 黑屏、ZIP 炸彈與 `localStorage` 剪貼簿崩潰）。

#### 任務清單
- [x] **0.1 Electron IPC 權限閉環、路徑授權表與視窗沙盒強化**
  - 目標檔案：`apps/client/electron/main.ts`、`apps/client/electron/preload.ts`、`apps/client/index.html`、`apps/client/vite.config.ts`、`apps/client/src/main.tsx`
  - 補齊 `isAuthorizedMainSender(event)` 檢查：`lumina:pick-save-path`、`lumina:save-file`、`lumina:open-file`、`lumina:consume-pending`、`atelier:get-server-status`、`atelier:start-server`、`atelier:stop-server`、`fonts:listLocal`（及全數主程序 IPC handlers）。
  - 建立工作階段授權路徑白名單 `authorizedProjectPaths = new Set<string>()`：僅 `showOpenDialog`、`showSaveDialog`、`second-instance` 命令列與 `pendingLuminaPath` 可註冊路徑；`lumina:save-file` 收到 `existingFilePath` 若未命中白名單（包含重啟後由 `OfflineSessionStore` 帶入的舊路徑，即使傳入 `onlyExisting: true`），一律優雅降級彈出另存新檔對話框，並於使用者確認後註冊進白名單。
  - `BrowserWindow.webPreferences` 顯式啟用 `sandbox: true`（`preload.ts` 僅依賴 `electron`，完全相容）；監聽 `will-navigate`／`will-redirect` 攔截非打包本機頁或非開發伺服器的外部跳轉（合法 `http:`/`https:` 轉 `shell.openExternal`）；透過 `index.html` `<meta http-equiv="Content-Security-Policy">`（兼顧打包版 `file://` 協定，開發模式維持兼容）注入嚴格 CSP：禁止 `unsafe-eval`，限制 `script-src 'self' 'wasm-unsafe-eval'`（**保留 `'wasm-unsafe-eval'` 供 QuickJS 插件沙盒執行**），`connect-src` 放行 `http: https: ws: wss:`（支援自訂區網／Tailscale／Cloudflare Tunnel 多人伺服器），並保留 `blob:`/`data:` 供圖片與 Worker，並於 `src/main.tsx` 引入 `pixi.js/unsafe-eval` 相容層。
- [x] **0.2 伺服端安全加固（CORS、Rate Limiting、認證與輸入驗證、Socket 限流）**
  - 目標檔案：`apps/server/src/utils/rate-limiter.ts`（新增）、`apps/server/src/utils/cors.ts`（新增）、`apps/server/src/utils/http-rate-limit.ts`（新增）、`apps/server/src/app.ts`、`apps/server/src/config.ts`、`apps/server/src/routes/auth.routes.ts`、`apps/server/src/routes/canvas.routes.ts`、`apps/server/src/routes/layer.routes.ts`、`apps/server/src/services/auth.service.ts`、`apps/server/src/services/canvas.service.ts`、`apps/server/src/realtime/room-manager.ts`、`apps/client/src/services/api.ts`、`apps/server/tests/test-v16-phase0-security.ts`（新增）
  - **嚴格 CORS**：`app.ts` 尊重 `config.corsOrigin`；因本專案採 `Authorization: Bearer <JWT>` 不依賴 Cookie，當 `CORS_ORIGIN=*` 時改為 `credentials: false`（停止對任意來源反射 `Access-Control-Allow-Credentials: true`，同時保留遠端網頁端連線 Cloudflare Tunnel 繪茶房的能力）；僅在明確設定非 `*` 信任來源白名單（及自動放行 `https://appassets.androidplatform.net`、`capacitor://localhost`、區網 RFC1918／Tailscale 與 `localhost`）時才開啟 `credentials: true` 與 `Access-Control-Allow-Private-Network: true`。
  - **輕量滑動視窗 Rate Limiter**（不增加重依賴）：
    - `POST /api/auth/login`：每 IP + username 10 分鐘內最多 10 次失敗，超過回 `429` 與 `Retry-After`。
    - `POST /api/auth/register`：每 IP 每小時最多 10 次。
    - `POST /api/auth/guest`：每 IP 每分鐘最多 15 次，並定時清理超過 24 小時無活動且無畫布關聯之過期訪客記錄。
    - `POST /api/canvases/join` 與 `X-Room-Password` 驗證失敗：每 IP + canvasId 每 5 分鐘最多 12 次。
  - **Socket.IO 限流與封包上限分級**：per-socket 令牌桶限流（`binary_packet` 每秒上限 120 封包、`join_canvas` 每分鐘 20 次）；單一 `binary_packet` 上限收斂至 32MB（防止單包 100MB 耗盡記憶體 DoS），拒絕異常體積未認證封包。
  - **個人資料驗證（`auth.service.ts`）**：`displayName` 去除控制字元且限 1–40 字元；`avatarUrl` 僅接受 `null`、`https://...` 或 `data:image/(png|jpeg|webp);base64,...`（嚴禁 `svg+xml` 與 `javascript:`），長度上限 256 KB。
  - **JWT 過期與無感續期**：預設 `expiresIn: process.env.JWT_EXPIRES_IN || '30d'`，新增 `POST /api/auth/refresh` 供前端於剩餘 < 7 天時無感續期，並於 `apps/client/src/services/api.ts` 串接自動續期。
- [x] **0.3 全平台 WebGL Context Lost / Restored 完整無損自癒管線**
  - 目標檔案：`apps/client/src/components/CanvasWorkspace.tsx`、`apps/client/src/engine/LayerManager.ts`、`apps/client/src/engine/TileEngine.ts`、`apps/client/src/engine/TileAtlas.ts`、`apps/client/src/engine/MipmapView.ts`
  - 在 PixiJS `app.canvas` 監聽 `webglcontextlost`（呼叫 `event.preventDefault()`）與 `webglcontextrestored`。
  - **Lost**：立即安全中斷進行中筆觸與 rAF、釋放失效 PBO/Sync 物件，顯示四語系非破壞性復原遮罩，禁止髒寫入（並修補 `LayerManager.clearPreview`／`clearPreviewRegion` 於 `preview.gpu` 釋放後之空值防呆）。
  - **Restored**：重建 PixiJS Renderer / `TileAtlas` / Filter 管線（含 Layer Color、Layer Effects、Soft Proof LUT），優先從 `LayerManager` 既有 `coldTiles`/`cpu`/`cleanCache` 重新上傳可視區瓦片；若仍有進行中未回寫的遺失瓦片，則依模式分別由單機 `offlineStore.getSnapshot` 或多人 `ApiService.getSnapshot` + `getOpsSince` 補齊，確保單機與多人畫布皆無損復原。
- [x] **0.4 ZIP 炸彈與 Zip Slip 防禦、剪貼簿遷移 IndexedDB 與儲存空間配額保護**
  - 目標檔案：`apps/client/src/engine/zipSafeGuard.ts`（新增）、`apps/client/src/engine/ExternalProjectImporter.ts`、`apps/client/src/engine/LuminaProjectEngine.ts`、`apps/client/src/services/clipboardStore.ts`（新增）、`apps/client/src/components/CanvasWorkspace.tsx`、`apps/client/src/components/workspace/tools/useSelectionTools.ts`、`apps/client/src/services/offlineStore.ts`、`apps/client/tests/v16-phase0-zip-clipboard-quota.test.mts`（新增）
  - **ZIP 防禦**：解壓 `.lumina` / `.kra` 前驗證條目路徑不含 `..` 或絕對路徑、條目數 ≤ 10,000、單檔解壓 ≤ 256MB、總解壓 ≤ 1.5GB（受限／行動裝置 512MB），超限優雅中止並回報四語系錯誤訊息。
  - **剪貼簿遷移**：將 `CanvasWorkspace.tsx` 寫入 `localStorage` 的 Base64 點陣剪貼簿改為「記憶體熱快取 + IndexedDB（`lumina_clipboard_v1`）存 LZ4 壓縮瓦片」，徹底根治 5MB `QuotaExceededError` 與主執行緒同步卡頓。
  - **儲存配額監控**：`offlineStore.ts` 呼叫 `navigator.storage?.persist?.()` 與 `estimate?.()`；空間不足或捕獲 `QuotaExceededError` 時安全降級並於 UI 提示使用者。
- [x] **0.5 四語系補齊與全套驗證**
  - 補齊 `zh-TW` / `zh-CN` / `en-US` / `ja-JP` 錯誤提示與復原遮罩文字（2637 鍵 100% 覆蓋），擴充後端安全測試與前端單元測試，完成隔離式 Electron 煙霧測試 `apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs`。

#### 驗收標準
- `pnpm -r build`、`pnpm --filter @atelier/client build:electron` 全數通過。
- `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/ui-logic.check.ts`、`node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/i18n-coverage.check.ts` 通過。
- `pnpm --filter @atelier/server test` 全數通過（含新增 Rate Limit 429、CORS 憑證防反射、頭像 XSS/超長攔截、JWT refresh 與 Socket 封包上限測試）。
- 新增隔離式 Electron 煙霧測試 `apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs` 全過（`0 console errors, 0 page errors`；驗證 `WEBGL_lose_context` → `restoreContext` 畫布無損復原、未授權路徑降級另存保護、嚴格 CSP 下 QuickJS 插件沙盒正常執行與大選區 IndexedDB 剪貼簿複製貼上）。

#### 交接紀錄
- **狀態**：`已完成`（已推送至 `origin/main`）
- **相關提交**：
  - `cc4f905`：`security(electron): harden IPC sender checks, project path allowlist, sandbox, and strict CSP`（0.1）
  - `5afd742`：`security(server): harden CORS, rate limiting, profile validation, socket limits, and JWT refresh`（0.2）
  - `bab890c`：`fix(blend): align shared CPU and adjustment GLSL soft_light with W3C standard`（額外依使用者確認統一柔光 W3C 標準公式）
  - `cdf976c`：`feat(webgl): add lossless WebGL context lost/restored recovery pipeline`（0.3）
  - `c4009e2`：`security(storage): add ZIP bomb/slip guard, IndexedDB LZ4 clipboard, and storage quota protection`（0.4）
  - `c98d06c`：`test(phase0): add isolated Electron security & WebGL recovery smoke test and guard preview.gpu cleanup`（0.5）
- **實際驗證結果**（皆於最終修改 `c98d06c` 後實際執行通過）：
  - `pnpm -r build`：通過（`@atelier/shared`、`@atelier/client`、`@atelier/server` 全數建置成功）
  - `pnpm --filter @atelier/client build:electron`：通過（含內嵌伺服器封裝與嚴格 CSP 輸出）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/ui-logic.check.ts`：全套通過
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/i18n-coverage.check.ts`：四語系各 2637 鍵 100% 覆蓋率通過
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs --test apps/client/tests/v16-phase0-zip-clipboard-quota.test.mts`：9/9 通過
  - `pnpm --filter @atelier/server test`：全部 20 支伺服器自動化測試套件通過（含 `test-v16-phase0-security.ts`）
  - `node apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs`：隔離式 Electron 實測通過（`0 console errors, 0 page errors`；完整驗證嚴格 CSP 下 QuickJS 插件執行、IPC 未授權路徑降級另存保護、`WEBGL_lose_context` → `restoreContext` 畫布無損復原與視口保持、1200×1200 IndexedDB LZ4 剪貼簿與 Ctrl+C／Ctrl+V 複製貼上）
- **下一階段接續點**：Phase 1（記憶體防線、Worker 化架構瘦身與 `CanvasWorkspace` 渲染隔離）。

---

### Phase 1（P0 效能）：記憶體防線、Worker 化架構瘦身與渲染隔離
> **建議執行模式**：`/teamwork` 或 `/swarm`（1.1 記憶體上限、1.2 Worker 化、1.3 元件與引擎拆解可低衝突並行）
> **目標**：根治手機／平板大畫布 OOM、消除大檔開檔／填色主執行緒長任務，並解除 `CanvasWorkspace.tsx`（492KB）頂層整樹重渲染瓶頸。

#### 任務清單
- [x] **1.1 `ScopedUndoManager` 記憶體位元組上限（Byte Budget）與效能監控列**
  - 目標檔案：`packages/shared/src/types/tiles.ts`、`apps/client/src/engine/ScopedUndoManager.ts`、`apps/client/src/engine/gpuProfile.ts`、`apps/client/src/services/performanceSettings.ts`（新增）、`apps/client/src/components/workspace/PerformanceStatusBar.tsx`（新增）、`apps/client/src/components/SettingsModal.tsx`、`apps/client/src/components/CanvasWorkspace.tsx`、`apps/client/src/engine/LayerManager.ts`、四語系檔、`apps/client/tests/v16-phase1-undo-budget.test.mts`（新增）
  - 為 `ScopedUndoOp` 計算 `estimatedBytes`；依裝置記憶體動態設定上限（受限裝置 128MB／平板 256MB／桌面 768MB，支援設定 256MB–2GB）。
  - 新增 `trimToByteBudget(targetBytes)` 與 `emergencyTrim(ratio)`（保留最近至少 5 步，其餘釋放記憶體），並串接全域 `lumina-memory-pressure` 事件。
  - 於設定視窗效能頁與可選狀態列顯示即時「GPU Tile VRAM / Undo 記憶體 / 儲存空間」指標。
- [x] **1.2 核心重運算 Worker 化（`project-io.worker.ts` & `geometry-fill.worker.ts`）**
  - 目標檔案：`apps/client/src/workers/project-io.worker.ts`（新增）、`apps/client/src/engine/projectIoWorkerCore.ts`（新增）、`apps/client/src/engine/projectIoWorkerClient.ts`（新增）、`apps/client/src/workers/geometry-fill.worker.ts`（新增）、`apps/client/src/engine/geometryFillWorkerCore.ts`（新增）、`apps/client/src/engine/geometryFillWorkerClient.ts`（新增）、`apps/client/src/vite-env.d.ts`（新增）、`ExternalProjectImporter.ts`、`LuminaProjectEngine.ts`、`ExportEngine.ts`、`psdTileDecoder.ts`、`psdTileExporter.ts`、`useFillTools.ts`、`PuppetWarpEngine.ts`、`PuppetWarpOverlay.tsx`、`apps/client/tests/v16-phase1-workers.test.mts`（新增）
  - 基於 `238eacc` 已完成的瓦片串流與緊密獨立緩衝區架構，將 `.lumina`（`ltiles-v1` LZ4）、`.psd`（`psdTileDecoder` / `psdTileExporter`）、`.kra`（`kraDecoder` / `kraEncoder`）搬入背景 Worker，以 `ArrayBuffer` Transferable 零拷貝傳輸並支援取消訊號（`AbortSignal`），並以按需 inline Blob Worker 相容 Electron `file://` 沙盒與 `worker-src 'self' blob:` CSP（未退回全幅畫布編解碼）。
  - 將大範圍（> 1024×1024 px）油漆桶、圍住塗抹、間隙填充筆與操控變形網格計算移至 `geometry-fill.worker.ts`（小區域維持主執行緒直跑以保極低延遲）。
- [x] **1.3 `CanvasWorkspace.tsx` 高頻狀態切片與 `LayerManager.ts` 模組拆解**
  - 目標檔案：`apps/client/src/components/workspace/workspaceRuntimeStore.ts`（新增）、`apps/client/src/components/workspace/PerformanceStatusBar.tsx`、`apps/client/src/components/CanvasWorkspace.tsx`、`apps/client/src/App.tsx`、`LayerPanel.tsx`、`BrushEnginePanel.tsx`、`ColorWheelStudio.tsx`、`AnimationTimelineBar.tsx`、`UserListPanel.tsx`、`OpLogPanel.tsx`、`apps/client/src/engine/LayerManager.ts`、`apps/client/src/engine/LayerThumbnailService.ts`（新增）、`apps/client/src/engine/LayerContextRecovery.ts`（新增）、`apps/client/tests/v16-phase1-runtime-store-recovery.test.mts`（新增）
  - 使用 `useSyncExternalStore` 抽出高頻狀態（`animFrame`、`animPlaying`、`cursorTelemetry`、`saveProgress`、`memoryStats`），搭配關鍵子面板 `React.memo` 穩定化，大幅降低畫筆繪製與動畫播放期間的 DOM reconciliation。
  - 將 `LayerManager.ts` 依職責拆分出縮圖服務（`LayerThumbnailService.ts`）與 WebGL Context 復原模組（`LayerContextRecovery.ts`），維持 100% 公開 API 向後相容。

#### 驗收標準
- `pnpm -r build`、`ui-logic.check.ts`、`i18n-coverage.check.ts`、`@atelier/server test` 全數通過。
- 新增單元測試驗證 Undo Byte Budget 精準裁切與 `emergencyTrim`、Worker 編解碼與大面積填色結果與同步版本逐像素一致。
- 隔離式 Electron 實測驗證 5100×8500 大檔開檔／存檔與間隙填充期間 UI 進度條流暢可操作且無長凍結。

#### 交接紀錄
- **狀態**：`已完成`（已推送至 `origin/main`）
- **相關提交**：
  - `9c8ad3c`：`feat(perf): add ScopedUndoManager byte budget, memory pressure trim, and performance monitor UI`（1.1）
  - `1ab5194`：`feat(perf): offload project IO and large-area fill/puppet warp to Web Workers`（1.2）
  - `e2a3adc`：`refactor(perf): isolate CanvasWorkspace runtime slices, memoize panels, and split LayerManager services`（1.3）
  - `c37d46c`：`fix(workers): load inline blob workers on Electron file:// origin and add Phase 1 5100x8500 smoke test`（Electron 沙盒 inline Blob Worker 適配與 5100×8500 隔離實測）
- **實際驗證結果**（皆於最終修改 `c37d46c` 後實際執行通過）：
  - `pnpm -r build`：通過（`@atelier/shared`、`@atelier/client`、`@atelier/server` 全數建置成功）
  - `pnpm --filter @atelier/client build:electron`：通過（含內嵌伺服器封裝與 inline Blob Worker 產出）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs --test apps/client/tests/v16-phase1-undo-budget.test.mts apps/client/tests/v16-phase1-workers.test.mts apps/client/tests/v16-phase1-runtime-store-recovery.test.mts`：11/11 通過（涵蓋動態裝置上限 128MB/256MB/768MB、`trimToByteBudget`、`emergencyTrim` 保底 5 步、`.lumina` `ltiles-v1`／`.psd`／`.kra` Worker 逐位元組與逐像素一致性、`> 1024×1024` 門檻路由與 `AbortSignal` 取消、油漆桶／圍住塗抹／間隙填充／操控變形逐像素一致、`WorkspaceRuntimeStore` 切片隔離與 `LayerContextRecovery`）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/i18n-coverage.check.ts`：四語系各 2664 鍵 100% 覆蓋率通過
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/ui-logic.check.ts`：全套通過
  - `pnpm --filter @atelier/server test`：全部 20 支伺服器自動化測試套件通過
  - `node apps/client/scripts/v16-phase1-perf-workers-electron-smoke.check.cjs`：隔離式 Electron 5100×8500 實測通過（`0 console errors, 0 page errors`；驗證效能設定分頁、`lumina-memory-pressure` 釋放與底部效能監控列、`> 1024×1024 px` 間隙填充筆於真實 `geometry-fill.worker` 執行 `maxGap=34ms / frames=23`、5100×8500 `.lumina` `ltiles-v1` 經真實 `project-io.worker` 存檔 `57972B / maxGap=17ms` 與重新開檔像素無損 `maxGap=50ms`）
  - `node apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs`：隔離式 Electron 回歸測試通過（`0 console errors, 0 page errors`；確認 `LayerContextRecovery.ts` 拆解後 WebGL 斷線自癒與 CSP／QuickJS／IndexedDB 剪貼簿全數無回歸）
- **下一階段接續點**：Phase 2（行動端與觸控大躍進：Android 原生層零阻塞串流存檔與防誤觸、120Hz 高頻採樣＋筆觸預測＋智慧防誤觸、ColorDrop 拖色調容差、滑桿記憶刻度與行動端純粹模式）。

---

### Phase 2（P0 行動端）：行動端與觸控大躍進（Android 原生升級 + Procreate 級手感）
> **建議執行模式**：`/teamwork`（Android Java 原生層、Pointer/Stroke 低延遲管線、觸控 UI/ColorDrop 可並行推進）
> **目標**：徹底根治 Android 大檔存檔凍結 ANR、導入 120Hz 高頻採樣＋筆觸預測＋智慧手掌防誤觸，並落地 Procreate 級 ColorDrop 拖色調容差、滑桿記憶刻度與行動端純粹模式。

#### 任務清單
- [x] **2.1 Android 原生層重構（零阻塞本機串流存檔、網段安全、原生防誤觸與記憶體事件）**
  - 目標檔案：`apps/client/android/AndroidManifest.xml`、`apps/client/android/res/xml/network_security_config.xml`（新增）、`apps/client/android/src/com/luminadrift/paint/MainActivity.java`、`ProjectFiles.java`、`LuminaWebView.java`（新增）、`apps/client/android/android-bridge.js`
  - **廢除同步 `window.prompt()` 32KB Base64 傳輸**：改於 Java 啟動僅綁定 `127.0.0.1:0` 的輕量本機串流接收端，搭配隨機 256-bit `X-Lumina-Bridge-Token`；前端 `fetch` 直接串流傳送 `Blob`（零 Base64、零主執行緒阻塞），再由 SAF 非同步寫入目標 Uri 並回報進度。
  - **原生手掌防誤觸（`LuminaWebView.java`）**：攔截 `MotionEvent.TOOL_TYPE_PALM` 與觸控筆活動 500ms 內大接觸面單指誤觸（保留 2/3/4 指手勢）。
  - **安全與生命週期**：啟用 `android:largeHeap="true"` 與 `network_security_config.xml`（僅區網／Tailscale／localhost 允許 HTTP，公網強制 HTTPS）；將 `MIXED_CONTENT_ALWAYS_ALLOW` 收斂為 `MIXED_CONTENT_COMPATIBILITY_MODE`；實作 `onTrimMemory` 通知前端釋放快取與 `onPause` 暫停動畫並 flush 離線儲存。
- [x] **2.2 高頻採樣（`getCoalescedEvents`）、筆觸預測疊層（`getPredictedEvents`）與跨平台智慧防誤觸**
  - 目標檔案：`apps/client/src/components/workspace/tools/useCanvasPointer.ts`、`apps/client/src/engine/StrokePipeline.ts`、`apps/client/src/engine/BrushRenderer.ts`、`apps/client/src/engine/touchGestures.ts`
  - 確認行動端與觸控筆事件皆完整走既有 [tabletInput.ts](../apps/client/src/engine/tabletInput.ts) 的 `getCoalescedEvents()` 高頻採樣管線（不重複造輪子），保留所有幀間壓力／傾斜／旋轉點。
  - 於 PixiJS 建立輕量 `predictedStrokeContainer` 繪製 `getPredictedEvents()`（最多前 2 點），下一幀即清空重繪（不汙染真實瓦片與多人封包），並於設定提供開關。
  - `touchGestures.ts` 升級 `palmRejectionMode: 'off' | 'smart' | 'stylus-only'`（相容舊設定遷移）：觸控筆懸浮／落筆後 650ms 內智慧忽略單指繪圖與 `width/height > 38px` 大面積接觸。
- [x] **2.3 Procreate 級互動：ColorDrop 拖色填滿＋滑動調容差、滑桿記憶刻度與「純粹模式」**
  - 目標檔案：`apps/client/src/components/workspace/ColorDropController.ts`（新增）、`apps/client/src/components/workspace/TouchCanvasChrome.tsx`、`apps/client/src/components/workspace/BrushSideSliders.tsx`、`apps/client/src/components/ColorWheelStudio.tsx`
  - **ColorDrop**：從色球拖曳色塊至畫布放開即填色；停留 > 350ms 不鬆手即進入即時填色預覽與頂部「容差閾值條（0%–100%）」，左右滑動即時調容差、鬆手提交單步 Undo 與多人同步。
  - **滑桿記憶刻度（Bookmarks）**：筆刷大小與不透明度側邊滑桿支援釘選最多 4 組常用值（持久化至 `localStorage`），輕點即跳轉。
  - **行動端純粹模式（Simple Mode）與慣用手翻轉**：一鍵切換「專業模式 ↔ 純粹模式」（畫布可視面積 > 90%）與左右手側邊滑桿翻轉。

#### 驗收標準
- Android Gradle / `scripts/package-android.mjs` 編譯打包無錯誤，驗證本機串流存檔零 `prompt()` 阻塞。
- 前端單元測試涵蓋 Coalesced/Predicted 點過濾、Smart Palm Rejection 狀態機、ColorDrop 容差計算與滑桿記憶點持久化。
- 隔離式 Electron（模擬行動／觸控裝置）實測 `v16-phase2-mobile-touch-colordrop-electron-smoke.check.cjs` 全過，四語系 100% 覆蓋。

#### 交接紀錄
- **狀態**：`已完成`（已推送至 `origin/main`）
- **相關提交**：
  - `a892859`：`feat(android): stream saves over a token-guarded loopback bridge and add native palm rejection`（2.1）
  - `acc06be`：`feat(input): add predicted stroke overlay and smart palm rejection for touch and stylus`（2.2）
  - `d48022f`：`feat(touch): add ColorDrop fill with live threshold, slider bookmarks and mobile Simple Mode`（2.3）
  - `5fba595`：`test(phase2): add isolated Electron smoke test for prediction, palm rejection, ColorDrop and Simple Mode`
- **實作要點與規格差異說明**：
  - 2.1：`LocalBridgeServer.java` 只綁 `127.0.0.1:0`、256-bit 權杖、僅允許 `https://appassets.androidplatform.net` 的 CORS／PNA 預檢與 Host 檢查；`android-bridge.js` 以 `fetch(Blob)` 串流，`ProjectFiles.java` 先暫存於私有快取再由獨立執行緒寫入 SAF Uri（傳輸中斷不會截斷原檔），`receive`／`write` 兩段進度寫入 `workspaceRuntimeStore.setSaveProgress`；`storage`／`close` 改走同源 `/__lumina/bridge/*` 端點，App 端已無任何 `prompt()`。`LuminaWebView` + `PalmRejectionFilter` 原生攔截 `TOOL_TYPE_PALM` 與觸控筆 500ms 內 >38dp 單指接觸，2/3/4 指手勢保留，改寫事件保留全部 coalesced 歷史點。`onTrimMemory`／`onLowMemory` → `lumina-memory-pressure`；`onPause` → `lumina-app-pause`（暫停動畫播放、flush 離線儲存）+ `pagehide`。
  - 網段安全：Network Security Config 只能比對主機名稱、無法表達 IP 網段，而區網伺服器通常以 IP 連線，因此 NSC 層允許明文並僅信任系統 CA，「僅區網／Tailscale／localhost 可用 HTTP、公網強制 HTTPS」由 `NetworkPolicy.java`（`shouldInterceptRequest` 對公網 HTTP 回 403）與 `android-bridge.js`（fetch／XHR／WebSocket 防護）落實。混合內容預設 `MIXED_CONTENT_COMPATIBILITY_MODE`；首次連到經驗證的區網／Tailscale HTTP 伺服器時才由 `/__lumina/bridge/network` 切換為允許（否則現有區網連線會全部被擋）。
  - 2.2：觸控與觸控筆皆沿用 `tabletInput.ts` 的 `getCoalescedEvents()`／`pointerrawupdate`；`predictedStroke.ts` 的 `predictedStrokeContainer` 只畫最多 2 個預測點、下一幀清除，不寫入瓦片、復原或多人封包，橡皮擦／穩定器 >3／尺規吸附／無縫拼接時停用。`palmRejectionMode` 預設 `smart`，舊 `singleFingerMode: 'ignore'` 自動遷移為 `stylus-only`。
  - 2.3：ColorDrop 共用油漆桶遮罩計算（大畫布沿用分塊／`geometry-fill.worker`），按住 >350ms 顯示即時預覽與頂部容差條，鬆手才提交一步復原並同步房間；滑桿記憶刻度每滑桿最多 4 個（`atelier_slider_bookmarks_v1`）；純粹模式隱藏工具選項列、工具島、視圖工具列、時間軸與 App 頂列。
- **實際驗證結果**（皆於最終修改 `5fba595` 後實際執行通過）：
  - `pnpm -r build`：通過；`pnpm --filter @atelier/client build:electron`：通過（含內嵌伺服器封裝）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/i18n-coverage.check.ts`：四語系各 2685 鍵 100% 對齊（Phase 1 為 2664 鍵）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/ui-logic.check.ts`：全套通過
  - `pnpm --filter @atelier/server test`：20 支伺服器測試全數通過
  - 新增前端單元測試：`v16-phase2-android-bridge.test.mts` 6/6（含 JDK 自我測試 108 項、JS 橋接以真實 `fetch` 串流 3 MiB Blob 到 Java `LocalBridgeServer` 位元組一致、零 `prompt()`）、`v16-phase2-input-palm.test.mts` 13/13（Coalesced/Predicted 過濾、疊層幀生命週期、預測不汙染瓦片與預覽封包、Smart Palm Rejection 狀態機與舊設定遷移）、`v16-phase2-colordrop-bookmarks.test.mts` 10/10（ColorDrop 狀態機與容差換算、記憶刻度持久化、純粹模式／左右手偏好）
  - 全部前端單元測試 `apps/client/tests/*.test.mts`（26 檔）：200 項中 188 通過、12 失敗；這 12 項（LayerManager 圖集／導覽器、index.css 主題、MipmapView 契約、D3 原始碼契約、offset workspace 縮放）在基準點 `0848162` 以同名失敗（當時 171 項中 17 失敗），屬既有問題、非本階段造成；另 `tablet-continuity.test.mts` 的 5 項既有失敗（測試假視埠缺 `getState`）已於 `acc06be` 修正。
  - Android：本機 JDK（Zulu 26）＋ Android SDK（android-36、build-tools 36.0.0）下 `node scripts/package-android.mjs <暫存輸出> apps/client/dist` 打包、簽章與 `apksigner verify` 通過，`aapt2 dump` 確認 `largeHeap=true` 與 `networkSecurityConfig` 已編入。另以暫存腳本加 `--debug-mode` 打包測試版，於唯讀模式 Android 16 模擬器（WebView 133）端到端實測 21/21：HTTPS 頁面 fetch 回環埠（CORS／PNA）、錯誤權杖 401、相容模式在解鎖前擋下區網 HTTP、解鎖後可連、公網 HTTP／ws 被擋、`onTrimMemory`／`onPause`／`onResume` 事件、SAF 存檔 3 MiB SHA-256 一致、進度轉發、既有 Uri 免選檔覆寫並截斷、零 `prompt()`、0 page errors。`TOOL_TYPE_PALM` 無法以 adb 注入，手掌過濾由 JDK 單元測試涵蓋。
  - `node apps/client/scripts/v16-phase2-mobile-touch-colordrop-electron-smoke.check.cjs`：隔離式 Electron 9 項通過（`0 console errors, 0 page errors`；設定頁、預測疊層、桌面滑鼠 ColorDrop 13%→63% 閾值與單步復原、桌面記憶刻度、手機版左右手翻轉與島嶼記憶刻度、純粹模式 390×844 畫布可視 91.4%、手指 ColorDrop、觸控智慧防誤觸與雙指復原）。Electron 以 CDP 合成的滑鼠事件不帶瀏覽器預測點，測試改以 `PointerEvent.getPredictedEvents` 注入固定預測點驗證同一條管線。
  - `node apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs`、`node apps/client/scripts/v16-phase1-perf-workers-electron-smoke.check.cjs`：回歸通過（皆 `0 console errors, 0 page errors`；Phase 1 間隙填充 `maxGap=35ms`、5100×8500 存檔 `maxGap=20ms`、重新開檔 `maxGap=65ms`）。
- **下一階段接續點**：Phase 3（圖層搜尋多維篩選、同畫布獨立檢視窗 New View、可視化歷史面板與 Dock 工作區預設集）。

---

### Phase 3（P1 效率 UI）：繪師高頻工作流三大件
> **建議執行模式**：`/teamwork`（圖層篩選、New View 面板、歷史面板與工作區預設集完全模組化）
> **目標**：大幅提升大專案（90+ 圖層）與日常完稿效率，補齊 CSP／Krita／Photoshop 繪師最常用的三大核心面板。

#### 任務清單
- [x] **3.1 圖層面板搜尋與多維篩選列（對齊 CSP）**
  - 目標檔案：`apps/client/src/components/workspace/layerFilterUtils.ts`（新增）、`apps/client/src/components/LayerPanel.tsx`
  - 頂部可折疊搜尋列（`Ctrl+Shift+F`）：支援關鍵字模糊搜尋（自動展開命中資料夾路徑）、多維篩選膠囊（僅可見／圖層類型／CSP 8 種標籤色／草稿染色／圖層效果／參照層／多人模式「僅我的圖層」），顯示匹配計數與一鍵清除；篩選中安全鎖定跨層拖曳重排。
- [x] **3.2 同畫布即時同步檢視窗（New View / 灰階明度檢查窗）**
  - 目標檔案：`apps/client/src/components/CanvasMirrorViewPanel.tsx`（新增）、`apps/client/src/components/workspace/dockStore.ts`、`panelIcons.tsx`、`LayerManager.ts`
  - 註冊新 Dock 面板 `mirrorView`（支援停靠、懸浮、縮小球，`dockStore` 平滑遷移 `v5 → v6`）。
  - 採節流低解析代理合成（15–20fps，零重複重跑 Pixi 場景），支援獨立縮放／平移、**一鍵水平翻轉**、**一鍵 Rec.709 灰階明度檢查**、切換用紙與輔助線；純本機視圖不佔多人頻寬。
- [x] **3.3 可視化歷史紀錄面板（History Panel）與 Dock 工作區佈局預設集**
  - 目標檔案：`apps/client/src/components/HistoryPanel.tsx`（新增）、`apps/client/src/engine/ScopedUndoManager.ts`、`apps/client/src/components/WorkspacePresetsMenu.tsx`（新增）、`apps/client/src/components/workspace/dockStore.ts`
  - `ScopedUndoOp` 擴充四語系動作標籤（`labelKey`）、時間戳、目標圖層名與 `estimatedBytes`；`HistoryPanel` 支援視覺化時間線一鍵多步跳轉（Undo/Redo）與底部記憶體佔用顯示。
  - `dockStore.ts` 新增 4 套內建工作區預設集（插畫標準／漫畫分鏡／逐格動畫／多人繪茶），並支援儲存自訂預設、還原預設與 `.lumina-workspace.json` 匯出入。

#### 驗收標準
- 單元測試涵蓋圖層多維篩選、New View 灰階計算、`dockStore` `v5 → v6` 遷移與工作區匯出入、HistoryPanel 跳步一致性。
- 四語系 100% 覆蓋；隔離式 Electron 實測驗證 3 大面板與多工作區切換零報錯。

#### 交接紀錄
- **狀態**：`已完成`（已推送至 `origin/main`）
- **執行方式**：依使用者指示，本階段未派工給 Codex CLI，由主代理規劃後直接實作。
- **相關提交**：
  - `de08b53`：`feat(layers): add a collapsible layer search bar with fuzzy match and multi-filter chips`（3.1）
  - `af26e84`：`feat(view): add the local Mirror View panel sharing the navigator's low-res proxy`（3.2）
  - `72a8eb4`：`feat(workspace): add the visual History panel and dock workspace presets`（3.3）
  - `cbe0eca`：`style(layers): show the layer-type filter chips as icons to keep the search bar short`（3.1 目視後的版面修整）
  - `3d51afb`：`test(phase3): add isolated Electron smoke test for layer search, Mirror View, History and workspaces`
- **實作要點與規格差異說明**：
  - 3.1：`layerFilterUtils.ts` 為純邏輯（NFKC 正規化、字元依序即符合、多關鍵字皆須命中）；篩選膠囊之間為 AND，類型與標籤色內部為 OR。「8 種標籤色」即現有的 `CSP_PALETTE_COLOR_PRESETS` 面板標籤色；「草稿染色」採有效圖層顏色（含資料夾繼承）；「效果」不計調整圖層；「僅我的」只在多人房間出現。命中圖層的資料夾路徑以「顯示層級強制展開」呈現（不改使用者的摺疊狀態），按 Enter 或點選命中列時才把路徑真正展開。收起搜尋列會一併清除篩選（避免隱藏的篩選讓列表少列）。篩選期間 HTML5 拖曳、觸控把手與放下動作都鎖住。快捷鍵 `action_layer_search`（`Ctrl+Shift+F`）；在搜尋欄內也能用同一快捷鍵收起。
  - 3.2：面板名稱為「同步檢視窗／Mirror View」。不另建 Pixi 場景：`LayerManager.renderNavigatorPreview` 的快取依用紙模式分槽（`asIs`／`on`／`off`），並新增 `retainPreviewResolution()`，面板開啟時代理圖以 512 px 建一次、導覽器改從同一份快取縮小取用；只在可見合成版本變動時刷新，節流 60 ms（約 16.7 fps）。縮放、平移、翻轉與輔助線只重畫 2D 畫面。Rec.709 灰階採線性光亮度（sRGB → 線性 → 0.2126/0.7152/0.0722 → 再編碼），純紅＝127、純藍＝76。「用紙」為面板本地開關（關閉時以獨立快取槽渲染無紙版本並畫棋盤格）；「輔助線」為三分線＋中心線構圖線。偏好存於 `atelier_mirror_view_v1`，不送任何多人封包。`dockStore` v6：`mirrorView` 面板，v5 版面連同縮成小球的狀態平滑保留（舊程式碼只有同版號才保留 floatGroups）。快捷鍵 `Alt+Shift+M`。
  - 3.3：`ScopedUndoOp` 新增 `labelKey`、`layerName`（時間戳與 `estimatedBytes` 沿用既有欄位並在 `push` 時補齊）；16 種動作標籤由 op 內容推導、四語系翻譯。`ScopedUndoManager` 新增 `subscribe`／`getRevision`／`getHistorySnapshot`（只列本人步驟、groupId 連續段算一步、重做清單以下一步為首）。跳步逐步執行，每步把預期的步驟 id 傳給 `undoGroup`／`redoGroup`，遇到已無權限的步驟就停下，不會跳過它去復原更早的步驟，堆疊順序不變。歷史面板快捷鍵為 `Alt+Shift+H`，id 為 `action_studio_history_panel`（`action_studio_history` 已是「時光膠囊」的 Ctrl+Shift+H）。工作區：4 套內建（插畫標準、漫畫分鏡、逐格動畫〔套用時開啟時間軸〕、多人繪茶），套用時保留使用者的工具列左右側與滑桿寬度；自訂預設最多 20 套、同名覆蓋，存於 `atelier_workspace_presets_v1`；`.lumina-workspace.json`（`format`／`version: 1`／`uiScale`／`layout`，上限 256 KB）匯入時逐欄清理（未知面板與鍵、`__proto__` 類鍵丟棄、數值夾限、`desktopMode` 一律沿用本機），匯入後自動套用。管理介面為 `AtelierModal`，也可從「視窗」選單一鍵切換。
  - 四語系新增 `layerSearch`、`mirrorView`、`workspacePresets`、`history` 段落與 `dock.panelNames` 兩鍵，說明中心新增 4 個主題；開關都有 OverlayPresence／流光掃線動畫。
- **實際驗證結果**（皆於最後一次程式修改 `3d51afb` 後實際執行通過）：
  - `pnpm -r build`：通過；`pnpm --filter @atelier/client build:electron`：通過（含內嵌伺服器封裝）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/i18n-coverage.check.ts`：四語系各 2804 鍵 100% 對齊（Phase 2 為 2685 鍵）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/ui-logic.check.ts`：全套通過（`dock-pill.checks.ts` 依 v6 更新面板清單與 v4 遷移後的版號）
  - `pnpm --filter @atelier/server test`：20 支伺服器測試全數通過
  - 全部前端單元測試 `apps/client/tests/*.test.mts`（29 檔）：231/231 通過；新增 `v16-phase3-layer-filter.test.mts` 11/11（模糊搜尋、各膠囊、AND／OR 組合、資料夾路徑、拖曳鎖原始碼契約）、`v16-phase3-mirror-view.test.mts` 8/8（Rec.709 灰階、15–20 fps 節流、視圖變換與翻轉、輔助線、偏好、dockStore v5→v6 遷移、導覽器與 New View 共用一次渲染與無紙分槽）、`v16-phase3-history-workspace.test.mts` 12/12（labelKey／圖層名／時間戳、快照分組、跳步雙向一致與遇到無權限步驟不越過、快捷鍵 id 唯一、4 套內建、自訂預設、匯出入與惡意檔案清理）
  - `node apps/client/scripts/v16-phase3-efficiency-ui-electron-smoke.check.cjs`：隔離式 Electron 17 項通過（`0 console errors, 0 page errors`）：圖層搜尋（`Ctrl+Shift+F`、模糊「inkln」命中 1/5 並展開摺疊資料夾、類型／可見／參照膠囊、拖曳鎖、Enter、清除、收起動畫）；同步檢視窗（代理圖 512×384、即時像素、翻轉不動主畫面、灰階紅＝127、無紙棋盤格、連續編輯 1.57 秒 24 次刷新＝15.3 fps、同期間代理圖渲染 28 次〔導覽器同時開啟〕、縮放／平移／翻轉／輔助線 0 次 Pixi 渲染、停靠／懸浮／縮球）；歷史（4 筆真實筆劃、一鍵跳回 2 步與重做並以像素確認、Ctrl+Z／Ctrl+Y 同步、記憶體 86 KB / 768 MB）；工作區（視窗選單切換逐格動畫與多人繪茶、儲存／套用／刪除自訂、匯出 `.lumina-workspace.json`、匯入並套用、錯誤檔被拒、還原預設）；日文 1024×700 下搜尋列、檢視窗工具列、歷史底部與工作區對話框均無裁切。
  - `node apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs`、`v16-phase1-perf-workers-electron-smoke.check.cjs`、`v16-phase2-mobile-touch-colordrop-electron-smoke.check.cjs`：回歸通過（皆 `0 console errors, 0 page errors`；Phase 1 間隙填充 `maxGap=45ms`、5100×8500 存檔 `maxGap=20ms`、重新開檔 `maxGap=70ms`；Phase 2 共 9 項）。
  - 未涵蓋：「僅我的」膠囊只有單元測試（未做多人房間實測）；新面板在觸控／手機抽屜模式的開啟未做 Electron 實測；本階段未重跑 Android 模擬器。
- **下一階段接續點**：Phase 4（起收筆收尖與後修正、非破壞性用紙紋理、色域遮罩與即時直方圖、濾鏡分屏、作品保護匯出）。

---

### Phase 4（P1 手感／調色）：筆觸手感與視覺專業化
> **建議執行模式**：`/teamwork`
> **目標**：補齊 SAI／CSP／Krita／Photoshop 標竿級手繪筆感、紙紋肌理、專業調色輔助與社群發布作品保護能力。

#### 任務清單
- [x] **4.1 筆刷「起收筆自動收尖（Start/End Taper）」與「筆劃後修正（Post-Correction）」**
  - 目標檔案：`packages/shared/src/brush/brush-dynamics.ts`、`packages/shared/src/brush/stabilizer.ts`、`apps/client/src/workers/stroke.worker.ts`、`apps/client/src/components/BrushEnginePanel.tsx`
  - 新增 `taperStartPx`、`taperEndPx`、`taperMinSizeRatio`、`taperOpacity` 與 `postCorrection (0–10)`；落筆結束時對點串執行可調平滑重採樣並經 ping-pong 預覽緩衝無損重繪提交。
- [x] **4.2 非破壞性「用紙紋理質感（Canvas Paper Texture）」系統**
  - 目標檔案：`packages/shared/src/types/canvas.ts`、`apps/client/src/engine/paperTexture.ts`（新增）、`LayerManager.ts`、`ExportEngine.ts`、`LayerPanel.tsx`
  - 內建 6 種程式化無縫 256×256 紙紋（冷壓水彩紙／細紋素描紙／粗麻畫布／和紙纖維／牛皮紙／網點紙基），於底部「用紙」彈窗控制紋理、縮放（25%–400%）、強度（0%–100%）與混合模式，非破壞性渲染並支援匯出烘焙。
- [x] **4.3 色域遮罩（Gamut Mask）、色階／曲線即時直方圖與濾鏡分屏拉桿**
  - 目標檔案：`apps/client/src/engine/color/gamutMask.ts`（新增）、`ColorWheelStudio.tsx`、`AdjustmentLayerDialog.tsx`、`ColorCurvesModal.tsx`、`LayerFilterDialog.tsx`
  - HSV 色輪疊加可旋轉多邊形色域遮罩（含互補／類比／三元組／氣氛主色預設與取色吸附開關）。
  - 色階與曲線彈窗即時繪製 Luminance / R / G / B 256-bin 直方圖（耗時 < 3ms）。
  - 濾鏡預覽新增可拖曳「處理前｜處理後」分屏對比拉桿。
- [x] **4.4 作品保護匯出：自訂浮水印與抗 AI 微擾（Noise Shield）**
  - 目標檔案：`apps/client/src/engine/exportWatermark.ts`（新增）、`apps/client/src/components/ExportModal.tsx`、`apps/client/src/engine/ExportEngine.ts`
  - 匯出影像支援文字／PNG 簽名浮水印（單角或斜向平鋪、角度／不透明度可調與預設保存）及可調強度（低／中／高）高頻微擾保護雜訊。

#### 驗收標準
- `@atelier/shared` 與 `@atelier/client` 單元測試涵蓋 Taper 曲線、Post-Correction 座標收斂、無縫紙紋生成、色域遮罩點吸附、256-bin 直方圖統計與浮水印合成。
- 四語系 100% 覆蓋；隔離式 Electron 實測全數通過。

#### 交接紀錄
- **狀態**：`已完成`（已推送至 `origin/main`）
- **執行方式**：依使用者指示，本階段未派工給 Codex CLI，由主代理規劃後直接實作。
- **相關提交**：
  - `82990f3`：`feat(brush): add start/end taper and post-correction redrawn from the ping-pong before-state`（4.1）
  - `3c7b9c7`：`feat(paper): add a non-destructive paper texture overlay with six seamless grains and export baking`（4.2）
  - `a040944`：`feat(color): add a rotatable gamut mask, live 256-bin channel histograms and a before/after filter split`（4.3）
  - `3ebc69a`：`feat(export): add text / PNG watermarks with presets and a three-level AI noise shield`（4.4）
  - `5f62dc8`：`test(phase4): add isolated Electron smoke test for taper, paper texture, gamut mask, histograms, split and protection`
- **實作要點與規格差異說明**：
  - 4.1：原本只有手機「手指繪圖模擬感壓」會依速度產生類似收尖的壓力，滑鼠與電腦端沒有；本階段改成與壓力無關、以路徑長度計算的收尖，滑鼠、手指、觸控筆都適用（模擬感壓仍可同時使用）。shared 新增 `StrokeTaperConfig`（`taperStartPx`／`taperEndPx`／`taperMinSizeRatio`／`taperOpacity`，緩出曲線）、`applyPostCorrection`（0–10，σ＝1.8 px × 等級的前瞻高斯平滑，兩端固定、等速直線不變）與 `resolveStrokeFinishing`。筆劃引擎在每個筆尖依路徑距離縮放，間距跟著變小、尖端不斷珠；起筆即時套用，收筆在放開筆後重畫時套用。`StrokePipeline` 記錄送進引擎的原始點，收筆時先後修正、量路徑長度，再 `revertToPingPong` 後重畫並一次提交（一個復原步驟），重畫不再重送房間預覽，原筆畫碰過的圖塊一併進 op。依使用者要求加了總開關（筆刷引擎面板「收尖與後修正」，預設關閉），收尖與後修正共用這個開關；橡皮擦、無縫拼接、接觸中斷的筆畫不重畫，尺規吸附時只收尖不修正。
  - 4.2：6 種程式化 256×256 灰階紙紋（冷壓水彩紙、細紋素描紙、粗麻畫布、和紙纖維、牛皮紙、網點紙基），以週期性雜訊生成、接縫無縫；混合模式提供色彩增值／覆蓋／柔光／線性加深（W3C 公式），縮放 25%–400%、強度 0%–100%。紙紋放在 LayerManager 自己的容器、掛在畫面 `rootContainer` 之上，不在圖層合成裡，所以取色、縮圖、導覽器、同步檢視窗與一般匯出都讀不到它（規格差異：導覽器與同步檢視窗不顯示紙紋）。設定依共通紀律第 5 條只存本機（`atelier_paper_texture_v1`，依畫布分開，最多 64 張），不送房間。控制放在圖層面板底部「用紙」彈窗；PNG／透明 PNG／JPEG／WebP 匯出可烘焙（分段處理大圖），PSD／KRA 等分層格式不烘焙。
  - 4.3：色域遮罩有 5 種預設（規格的互補、類比、三元組、氣氛主色，另加分割互補）、0–359° 旋轉、取色吸附（預設開）；在方塊／三角內拖曳只夾飽和度、色相不跳，點色環才做 2D 最近點吸附。色輪外框是圓形裁切，角落放不下多邊形，所以改成色環依可用飽和度調暗、方塊／三角把不可用的飽和度調暗，控制區另放色相／飽和度小地圖顯示多邊形。直方圖：圖層取樣最多 65,536 個上色像素，L／R／G／B 四個 256-bin 直方圖隨設定經 LUT 即時重算（長條＝原圖，線＝套用後），用在色階濾鏡、色階／曲線調整圖層與色調曲線視窗。濾鏡分屏：預覽精靈遮到線的右側、左側疊未處理的像素，三條預覽路徑（一般圖層、新圖層、大畫布縮圖疊層）都適用；可拖曳把手或用方向鍵／Home／End 移動，開關在濾鏡視窗與曲線視窗，只記住開關、線每次從中間開始。
  - 4.4：文字或 PNG 簽名（≤ 1.5 MB）浮水印，單角（四角可選）或斜向平鋪，角度 −90～90°、不透明度 5%–100%、大小、平鋪間距可調，具名預設最多 12 組（`atelier_watermark_presets_v1`），上次設定記在本機；浮水印先光柵化再以軟體合成（旋轉、預乘雙線性取樣、source-over），大圖分段處理。抗 AI 微擾分低／中／高（每色版最多 2／4／7 階），零平均高頻雜訊、每次匯出新種子，透明像素與 alpha 不動；介面與說明都註明「能提高被直接拿去訓練或模仿的難度，但無法保證完全防止」。只用在平面格式，順序是紙紋烘焙 → 浮水印 → 微擾。
  - 介面：新開關統一用 `AtelierSwitch`（滑動動畫，開啟時流光掃線）；展開的設定區用 `OverlayPresence` + `.atelier-p4-reveal`（展開／收合動畫與掃線），分屏線出現時由上而下畫出。四語系新增 `strokeTaper`、`paperTexture`、`gamutMask`、`channelHistogram`、`filterSplit`、`exportProtect` 六段，說明中心新增 5 個主題。本階段沒有新增快捷鍵（`DEFAULT_SHORTCUTS` 未變動）。
- **實際驗證結果**（皆於最後一次程式修改後實際執行通過）：
  - `pnpm -r build`：通過；`pnpm --filter @atelier/client build:electron`：通過（含內嵌伺服器封裝）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/i18n-coverage.check.ts`：四語系各 2922 鍵 100% 對齊（Phase 3 為 2804 鍵）
  - `node --import ./apps/server/node_modules/tsx/dist/loader.mjs apps/client/scripts/ui-logic.check.ts`：全套通過
  - `pnpm --filter @atelier/server test`：20 支伺服器測試全數通過
  - 全部前端單元測試 `apps/client/tests/*.test.mts`（33 檔）：263/263 通過；新增 `v16-phase4-taper-correction.test.mts` 8/8（收尖曲線、引擎起收筆與間距不斷珠、後修正座標收斂與兩端固定、單一開關、ping-pong 重畫一次提交且不重送預覽、預設與四語系）、`v16-phase4-paper-texture.test.mts` 8/8（6 種紙紋可重現、接縫非異常值、W3C 混合、烘焙與畫面取樣一致與分段相接、25%–400% 週期、本機設定與上限、LayerManager 容器不在合成內）、`v16-phase4-gamut-histogram-split.test.mts` 9/9（預設多邊形與旋轉、飽和度區間、吸附為最近點且冪等、256-bin 計數、LUT 重算、4096×4096 取樣後重算中位數約 0.31 ms、分屏遮罩與還原）、`v16-phase4-watermark-noise.test.mts` 7/7（設定清理、單角與平鋪配置、source-over 合成與 90° 旋轉、透明邊緣不變暗與分段相接、微擾上限／零平均／PSNR 低 48.4、中 42.9、高 38.1 dB／高頻比例、預設集）
  - `node apps/client/scripts/v16-phase4-feel-color-electron-smoke.check.cjs`：隔離式 Electron 6 項通過（`0 console errors, 0 page errors`）：收尖（預設關、ping-pong 重畫 1 次、兩端寬度為中段的 0.2、未收尖 0.92、後修正把抖動從 2.90 降到 0.80）；紙紋（螢幕有紋理、圖層合成沒有、匯出烘焙與 GPU 畫面最大差 1 階、關閉烘焙無紋理、關閉後恢復白紙）；色域遮罩（三元組 60° 色環變暗、0° 維持亮度、方塊點選夾到 s≈0.597、色環 60° 吸附到 s≈0.476、關閉吸附可選到 s≈0.97 並提示在遮罩外）；色階（取樣 18,994 像素、重算 1.3 ms／0.2 ms、分屏左 128 右 255、Home 全部處理後、End 全部處理前、關閉後恢復、取消不改圖層）；作品保護（平鋪浮水印四個象限都有、中強度微擾最大 4 階且平均 0.001、單角只在右下角、預設儲存與套用）；日文 1024×700 與 390×844 下收尖區塊、紙紋控制、色域遮罩區塊、作品保護面板與匯出視窗均無裁切。
  - `node apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs`、`v16-phase1-perf-workers-electron-smoke.check.cjs`、`v16-phase2-mobile-touch-colordrop-electron-smoke.check.cjs`、`v16-phase3-efficiency-ui-electron-smoke.check.cjs`：回歸通過（皆 `0 console errors, 0 page errors`；Phase 1 間隙填充 `maxGap=30ms`、5100×8500 存檔 `maxGap=20ms`、重新開檔 `maxGap=60ms`；Phase 2 共 9 項；Phase 3 共 17 項）。
  - 未涵蓋：多人房間未實測（紙紋與色域遮罩只存本機、收尖重畫不重送預覽，皆由單元測試涵蓋）；調整圖層視窗的即時直方圖只有單元測試；漸層對應視窗沒有分屏開關；新介面在手機抽屜模式只實測了 390 px 寬的匯出視窗；本階段未重跑 Android 模擬器。
- **下一階段接續點**：Phase 5（RAM Proxy 24fps 預快取、透光台 Out-of-Pegs 離位描繪、高速翻頁鍵與向量線簡化）。

---

### Phase 5（P2 動畫專業）：TVPaint 級逐格動畫與向量工具深化
> **建議執行模式**：單聊天室 或 `/teamwork`
> **目標**：讓 Lumina Drift 的逐格動畫流程邁向獨立動畫師與工作室級順滑度，並補齊向量線簡化與自動接線。

#### 任務清單
- [x] **5.1 動畫 RAM Proxy 預渲染快取（Smooth 24fps Playback）**
  - 目標檔案：`apps/client/src/engine/AnimationFrameCache.ts`（新增）、`AnimationEngine.ts`、`AnimationTimelineBar.tsx`
  - 依 `frameSignature()` 建立受記憶體上限約束的 LRU 幀快取（行動端 64MB／桌面端 256MB），播放命中快取直接貼圖，背景以 `requestIdleCallback` 預渲染後續幀，並於時間軸頂部呈現綠色快取條與異動自動失效。
- [x] **5.2 透光台進階：洋蔥皮一鍵「離位描繪（Out-of-Pegs）」與高速翻頁鍵（Flipping）**
  - 目標檔案：`apps/client/src/engine/lightTable.ts`、`LightTableOverlay.tsx`、`LightTableWindow.tsx`、`ShortcutManager.ts`
  - **設計前提（禁止重複造輪子）**：既有 CSP 風格透光桌（`lightTable.ts` Phase E2）**已支援**手動登記賽璐珞／外部參考圖、單項平移／縮放／旋轉／翻轉／透明度／著色與一鍵重置（`resetLightTableTransform`）。本任務**直接擴充既有 `lightTable.ts` 引擎**，補齊 TVPaint 級動畫師還缺少的兩項高頻能力：
    1. **洋蔥皮一鍵離位（Onion-Skin Out-of-Pegs）**：免手動打開視窗登記，直接對當前格的前一張／後一張洋蔥皮相鄰原畫格施加暫時離位平移／旋轉／縮放（支援可拖曳自訂旋轉樞紐點），並新增「全域暫停／恢復全部離位偏移（Toggle Pegs，**保留偏移值不歸零**，方便瞬間對照原位與離位中割）」與「一鍵歸位全部離位」。
    2. **高速翻頁（Flipping）**：按住熱鍵＋水平拖曳／滾輪在前後 ±3 個有畫面的原畫格間高速往復翻閱，放開即自動歸位回當前繪製格（模擬紙上動畫師翻紙檢查動作流暢度）。
- [x] **5.3 向量線段簡化（Simplify）與自動連接（Connect Lines）**
  - 目標檔案：`packages/shared/src/vector/vector-math.ts`、`apps/client/src/engine/vectorEditing.ts`、`apps/client/src/components/workspace/tools/useVectorTools.ts`
  - 實作 RDP＋曲率／筆壓保留向量簡化演算法（點數精簡 40%–70%）與相鄰向量端點容差自動連接。

#### 驗收標準
- 單元測試涵蓋 `AnimationFrameCache` 命中／失效／LRU 回收、Out-of-Pegs 矩陣變換與歸位、RDP 向量簡化與端點連接。
- 四語系 100% 覆蓋；隔離式 Electron 實測驗證動畫 RAM Proxy 快取播放、離位描繪與向量簡化零報錯。

#### 交接紀錄
- **狀態**：`已完成`（本機尚未 `git push`）
- **執行方式**：依使用者指示未派工給 Codex CLI，由主代理規劃後直接實作。使用者途中追加兩項要求並已落實：「動畫播放時導航器不需要跟著刷新，只在停下來的靜態畫面刷新」（併入 5.1）、「做完全部再進行煙霧測試」（三個子任務各自以單元測試、型別檢查、ui-logic、四語系檢查驗證並提交後，才統一跑 Electron 煙霧測試；煙霧測試找到的問題另以修正提交處理）。
- **相關提交**：
  - `eab56a5`：`docs(roadmap): add Phase 6.2 multiplayer import, room permission and external-URL performance acceptance`（使用者追加的 Phase 6.2 多人驗收項目）
  - `fcf33b5`：`feat(animation): add a RAM Proxy playback cache with idle pre-render and a green cache bar`（5.1）
  - `a0b8d88`：`feat(animation): add onion-skin Out-of-Pegs offsets and drawing-aware fast flipping`（5.2）
  - `32cac4d`：`feat(vector): add Bezier-merge line simplify and endpoint connect with auto-connect`（5.3）
  - `be7e72e`：`fix(animation): declare the Flip button drag ref before the timeline's early return`（煙霧測試抓到的 5.2 回歸：React #310）
  - `7e569dc`：`test(phase5): add isolated Electron smoke test for RAM proxy, out-of-pegs, fast flip and vector cleanup`
- **實作要點與規格差異說明**：
  - 5.1：`AnimationFrameCache` 是依位元組計算的 LRU（受限裝置 64 MB、桌面 256 MB），每格大小依畫面實際縮放（以 √2 為級距、最長邊 1280／2048 px、至少放得下 12 格）。快取鍵是 `frameSignature`（新增可選的每圖層附加欄位）＋每個顯示圖層的像素版本與圖層模型序號＋紙色／本機圖層色／效果預覽；同一張停留多格的畫面共用一張貼圖，任何修改（自己或隊友）都會換鍵，舊圖在重新檢查時立即釋放。規格差異：未使用 `stackFilterRevision`（每次 `syncLayers` 都會遞增，會讓快取永遠不命中）。播放命中時只畫一張精靈，圖層與紙色只在「螢幕繪製那一次」略過，匯出、讀圖、導覽器看到的仍是真實圖層；播放中快取滿了就不再擷取（避免 LRU 來回覆蓋）。暫停、時間軸開著、1.2 秒內無輸入、沒在畫也沒在載入時，以 `requestIdleCallback` 每次預渲染 1 格並在下一次繪製前切回編輯中的格（閒置片段連續 3 次太短也照樣執行）。尺規上方綠色快取條、「範圍」面板的「播放預快取」開關與已快取格數（手機經抽屜進入同一面板）。播放中導覽器與同步檢視窗不再逐格重畫，停止播放後重畫一次；循環拼貼（wrap-around）開啟時不使用快取。
  - 5.2：離位資料存在透光台本機狀態（`lightTable.pegs`，依畫布分開，不送房間；沒有離位時欄位不存在，舊資料與既有斷言不受影響），以「膠片」為單位記錄平移／旋轉／縮放與可拖曳的旋轉中心，只在該膠片當洋蔥皮時套用，自己那一格、播放與匯出都在原位。「套用離位」（Shift+O）一鍵暫停／恢復且保留數值，「全部歸位」清除全部。規格差異：控制放在時間軸「洋蔥皮」面板（桌面與手機抽屜），免開視窗；透光台視窗另列離位數量、開關與全部歸位。畫布控制框可移動、旋轉（Shift 每 15°）、四角縮放、拖曳粉紅十字改旋轉中心（圖不動）。高速翻頁（Shift+`）：按住後左右移動滑鼠（每 24 px 一張）或滾輪，只停在前後 3 張「有畫面的原畫」（空白格與停留格略過、連續重複算一張），翻看時按筆或滑鼠不會畫到圖，放開回原格；時間軸「手翻書」按鈕按住後左右拖曳也能依原畫翻頁（觸控可用），原本按住自動來回翻看的手翻書（`）保留。新增快捷鍵 id `action_anim_flip_scrub`、`action_anim_toggle_pegs` 已確認與 `DEFAULT_SHORTCUTS` 的 id、按鍵都不重複。
  - 5.3：規格差異：簡化不是單純 RDP，而是「合併相鄰貝茲線段」：以固定的切線方向用最小平方法求控制桿長度（Schneider），合併後曲線與原線距離不超過容差、線寬差不超過線寬容差才接受，保留下來的錨點切線方向不變（平順處仍平順）；轉角（把手夾角 > 28°、前後連線轉折 > 65°、或被拆在兩個相鄰錨點的尖點）與筆壓起伏一定保留。容差＝線寬 × 0.2（0.8–3 px）× 強度（低 0.6／中 1／高 1.8）。實測（中）平順手繪線錨點少 55%–88%，超過規格的 40%–70%，但最大偏移都在容差內；折線因轉角保留只少 13%–35%。接線：同顏色、同圖層的線端點在「接線距離」（預設 8 px，2–40）內就接成一條，由最近的一對開始、在中點相接並保留兩側把手；一條線頭尾相接會閉合；自動接線只接「剛畫的線」那一端，不會順勢把兩條舊線接起來。每次操作是一個 `VECTOR_EDIT` op 與一個復原步驟，結果使用新的線 id；設定只存本機（`atelier_vector_cleanup_v1`）。介面：「節點編輯」工具選項列有強度、「簡化」「接線」與接線距離；向量筆與鋼筆有「自動接線」開關。附註：V 同時是向量分類鍵，會回到該分類上次用的子工具（既有 CSP 式行為，未更動）。
  - 介面與語系：新開關一律用 `AtelierSwitch`；離位前後張選擇以 `OverlayPresence` + `.atelier-p4-reveal` 展開。四語系新增 `animPro` 段落與 `animation.ramProxy*` 三個鍵（每語系 2922 → 2978 鍵），說明中心新增 4 個主題（播放預快取、離位描繪、高速翻頁、向量線簡化與自動接線）。
- **實際驗證結果**（皆於最後一次程式修改 `be7e72e` 之後實際執行通過）：
  - `pnpm -r build`：通過；`pnpm --filter @atelier/client build:electron`：通過（含內嵌伺服器封裝）
  - `i18n-coverage.check.ts`：四語系各 2978 鍵 100% 對齊；`ui-logic.check.ts`：全套通過
  - `pnpm --filter @atelier/server test`：20 支伺服器測試全數通過
  - 全部前端單元測試 `apps/client/tests/*.test.mts`（36 檔）：285/285 通過；新增 `v16-phase5-ram-proxy.test.mts` 8/8（LRU 命中／未命中／淘汰與預算、停留格共用與修改後只失效變動格、64／256 MB 與幀尺寸、快取條與預渲染順序、`frameSignature` 附加欄位、引擎開關與通知、LayerManager 只在螢幕繪製時以快取取代圖層、四語系）、`v16-phase5-pegs-flip.test.mts` 8/8（樞紐旋轉縮放矩陣、移動樞紐圖不動、Toggle Pegs 保留數值／上限／載入清理、只在洋蔥皮時套用、原畫停點與 24 px 步距、`flipTo` 停止播放與手翻迴圈、快捷鍵 id／按鍵不重複、四語系與說明）、`v16-phase5-vector-simplify-connect.test.mts` 6/6（9 條手繪測試線精簡 55%–88% 且偏移 ≤ 容差、每條 ≤ 10 ms、轉角與筆壓保留、接線／反向接線／三段串接／閉合、自動接線只接新線、設定與四語系）
  - `node apps/client/scripts/v16-phase5-animation-pro-electron-smoke.check.cjs`：隔離式 Electron 5 項通過（`0 console errors, 0 page errors`）：向量（滑鼠畫的波浪線 29 → 7 錨點、少 76%、最大偏移 0.66 px、一次復原還原、接線 1 處、自動接線後 Ctrl+Z 只撤銷接線）；RAM Proxy（6 格全部快取、16 次命中、12.36 MB、每格快取圖的六個色塊都正確、修改第 2 格只換第 2 格的鍵並釋放舊圖、關閉即清空、重開後閒置約 3.8 秒預渲染完 6 格、播放中導覽器重畫 0 次、停止後 1 次；1200×900／6 格的簡單畫面 `app.render` CPU 時間快取 0.18 ms、即時 0.22 ms，GPU 時間未量測）；離位描繪（移動 (0, 200)、Shift+O 暫停保留數值並恢復、樞紐拖到色塊上 (290, 420) 圖不動、轉 90°、自己那一格在原位、切到後一張、全部歸位）；高速翻頁（Shift+` 依序翻到 5 → 0 → 1、翻看時按住拖曳沒有畫到任何膠片、放開回第 3 格、按鈕拖曳 60 px 翻到第 5 格）；日文 1024×700 與 390×844 下播放預快取開關、離位控制與手機抽屜都沒有裁切。
  - Phase 0～4 煙霧測試回歸通過（皆 `0 console errors, 0 page errors`；Phase 1 間隙填充 `maxGap=35ms`、5100×8500 存檔 `maxGap=20ms`、重新開檔 `maxGap=65ms`；Phase 2 共 9 項；Phase 3 共 17 項；Phase 4 共 6 項）。
  - 未涵蓋：多人房間未實測（快取、離位、翻頁都只在本機；向量簡化／接線走既有 `VECTOR_EDIT` op，留待 6.2 的多人驗收一起量）；未跑 Android 模擬器，手機上的閒置預渲染與 64 MB 預算只有單元測試；RAM Proxy 在多圖層大畫布上的實際加速沒有量測（本次測試畫面很輕，兩種繪製時間相近）；自動接線只用向量筆實測，鋼筆路徑只有程式碼路徑相同；手機抽屜只在「離位」關閉時檢查版面。
- **下一階段接續點**：Phase 5.5（Android 平板畫線閃爍：先確認根因再修正），之後是 Phase 6（6.1 全平台測試矩陣與效能基準、6.2 使用者追加的多人匯入／房間權限／外部網址延遲與手機多人大畫布驗收、6.3 版本號與發布文件收尾）。

---

### Phase 5.5（P0 熱修）：Android 平板畫線閃爍（使用者回報，2026-11-30 追加）
> **建議執行模式**：單聊天室
> **目標**：找出並修正 Android 平板上「畫畫線條一閃一閃」的問題；**先用證據確認根因，再動程式**。

#### 回報內容（原文摘要）
- 來源：Bilibili 影片留言（使用者 旭日孤狼，山西）：「安装了，画画线条一闪一闪的，怎么回事？」
- 追問後：「是最新版本，设备是友基 ut2Pro 平板」——友基（UGEE）UT2 Pro，推測是 Android 繪圖平板（品牌與硬體規格尚未確認）。
- 回報當時公開的最新版是 `v1.5.0`（GitHub Release，2026-11-27），所以使用者用的應該是 v1.5.0 APK，**不含** v1.6.0 Phase 0～5 的改動（例如 Phase 2 的筆觸預測、防誤觸）。

#### 任務清單
- [x] **5.5.1 收集資訊與重現**
  - 先確認裝置：UT2 Pro 的 Android 版本、SoC／GPU（WebGL `WEBGL_debug_renderer_info`）、Android System WebView 版本、螢幕解析度與 devicePixelRatio、觸控筆類型（電磁筆或主動筆、有無懸浮）。
  - 向回報者索取：一段螢幕錄影、閃的是「正在畫的線」還是「整個畫面」、用筆和用手指是否都會、單機或連線模式、畫布尺寸。
  - 在 `lumina_pixel8` 模擬器與（若有）實機上，分別用 v1.5.0 APK 與目前 `main` 重現；把可重現的條件寫下來（只有筆？只有大畫布？只有某些筆刷？）。
- [x] **5.5.2 確認根因（必須有證據）**
  - 用 WebView 遠端偵錯（CDP）記錄閃爍當下的每一幀：預覽容器與預覽圖塊的清除／重繪時序、`renderer.resize`、WebGL context 遺失、pointer 事件序列（pen 的 `pointerleave`／`pointerenter`／懸浮事件）、Android 橋接的高頻採樣事件。
  - 以下只是**待驗證的假設**，未經證實前不可當成結論：筆畫預覽圖塊在已提交的圖塊上傳前就被清掉；特定 GPU 上的部分重繪／`preserveDrawingBuffer`；懸浮或防誤觸讓預覽被反覆取消再重畫；畫布解析度或 devicePixelRatio 在作畫時被反覆調整。
  - 交接紀錄要寫清楚：根因是什麼、用什麼證據確認、為什麼排除其他假設。
- [x] **5.5.3 修正與回歸**
  - 只針對已確認的根因修正，附上能重現原問題的單元測試或 Android／Electron 實測腳本（修正前失敗、修正後通過）。
  - 回歸：`apps/client/tests` 全部、ui-logic、i18n、Phase 0～5 煙霧測試；Android 模擬器至少重跑筆刷作畫與觸控相關項目。
  - 是否另外發布 `v1.5.1` 熱修版、以及如何回覆回報者，由使用者決定。

#### 驗收標準
- 根因有可重現的證據；修正後在模擬器（與實機，若取得）上連續作畫不再閃爍，並記錄修正前後的對照。
- 不得以「關掉某功能」掩蓋問題，除非使用者同意。

#### 交接紀錄
- **狀態**：`已完成`（2026-12-01，已本機驗證，尚未推送與建 tag；是否另出 `v1.5.1` 由使用者決定）
- **相關提交**：
  - `30ceebf`：`fix(mipmap): guarantee enabled fast mipmaps before screen draw to stop Android line flicker`（`MipmapView.hasReadyMips()` + `LayerManager.ensureViewMips()` 兩段式保證與單元測試 `apps/client/tests/mipmap-flicker-hotfix.test.mts`）
- **裝置規格調查與待向回報者索取資訊**：
  - 公開資料查詢（尚未由回報者實機確認）：友基（UGEE）UT2 Pro 推測搭載 MediaTek Dimensity 8300 / Mali-G615 MC6、Android 16、12.95 吋 3096×2064 120Hz 螢幕、16K 壓感無源數字筆（支援傾斜與懸浮）。
  - 建議向回報者索取確認（以防 Mali-G615 實機驅動另有次要症狀）：① 螢幕錄影 ② 閃的是「線條（細線變斷點／粗細跳動）」還是「整個畫布閃黑／閃白」③ 用筆和用手指是否皆會 ④ Android 版本與 Android System WebView 版本 ⑤ 畫布尺寸、縮放比例（是否小於 85%）與單機／連線模式。
- **已確認根因**：
  - 在 Android 裝置上（`detectConstrainedDevice().isConstrained === true`，所有 Android 手機與平板皆命中，含 UT2 Pro），`LayerManager` 將圖塊圖集設為 `slotsPerRow = 4`（每頁 16 塊，1056×1056 px），即使在預設 `2048×2048` 畫布也會分配 4～7 個圖集頁（桌面端 `slotsPerRow = 8` 單頁即容納 2K 全畫布）。
  - 在預設縮放小於 85%（`useMips = true`，如 fit 視圖 23%／9%）作畫時，每當筆畫寫入圖集頁，`MipmapView` 透過 `renderTarget.bind` 標記髒頁並在下一次 `renderer.render` 觸發 `flush()`，將該頁立即壓回 `gl.TEXTURE_MAX_LEVEL = 0`（`enabled = false, fresh = false`）。
  - 修正前 `LayerManager.ensureViewMips()` 將快速硬體 Mipmap 重建與停頓 180ms 後的 4-tap Lanczos 銳化升級（`buildSharpMips`）混在單一迴圈並共用 `MIP_FRAME_BUDGET_MS = 4` ms 預算：
    1. **作畫中（`fastMip = true`）**：跨頁筆畫使第 1 頁 `gl.generateMipmap` 超過 4 ms（模擬器實測 7.2 ms）即中斷，其餘髒頁維持 `TEXTURE_MAX_LEVEL = 0` 直接上屏。
    2. **停頓 ≥180 ms（`fastMip = false`）或向量筆提交**：迴圈優先對第 0 頁執行 `buildSharpMips`（耗時 34～8940 ms）立即耗盡 4 ms 預算並中斷，導致後方已由 `flush()` 壓回 level 0 的多個圖集頁連續數幀無法重建 Mipmap。
  - 這些維持 `TEXTURE_MAX_LEVEL = 0` 的圖集頁在縮放視圖下失去抗鋸齒降採樣，細線瞬間碎裂成斷續噪點與鋸齒，下一幀補完 Mipmap 又跳回平滑實線，下一筆再次碎裂，形成肉眼明顯的「畫畫線條一閃一閃」。
- **逐幀 CDP 證據（`lumina_pixel8` Android 16 / Chrome 133.0.6943.137 WebView / SwiftShader）**：
  - `v1.5.0`（worktree `250da9e` 建置）`2048×2048` 預設點陣筆刷（4px、fit 23%）：23 次上屏繪製中有 **3 幀**出現 `disabledCount > 0`（含作畫中 `fast: true` 出現 `disabledCount = 2`，停頓後出現 `disabledCount = 4` 與 `3`），`mipsDeferred = 7`；第 13→14 幀單幀 **3,934 像素跳動、594 墨跡像素變白**，截圖可直觀見到全畫布平滑線條瞬間碎裂成斷續虛線，第 16 幀再跳回平滑（2,659 像素跳動）。
  - `v1.5.0` `4096×4096` 稀疏圖塊向量筆（4px、fit 9%）：單幀 **19,007 像素跳動、4,836 墨跡像素變白**，多頁圖集 `en: false, fr: false`。
  - `main`（修正前 `1717587`）`2048×2048` 預設點陣筆刷（4px、fit 23%）：8 次上屏繪製中有 **3 幀**出現 `disabledCount > 0`，`mipsDeferred = 3`，活躍筆畫線條碎裂成斷點（與 `v1.5.0` 相同根因）。
- **排除其他假設的理由**：
  - *預覽圖塊過早清除*：本機單人作畫直接透過 `drawTarget` 寫入圖層，全程 `clearPreview`／`clearPreviewRegion` 呼叫次數為 **0**，排除。
  - *`renderer.resize` / DPR 反覆變動或 WebGL Context 遺失*：所有 `v1.5.0` 與 `main` 錄製中 `resize = 0`、`webglcontextlost = 0`，排除。
  - *懸浮／防誤觸反覆取消筆畫*：使用者回報的 `v1.5.0` 尚未包含原生 `LuminaWebView`／`PalmRejectionFilter` 與 `predictedStroke`；模擬器實測 `adb input stylus` 與懸浮事件 `pointercancel = 0`，排除。
  - *`preserveDrawingBuffer = false` 全畫面閃黑／閃白*：雖觀察到 `renderOffscreenOutsideRaf` 發生於指標事件中，但在 Android 16 WebView 模擬器逐幀截圖中全程未發生全畫面閃黑或清除（註：SwiftShader 無法涵蓋 Mali-G615 專有驅動行為，仍建議向回報者索取錄影做最終確認）。
- **修正前後對照與實測數據**：
  - 修正方式：`MipmapView` 新增 `hasReadyMips(source, slotPitch)`；`LayerManager.ensureViewMips()` 拆為兩段——Pass 1 先以 `fastMode = true, deadline = Infinity` 確保所有可見未就緒圖層與圖集頁完成硬體 Mipmap（絕不以 `TEXTURE_MAX_LEVEL = 0` 上屏），Pass 2 僅在 `!fastMip` 時於 `4 ms` 預算內漸進將已具備 Mipmap 的紋理升級為 4-tap 銳化 Mipmap。
  - 單元測試 `apps/client/tests/mipmap-flicker-hotfix.test.mts`：修正前 **0/2 失敗**（`page-1` 停留在 `undefined` 與 `TEXTURE_MAX_LEVEL = 0`）→ 修正後 **2/2 通過**；既有 `pencil-ink-dpi.test.mts` **6/6 全過**未更動任何斷言。
  - Android 模擬器實測對照（修正後 `main`）：
    - `2048×2048` 4px 細線 fit 23%（含手寫筆與觸控 swipe、350ms 停頓觸發銳化）：`screenWithDisabledMip` 由 **3/23（v1.5.0）與 3/8（main 修正前）降至 0/7**，`mipsDeferredFast = 0`，`maxFadedToWhite` 由 **594 降至 17**（僅筆刷游標位移），`maxInkDrop = 0`，`largeFadesOver50 = []`，截圖確認線條全程平滑連續。
    - `4096×4096` 稀疏圖塊 8px 連續作畫＋真實 `adb input stylus`／`touchscreen` swipe（5 頁圖集、39 幀、40 次上屏）：`screenWithDisabledMip = 0/40`、`mipsDeferredFast = 0`、`maxFadedToWhite = 15`、`maxInkDrop = 1`、`largeFadesOver50 = []`。
  - 完整回歸驗證（全數通過）：
    - `apps/client/scripts/ui-logic.check.ts` 通過
    - `apps/client/scripts/i18n-coverage.check.ts` 通過（四語系各 2978 keys 100% 完整對齊）
    - `apps/client/tests/*.test.mts` **37 檔 287/287 通過**（原 36 檔 285/285 + 新增 2 項）
    - `pnpm --filter @atelier/server test` 全數通過
    - `pnpm -r build`、`pnpm --filter @atelier/client build:electron` 成功
    - `v16-phase0`～`v16-phase5` 隔離式 Electron 煙霧測試 **6/6 全數通過**（0 console errors, 0 page errors）
- **下一階段接續點**：Phase 6（6.1 全平台測試矩陣與效能基準比對、6.2 多人模式匯入／房間權限／外部網址效能與手機多人大畫布驗收、6.3 版本號與發布文件收尾；是否另出 `v1.5.1` 及是否推送遠端待使用者決定）。

---

### Phase 6（P2 收尾發布）：全平台回歸驗證、壓測與 v1.6.0 發布收尾
> **建議執行模式**：單聊天室
> **目標**：完成全工作區整合回歸、效能基準對比、四語系審查與發布文件準備。

#### 任務清單
- [x] **6.1 全平台測試矩陣與效能基準比對**
  - 執行 `pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`ui-logic.check.ts`、`i18n-coverage.check.ts`、`pnpm --filter @atelier/server test` 與所有 `v16-*` 隔離式 Electron 煙霧測試。
  - 記錄 5100×8500 / 93 層大檔開檔、間隙填充與 Android 串流存檔效能實測數據（與 v1.5.0 對比）。
- [x] **6.2 多人模式匯入、房間權限與外部網址效能驗收（2026-11-30 使用者追加＋六月の雪狐預設歡迎房分頁修復）**
  - **多人匯入可見性**：實作 `canvas_created`／`canvas_updated`／`canvas_deleted` 全連線廣播並修正大廳切房短暫進房競態；雙開隔離式 Electron 實測匯入 `.lumina`、`.psd`、`.kra`，隊友分頁列即時同步且群組、圖層名、不透明度與像素一致，短暫進房 0 次。
  - **公開／私人切換**：實作後端白名單驗證（REST／Socket／`POST|DELETE /members`）與前端 `RoomAccessModal`，支援任意畫布即時切換 `invite` ↔ `password` ↔ `whitelist`、即時驅逐未授權房客與同步分享預覽。
  - **建立者管理權**：嚴格限制公開／私人切換、白名單管理與刪除畫布僅限房主或伺服器管理員（房間管理員／編輯／訪客一律 403），補齊後端整合測試 `test-v16-phase6-room-permissions.ts` 與雙開隔離式 Electron 實測 `v16-phase6-multiplayer-acceptance-electron-smoke.check.cjs`。
  - **預設歡迎房間分頁關閉修復（群友「六月の雪狐」回報）**：多人模式全部房間分頁（含預設「歡迎來到 Lumina Drift 流光畫室」）皆提供非破壞性關閉按鈕並依伺服器持久化至 `localStorage`，重啟後不殘留。
  - **多人效能（區網 IP `192.168.0.3` + `net-proxy.ts` 35ms 單程／70ms RTT／20M↓ 5M↑）**：`4096×3072` 6 人同畫 `59.9 FPS`（`maxGap=45ms`）、筆畫往返 `p50=234.4ms / p95=236.2ms`、預覽 `p50=125ms`、首屏 `11.2–11.7s`、伺服器 `CPU 23% / Peak RSS 218.1 MB`。
  - **手機多人大畫布（Android `lumina_pixel8` API 36 / SwiftShader、`4096×3072`）**：經同一外部代理網址開房 `12,289ms`、觸控筆畫同步隊友 `7/8`（`p50=656.8ms / p95=1,803.7ms`）、軟體 GLES 繪製 `7.2 FPS`（`maxGap=2,644ms`）、WebView 記憶體 `Total PSS 72.0 MB / JS Heap 42.6 MB`（零 OOM，結束時已執行 `adb emu kill`）。
- [ ] **6.3 版本號與發布文件收尾（依使用者決議定版 `v1.5.5`；待使用者明確確認後升版／tag／push）**
  - [x] **發布前使用者建議微調（2026-12-01）**：
    - **CSP 風格寫出影像細項設定與存檔位置選擇**：新增 `.bmp`／`.tga` 平面化格式、Electron 安全權杖存檔位置選擇 IPC（`atelier:export-pick-save-file`／`atelier:export-write-picked-file`／`atelier:export-save-file`）與 Web `showSaveFilePicker`；新增縮放率／指定尺寸（`px`/`mm`/`cm`/`in`）／依解析度重新取樣三模式、PPI／DPI 嵌入（PNG `pHYs`、JPEG JFIF、BMP 標頭與 CMYK／KRA）、重採樣方式、壓縮品質、透明開關與輸出渲染預覽。
    - **時間軸動畫資料夾片段分割／組合與整段平移**：擴充 `LayerMeta.cel` 選填欄位 `gapBefore`／`clipBreak`（向下相容），實作軌道頂部可拖曳片段橫條（整段動畫資料夾或分割片段左右平移）與右鍵／工具列「分割片段」「組合片段」。
    - **時間軸色標聯動與新膠片繼承色標**：時間軸軌道標籤、片段橫條與膠片卡片即時連動圖層／動畫資料夾色標；新建／複製／重複／分割動畫膠片自動繼承所屬動畫資料夾或來源膠片的圖層標示顏色（`paletteColor` 與啟用中的 `layerColor`）。
  - [x] 同步更新 `docs/CHANGELOG-v1.5.0-to-v1.5.5.md`、`docs/RELEASE-NOTES-v1.5.5.md`、`docs/CHANGELOG.md` 與四語系 `README*.md`。
  - [ ] 經使用者明確同意後，執行升版 `v1.5.5` commit、建立 `v1.5.5` tag 與遠端 `git push`。

#### 交接紀錄
- **狀態**：`6.1、6.2、發布前 CSP 影像寫出／時間軸片段與色標聯動微調及 6.3 發布文件皆已完成並驗證通過；待使用者明確同意即執行升版 v1.5.5、建立 tag 與 push`
- **相關提交**：`8f1eb4d`（Phase 6.3 初稿）＋本輪 CSP 影像寫出／時間軸片段／色標聯動實作與文件同步（本機提交，尚未修改 `package.json` 版本號、未建立 tag、未 push）
- **實際驗證結果**：
  - `pnpm -r build`、`pnpm --filter @atelier/client build:electron`、`ui-logic.check.ts`、`i18n-coverage.check.ts`（四語系各 **3,030 鍵** 100% 對齊）全數通過。
  - 前端單元測試 **39 檔 296/296 通過**（含新增 `v155-csp-export-timeline-clips.test.mts`）；後端整合測試 **21 套全數通過**。
  - 隔離式 Electron 煙霧測試：本輪針對變更區域實測 `v155-csp-export-timeline-electron-smoke.check.cjs`（實測 50% 縮放 + 600 PPI `pHYs` 寫入磁碟驗證、資料夾 `#C084FC` 色標同步時間軸、新建膠片自動繼承 `#C084FC`、分割片段／右段拖移／左段拖移／組合片段）、`v16-phase4-feel-color-electron-smoke.check.cjs`（6/6 通過，日文 1024×700 `exportModal` `out=0`）、`v16-phase5-animation-pro-electron-smoke.check.cjs`（5/5 通過）與 `v15-phase1-layer-colors-electron-smoke.check.cjs` 全數通過（皆 `0 console errors, 0 page errors`）。
  - 5100×8500 / 93 層基準：`.lumina` 封裝 `725ms`（`1,298.9 KB`）／開檔標頭 `10ms`、讀全部 1,232 瓦片 `15ms`；`.psd` 裁切匯出 `2,738ms`；`.kra` 稀疏 93 層 `1,276ms`；Electron 間隙填充 Worker `maxGap=17ms`；Android 3 MiB 串流存檔 `151.6ms`、0 次 `prompt()`。
  - 外部網址（`192.168.0.3` + `net-proxy.ts` 70ms RTT）`4096×3072` 桌面 6 人同畫 `59.9 FPS`、筆畫 `p50=234.4ms / p95=236.2ms`、伺服器 `CPU 23% / Peak RSS 218.1 MB`；Android `lumina_pixel8` 開房 `12,289ms`、觸控同步 `p50=656.8ms`、WebView `Total PSS 72.0 MB / JS Heap 42.6 MB`（結束已 `adb emu kill`）。
