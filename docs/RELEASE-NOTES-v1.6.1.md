# Lumina Drift Paint v1.6.1 Release Notes（四語系發布說明）

2026-12-08

---

## 繁體中文

### 跨軟體動畫專案互通、色標保留、向量圖層匯入與批次遷移

#### 圖層色標與 `.kra` 動畫

- `.psd` 圖層與資料夾的標籤色（`sheetColor`／`layerColor`）支援 11 色雙向讀寫。
- `.kra` 保留圖層與資料夾的色標（`colorlabel` 0–8），並雙向讀寫 `<animation>` 與 `*.keyframes.xml`，保留已支援動畫的 Hold、空白格、重複引用及關鍵格色標。多層群組賽璐珞在輸出時合成單格，保留畫面外觀與曝光時序。

#### `.clip` 專案唯讀匯入（非官方相容）

- 透過統一專案入口開啟 `.clip`。潔淨室匯入器串流解碼 `CSFCHUNK`、`CHNKSQLi` 與 `CHNKExta` 中的資料與瓦片，還原圖層樹、一般與動畫資料夾、色標、圖層著色、蒙版、時間軸賽璐珞與片段區間。3D 圖層會以可用的轉譯快取轉為點陣，轉換、回退與略過項目會在四語系在地化摘要中說明。
- 受支援的 `VectorObjectList.VectorData` 轉為 Lumina Drift 原生可編輯的 `VectorStroke[]`，可編輯節點、捏拉筆畫、調整線寬、自動接線及使用向量橡皮擦。存成 `.lumina` 後再重開，仍保有向量編輯能力。向量無法還原時，匯入器依序嘗試 100% 與 50% 點陣快取。

#### 標準 `.xdts` 律表與動畫互通包

- 在 X-Sheet 一鍵匯出標準 `.xdts` v5 律表 JSON。匯入時可搭配多圖層 `.psd` 或賽璐珞影像序列，也可直接開啟含律表與素材的 `.zip`，重建多軌時間軸及 Hold、空白格、重複引用與關鍵格。
- 在動畫匯出視窗選擇「動畫互通匯出包（`.zip`）」，可打包多圖層 `.psd`、依軌道分組的 PNG 賽璐珞或兩者皆含。每包皆附 `.xdts` 律表及依介面語系產生的 `README-import.txt`，提供四種語言版本。輸出的 ZIP 可由 Lumina Drift 直接重開，也可依說明匯入其他支援這些交換格式的工具。
- 互通採潔淨室獨立實作，僅以公開交換格式與使用者的作品資料進行雙向轉移，避免散布第三方受保護素材。`.clip` 匯入屬非官方相容。

#### 批次遷移與語系

- 從檔案選單開啟批次專案遷移精靈，選取或拖放多個 `.clip`／`.kra` 檔案，即可轉換成 `.lumina`。可選擇桌面資料夾或 ZIP 下載，並透過 `CanvasBusyLock` 查看進度及即時中止。摘要逐檔列出成功、含回退、略過、失敗與已取消，單檔錯誤由精靈獨立處理。
- `zh-TW`、`zh-CN`、`en-US`、`ja-JP` 四語系共用的 **3,706** 項翻譯鍵均 100% 同步齊全。

---

## 简体中文

### 跨软件动画项目互通、色标保留、矢量图层导入与批量迁移

#### 图层色标与 `.kra` 动画

- `.psd` 图层和文件夹的标记颜色（`sheetColor`／`layerColor`）支持 11 色双向读写。
- `.kra` 保留图层和文件夹色标（`colorlabel` 0–8），并双向读写 `<animation>` 和 `*.keyframes.xml`，保留已支持动画的曝光保持（Hold）、空白帧、重复引用与关键帧色标。导出时将多层组赛璐珞合成为单帧，保留画面外观和曝光时序。

#### `.clip` 项目只读导入（非官方兼容）

