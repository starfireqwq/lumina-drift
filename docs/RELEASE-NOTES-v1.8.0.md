# Lumina Drift Paint v1.8.0 Release Notes（四語系發布說明）

2026-12-20

---

## 繁體中文

### 多鏡頭動畫專案與合成腳本匯出

- **多鏡頭動畫專案（`.luminaproj` 與桌面資料夾專案）**：新增「鏡頭列」面板，可把整部作品拆成多個獨立鏡頭，各自擁有獨立圖層與時間軸；支援拖曳排序、卡號與色標備註、全片連續播放、單鏡頭／全片／逐鏡頭匯出、與一般 `.lumina` 檔雙向互轉（保留影格引用關係）、由分鏡表一鍵建立鏡頭、多開鎖定保護、僅寫入改過鏡頭的增量存檔與自動備份、開檔僅解碼目前鏡頭省記憶體，以及檔案總管縮圖。
- **合成腳本匯出（PNG＋腳本）**：時間軸匯出新增「合成腳本」選項，輸出包含分層 PNG 與 `build-comps.jsx` 的 ZIP，自動建立單鏡頭與全片合成及時間重新對應；調整圖層、混合模式、剪裁遮色片與資料夾效果若無法直接對應則由流光烘焙，確保色彩與畫面和流光一致。
- **動畫與透光台升級**：新增動畫模式工作區、獨立洋蔥皮與透光台視窗、播放面板，以及調整圖層關鍵影格。

### 3D 參考面板與鏡頭投影

- **3D 參考面板**：內建方塊人偶、方塊模型與 glTF／OBJ 模型匯入，支援 3D 相機與透視尺規雙向連動，多人協作房間可即時同步 3D 場景與相機。
- **鏡頭投影與廣角透視**：新增 10 種鏡頭投影濾鏡（Panini、魚眼、柱面、立體投影等），並支援透視平面變形及圖形／選取跟隨透視尺規。

### 非破壞圖層、圖層組合與繪圖工具

- **非破壞圖層**：新增即時複製／陣列複製、非破壞變形、5 種程序化填充（集中線、速度線、網點、雜訊、紙紋，附畫布拖曳把手與 WebGL2 GPU 著色器加速）與外部連結檔案圖層（桌面端支援相對路徑追蹤），完整納入縮時重播紀錄。
- **圖層組合**：可建立並切換多組圖層顯示狀態，支援復原與逐組合批次匯出。
- **擦到交點橡皮擦與滴管強化**：向量與點陣圖層皆支援「參照其他圖層」精準擦到交點；滴管新增取樣範圍（全部／參考圖層／目前圖層）與忽略混合模式／不透明度。
- **筆刷與輔助效率工具**：新增速度自適應防手震、像素完美、馬克筆混合、`Ctrl+Shift+點選` 挑圖層、`Ctrl+Alt+Shift+S` 增量存檔、油漆桶補縫最大 32px、陣列對稱、依顏色分割圖層、網格（`Ctrl+'`）、漫畫切格、閉合路徑文字、彩色印章筆刷、選取轉筆尖、色彩參考、筆刷最近使用排序、彈出調色盤分頁與觸控多指點擊。

### P2P 連線、筆刷匯入與重要修正

- **手機／大廳 P2P 內建官方信令**：6 位房號頁籤改為預設直接啟用內建官方輕量信令（留空即可一鍵開房與加入），新增「測試連通」延遲診斷按鈕、優化 STUN 節點順序，且點開 `?p2p=房號` 分享連結會自動展開 P2P 面板並帶入房號。
- **P2P 同步修正**：修正從首頁大廳建立 P2P 房時的畫布／圖層錯位競態與非離線畫布開房漏送筆畫的問題。
- **筆刷匯入與行動端修正**：補齊 `.brush`／`.brushset` 傾斜不透明度、速度動態、釉彩流率、焦邊與多重筆尖數量對應並支援 `.sutg`；新增觸控取消選取列、拖曳選取外框、低階平板解析度上限與舊版 WebView 設定視窗修正；離線模式隱藏管理後台按鈕避免 404，插件匯入遇到 ZIP 或非 JSON 檔改顯示友善四語系提示。

