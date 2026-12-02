# Lumina Drift Paint v1.5.9 Release Notes（四語系發布說明）

---

## 繁體中文

### Lumina Drift Paint v1.5.9（繪圖瓦片閃白熱修＋行動端參考圖匯入修復＋動畫深化 Phase 2 版）

> **範圍說明**：本版本包含兩項實戰關鍵熱修（繪圖瓦片閃白、手機端參考圖／貼圖匯入）以及 Phase 2 完整動畫深化升級，依專案方向不包含 3D 基礎幾何與 3D 人偶參考功能。

#### 重點修復

- **根治繪圖時瓦片閃爍變白（老 Bug 修復）**：
  - 修復 `MipmapView` 在縮放低於 85% 繪製期間呼叫 `gl.generateMipmap()` 時，因前一次 `TileAtlas.draw()` 仍保留圖集 FBO 綁定而在行動端 TBDR GPU（Adreno／Mali 等）觸發回饋競爭，導致整頁瓦片於繪製幀瞬間閃白的底層缺陷；現在於生成 mipmap 前強制解除 FBO 綁定、明確綁定紋理並於異常時自動降級回 Level 0。
  - 修復受限裝置（平板／手機）在 `LayerManager.drawSparse`／`writeRect` 超過軟瓦片預算時，會將螢幕上剛畫完的可見瓦片直接 `spillDrawnTile` 踢除造成白洞與同步讀像素卡頓的問題；改為優先驅逐畫面外瓦片並嚴格保護視窗內正在繪製的可見瓦片。
- **修復手機端（Android APK 與行動瀏覽器）無法匯入參考圖與貼圖**：
  - 升級 Android 原生 `MainActivity.onShowFileChooser` 與 `onActivityResult`：純圖片匯入改保留 `image/*` 喚起系統相簿／照片挑選器、補齊 `EXTRA_ALLOW_MULTIPLE` 並完整解析多選 `ClipData` URI（修復原本多選回傳 `null` 導致無反應的問題）。
  - 修復子視圖（個人參考）、房間參考板與畫布貼圖於手機端回傳空 MIME／`application/octet-stream` 時被靜默過濾的問題，並先將檔案實體化為記憶體 `Blob` 防止 `content://` 權限回收與 IndexedDB 讀取失敗。
  - 將 `display: none` 的檔案輸入改為 `sr-only`／`<label>` 原生觸發、貼圖上傳改經壓縮縮放避免手機原圖超限，並於子視圖與房間參考板空狀態加上一鍵匯入按鈕。

#### Phase 2 動畫深化新功能

- **共用貝茲曲線速率編輯器（Graph Editor）與 2D 攝影機整合**：
  - 新增獨立共用元件 `KeyframeCurveEditor`（支援迷你展開與 220×160px 展開模式），同時繪製**位置進度藍線**與**瞬時速度導數虛線**，支援滑鼠／觸控拖曳 `P1/P2` 控制點、數值微調、6 組緩動預設與對稱翻轉。
  - 2D 攝影機面板整合速率曲線編輯器並新增 **4 組一鍵運鏡範本**（緩慢推進 Zoom In、緩慢拉遠 Zoom Out、橫向搖鏡 Pan、可調振幅與格數的鏡頭震動 Shake）。
  - 時間軸支援**直接拖曳關鍵影格鑽石移動格數**，以及**關鍵影格複製／貼上**（完整保留緩動與貝茲曲線參數）。
- **動畫音軌對嘴參考（Audio Scrubbing ＋ Cue Markers）全面升級**：
  - `AudioTrackMeta` 新增輕量 `cueMarkers`（口型 `A / I / U / E / O / 閉口 / 備註` 與台詞標記），隨 `.lumina` 與多人房間同步（音檔本體仍嚴格保留於本機 IndexedDB）。
  - 逐格試聽（Scrubbing）加入 **5ms 淡入＋8ms 淡出防爆音包絡**與 **45ms 節流尾格自動補播**；波形取樣升級為動態高解析度（每 20ms 1 點，上限 4,096 點）。
  - 時間軸波形畫布直接繪製可點擊跳格的對嘴旗標；音訊軌視窗提供目前格一鍵插入口型／台詞列；直式律表（X-Sheet）新增「音軌對嘴」參考欄。
- **四語系完整覆蓋**：`zh-TW`、`zh-CN`、`en-US`、`ja-JP` 全數 3,369 項翻譯鍵 100% 同步。

