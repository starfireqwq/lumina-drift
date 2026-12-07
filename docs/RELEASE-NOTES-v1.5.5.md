# Lumina Drift Paint v1.5.5 Release Notes（四語系發布說明）

> 完整技術變更與實測數據（`v1.5.0` → `v1.5.5`）請參閱 [CHANGELOG-v1.5.0-to-v1.5.5.md](./CHANGELOG-v1.5.0-to-v1.5.5.md)。

---

## 繁體中文

### Lumina Drift Paint v1.5.5

> **範圍說明**：依專案規劃方向，本版本**不包含**「3D 基礎幾何／3D 人偶參考」功能。

#### 重點更新與修正

- **安全加固與穩定性自癒**：強化 Electron IPC 權限檢核、路徑授權白名單與視窗沙盒 Content-Security-Policy；補齊伺服端 CORS／Rate Limiting／Socket 限流防護；新增全平台 WebGL Context Lost 自動復原、ZIP 安全防護與 IndexedDB 剪貼簿。
- **Worker 離執行緒效能與動態記憶體防線**：將 `.lumina`／`.psd`／`.kra` 大檔讀寫與大範圍（`> 1024×1024 px`）填色／間隙補塗／操控變形移至 Web Worker（5100×8500 間隙補塗主執行緒 `maxGap = 17 ms`）；導入動態 Undo 記憶體預算（128–768 MB）與效能監控列。
- **行動端觸控與 Android 原生升級**：Android 改採本機權杖保護的二進位串流存檔（零 `prompt()` 阻塞）；新增原生手掌防誤觸、120Hz 高頻採樣與筆觸預測、ColorDrop 拖色調容差、滑桿記憶刻度、左右手翻轉與純粹模式；**熱修 Android 平板低縮放倍率畫線閃爍問題**。
- **高頻效率面板與創作質感**：新增圖層搜尋多維篩選（`Ctrl+Shift+F`）、同畫布獨立鏡像檢視窗（`Alt+Shift+M`）、可視化歷史面板（`Alt+Shift+H`）與工作區預設集；新增起收筆收尖／後修正、非破壞性用紙紋理、色域遮罩、即時直方圖與濾鏡分屏對比、匯出浮水印與干擾噪點保護。
- **逐格動畫與向量工具深化**：新增純本機 24fps RAM Proxy 播放預快取、洋蔥皮 Out-of-Pegs 離位描繪、高速翻頁鍵（`Shift+\``）與向量線簡化／自動接線；支援**動畫資料夾於時間軸上的片段分割／組合與整段前後拖動**，時間軸軌道即時聯動圖層／資料夾標示色，且**新建動畫膠片自動繼承圖層標示顏色**。
- **影像寫出細項設定與存檔位置選擇**：寫出平面化影像（新增 `.bmp`／`.tga` 並涵蓋 `.png`／`.jpg`／`.webp`）可透過系統對話框選擇存檔位置，支援依原圖縮放率、指定尺寸（`px`/`mm`/`cm`/`in`）或依解析度重新取樣，並可修改與嵌入 **PPI / DPI 中繼資料**（PNG `pHYs`／JPEG JFIF／BMP 標頭與 CMYK／KRA）、重採樣演算法、壓縮品質、透明通道與輸出渲染預覽。
- **多人協作房間權限與分頁體驗修正**：
  - 多人房間匯入 `.lumina`／`.psd`／`.kra` 即時同步至隊友房間列表，保留群組、圖層名、不透明度與像素，並消除切房時短暫進入其他房間的競態問題。
  - 任意多人畫布建立或匯入後皆可即時切換 **公開邀請／房間密碼／白名單限定**（含白名單帳號管理），嚴格界定房主、房間管理員與伺服器管理員權限。
  - 修復多人預設歡迎房間分頁在左下角無法關閉及重啟後仍殘留的問題：所有多人分頁現均支援非破壞性關閉並依伺服器記憶狀態。

---

## 简体中文

### Lumina Drift Paint v1.5.5

> **范围说明**：按项目规划方向，本版本**不包含**“3D 基础几何／3D 人偶参考”功能。

#### 重点更新与修复