---

## 简体中文

### 多镜头动画项目与合成脚本导出

- **多镜头动画项目（`.luminaproj` 与桌面文件夹项目）**：新增“镜头列”面板，可将整部作品拆分为多个独立镜头，各自拥有独立图层与时间轴；支持拖拽排序、卡号与色标备注、全片连续播放、单镜头／全片／逐镜头导出、与普通 `.lumina` 文件双向互转（保留赛璐珞引用关系）、从分镜表一键创建镜头、多开锁定防覆盖、仅重写改动镜头的增量保存与自动备份、开档仅解码当前镜头节省内存，以及文件管理器缩略图。
- **合成脚本导出（PNG＋脚本）**：时间轴导出新增“合成脚本”选项，输出包含分层 PNG 与 `build-comps.jsx` 的 ZIP，自动创建单镜头与全片合成及时间重映射；无法直接等价还原的调整图层、混合模式、剪贴蒙版与文件夹效果改由流光烘焙，确保颜色与画面和流光一致。
- **动画与透光台升级**：新增动画模式工作区、独立洋葱皮与透光台窗口、播放面板，以及调整图层关键帧。

### 3D 参考面板与镜头投影

- **3D 参考面板**：内置方块人偶、方块模型与 glTF／OBJ 模型导入，支持 3D 相机与透视尺规双向联动，多人协作房间可实时同步 3D 场景与相机。
- **镜头投影与广角透视**：新增 10 种镜头投影滤镜（Panini、鱼眼、柱面、立体投影等），并支持透视平面变形及图形／选区跟随透视尺规。

### 非破坏图层、图层组合与绘图工具

- **非破坏图层**：新增实时复制／阵列复制、非破坏变形、5 种程序化填充（集中线、速度线、网点、杂色、纸纹，附画布拖拽把手与 WebGL2 GPU 着色器加速）与外部链接文件图层（桌面端支持相对路径追踪），完整记录于缩时回放历史。
- **图层组合**：可保存并切换多组图层显示状态，支持撤销与按组合批量导出。
- **擦到交点橡皮擦与吸管增强**：矢量与栅格图层均支持“参照其他图层”精准擦到交点；吸管新增取样范围（全部／参考图层／当前图层）与忽略混合模式／不透明度。
- **画笔与辅助效率工具**：新增速度自适应防抖、像素完美、马克笔混合、`Ctrl+Shift+点击` 拾取图层、`Ctrl+Alt+Shift+S` 增量保存、油漆桶补缝最大 32px、阵列对称、按颜色拆分图层、网格（`Ctrl+'`）、漫画切格、闭合路径文字、彩色印章画笔、选区转笔尖、色彩参考、画笔最近使用排序、弹出调色盘分页与触控多指点击。

### P2P 联机、画笔导入与重要修复

- **手机／大厅 P2P 内置官方信令**：6 位房号分页默认直接启用内置官方轻量信令（留空即可一键开房与加入），新增“测试连通”延迟诊断按钮、优化 STUN 节点顺序，点开 `?p2p=房号` 分享链接会自动展开 P2P 面板并填入房号。
- **P2P 同步修复**：修复从首页大厅创建 P2P 房时的画布／图层错位竞态，以及非离线画布开房漏发笔触的问题。
- **画笔导入与移动端修复**：补齐 `.brush`／`.brushset` 倾斜不透明度、速度动态、釉彩流率、焦边与多重笔尖数量映射并支持 `.sutg`；新增触控取消选区栏、拖拽选区外框、低阶平板分辨率上限与旧版 WebView 设置窗口修复；离线模式隐藏管理后台按钮避免 404，插件导入遇到 ZIP 或非 JSON 文件改为显示友好提示。

---

## English

### Multi-Shot Animation Projects & Compositing Script Export