---

## 简体中文

### Lumina Drift Paint v1.5.9（绘图瓦片闪白热修＋移动端参考图导入修复＋动画深化 Phase 2 版）

> **范围说明**：本版本包含两项实战关键热修（绘图瓦片闪白、手机端参考图／贴图导入）以及 Phase 2 完整动画深化升级，按项目方向不包含 3D 基础几何与 3D 人偶参考功能。

#### 重点修复

- **根治绘图时瓦片闪烁变白（老 Bug 修复）**：
  - 修复 `MipmapView` 在缩放低于 85% 绘制期间调用 `gl.generateMipmap()` 时，因前一次 `TileAtlas.draw()` 仍保持图集 FBO 绑定而在移动端 TBDR GPU（Adreno／Mali 等）触发反馈竞争导致整页瓦片瞬时闪白的问题；现在生成 mipmap 前强制解除 FBO 绑定，异常时自动降级回 Level 0。
  - 修复平板／手机受限设备在超出软瓦片预算时，`drawSparse`/`writeRect` 会直接将屏幕可见的刚绘制瓦片 `spillDrawnTile` 踢出造成白洞与卡顿的问题；改为优先驱逐画面外瓦片并保护视口内正在绘制的瓦片。
- **修复手机端（Android APK 与移动浏览器）无法导入参考图与贴图**：
  - 升级 Android 原生 `MainActivity` 文件选择器：纯图片导入保留 `image/*` 正常唤起系统相册，补齐多选 `EXTRA_ALLOW_MULTIPLE` 并完整解析 `ClipData` URI。
  - 修复子视图（个人参考）、房间参考板与画布贴图在手机端返回空 MIME／`application/octet-stream` 时被静默丢弃的问题，并将文件先实体化为内存 `Blob` 防止 `content://` 权限回收失效。
  - 将 `display: none` 输入改为 `sr-only`/`<label>` 触发、压缩贴图原图防超限，并在空状态增加一键导入按钮。

#### Phase 2 动画深化新功能

- **共用贝塞尔曲线速率编辑器与 2D 摄像机整合**：新增 `KeyframeCurveEditor`（位置蓝线＋瞬时速度导数虚线、P1/P2 拖拽、6 组预设与对称翻转）；2D 摄像机新增 4 组一键运镜模板（推进／拉远／横摇／震动）；时间轴支持关键帧菱形拖拽移帧与复制／粘贴。
- **动画音轨对口型参考与防爆音试听升级**：`AudioTrackMeta` 新增轻量化 `cueMarkers`（`A/I/U/E/O/闭口/备注` 与台词）；`scrubFrame` 加入 5ms 淡入＋8ms 淡出防爆音包络与尾帧补播；波形动态高达 4,096 点；时间轴波形旗标、音轨窗口快捷口型栏与 X-Sheet 律表「音轨对口型」列全面打通。

---

## English

### Lumina Drift Paint v1.5.9 (Tile Flash & Mobile Reference Hotfix + Phase 2 Animation Release)

> **Scope note**: This release delivers two critical real-world hotfixes (canvas tile flashing while painting and mobile reference/sticker image import) alongside the complete Phase 2 animation workflow upgrade. 3D primitive geometry and 3D mannequin references remain excluded by design.

#### Critical Fixes

- **Fixed Canvas Tile Flashing White While Painting (Long-Standing Bug)**:
  - Fixed a WebGL2 feedback hazard in `MipmapView`: when painting zoomed out (`< 85%`), `TileAtlas.draw()` left the atlas page FBO bound right before `gl.generateMipmap()`, causing mobile TBDR GPUs (Adreno/Mali) to flush/blank entire atlas pages into flashing white squares until pen-up. `MipmapView` now explicitly unbinds active framebuffers before `gl.generateMipmap()`, binds the texture explicitly, and falls back to Level 0 on any GL error.
  - Fixed constrained mobile/tablet `LayerManager.drawSparse()` / `writeRect()` immediately evicting freshly drawn in-view tiles via `spillDrawnTile()` when over the soft tile budget—now evicts offscreen tiles first and protects visible in-viewport tiles being actively painted.