- **安全加固与稳定性自愈**：强化 Electron IPC 权限校验、路径授权白名单与窗口沙盒 Content-Security-Policy；补齐服务端 CORS／Rate Limiting／Socket 限流防护；新增全平台 WebGL Context Lost 自动恢复、ZIP 安全防护与 IndexedDB 剪贴板。
- **Worker 离线程性能与动态内存防线**：将 `.lumina`／`.psd`／`.kra` 大文件读写及大范围（`> 1024×1024 px`）填色／间隙补涂／操控变形移至 Web Worker（5100×8500 间隙补涂主线程 `maxGap = 17 ms`）；引入动态 Undo 内存预算（128–768 MB）与性能监控栏。
- **移动端触控与 Android 原生升级**：Android 改为本地令牌保护的二进制流式保存（零 `prompt()` 阻塞）；新增原生手掌防误触、120Hz 高频采样与笔触预测、ColorDrop 拖色调容差、滑块记忆刻度、左右手翻转与纯粹模式；**热修 Android 平板低缩放倍率画线闪烁问题**。
- **高频效率面板与创作质感**：新增图层搜索多维筛选（`Ctrl+Shift+F`）、同画布独立镜像视图（`Alt+Shift+M`）、可视化历史面板（`Alt+Shift+H`）与工作区预设；新增起收笔收尖／后修正、非破坏性纸张纹理、色域遮罩、实时直方图与滤镜分屏对比、导出水印与防盗噪点保护。
- **逐帧动画与矢量工具深化**：新增纯本地 24fps RAM Proxy 播放预缓存、洋葱皮 Out-of-Pegs 离位描摹、高速翻页键（`Shift+\``）以及矢量线简化／自动接线；支持**动画文件夹在时间轴上的片段分割／组合与整段前后拖动**，时间轴轨道实时联动图层／文件夹标示色，且**新建动画胶片自动继承图层标示颜色**。
- **图像导出详细设置与保存位置选择**：导出平面化图像（新增 `.bmp`／`.tga` 并涵盖 `.png`／`.jpg`／`.webp`）可通过系统对话框选择保存位置，支持按原图缩放比例、指定尺寸（`px`/`mm`/`cm`/`in`）或按分辨率重采样，并可修改与写入 **PPI / DPI 元数据**（PNG `pHYs`／JPEG JFIF／BMP 头文件及 CMYK／KRA）、缩放插值方式、压缩质量、透明通道与输出渲染预览。
- **多人协作房间权限与标签页体验修复**：
  - 多人房间导入 `.lumina`／`.psd`／`.kra` 实时同步至队友房间列表，完整保留分组、图层名、不透明度与像素，并消除切房时短暂进入其他房间的竞态问题。
  - 任意多人画布创建或导入后均可随时切换 **公开邀请／房间密码／白名单限定**（含白名单账号管理），严格界定房主、房间管理员与服务器管理员权限边界。
  - 修复多人默认欢迎房间标签页在左下角无法关闭及重启后仍残留的问题：所有多人标签页现均支持非破坏性关闭并按服务器持久化记忆。

---

## English

### Lumina Drift Paint v1.5.5

> **Scope note**: By design, this release intentionally **excludes** 3D primitive geometry and 3D mannequin reference features.

#### Highlights & Fixes

- **Security hardening & WebGL self-healing**: Added strict Electron IPC sender checks, session file-path allowlists, Content-Security-Policy for the sandboxed renderer, server CORS/rate-limiting/socket throttling, automatic WebGL context-loss recovery, ZIP bomb guards, and IndexedDB clipboard storage.
- **Web Worker offloading & dynamic memory guardrails**: Moved large `.lumina`/`.psd`/`.kra` I/O and large-area (`> 1024×1024 px`) Fill / Gap Fill / Puppet Warp operations to dedicated Web Workers (`maxGap = 17 ms` on 5100×8500 gap fill), paired with a dynamic Undo byte budget (128–768 MB) and live performance bar.
- **Mobile touch & Android native overhaul**: Replaced Android `prompt()` Base64 saves with a token-guarded loopback binary streaming bridge (0 blocking prompts), added native palm rejection, 120Hz coalesced/predicted strokes, ColorDrop with live drag threshold, slider bookmarks, left/right-hand flip, Simple Mode, and a **hotfix for Android tablet stroke flickering at low zoom levels**.
- **Efficiency panels & painting feel**: Added multi-criteria Layer Search (`Ctrl+Shift+F`), local Mirror / New View (`Alt+Shift+M`), Visual History (`Alt+Shift+H`), and Workspace Presets; added stroke start/end taper & post-correction, non-destructive paper texture (with screen-accurate export baking), Gamut Mask, live channel histogram with before/after filter split, and export artwork protection (watermarks + Noise Shield).
- **2D animation & vector workflow**: Added local 24fps RAM Proxy playback caching, onion-skin Out-of-Pegs positioning/rotation, drawing-aware fast flipping (`Shift+\``), and vector line Simplify & auto-Connect; added **animation folder clip splitting, merging, and whole-clip horizontal repositioning** on the timeline, **layer/folder label color syncing on timeline tracks**, and **automatic label color inheritance when creating new animation cels**.
- **Detailed image export settings & save location picker**: Flat image exports (including new `.bmp` and `.tga` formats alongside `.png`, `.jpg`, and `.webp`) now support native save location selection, three sizing modes (scale %, explicit dimensions in `px`/`mm`/`cm`/`in`, or PPI-based resampling), custom **PPI / DPI metadata embedding** (PNG `pHYs`, JPEG JFIF, BMP headers, plus CMYK/KRA), scaling method selection, quality & transparency controls, and live render previews.
- **Multiplayer import, room privacy controls & tab fix**:
  - Importing `.lumina`, `.psd`, or `.kra` in multiplayer now broadcasts live to teammates with matching groups, layer names, opacity, and pixels, without transiently joining unrelated rooms.
  - Any room (including imported canvases) can now switch between **Public Invite**, **Room Password**, and **Whitelist Only** (with member management), enforcing strict creator-owner vs. room-admin vs. server-admin boundaries.
  - Fixed the issue where the default multiplayer welcome room tab could not be closed from the bottom-left bar and reappeared after restart; all multiplayer tabs can now be closed non-destructively with per-server persistence.

