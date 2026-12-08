# Lumina Drift Paint v1.6.2 Release Notes（四語系發布說明）

2026-12-08

---

## 繁體中文

### 檔案互通、批次工作流、Linux 發行與核心模組化

#### `.clip` 動畫與 `.svg` 向量

- `.clip` 唯讀匯入現在可解析多組時間軸並自動選擇主時間軸，將 2D 攝影機關鍵影格映射至攝影機軌道，並匯入音訊軌道的起訖格與中繼資料。需要重新連結的外部音檔會在四語系的結構化匯入摘要中提示。
- `.svg` 可匯入為可編輯向量，支援群組變換、基本形狀與完整路徑指令 `M/L/H/V/C/S/Q/T/A/Z`。解析時禁用外部實體、排除腳本與外部 URL，並限制文件大小與複雜度。可從目前或所有可見向量圖層匯出 SVG 1.1，選擇中心線（`centerline`）或保留筆壓粗細的變寬輪廓（`outline`）。

#### `.ora`、`.procreate` 與批次遷移

- `.ora`（OpenRaster）支援雙向讀寫，包含巢狀群組、圖層偏移、不透明度、可見性與支援的混合模式。桌面版可用 `Ctrl+S` 儲存回原格式。
- `.procreate` 採潔淨室實作的唯讀匯入（非官方相容），可還原支援的圖層、群組、混合模式、剪裁與遮色片。遇到不支援或損毀的資料時，會略過相關項目或在可用時以內嵌縮圖作為點陣參考層，並在四語系摘要說明。批次遷移精靈可將 `.clip`、`.kra`、`.ora`、`.procreate` 轉為 `.lumina`。

#### 全域快速指令列、自動動作與 P2P

- 以 `Ctrl+K`（macOS `Cmd+K`）開啟全域快速指令列，支援多語系模糊搜尋並將最近使用的指令（MRU）置頂。五大來源涵蓋核心操作、濾鏡與調整圖層、工作區版面與面板、自動動作、已啟用外掛的選單指令。
- 自動動作新增 7 種步驟，包括翻轉畫布、調整畫布尺寸、圖層重新命名、設定圖層色標、將圖層轉為點陣、合併可見圖層、套用匯出預設集。舊版 `.lumina-action` 可繼續使用。批次精靈可對選定圖層套用動作並一次復原，也可逐一處理多個檔案，輸出至桌面指定資料夾或在網頁版下載 ZIP，並提供取消、逐檔結果與單檔錯誤隔離。
- P2P 新手指南說明不同 Wi-Fi 下的跨網路連線方式、遇到嚴格網路限制時的桌面一鍵公開連線，以及離線交換碼的三個步驟。介面會攔截貼錯欄位的 `LD1O:`／`LD1A:` 交換碼。

#### 核心模組、驗證與發行資產

- 筆刷清單預覽改用與筆刷引擎相同的計算，依各筆刷的最小尺寸、筆壓曲線、尺寸動態與入筆／出筆收尖繪製，最小尺寸低的筆會像實際下筆一樣頭尾收尖。
- 桌面版新版本通知：除了啟動時檢查，執行期間每 6 小時會再查一次 GitHub Releases；App 在背景時會跳出系統通知，點選即回到視窗，同一版本只通知一次。下載按鈕會依 Windows 安裝版／免安裝版、macOS Apple Silicon／Intel、Linux AppImage／`.deb` 自動挑選對應檔案。
- 筆刷大小／不透明度滑桿可自由停靠：拖曳握把（或從選單選擇）放到畫布上方或下方時變成橫條，左右兩側可放在最外側、工具列與面板之間，或面板與畫布之間，位置會隨版面保存。拖出 App 外的獨立面板視窗標題列改為跟隨目前主題，不再顯示白色系統框。
- 消除鋸齒「弱／中／強」改以畫面像素計算邊緣漸層，並補償同一筆畫內印章重疊造成的邊緣變實，同檔位的線條邊緣更接近 CSP；鉛筆筆尖維持原本的紙紋邊緣。畫線時不再每格檢查 GPU 錯誤，導覽器縮圖在畫線期間每 250 ms 才讀回一次並於停筆後補上最終畫面，減少 CPU 等待顯示卡造成的掉幀。
- `CanvasWorkspace.tsx` 拆出 8 個 hook，行數從 11,887 減至 9,912（16.6%）。`LayerManager.ts` 拆出瓦片、混合、色彩、狀態查詢與快照模組。畫一筆的 60 次 `pointermove` 檢查中，工作區及受測面板重繪皆為 0 次，資訊面板的游標座標獨立更新。
- GitHub Actions 的 CI 測試矩陣會在 PR 與推送至 `main` 時執行建置、Electron 型別檢查、客戶端與伺服器測試、介面邏輯及語系檢查。隔離式 Electron 煙霧測試涵蓋`.svg` 與 `.ora` 來回讀寫、`.procreate` 合成樣本匯入、指令列、批次自動動作與重繪檢查，記錄為 0 個 console 錯誤與 0 個頁面錯誤。四語系的 **3,963** 項翻譯鍵 100% 同步。
- Linux `x64` 的 AppImage／`.deb` 打包已驗證 `.lumina` MIME 檔案關聯，並在隔離 Electron 中實測兩種套件內嵌的 `better-sqlite3` 與 `@node-rs/argon2`。本版發行資產涵蓋 Windows Setup／Portable、macOS `arm64`／`x64` `.pkg`、Linux AppImage／`.deb`、Android APK 與 Web ZIP。

