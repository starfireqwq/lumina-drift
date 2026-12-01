# Lumina Drift Paint v1.5.7 Release Notes（四語系發布說明）

> 完整技術變更與全平台實測壓測數據（`v1.5.5` → `v1.5.7`）請參閱 [CHANGELOG-v1.5.5-to-v1.5.7.md](./CHANGELOG-v1.5.5-to-v1.5.7.md)。

---

## 繁體中文

### Lumina Drift Paint v1.5.7

> **範圍說明**：依專案規劃方向，本版本**不包含**「3D 基礎幾何／3D 人偶參考」功能。

#### 重點更新與優化

- **全域載入操作鎖定屏障（Loading Input Guard）**：於開檔（`.lumina`/`.psd`/`.kra`）、拖放或匯入圖片、切換畫布、多人房間初始同步、存檔與匯出期間自動啟用進度鎖定屏障，防止載入中誤觸導致異常，並於逾時提供安全重試／取消機制（解鎖延遲 `< 10 ms`）。
- **首屏載入極致瘦身**：四語系介面全面改為動態按需載入（首屏僅下載單一套活躍語系），並延遲分包 PixiJS、匯出套件、QuickJS 外掛沙盒與重型面板；入口首屏 Bundle 較 `v1.5.5` 縮減 **`-47.1%` raw（`-49.1%` gzip）**，消除混合匯入警告且切換語系零白屏。
- **行動端本機／多人雙軌無損加速與大畫布／1,600 格長動畫優化**：
  - 本機作畫啟用 1:1 無損 Sandwich Cache（54 層像素逐點零誤差），多人協作自動切軌 bypass 並合併遠端同幀瓦片；大畫布（`4000×4000`／`8000×4500`／`8000×8000`）支援稀疏瓦片與 OPFS／IndexedDB 冷瓦片磁碟交換（100% 無損回讀，全程 60 FPS 零 OOM），並提供預設關閉之「超大畫布極速導航預覽」選項。
  - 專為 `4000×3000`（1,600 格時間軸 × 400 張獨立膠片）等長段動畫草稿打造停格去重（節省 75%）、隱藏膠片遮色片休眠、64 MiB 滑動視窗 24fps RAM Proxy 播放與虛擬化時間軸（實測捲動 `61.5 FPS`）。
  - 多人大畫布改用 MessagePack 快照（線路體積 **`-72.9%`**）與視口優先二進位分塊串流，70ms 外網環境下 `8000×8000` 進房水合僅約 `1.0 秒`。
- **純手機無伺服器 WebRTC P2P 一鍵開房 ＋ 聯機教學防呆改寫**：全面改寫四語系聯機導覽並明確分流純手機免伺服器開房、桌面端 Port 3000 主機與加入朋友伺服器；支援 6 位防混淆房間碼星狀直連（最多 6 人）、64 KB LZ4 分片重組、零伺服器離線 SDP 邀請碼／應答碼、公共 STUN＋自填 TURN 與對稱 NAT 診斷、15 秒 ICE Restart 自動重連，以及房主離線時成員端一鍵另存 `.lumina` 防白畫保檔橫幅。
- **動畫分鏡表（Storyboard）、直式律表（X-Sheet）、進階剪輯與實戰指南**：
  - 新增動畫分鏡表面板（網格卡片／日系直式分鏡表、內建草稿畫布、Animatic 同步音軌預演、長圖／分頁 PNG／可列印 HTML／CSV 匯出與 `.lumina` 完整保存），支援「一鍵套用至時間軸」自動產出 Shot Markers、片段與底稿膠片。
  - 時間軸新增 Ctrl 多選片段批次平移、片段頭尾非破壞性修剪、膠片一鍵重整編號與即時同步之直式律表（X-Sheet，支援原畫 `○`／中割 `●` 切換與 CSV 匯出）。
  - 說明中心新增四語系「實戰工作流與技巧」專章，收錄 5 篇涵蓋動畫分卡／長段草稿、印刷設定與多人協作規劃的實戰指南。
