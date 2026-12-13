# Lumina Drift Paint v1.7.1 Release Notes（四語系發布說明）

2026-12-14

---

## 繁體中文

### 筆刷與 `.sut` 筆刷匯入

- 柔軟的噴槍、低流量與混色筆刷改以高精度浮點緩衝合成，筆觸不再出現一圈圈的色階斷層，淡邊可自然疊加。
- 內建「柔和羽化噴槍」與「經典油畫厚塗筆」重新調校，既有筆刷庫會自動更新並保留原本筆刷顏色。
- 匯入 `.sut` 筆刷時正確區分紙張紋理與筆尖圖案，無筆尖圖時改用圓形筆尖，並完整讀取紋理濃淡、混色、筆壓／速度／隨機效果器與各項筆壓曲線。

### 全新漸層工具、圖形與選取列修正

- 全面重做漸層工具：支援多節點可編輯色標、位置／不透明度／主色與副色及指定色設定、自訂漸層儲存、直線／圓形／橢圓、不重複／重複／反轉／不繪製邊緣、角度刻度吸附、混合模式，以及 8 個預設子工具（含漸層橡皮擦）。
- 圖形工具細分為 6 個子工具（矩形、圓角矩形、橢圓、直線、多邊形、折線），支援透明色擦除與 3–32 邊多邊形；套索工具更新圖示並新增可調防抖。
- 修正選取浮動列：羽化改為局部計算大幅消除大畫布卡頓、點擊羽化後「＋／－」擴張收縮恢復正常運作、修正「進階」按鈕彈出選單無法顯示的問題。

### 圖層、混合模式、多圖層濾鏡、網點與變形

- 滑鼠停在圖層面板混合模式選單上轉動滾輪即可逐步切換混合模式。
- 修復全部 27 種混合模式（顏色減淡、顏色加深、覆蓋、強光、線性光、對比組、差值組、深色／淺色與色彩組等）的瓦片重複殘影與無效問題。
- 支援在圖層面板多選圖層同時套用濾鏡，含多圖層即時預覽與單步復原。
- 修復合併多圖層與圖層組時頻繁跳出無法合併警告的問題；修復漫畫網點鎖定畫布座標不隨縮放平移變形；修復透視／扭曲／斜切／網格變形框隨畫面縮放跑偏。

### 檢視與取色

- 新增一鍵灰階檢視（`Alt+G`）與黑白色輪切換。
- 修復固定灰度取色板在 150% 系統縮放（DPR）下縱向拉長的問題。

### 大畫布效能、PNG 匯出與時光回放升級

- 升級無損緊湊 `.lumina` 瓦片封裝（`ltiles-v2`，完整向下相容舊版檔案）與桌面端原生串流 ZIP 增量存檔：自動略過空瓦片、極簡編碼純色瓦片與無損差分壓縮，大幅縮減專案檔體積；首次存檔不再重讀未變更常駐圖層，後續 `Ctrl+S` 增量存檔僅寫入異動圖層，並確保開檔時可見畫布瓦片完整載入後才進入繪圖。
- 全面加速大畫布開檔、存檔（略過未變更圖層）、GPU 高斯模糊、濾鏡預覽沿用與大量重播紀錄載入。
- 平面圖片匯出（PNG／JPEG／WebP／BMP／TGA）即時顯示進度條並大幅加快大畫布寫出速度、降低記憶體峰值。
- 畫布時光回放新增「預估總時長」與 5 種片尾成圖動效（無動效、淡出收尾、圓形擴散、柔焦浮現、光幕掃描），記錄圖層眼睛開關、用紙顏色與用紙材質切換，並修復舊紀錄最終隱藏草稿與線稿在回放中消失的問題；匯出預設檔名統一改為流光前綴（`lumina_timelapse_`）；影片匯出升級為離線固定 30fps `fastStart` MP4／WebM，流暢不卡頓且可正常顯示總時長與拖動進度條。

---

## 简体中文