---

## 简体中文

### 文件互通、批量工作流、Linux 发行与核心模块化

#### `.clip` 动画与 `.svg` 矢量

- `.clip` 只读导入现在可解析多组时间轴并自动选择主时间轴，将 2D 摄像机关键帧映射到摄像机轨道，并导入音频轨道的起止帧与元数据。需要重新链接的外部音频文件会在四种语言的结构化导入摘要中提示。
- `.svg` 可导入为可编辑矢量，支持分组变换、基本形状与完整路径指令 `M/L/H/V/C/S/Q/T/A/Z`。解析时禁用外部实体、移除脚本与外部 URL，并限制文档大小和复杂度。可从当前或所有可见矢量图层导出 SVG 1.1，选择中心线（`centerline`）或保留笔压粗细的变宽轮廓（`outline`）。

#### `.ora`、`.procreate` 与批量迁移

- `.ora`（OpenRaster）支持双向读写，包括嵌套分组、图层偏移、不透明度、可见性与受支持的混合模式。桌面版可用 `Ctrl+S` 保存回原格式。
- `.procreate` 提供洁净室实现的只读导入（非官方兼容），可还原受支持的图层、分组、混合模式、剪贴与蒙版。遇到不受支持或损坏的数据时，会跳过相关项目，或在可用时将内嵌缩略图用作栅格参考图层，并在四种语言的摘要中说明。批量迁移向导可将 `.clip`、`.kra`、`.ora`、`.procreate` 转为 `.lumina`。

#### 全局快速命令面板、自动动作与 P2P

- 使用 `Ctrl+K`（macOS `Cmd+K`）打开全局快速命令面板，支持多语言模糊搜索，并将最近使用的命令（MRU）置顶。五类来源涵盖核心操作、滤镜与调整图层、工作区布局与面板、自动动作、已启用插件的菜单命令。
- 自动动作新增 7 种步骤，包括翻转画布、调整画布大小、重命名图层、设置图层色标、栅格化图层、合并可见图层、应用导出预设。旧版 `.lumina-action` 可继续使用。批量向导可对选中的图层应用动作并一次撤销，也可逐个处理多个文件，输出到桌面指定文件夹或在网页版下载 ZIP，并提供取消、逐文件结果与单文件错误隔离。
- P2P 入门指南说明如何跨 Wi-Fi 连接、遇到严格网络限制时如何在桌面版一键开启公网连接，并介绍离线交换码的三个步骤。界面会拦截粘贴到错误输入框的 `LD1O:`／`LD1A:` 交换码。

#### 核心模块、验证与发行资产