- **CSP 寫出預設集、批次寫出與核心架構瘦身**：新增可自訂持久化之寫出預設集（含 4 組內建預設），以及「多畫布」／「頂層圖層群組」雙來源批次寫出（自動命名範本與零重壓 ZIP 打包）；完成 `LayerManager`、`CanvasWorkspace` 與 `room-manager` 漸進式模組拆解。

---

## 简体中文

### Lumina Drift Paint v1.5.7

> **范围说明**：按项目规划方向，本版本**不包含**“3D 基础几何／3D 人偶参考”功能。

#### 重点更新与优化

- **全局加载操作锁定屏障（Loading Input Guard）**：在打开文件（`.lumina`/`.psd`/`.kra`）、拖放或导入图片、切换画布、多人房间初始同步、保存与导出期间自动启用进度锁定屏障，防止加载中误触导致异常，并在超时提供安全重试／取消机制（解锁延迟 `< 10 ms`）。
- **首屏加载极致瘦身**：四语系界面全面改为动态按需加载（首屏仅下载单套活跃语言），并延迟分包 PixiJS、导出库、QuickJS 插件沙盒与重型面板；入口首屏 Bundle 较 `v1.5.5` 缩减 **`-47.1%` raw（`-49.1%` gzip）**，消除混合导入警告且切换语言零白屏。
- **移动端本地／多人双轨无损加速与大画布／1,600 帧长动画优化**：
  - 本地绘画启用 1:1 无损 Sandwich Cache（54 层像素逐点零误差），多人协作自动切轨绕过并合并远端同帧瓦片；大画布（`4000×4000`／`8000×4500`／`8000×8000`）支持稀疏瓦片与 OPFS／IndexedDB 冷瓦片磁盘交换（100% 无损回读，全程 60 FPS 零 OOM），并提供默认关闭的“超大画布极速导航预览”选项。
  - 专为 `4000×3000`（1,600 帧时间轴 × 400 张独立胶片）等长段动画草稿打造停帧去重（节省 75%）、隐藏胶片蒙版休眠、64 MiB 滑动窗口 24fps RAM Proxy 播放与虚拟化时间轴（实测滚动 `61.5 FPS`）。
  - 多人大画布采用 MessagePack 快照（传输体积 **`-72.9%`**）与视口优先二进制分块流式加载，70ms 外网环境下 `8000×8000` 进房加载仅约 `1.0 秒`。
- **纯手机无服务器 WebRTC P2P 一键开房 ＋ 联机教学防呆改写**：全面改写四语系联机指引并明确分流纯手机免服务器开房、桌面端 Port 3000 主机与加入朋友服务器；支持 6 位防混淆房间码星状直连（最多 6 人）、64 KB LZ4 分片重组、无服务器离线 SDP 邀请码／应答码、公共 STUN＋自定义 TURN 与对称 NAT 诊断、15 秒 ICE Restart 自动重连，以及房主离线时成员端一键另存 `.lumina` 防丢画横幅。
- **动画分镜表（Storyboard）、竖式律表（X-Sheet）、进阶剪辑与实战指南**：
  - 新增动画分镜表面板（网格卡片／日式竖式分镜表、内置草稿画布、Animatic 同步音轨预演、长图／分页 PNG／可打印 HTML／CSV 导出与 `.lumina` 持久化），支持“一键应用到时间轴”自动生成 Shot Markers、片段与底稿胶片。
  - 时间轴新增 Ctrl 多选片段批量平移、片段头尾非破坏性修剪、胶片一键重排编号与实时同步之竖式律表（X-Sheet，支持原画 `○`／中间画 `●` 切换与 CSV 导出）。
  - 帮助中心新增四语系“实战工作流与技巧”专章，收录 5 篇涵盖动画分卡／长段草稿、印刷设置与多人协作规划的实战指南。
- **CSP 导出预设、批量导出与核心架构瘦身**：新增可自定义持久化的导出预设（含 4 组内置预设），以及“多画布”／“顶层图层分组”双来源批量导出（自动命名模板与零重压 ZIP 打包）；完成 `LayerManager`、`CanvasWorkspace` 与 `room-manager` 渐进式模块拆解。