- 可通过统一的项目入口打开 `.clip`。洁净室导入器以流式方式解码 `CSFCHUNK`、`CHNKSQLi` 和 `CHNKExta` 中的数据与图块，还原图层树、普通和动画文件夹、色标、图层着色、蒙版、时间轴赛璐珞和片段区间。3D 图层会通过可用的渲染缓存转换为栅格图层，转换、回退和跳过的项目会在四种语言的本地化摘要中说明。
- 支持的 `VectorObjectList.VectorData` 转为 Lumina Drift 原生可编辑的 `VectorStroke[]`，可编辑节点、推拉笔画、调整线宽、自动接线并使用矢量橡皮擦。保存为 `.lumina` 后重新打开，仍可编辑矢量笔画。无法还原矢量时，导入器依次尝试 100% 和 50% 栅格缓存。

#### 标准 `.xdts` 律表与动画互通包

- 在 X-Sheet 一键导出标准 `.xdts` v5 律表 JSON。导入时可搭配多图层 `.psd` 或赛璐珞图像序列，也可直接打开包含律表和素材的 `.zip`，重建多轨时间轴以及 Hold、空白帧、重复引用和关键帧。
- 在动画导出窗口选择「动画互通导出包（`.zip`）」，可打包多图层 `.psd`、按轨道分组的 PNG 赛璐珞，或同时包含两者。每个包均附 `.xdts` 律表和按界面语言生成的 `README-import.txt`，提供四种语言版本。可在 Lumina Drift 中重新打开 ZIP，也可按说明导入其他支持这些交换格式的工具。
- 互通采用独立洁净室实现，仅通过公开的交换格式传输用户作品数据，避免分发第三方受保护的素材。`.clip` 导入属于非官方兼容。

#### 批量迁移与语言

- 从文件菜单打开批量项目迁移向导，选择或拖放多个 `.clip`／`.kra` 文件，即可转换为 `.lumina`。可选择桌面文件夹或下载 ZIP，并通过 `CanvasBusyLock` 查看进度及即时取消。摘要逐文件显示成功、含回退、跳过、失败与已取消，单个文件的错误由向导独立处理。
- `zh-TW`、`zh-CN`、`en-US`、`ja-JP` 四种语言共用的 **3,706** 个翻译键均已 100% 同步。

---

## English

### Animation interchange, layer color labels, vector import, and batch migration

#### Layer color labels and `.kra` animation

- Read and write all 11 supported `.psd` layer and group label colors using `sheetColor` / `layerColor`.
- Preserve `.kra` layer and group labels (`colorlabel` 0–8) and round-trip supported animation through `<animation>` and `*.keyframes.xml`, including holds, blank frames, repeated cel references, and keyframe color labels. Export composites each multilayer cel group into one cel while preserving its appearance and exposure timing.

#### Read-only `.clip` project import (unofficial compatibility)

- Open a `.clip` file from the project file picker. The independent clean-room importer streams data and raster tiles from `CSFCHUNK`, `CHNKSQLi`, and `CHNKExta`. It restores layer hierarchies, ordinary and animation folders, color labels, layer coloring, masks, timeline cels, and clip ranges. The importer rasterizes 3D layers using the available render cache and reports conversions, fallbacks, and skipped items in a localized summary.
- Supported `VectorObjectList.VectorData` becomes editable Lumina Drift `VectorStroke[]` data. You can edit anchors, reshape strokes, change stroke widths, connect lines automatically, and use the vector eraser. Strokes remain editable after saving and reopening as `.lumina`. If vector data cannot be restored, the importer tries the 100% and 50% raster caches in that order.

#### Standard `.xdts` exposure sheets and animation interchange bundles

- Export a standard `.xdts` v5 JSON exposure sheet from the X-Sheet in one click. Import it with layered `.psd` or cel image sequences, or open a `.zip` containing the sheet and assets directly to rebuild tracks, holds, blanks, repeated references, and keyframes.
- Choose the animation interchange bundle (`.zip`) in the animation export dialog to include layered `.psd`, PNG cels grouped by track, or both. Each bundle carries an `.xdts` sheet and a `README-import.txt` generated in the current interface language. Instructions are available in all four supported languages. Reopen the ZIP in Lumina Drift or follow the instructions to import its contents into a tool that supports the exchange formats.
- Two-way interchange uses independent clean-room implementations and publicly documented exchange formats to transfer the user's work and avoid distributing protected third-party assets. `.clip` import provides unofficial compatibility.