- 笔刷列表预览改用与笔刷引擎相同的计算，按各笔刷的最小尺寸、压感曲线、尺寸动态与入笔／出笔收尖绘制，最小尺寸低的笔会像实际下笔一样两端收尖。
- 桌面版新版本通知：除启动时检查外，运行期间每 6 小时会再查一次 GitHub Releases；App 在后台时会弹出系统通知，点击即可回到窗口，同一版本只通知一次。下载按钮会按 Windows 安装版／免安装版、macOS Apple Silicon／Intel、Linux AppImage／`.deb` 自动选择对应文件。
- 笔刷大小／不透明度滑杆可自由停靠：拖动握把（或从菜单选择）放到画布上方或下方时变成横条，左右两侧可放在最外侧、工具栏与面板之间，或面板与画布之间，位置随布局保存。拖出 App 外的独立面板窗口标题栏改为跟随当前主题，不再显示白色系统边框。
- 抗锯齿「弱／中／强」改以屏幕像素计算边缘渐变，并补偿同一笔画内印章重叠导致的边缘变实，同档位的线条边缘更接近 CSP；铅笔笔尖保持原本的纸纹边缘。画线时不再每帧检查 GPU 错误，导航器缩略图在画线期间每 250 ms 才读回一次并在停笔后补上最终画面，减少 CPU 等待显卡造成的掉帧。
- `CanvasWorkspace.tsx` 拆出 8 个 hook，行数从 11,887 减至 9,912（16.6%）。`LayerManager.ts` 拆出瓦片、混合、颜色、状态查询与快照模块。在一笔包含 60 次 `pointermove` 的检查中，工作区和受测面板的重新渲染次数均为 0，信息面板的光标坐标独立更新。
- GitHub Actions 的 CI 测试矩阵在 PR 和推送到 `main` 时运行构建、Electron 类型检查、客户端和服务器测试、界面逻辑与语言检查。隔离式 Electron 冒烟测试覆盖`.svg` 与 `.ora` 往返读写、`.procreate` 合成样本导入、命令面板、批量自动动作与重新渲染检查，记录为 0 个控制台错误和 0 个页面错误。四种语言的 **3,963** 个翻译键 100% 同步。
- Linux `x64` 的 AppImage／`.deb` 打包已验证 `.lumina` MIME 文件关联，并在隔离 Electron 中实测两种软件包内嵌的 `better-sqlite3` 与 `@node-rs/argon2`。本版发行资产涵盖 Windows Setup／Portable、macOS `arm64`／`x64` `.pkg`、Linux AppImage／`.deb`、Android APK 和 Web ZIP。

---

## English

### File interchange, batch workflows, Linux packages, and core modularization

#### `.clip` animation and `.svg` vectors

- Read-only `.clip` import can parse multiple timelines and select the primary timeline automatically. It maps 2D camera keyframes to the camera track and imports audio track frame ranges and metadata. A structured import summary in all four languages flags external audio files that need relinking.
- Import `.svg` as editable vectors with group transforms, basic shapes, and the full set of path commands (`M/L/H/V/C/S/Q/T/A/Z`). The parser disables external entities, strips scripts and external URLs, and limits document size and complexity. Export SVG 1.1 from the active or all visible vector layers as a centerline (`centerline`) or a pressure-sensitive, variable-width outline (`outline`).

#### `.ora`, `.procreate`, and batch migration

- Read and write `.ora` (OpenRaster) with nested groups, layer offsets, opacity, visibility, and supported blend modes. On desktop, `Ctrl+S` can save back to the original format.
- The clean-room, read-only `.procreate` importer provides unofficial compatibility for supported layers, groups, blend modes, clipping, and masks. When it encounters unsupported or damaged data, it skips affected items or uses the embedded thumbnail as a raster reference layer when available. The import summary reports the result in any of the four languages. The batch migration wizard converts `.clip`, `.kra`, `.ora`, and `.procreate` projects to `.lumina`.

#### Global command palette, Auto Actions, and P2P

- Open the global command palette with `Ctrl+K` (`Cmd+K` on macOS). It supports multilingual fuzzy search and puts most recently used commands (MRU) first. Its five sources are core operations, filters and adjustment layers, workspace layouts and panels, saved Auto Actions, and menu commands from enabled plugins.
- Auto Actions supports seven new steps covering canvas flip and resize, layer renaming, layer color labels, layer rasterization, merging visible layers, and applying an export preset. Existing `.lumina-action` files still work. The batch wizard can apply an action to selected layers with a single undo or process multiple files and save to a desktop folder or download a ZIP on the web. It supports cancellation, reports results per file, and isolates individual file errors.
- The P2P setup guide explains connections across different Wi-Fi networks, one-click public connections from the desktop when network restrictions are tight, and the three steps for exchanging offline codes. The interface catches `LD1O:` and `LD1A:` codes pasted into the wrong field.