- **Multi-Shot Animation Projects (`.luminaproj` & Desktop Folder Projects)**: New Shots panel splits a production into independent shots with their own layers and timelines. Supports drag-and-drop reordering, cut numbers/color tags/notes, full-film playback, single-shot/film/per-shot export, round-trip conversion with standard `.lumina` files (including cel reference ID remapping), one-click shot creation from Storyboard, multi-window folder locking, incremental saves & autosave that only rewrite modified shots, lazy current-shot decoding to save memory, and Explorer folder thumbnails.
- **Compositing Script Export (PNG + Script)**: Timeline export adds a "Compositing script" ZIP output (layered PNGs + `build-comps.jsx`) generating per-shot and full-film compositions with time remapping. Adjustment layers, mismatched blend modes, clipping chains, and folder effects are baked automatically so colors match Lumina accurately.
- **Animation Workspace**: Added Animation workspace preset, standalone Onion Skin & Light Table window, dedicated playback panel, and adjustment layer keyframes.

### 3D Reference Panel & Lens Projections

- **3D Reference Panel**: Built-in box mannequins, primitives, and glTF/OBJ model import with two-way camera sync to the perspective ruler and real-time 3D scene sync in collaborative rooms.
- **Lens Projection Filters**: Added 10 lens projection filters (Panini, fisheye, cylindrical, stereographic, and more), perspective plane transform, and shape/selection snapping to perspective rulers.

### Non-Destructive Live Layers, Layer Comps & Drawing Tools

- **Non-Destructive Live Layers**: Added live clone & array layers, non-destructive live transforms, 5 procedural fills (focus lines, speed lines, halftone, noise, paper — with on-canvas interactive drag handles and WebGL2 GPU shader acceleration), and linked external image layers with desktop relative-path tracking and time-lapse replay labels.
- **Layer Comps**: Save, switch, undo, and batch-export multiple layer visibility configurations.
- **Intersect Eraser & Eyedropper**: Both vector and raster intersect erasers support "Reference Other Layers" with cleaner shared-segment edges; Eyedropper adds sample scope (All / Reference / Current Layer) plus ignore blend mode and opacity options.
- **Brush & Workflow Upgrades**: Speed-adaptive stabilizer, pixel-perfect mode, marker blend mode, `Ctrl+Shift+Click` layer picking, `Ctrl+Alt+Shift+S` incremental save, up to 32px gap closing fill, array symmetry, split layer by color, canvas grid (`Ctrl+'`), comic panel cutter, closed path text, color stamp brushes, selection-to-brush-tip, color reference transfer, recently used brush sorting, popup palette tabs, and multi-finger touch gestures.

### P2P Rooms, Brush Import & Key Fixes

- **Built-in Official P2P Signaling**: The 6-character room code tab now uses the built-in official signaling service out of the box (leave the URL blank to host or join), adds a one-click connectivity latency test button, improves public STUN ordering, and auto-opens the P2P panel when visiting a `?p2p=` share link.
- **P2P Sync Fixes**: Fixed a race condition when hosting a P2P room from the gateway and ensured strokes broadcast reliably when hosting from any active canvas.
- **Brush Import & Mobile/UI Fixes**: Added mapping for tilt opacity, speed dynamics, glazed flow, burnt edges, and shapeCount on `.brush`/`.brushset` imports plus `.sutg` support; added touch deselect bar, draggable selection frames, low-end tablet DPR cap, and legacy WebView settings height fallback; hid the Admin Dashboard button in offline mode to prevent 404 errors; added clear localized guidance when importing ZIP or non-JSON files into Plugin Manager.

---

## 日本語

### マルチショットアニメーションプロジェクトと合成スクリプト書き出し