### 笔刷与 `.sut` 笔刷导入

- 柔软喷枪、低流量与混色笔刷改用高精度浮点缓冲合成，笔触不再出现一圈圈的色阶断层，淡边可自然叠加。
- 内置"柔和羽化喷枪"与"经典油画厚涂笔"重新调校，已有笔刷库会自动更新并保留原笔刷颜色。
- 导入 `.sut` 笔刷时正确区分纸张纹理与笔尖图案，无笔尖图时使用圆形笔尖，并完整读取纹理浓淡、混色、笔压／速度／随机效果器及各项笔压曲线。

### 全新渐变工具、图形与选区栏修复

- 全面重做渐变工具：支持多节点可编辑色标、位置／不透明度／主色副色及指定色设置、自定义渐变保存、直线／圆形／椭圆、不重复／重复／反转／不绘制边缘、角度刻度吸附、混合模式，以及 8 个预设子工具（含渐变橡皮擦）。
- 图形工具细分为 6 个子工具（矩形、圆角矩形、椭圆、直线、多边形、折线），支持透明色擦除与 3–32 边多边形；套索工具更新图标并新增可调防抖。
- 修复选区浮动栏：羽化改为局部计算消除大画布卡顿，点击羽化后"＋／－"扩张收缩恢复正常工作，修复"进阶"按钮弹出菜单无法显示的问题。

### 图层、混合模式、多图层滤镜、网点与变形

- 鼠标停在图层面板混合模式菜单上滚动滚轮即可逐步切换混合模式。
- 修复全部 27 种混合模式（颜色减淡、颜色加深、叠加、强光、线性光、对比组、差值组、深色／浅色与色彩组等）的瓦片重复残影与无效问题。
- 支持在图层面板多选图层同时应用滤镜，包含多图层实时预览与单步撤销。
- 修复合并多图层与图层组时频繁提示无法合并的问题；修复漫画网点锁定画布坐标不随缩放平移变形；修复透视／扭曲／斜切／网格变形框随画面缩放偏移。

### 视图与取色

- 新增一键灰度视图（`Alt+G`）与黑白灰阶色轮切换。
- 修复固定灰度取色板在 150% 系统缩放（DPR）下纵向拉伸的问题。

### 大画布性能、PNG 导出与时光回放升级

- 升级无损紧凑 `.lumina` 瓦片封装（`ltiles-v2`，完整向下兼容旧版文件）与桌面端原生流式 ZIP 增量保存：自动跳过空瓦片、极简编码纯色瓦片与无损差分压缩，大幅缩减工程文件体积；首次保存不再重读未修改常驻图层，后续 `Ctrl+S` 增量保存仅写入改动图层，并确保打开文件时可见画布瓦片完全加载后再进入绘图。
- 全面加速大画布开档、保存（跳过未修改图层）、GPU 高斯模糊、滤镜预览复用与大量回放记录加载。
- 平面图片导出（PNG／JPEG／WebP／BMP／TGA）即时显示进度条并大幅加快大画布导出速度、降低内存峰值。
- 画布时光回放新增"预估总时长"与 5 种片尾成图动效（无动效、淡出收尾、圆形扩散、柔焦浮现、光幕扫描），记录图层可见性、纸张颜色与纸张纹理切换，并修复旧记录中最终隐藏的草稿与线稿在回放中消失的问题；导出默认文件名统一为流光前缀（`lumina_timelapse_`）；视频导出升级为离线固定 30fps `fastStart` MP4／WebM，流畅不卡顿且可正常显示总时长与拖动进度条。

---

## English

### Brushes & `.sut` Brush Import

- Soft airbrushes, low-flow brushes, and color-mixing brushes now composite through high-precision floating-point buffers, eliminating 8-bit banding rings and allowing soft edges to build up smoothly.
- Re-tuned the built-in Soft Airbrush and Thick Impasto brushes; existing brush libraries update automatically while preserving brush colors.
- Improved `.sut` brush import: separates paper textures from brush tips, falls back to procedural round tips when no tip image is used, parses complete PNG chunks, and imports texture strength, color mixing, and pressure/speed/random effectors with per-channel pressure curves.