---

## English

### Lumina Drift Paint v1.5.7

> **Scope note**: By design, this release intentionally **excludes** 3D primitive geometry and 3D mannequin reference features.

#### Highlights & Improvements

- **Global Loading Input Guard (`CanvasBusyLock`)**: Automatically locks canvas, shortcut, layer, timeline, menu, and tab interactions during file opens (`.lumina`/`.psd`/`.kra`), image drops/imports, canvas switches, multiplayer hydration, saves, and exports to prevent accidental corruption, with a safe timeout retry/cancel escape hatch (`< 10 ms` unlock latency).
- **Major Startup Bundle Reduction**: Converted all four locales to on-demand dynamic loading (only the active locale downloads at startup) and deferred PixiJS, export libraries, the QuickJS plugin runtime, and heavy modals/panels—cutting the initial entry bundle by **`-47.1%` raw (`-49.1%` gzip)** compared to `v1.5.5` with zero white flash when switching languages.
- **Mobile Dual-Track Lossless GPU Acceleration, Large Canvases & 1,600-Frame Long Animation**:
  - Local solo painting uses a 1:1 lossless Sandwich Cache (`diffPixels = 0` across 54 layers in WebGL2), while multiplayer automatically bypasses Sandwich Cache and coalesces remote tile updates per frame. Large canvases (`4000×4000`, `8000×4500`, `8000×8000`) combine sparse tiles with lossless OPFS/IndexedDB cold-tile disk swapping (`~60 FPS`, zero OOM), plus an opt-in Large-Canvas Navigation Draft Preview (OFF by default).
  - Engineered for extreme `4000×3000` (1,600 frames × 400 unique cels) animation drafts with 75% hold-frame deduplication, zero-`readPixels` hidden cel mask hibernation, 64 MiB sliding-window 24fps RAM Proxy playback, and a virtualized timeline (`61.5 FPS` scrolling across 1,600 frames).
  - Multiplayer large-canvas loading uses binary MessagePack snapshots (**`-72.9%`** wire size) and viewport-first chunked streaming (`~1.0 s` join hydration on `8000×8000` over simulated 70ms RTT / 20 Mbps WAN).
- **Phone-Only Serverless WebRTC P2P Hosting & Clearer Multiplayer Guides**: Rewrote four-locale connection guides to cleanly separate Phone Serverless P2P Hosting, Desktop Port 3000 Hosting, and Joining a Friend's Server. Supports 6-character star-topology rooms (up to 6 peers), 64 KB LZ4 chunking with backpressure, zero-server offline SDP invite/answer codes, public STUN + custom TURN & Symmetric NAT diagnostics, 15s ICE Restart auto-reconnect, and automatic host-left `.lumina` preservation banners.
- **Storyboard, Vertical X-Sheet, Advanced Timeline Editing & Workflow Guides**:
  - Added the Storyboard panel (grid cards & vertical Japanese storyboard sheet, built-in mini sketchpad, audio-synced Animatic preview, long/paged PNG, printable HTML/PDF, CSV export, `.lumina` persistence) with one-click **Apply to Timeline** (Shot Markers, clips, and rough cel import).
  - Added Ctrl multi-clip batch shifting, non-destructive head/tail clip trimming, one-click cel renumbering, and a live-synced vertical **X-Sheet Drawer** (`○` keyframe / `●` inbetween toggles + CSV export).
  - Added a 4-locale **Workflow & Pro Tips** section (5 practical guides) to the Help Center.
- **CSP Export Presets, Batch Export & Core Architecture Modularization**: Added persistent custom export presets (with 4 built-in presets) and dual-source Batch Export (open canvases or top-level groups/layers with naming templates and zero-recompression ZIP packaging), plus modular decomposition of `LayerManager`, `CanvasWorkspace`, and `room-manager`.

---

## 日本語

### Lumina Drift Paint v1.5.7

> **対象範囲**：プロジェクト方針により、本バージョンには「3D プリミティブ／3D デッサン人形」機能は**含まれません**。

#### 主な更新内容と改善