- **マルチショットアニメーションプロジェクト（`.luminaproj`／デスクトップフォルダー形式）**：新設の「ショット」パネルで作品を複数ショットに分割し、それぞれ独立したレイヤーとタイムラインで管理できます。ドラッグ並び替え、カット番号・カラータグ・メモ、全編再生、単ショット／全編／ショット別書き出し、通常の `.lumina` との相互変換（セル参照 ID の自動付け替え対応）、絵コンテからの一括作成、複数ウィンドウ編集ロック、変更ショットのみ再書き出しする自動バックアップ、現在ショットのみの遅延デコードによる省メモリ化、フォルダーサムネイルに対応しました。
- **コンポジット用スクリプト書き出し（PNG＋スクリプト）**：タイムライン書き出しに「コンポジット用スクリプト」を追加。レイヤー別 PNG と `build-comps.jsx` の ZIP を出力し、各ショットおよび全編コンポジションとタイムリマップを自動構築します。調整レイヤーや合成モード・クリッピング等は自動ベイクし、Lumina と同じ色味を再現します。
- **アニメーション作業環境**：アニメーションモードワークスペース、独立したオニオンスキン＆ライトテーブルウィンドウ、再生パネル、調整レイヤーのキーフレームを追加しました。

### 3D 参照パネルとレンズ投影

- **3D 参照パネル**：箱型デッサン人形・プリミティブ配置・glTF／OBJ 読み込みに対応。パース定規とのカメラ双方向連動や共同制作ルームでの 3D シーン同期も利用できます。
- **レンズ投影フィルターと広角パース**：10 種類のレンズ投影フィルター（パニーニ、魚眼、円筒、ステレオ投影など）、パース平面変形、図形・選択範囲のパース定規追従を追加しました。

### 非破壊ライブレイヤー・レイヤーカンプ・描画ツール

- **非破壊ライブレイヤー**：クローン／配列コピー、非破壊変形、5 種のプロシージャル塗りつぶし（集中線・スピード線・トーン・ノイズ・紙目：キャンバス上の操作ハンドルと WebGL2 GPU シェーダー高速化対応）、外部ファイルリンクレイヤー（デスクトップ相対パス追跡・タイムラプス履歴対応）を追加しました。
- **レイヤーカンプ**：表示状態の組み合わせを保存・切替・一括書き出しでき、取り消しにも対応しました。
- **交点消しゴムとスポイト強化**：ベクター／ラスターともに他レイヤー参照の交点消しゴムに対応し、共有線分の残りを改善。スポイトに参照範囲（すべて／参照レイヤー／現在のレイヤー）と合成モード・不透明度無視オプションを追加しました。
- **ブラシ・効率ツール**：速度連動手ぶれ補正、ピクセルパーフェクト、マーカー混色、`Ctrl+Shift+クリック` でレイヤー選択、`Ctrl+Alt+Shift+S` 連番保存、最大 32px 隙間閉じ塗りつぶし、配列対称、色別レイヤー分割、グリッド（`Ctrl+'`）、コマ割りカッター、閉じたパス文字、カラースタンプブラシ、選択範囲からブラシ先端作成、カラー参照、最近使ったブラシ並び替え、ポップアップパレットタブ、マルチフィンガータッチ操作を追加しました。

### P2P 接続・ブラシ読み込み・主な修正

- **公式シグナリング内蔵の P2P 接続**：6 文字の部屋コードタブで公式軽量シグナリングを既定有効化（空欄のまま部屋作成・参加可能）。ワンクリック接続テスト、STUN 順序最適化、`?p2p=` 共有リンクからの自動パネル展開を追加しました。
- **P2P 同期の修正**：スタート画面から P2P 部屋を作成した際のキャンバス／レイヤー不一致競合と、非オフラインキャンバスからのストローク送信漏れを修正しました。
- **ブラシ読み込みとモバイル／UI 修正**：`.brush`／`.brushset` の傾き不透明度・速度ダイナミクス・グレーズ流量・焼き込みエッジ・shapeCount 対応と `.sutg` 読み込みを追加。タッチ選択解除バー、選択枠ドラッグ、低スペックタブレット解像度上限、旧 WebView 設定画面崩れを修正し、オフライン時の管理ボタン 404 回避およびプラグイン画面での ZIP／非 JSON 向け案内を追加しました。