---

## 日本語

### Lumina Drift Paint v1.5.5

> **対象範囲**：プロジェクト方針により、本バージョンには「3D プリミティブ／3D デッサン人形」機能は**含まれません**。

#### 主な更新内容と修正

- **セキュリティ強化と WebGL 自動復旧**：Electron IPC 送信元検証・パス許可リスト・サンドボックスの Content-Security-Policy を強化し、サーバー側 CORS／レート制限／Socket スロットリングを整備。全プラットフォーム向け WebGL Context Lost 自動復旧、ZIP 安全検証、IndexedDB クリップボードを追加しました。
- **Web Worker オフロードと動的メモリ保護**：大容量 `.lumina`／`.psd`／`.kra` の読み書きと広範囲（`> 1024×1024 px`）塗りつぶし／塗り残し補正／パペットワープを Web Worker へ移行（5100×8500 塗り残し補正でメインスレッド最大停止 `17 ms`）。動的 Undo メモリ上限（128〜768 MB）とパフォーマンスバーを追加しました。
- **モバイル操作と Android ネイティブ刷新**：Android のファイル保存をトークン保護されたバイナリストリーミングへ刷新（`prompt()` ブロッキングゼロ）。ネイティブパームリジェクション、120Hz 高頻度サンプリング＋予測ストローク、ColorDrop、スライダーブックマーク、左右手切替、シンプルモードを追加し、**Android タブレット低倍率時の線ちらつきを修正**しました。
- **作業効率パネルと描き味・色調整**：レイヤー検索・多軸フィルター（`Ctrl+Shift+F`）、独立ミラービュー（`Alt+Shift+M`）、ビジュアルヒストリー（`Alt+Shift+H`）、ワークスペースプリセットを追加。入り抜き・後補正、非破壊の紙質感オーバーレイ、ガモットマスク、リアルタイムヒストグラム＆フィルター分割比較、書き出し透かし／ノイズ保護も搭載しました。
- **2D アニメーションとベクター強化**：ローカル 24fps RAM プロキシ再生キャッシュ、オニオンスキン Out-of-Pegs ずらし描き、高速パラパラ（`Shift+\``）、ベクター線単純化・自動連結を追加。さらに**タイムライン上でのアニメーションフォルダーのクリップ分割／結合・全体ドラッグ移動**、**レイヤー／フォルダーのパレット色連動**、**新規アニメーションセル作成時のパレット色自動継承**に対応しました。
- **画像書き出しの詳細設定と保存先選択**：平面化画像の書き出し（`.bmp`／`.tga` を追加、`.png`／`.jpg`／`.webp` 含む）でネイティブの保存先選択に対応し、拡縮率・サイズ指定（`px`/`mm`/`cm`/`in`）・解像度リサンプルの 3 モード、**PPI / DPI メタデータ埋め込み**（PNG `pHYs`／JPEG JFIF／BMP ヘッダーおよび CMYK／KRA）、拡大縮小処理、品質・透過設定、出力プレビューを追加しました。
- **共同お絵描きルーム権限とタブ修正**：
  - マルチプレイ時の `.lumina`／`.psd`／`.kra` 読み込みが他メンバーのルーム一覧へリアルタイム反映され、グループ・レイヤー名・不透明度・ピクセルが一致し、無関係なルームへの一時入室を防止します。
  - 作成／読み込み後の任意のキャンバスで **公開招待／ルームパスワード／ホワイトリスト限定** を随時切替可能にし、オーナー・ルーム管理者・サーバー管理者の権限境界を厳格化しました。
  - 左下のデフォルト歓迎ルームタブを閉じられず再起動後も残る不具合を修正し、すべてのマルチプレイタブをサーバー単位で非破壊的に閉じられるようにしました。