- **グローバル読み込み操作ロック（Loading Input Guard）**：`.lumina`／`.psd`／`.kra` の読み込み、画像ドロップ／取り込み、キャンバス切替、マルチプレイ同期、保存・書き出し中に操作を自動ロックし、誤操作による破損を防止します。タイムアウト時の安全な再試行／キャンセル導線を備え、解除遅延は `10 ms` 未満です。
- **初回読み込みとフロントエンドバンドルの大幅軽量化**：4 言語のロケールを動的オンデマンド読み込みへ移行し、PixiJS・書き出しライブラリ・QuickJS プラグイン実行環境・重いパネルを遅延分割。初回エントリーバンドルを `v1.5.5` 比で **`-47.1%` raw（`-49.1%` gzip）** 削減し、言語切替時も白画面なしで即座に反映されます。
- **モバイル向けデュアルトラック無劣化 GPU 描画＆巨大キャンバス／1,600 フレーム長尺アニメ最適化**：
  - ローカル作画時は 1:1 無劣化 Sandwich Cache（54 レイヤー WebGL2 検証でピクセル差分 0）、マルチプレイ時は自動的にバイパス＆同フレームの遠隔タイル更新を統合。`4000×4000`／`8000×4500`／`8000×8000` でスパースタイル＋OPFS／IndexedDB コールドタイル退避（100% 無劣化復元・約 60 FPS・OOM ゼロ）を実現し、任意設定の「巨大キャンバス高速ナビプレビュー」（既定オフ）を追加しました。
  - `4000×3000`（1,600 フレーム × 400 枚の独立セル）の長尺アニメ制作向けに、コマ打ち重複排除（75% 削減）・非表示セルマスク休眠・64 MiB スライディングウィンドウ 24fps RAM プロキシ再生・仮想化タイムライン（1,600 フレーム横スクロール `61.5 FPS`）を実装しました。
  - マルチプレイ巨大キャンバス同期に MessagePack スナップショット（転送量 **`-72.9%`**）とビューポート優先チャンクストリーミングを導入し、70ms WAN 環境下でも `8000×8000` の入室復元を約 `1.0 秒` に短縮しました。
- **スマホ単体・サーバー不要 WebRTC P2P ワンクリック開室＆接続ガイド刷新**：4 言語の接続ガイドを刷新し、スマホ単体 P2P 開室・PC（Port 3000）ホスト・友人のサーバー参加を明確に分離。6 桁ルームコードのスター型接続（最大 6 人）、64 KB LZ4 分割転送、完全オフライン SDP 招待／応答コード、公開 STUN＋カスタム TURN／対称 NAT 診断、15 秒 ICE Restart 自動再接続、ホスト離脱時の `.lumina` ワンクリック保護保存バナーに対応しました。
- **絵コンテ（Storyboard）・縦型タイムシート（X-Sheet）・高度なクリップ編集＆実践ガイド**：
  - 絵コンテパネル（カード／日本式縦型コンテ表、簡易スケッチキャンバス、音声同期アニマティック再生、縦長／ページ分割 PNG・印刷用 HTML／PDF・CSV 書き出し、`.lumina` 保存）と「タイムラインへ一括反映」を追加しました。
  - タイムラインに Ctrl 複数クリップ一括移動、クリップ先頭／末尾の非破壊トリミング、セル番号一括整理、および再生ヘッド連動の縦型タイムシート（X-Sheet：原画 `○`／動画 `●` 切替・CSV 出力）を追加しました。
  - ヘルプセンターに 4 言語の「実践ワークフローとコツ」専用カテゴリ（実践ガイド 5 記事）を新設しました。
- **CSP 風書き出しプリセット・一括書き出し＆コアモジュール分割**：カスタム書き出しプリセットの永続保存（内蔵 4 種含む）と「開いているキャンバス」／「最上位グループ・レイヤー」の 2 系統一括書き出し（命名テンプレート＆無再圧縮 ZIP）を追加し、`LayerManager`・`CanvasWorkspace`・`room-manager` の段階的モジュール分割を実施しました。