#### Core modules, verification, and release assets

- Brush list previews now use the same calculation as the brush engine, following each brush's minimum size, pressure curve, size dynamics, and start/end taper, so brushes with a low minimum size taper at both ends like a real stroke.
- Desktop update notices: besides the launch check, the app checks GitHub Releases every 6 hours while running, shows a system notification when it is in the background (clicking it brings the window back), and notifies only once per version. The download button picks the right file for Windows Setup or Portable, macOS Apple Silicon or Intel, and Linux AppImage or `.deb`.
- The brush size and opacity strip can now dock anywhere: drag its grip (or pick from its menu) to put it above or below the canvas as a horizontal bar, or on either side at the outer edge, between the tool rail and the panels, or next to the canvas. The position is saved with the layout. Panel windows popped out of the app now use a title bar in the current theme instead of the white system frame.
- Weak, Medium, and Strong anti-aliasing now size the edge gradient in canvas pixels and compensate for overlapping dabs within a stroke, so line edges at the same level look closer to CSP; pencil tips keep their paper-grain edge. Drawing no longer checks for GPU errors every frame, and the Navigator thumbnail reads back at most every 250 ms while drawing and catches up once the stroke pauses, reducing frame drops from the CPU waiting on the GPU.
- Extracting eight hooks reduced `CanvasWorkspace.tsx` from 11,887 to 9,912 lines (16.6%). `LayerManager.ts` now delegates tile, blend, color, state query, and snapshot logic to separate modules. Over 60 `pointermove` events in a single stroke, the workspace and monitored panels re-rendered zero times. The Info panel's cursor coordinates updated independently.
- The GitHub Actions CI test matrix runs builds, Electron type checks, client and server tests, UI logic checks, and translation checks on PRs and pushes to `main`. The isolated Electron smoke test covered `.svg` and `.ora` round trips, `.procreate` import from a synthetic fixture, the command palette, batch Auto Actions, and re-render checks, with zero console or page errors recorded. All **3,963** translation keys are aligned across the four languages.
- Linux `x64` AppImage and `.deb` packaging checks verified the `.lumina` MIME association and exercised the bundled `better-sqlite3` and `@node-rs/argon2` modules in an isolated Electron environment for both packages. Release assets cover Windows Setup and Portable builds, macOS `arm64` and `x64` `.pkg` installers, Linux AppImage and `.deb` packages, Android APK, and Web ZIP.

---

## 日本語

### ファイルの相互運用、一括処理、Linux パッケージ、コアのモジュール化

#### `.clip` アニメーションと `.svg` ベクター

- `.clip` の読み取り専用インポートで、複数のタイムラインを解析してメインタイムラインを自動選択できます。2D カメラのキーフレームをカメラトラックに割り当て、音声トラックの開始・終了フレームとメタデータを取り込みます。再リンクが必要な外部音声ファイルは、4 言語対応の構造化された読み込み概要に表示されます。
- `.svg` を編集可能なベクターとして読み込めます。グループの変換、基本図形、すべてのパスコマンド（`M/L/H/V/C/S/Q/T/A/Z`）に対応します。解析時は外部エンティティを無効にし、スクリプトと外部 URL を除去して、文書のサイズと複雑さを制限します。現在のベクターレイヤーまたは表示中の全ベクターレイヤーを SVG 1.1 に書き出せます。中心線（`centerline`）と、筆圧による線幅の変化を保持する輪郭（`outline`）を選べます。

#### `.ora`、`.procreate`、一括移行

- `.ora`（OpenRaster）の読み込みと書き出しに対応します。入れ子のグループ、レイヤーのオフセット、不透明度、表示状態、対応する合成モードを扱えます。デスクトップ版では `Ctrl+S` で元の形式に保存できます。
- `.procreate` はクリーンルーム方式による読み取り専用インポート（非公式互換）で、対応するレイヤー、グループ、合成モード、クリッピング、マスクを復元します。未対応または破損したデータがある場合は該当項目をスキップするか、利用可能な内蔵サムネイルをラスター参照レイヤーとして取り込みます。結果は 4 言語対応の概要に表示されます。一括移行ウィザードで `.clip`、`.kra`、`.ora`、`.procreate` を `.lumina` に変換できます。

#### グローバルコマンドパレット、オートアクション、P2P