### Redesigned Gradient Tool, Shapes & Selection Bar Fixes

- Rebuilt the Gradient tool with an editable multi-stop color bar (position, opacity, foreground/background/custom color), custom gradient presets, linear/circle/ellipse shapes, edge modes (none/repeat/mirror/clip), angle snapping, blend modes, and 8 preset sub-tools including Gradient Eraser.
- Split Shapes into 6 dedicated sub-tools (rectangle, rounded rectangle, ellipse, line, polygon with 3–32 sides, polyline) with transparent-color erasing; updated the Lasso icon and added adjustable stabilization.
- Fixed Selection bar issues: localized ROI feathering eliminates large-canvas stalls, expand/contract (`+`/`-`) now work cleanly after feathering via grayscale morphology, and fixed the Advanced popover positioning so it opens reliably inside the viewport.

### Layers, Blend Modes, Multi-Layer Filters, Screentone & Transforms

- Scroll the mouse wheel over the layer panel's blend mode menu to step through modes without opening the list.
- Fixed all 27 blend modes (including Color Dodge, Color Burn, Overlay, Hard Light, Linear Light, contrast/difference groups, Darker/Lighter Color, and Hue/Saturation/Color/Luminosity) by applying non-hardware modes at the container level, eliminating sparse tile duplication and non-working modes.
- Added multi-layer filter support: select multiple layers in the Layers panel to preview and apply filters together with single-step `Ctrl+Z` undo.
- Fixed false "cannot preserve appearance" merge errors when merging layers or blend-mode groups; locked manga screentone dots to canvas coordinates across zoom/pan/rotation; fixed perspective/distort/skew/mesh warp handles drifting on viewport zoom.

### View & Color Picker

- Added one-click Grayscale View (`Alt+G`) and a grayscale color wheel toggle.
- Fixed the Value-Locked Picker stretching vertically at 150% system scaling (DPR).

### Large-Canvas Performance, Fast PNG Export & Time-Lapse Upgrade

- Introduced compact lossless `.lumina` tile packing (`ltiles-v2`, fully backward compatible with `ltiles-v1`) and desktop native streaming-ZIP incremental saves: empty tiles are omitted, solid tiles pack to 4 bytes, grayscale/RGBA tiles use lossless delta + DEFLATE compression to dramatically cut project file size, resident layers seed their export cache on load, subsequent `Ctrl+S` saves reuse unchanged layers byte-for-byte, and visible viewport tiles finish hydrating before drawing unlocks.
- Accelerated large-canvas loading, saving (skipping unchanged layers), GPU Gaussian blur, filter preview reuse, and 25,000+ op replay restoration.
- Flat image export (PNG/JPEG/WebP/BMP/TGA) now displays the progress bar immediately, reads chunks asynchronously, and releases staging memory right after export.
- Upgraded Time-Lapse Replay & video export: added an estimated total duration badge and 5 showcase end effects (None, Fade out, Radial expand, Soft zoom, Light wipe); recorded layer visibility/opacity/blend, paper color, and paper texture changes while revealing legacy hidden drafts/lineart during active painting; unified export filename prefixes to `lumina_timelapse_` / `lumina_artwork`; switched video export to offline constant-30fps `WebCodecs` fast-start MP4/WebM with accurate duration and instant seeking.

---

## 日本語

### ブラシと `.sut` ブラシ読み込み

- やわらかいエアブラシ、低流量ブラシ、混色ブラシを高精度浮動小数点バッファ合成に刷新し、8 ビットの階調段差を解消して淡い縁をなめらかに重ねられるようになりました。
- 内蔵の「ソフトエアブラシ」と「油彩厚塗りブラシ」を再調整しました（既存ライブラリは色を保持したまま自動更新されます）。
- `.sut` ブラシ読み込みを改善し、用紙テクスチャとブラシ先端画像を正しく分離、先端画像がない場合は円形先端を使用し、テクスチャ濃度・混色・筆圧／速度／ランダムエフェクターと筆圧カーブを正確に読み込みます。