- **Fixed Mobile Reference Image & Sticker Import (Android APK & Mobile Browsers)**:
  - Upgraded Android `MainActivity` file chooser to preserve `image/*` for photo/gallery pickers, enable `EXTRA_ALLOW_MULTIPLE`, add `ACTION_GET_CONTENT` fallback, and parse `ClipData` URIs for multi-selection.
  - Accepted empty / `application/octet-stream` MIME types from mobile `content://` providers in Sub View, Room Reference Board, and Canvas Stickers; materialized blobs into memory before IndexedDB persistence; replaced `display: none` inputs with `sr-only`/`<label>` triggers; compressed large mobile photos for stickers; and added tap-to-import buttons in empty panel states.

#### Phase 2 Animation Upgrades

- **Shared Bezier Curve & Speed Editor + 2D Camera Presets**: Added `KeyframeCurveEditor` (position curve + instantaneous speed derivative dashed curve, draggable P1/P2 handles, 6 presets, mirror flip), 4 one-click 2D camera motion presets (Zoom In, Zoom Out, Horizontal Pan, Camera Shake), and timeline keyframe diamond drag-to-move + copy/paste.
- **Audio Lip-Sync Cue Markers & Click-Free Scrubbing**: Added lightweight synced `cueMarkers` (`A/I/U/E/O/closed/note` + dialogue) to `AudioTrackMeta`, click-free 5ms fade-in / 8ms fade-out linear envelope + trailing tail catch-up to `AudioTrackEngine.scrubFrame()`, dynamic high-resolution waveform peaks (up to 4,096 buckets), interactive cue flags on `AudioWaveformCanvas`, quick mouth-shape insertion bar in `AudioTrackWindow`, and a Lip-Sync reference column in `XSheetDrawer`.
- **Full 4-Locale Parity**: 100% key parity across `zh-TW`, `zh-CN`, `en-US`, and `ja-JP` (3,369 keys each).

---

## 日本語

### Lumina Drift Paint v1.5.9（描画タイル白点滅＆モバイル参考画像修正＋Phase 2 アニメーション強化版）

> **対象範囲**：本バージョンは描画時のタイル白点滅バグ修正、モバイル参考画像／スタンプ読み込み修正、および Phase 2 アニメーション機能強化を含みます。3D プリミティブ／3D デッサン人形機能は対象外です。

#### 主な不具合修正

- **描画中にタイルが一瞬白く点滅する不具合を根本修正**：
  - 85% 未満の縮小表示で描画中に `MipmapView` が `gl.generateMipmap()` を呼ぶ際、`TileAtlas.draw()` の FBO がバインドされたままになり、モバイル TBDR GPU（Adreno／Mali）でアトラスページ全体が白抜け点滅する問題を修正（事前 FBO アンバインド＋エラー時 Level 0 フォールバック）。
  - モバイル／タブレット環境でソフトタイル予算超過時に、画面内の描画中タイルまで `spillDrawnTile` で即座に退避していた問題を修正し、画面外タイルを優先退避して可視タイルを保護しました。
- **モバイル（Android APK・モバイルブラウザ）で参考画像／スタンプを読み込めない不具合を修正**：
  - Android `MainActivity` のファイル選択を改善し、画像選択時は `image/*` でギャラリー／フォトピッカーを起動し、複数選択時の `ClipData` URI を正しく処理するように修正。
  - サブビュー（個人参考）・ルーム参考ボード・スタンプで空 MIME や `application/octet-stream` が弾かれる問題と `content://` 権限失効を修正し、`sr-only`/`<label>` 化・スタンプ画像圧縮・空状態のワンタップ読み込みボタンを追加しました。

#### Phase 2 アニメーション新機能

- **共通ベジェ曲線＆速度カーブエディター＋2D カメラワーク**：位置カーブ＋瞬間速度点線・P1/P2 ドラッグ・6 プリセット・対称反転を備えた `KeyframeCurveEditor`、ワンクリックカメラワーク 4 種（ズームイン／ズームアウト／横パン／カメラ揺れ）、タイムラインのキーフレーム複製・貼り付け＆ドラッグ移動を追加。
- **リップシンク印＆クリック音防止コマ試聴**：`AudioTrackMeta` に口パク印（`A/I/U/E/O/閉口/メモ`＋セリフ）を追加し、5ms/8ms フェード包絡＋末尾コマ補完付きコマ試聴、最大 4,096 点の高精細波形、波形上のクリック可能マーカー、音声パネルのワンタップ口パク登録、X-Sheet タイムシートのリップシンク列を統合しました。