#### Batch migration and language coverage

- Open the batch project migration wizard from the File menu, then select or drop multiple `.clip` and `.kra` files to convert them to `.lumina`. Choose a desktop folder or ZIP download, with progress and immediate cancellation through `CanvasBusyLock`. The per-file summary reports success, fallback, skipped, failed, or cancelled. The wizard isolates individual file errors so the rest of the batch can continue.
- All **3,706** translation keys are synchronized across `zh-TW`, `zh-CN`, `en-US`, and `ja-JP` for 100% coverage in each language.

---

## 日本語

### アニメーションデータの相互運用、カラーラベルの保持、ベクター読み込み、一括移行

#### レイヤーのカラーラベルと `.kra` アニメーション

- `.psd` のレイヤーとフォルダーのカラーラベル（`sheetColor`／`layerColor`）を、対応する 11 色すべてで読み書きできます。
- `.kra` のレイヤーとフォルダーのカラーラベル（`colorlabel` 0–8）を保持します。`<animation>` と `*.keyframes.xml` を読み書きし、対応するアニメーションのセルの表示保持（Hold）、空白フレーム、セルの再参照、キーフレームのカラーラベルを維持します。複数レイヤーを含むセルグループは書き出し時に 1 枚のセルに合成し、見た目と露出タイミングを保ちます。

#### `.clip` プロジェクトの読み取り専用インポート（非公式互換）

- 共通のプロジェクトファイル選択画面から `.clip` を開けます。クリーンルーム方式で独立実装したインポーターが `CSFCHUNK`、`CHNKSQLi`、`CHNKExta` のデータとタイルを順次デコードし、レイヤー階層、通常フォルダーとアニメーションフォルダー、カラーラベル、レイヤーカラー、マスク、タイムライン上のセル、クリップ範囲を復元します。3D レイヤーは利用可能なレンダリングキャッシュからラスタライズされます。変換、フォールバック、スキップの内容は、使用中の言語で要約を表示します。
- 対応する `VectorObjectList.VectorData` は、編集可能な Lumina Drift の `VectorStroke[]` に変換されます。アンカー編集、線のつまみ変形、線幅の変更、自動接続、ベクター消しゴムを利用できます。`.lumina` で保存して開き直しても編集できます。ベクターを復元できない場合は、100% と 50% のラスターキャッシュを順に試します。

#### 標準 `.xdts` タイムシートとアニメーション交換パッケージ

- X-Sheet から標準 `.xdts` v5 のタイムシート JSON をワンクリックで書き出せます。複数レイヤーの `.psd` やセルの連番画像を組み合わせて読み込むか、タイムシートと素材を含む `.zip` を直接開くと、複数トラック、表示保持、空白フレーム、再参照、キーフレームを復元できます。
- アニメーション書き出し画面で交換パッケージ（`.zip`）を選ぶと、複数レイヤーの `.psd`、トラックごとにまとめた PNG セル、または両方を同梱できます。パッケージには `.xdts` と、表示言語に合わせて生成される `README-import.txt` が含まれます。手順は 4 言語に対応しています。Lumina Drift で ZIP を開き直すか、手順に沿って対応する交換形式を別のツールに読み込めます。
- 双方向のデータ交換には、クリーンルーム方式の独立実装と公開された交換形式を使用します。ユーザーの作品データを移行し、第三者の保護された素材の配布を避けます。`.clip` の読み込みは非公式の互換機能です。

#### 一括移行と対応言語

- ファイルメニューからプロジェクト一括移行ウィザードを開き、複数の `.clip`／`.kra` ファイルを選択またはドロップして `.lumina` に変換できます。デスクトップのフォルダーに出力するか ZIP でダウンロードでき、`CanvasBusyLock` による進捗表示と即時中止に対応します。結果には成功、フォールバックあり、スキップ、失敗、キャンセルがファイルごとに表示されます。個別のファイルでエラーが発生しても、バッチ内の残りの処理を継続します。
- `zh-TW`、`zh-CN`、`en-US`、`ja-JP` の 4 言語すべてで、翻訳キー **3,706** 件が 100% 同期されています。