- `Ctrl+K`（macOS は `Cmd+K`）でグローバルコマンドパレットを開けます。多言語のあいまい検索に対応し、最近使ったコマンド（MRU）を先頭に表示します。対象は基本操作、フィルターと補正レイヤー、ワークスペースのレイアウトとパネル、オートアクション、有効なプラグインのメニューコマンドの 5 系統です。
- オートアクションに 7 つの手順を追加しました。キャンバスの反転とサイズ変更、レイヤー名とカラーラベルの変更、レイヤーのラスタライズ、表示レイヤーの結合、書き出しプリセットの適用が可能です。従来の `.lumina-action` も使えます。一括処理ウィザードでは選択した複数レイヤーに適用して一度に取り消せるほか、複数ファイルを順に処理し、デスクトップでは指定フォルダーへ、Web では ZIP として出力できます。処理の中止、ファイルごとの結果表示、個別のエラー処理にも対応します。
- P2P の入門ガイドで、異なる Wi-Fi 間での接続、ネットワーク制限が厳しい場合に使えるデスクトップ版のワンクリック公開接続、オフライン交換コードの 3 ステップを案内します。`LD1O:` と `LD1A:` のコードを誤った欄に貼り付けた場合は受け付けません。

#### コアモジュール、検証、配布ファイル

- ブラシ一覧のプレビューはブラシエンジンと同じ計算で描画され、各ブラシの最小サイズ、筆圧カーブ、サイズダイナミクス、入り抜きを反映します。最小サイズが小さいブラシは実際の線と同じく両端が細くなります。
- デスクトップ版の新バージョン通知：起動時に加えて実行中も 6 時間ごとに GitHub Releases を確認し、アプリがバックグラウンドのときはシステム通知を表示します（クリックでウィンドウに戻ります）。通知は同じバージョンにつき 1 回です。ダウンロードボタンは Windows インストーラー版／ポータブル版、macOS Apple Silicon／Intel、Linux AppImage／`.deb` に合わせてファイルを選びます。
- ブラシサイズと不透明度のスライダーを自由にドッキングできます。グリップをドラッグ（またはメニューから選択）して、キャンバスの上下では横長のバーに、左右では最も外側、ツールバーとパネルの間、パネルとキャンバスの間に配置でき、位置はレイアウトと一緒に保存されます。アプリの外に切り離したパネルウィンドウのタイトルバーも現在のテーマに合わせて表示されます。
- アンチエイリアスの「弱／中／強」は、エッジのグラデーションをキャンバスのピクセル単位で計算し、1 本の線の中でスタンプが重なってエッジが濃くなる分を補正するようになりました。同じ段階での線のエッジが CSP に近くなります。鉛筆の先端は従来の紙目のエッジのままです。描画中に毎フレーム GPU エラーを確認しなくなり、ナビゲーターのサムネイルは描画中 250 ms ごとに読み戻し、ペンを止めると最終画面に更新されます。CPU が GPU を待つことによるフレーム落ちを減らします。
- `CanvasWorkspace.tsx` から 8 個のフックを切り出し、11,887 行から 9,912 行に削減しました（16.6%）。`LayerManager.ts` のタイル、合成、色、状態照会、スナップショット処理も分割しました。1 ストローク中の 60 回の `pointermove` では、ワークスペースと計測対象のパネルの再レンダリングはいずれも 0 回で、情報パネルのカーソル座標は独立して更新されました。
- GitHub Actions の CI テストマトリクスは PR と `main` へのプッシュで、ビルド、Electron の型チェック、クライアントとサーバーのテスト、UI ロジックと翻訳のチェックを実行します。隔離環境での Electron スモークテストでは、`.svg` と `.ora` の読み込み・書き出し、合成テスト用 `.procreate` ファイルのインポート、コマンドパレット、オートアクションの一括処理、再レンダリングを検証し、コンソールエラーとページエラーはともに 0 件でした。4 言語で **3,963** 個の翻訳キーが 100% 揃っています。
- Linux `x64` の AppImage と `.deb` では `.lumina` の MIME ファイル関連付けを確認し、両パッケージに同梱される `better-sqlite3` と `@node-rs/argon2` を隔離した Electron 環境で検証しました。配布対象は Windows Setup／Portable、macOS `arm64`／`x64` の `.pkg`、Linux AppImage／`.deb`、Android APK、Web ZIP です。