### グラデーションツール刷新・図形・選択範囲バー修正

- グラデーションツールを全面刷新：複数ノード編集（位置・不透明度・描画色／背景色／指定色）、カスタムプリセット保存、直線／円／楕円、繰り返し／反転／描画しないエッジ設定、角度スナップ、合成モード、グラデーション消しゴムを含む 8 種のプリセットサブツールを追加しました。
- 図形ツールを 6 つの独立サブツール（長方形・角丸長方形・楕円・直線・3〜32 角多角形・折れ線）に分割し透明色消しに対応。投げなわツールのアイコンを更新し手ぶれ補正を追加しました。
- 選択範囲バーを修正：ぼかしの局所 ROI 処理で大キャンバスのフリーズを解消し、ぼかし後の拡大／縮小（＋／－）をグレースケール処理で正常化、「詳細」ポップオーバーが表示されない不具合も修正しました。

### レイヤー・合成モード・複数レイヤーフィルター・トーン・変形

- レイヤーパネルの合成モードメニュー上でホイールを回して前後の合成モードを切り替えられます。
- 覆い焼きカラー、焼き込みカラー、オーバーレイ、ハードライト、リニアライト、比較・差の絶対値系、カラー比較（暗／明）、色相・彩度・カラー・輝度を含む全 27 種の合成モードをコンテナ単位のフィルター適用に統一し、タイル複製ノイズや未適用不具合を解消しました。
- レイヤーパネルで複数レイヤーを選択して一括でフィルターをプレビュー・適用でき、1 回の `Ctrl+Z` で元に戻せるようになりました。
- レイヤー／フォルダー結合時に結合不可エラーが頻発する問題を修正。漫画トーンをキャンバス座標に固定してズーム・移動・回転でも崩れないように改善し、自由変形以外の変形枠がズームでずれる問題も修正しました。

### 表示とカラーピッカー

- ワンクリックのグレースケール表示（`Alt+G`）とモノクロカラーホイール切り替えを追加しました。
- 150% スケーリング（DPR）環境で固定明度カラーピッカーが縦に引き伸ばされる不具合を修正しました。

### 大キャンバス高速化・PNG 書き出し・タイムラプス刷新

- 可逆圧縮 `.lumina` タイル形式（`ltiles-v2`、旧形式と完全後方互換）およびデスクトップ向けネイティブ ZIP 差分保存を導入：透明タイルの省略、単色タイルの 4 バイト格納、グレースケール／RGBA の可逆差分圧縮によりファイルサイズを大幅に削減。読み込み時に常駐レイヤーの書き出しキャッシュを構築して初回保存を高速化し、以降の `Ctrl+S` は未変更レイヤーを無再圧縮で再利用、さらに表示領域内の全タイル読み込み完了後に描画を開始するように改善しました。
- 大キャンバスのファイル読み込み、保存（未変更レイヤーのスキップ）、GPU ガウスぼかし、フィルタープレビュー再利用、大量履歴の復元を高速化しました。
- 統合画像書き出し（PNG／JPEG／WebP／BMP／TGA）で進捗バーが即座に表示され、非同期チャンク処理と即時メモリ解放により高速化・省メモリ化しました。
- タイムラプス再生に「推定再生時間」と 5 種の終了エフェクト（なし・フェードアウト・円形拡散・ソフトズーム・ライトワイプ）を追加。レイヤー表示・用紙色・用紙テクスチャの切り替えを記録し、旧履歴で最終非表示となった下書きや線画も描画中に表示するよう改善、書き出しファイル名も `lumina_timelapse_` へ統一しました。動画書き出しはオフライン固定 30fps の `WebCodecs` fast-start MP4／WebM へ強化しています。
