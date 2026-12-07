# Lumina Drift Paint v1.6.0 Release Notes（四語系發布說明）

---

## 繁體中文

### Lumina Drift Paint v1.6.0（多視窗工作區・ColorDrop 封口填色・多人互動平權・富文本與動畫強化版）

> **範圍說明**：`v1.6.0` 是自 `v1.5.9` 以來的重大里程碑版本，涵蓋自由多視窗面板拆出與還原、開放線稿 ColorDrop 拖色封口填色（支援超大畫布分瓦片加速）、9 大分類設定中心與搜尋、滑鼠／觸控模擬感壓與取樣率無關防抖、Clip Studio 風格預設版面與資訊面板、富文本特效、APNG／精靈圖與縮時成品包裝、多人繪茶計時／投票／傳送圖層／雷射筆／P2P 權限平權，以及 `.ase` 色票匯入與自動更新檢查。依專案方向不包含 3D 基礎幾何與 3D 人偶參考功能。

#### 繪圖手感、ColorDrop 拖色填色與尺規變形

- **ColorDrop 開放線稿封口填色與大畫布加速**：
  - 導入距離場封口演算法（設定範圍 `0–12 px`），拖色填充開放線稿不再溢色；自動辨識參考圖層或線稿圖層（亦可切換為所有圖層或跟隨油漆桶設定）。
  - 超過 1,600 萬畫素之超大畫布採用**逐瓦片分塊封口填色**（1024 px 區塊＋邊界延伸，逐像素對齊全畫布結果，於 `13000×7000` 畫布約 1.7 秒完成開放方框封口填色）。
  - 新增果凍水滴形變與圖層範圍擴散動畫、跨獨立色彩視窗直接拖色至主畫布填色；修正 `alphaLock` 行為，並於填色寫入當下即刻註冊撤銷歷史。
- **滑鼠與觸控（手指）模擬感壓與防抖修復**：
  - 新增滑鼠與觸控（手指）的模擬感壓與微調控制，讓無壓感裝置也能畫出自然粗細變化。
  - 為滑鼠與觸控啟用**取樣率無關防抖平滑下限**，修復 Electron 桌面與高回報率／coalesced 輸入下滑鼠與手指筆刷防抖近乎失效的問題（數位筆原本路徑完全保留不受影響）。
- **筆刷速度動態與前後景色抖動**：新增可調全速與平滑度之筆刷速度動態（Worker 與渲染器共用，同步驅動色彩動態）與前後景色抖動（FG/BG Jitter）。
- **透視等角尺規、漸層預設與網格變形**：
  - 透視尺規新增 **30° 等角軸測（Isometric）模式**、消失點鎖定（`vpLocked`）與強制單軸吸附鎖定（自動／VP1／VP2／VP3／垂直）。
  - 漸層對應預設集由 3 組擴充至 **10 組精選預設**，支援持久化自訂漸層預設與一鍵「從目前色票載入色帶」。
  - 網格變形（Mesh Warp）放大觸控熱區（`≥32 px`）、支援方向鍵／`Shift+方向鍵`（1px / 10px）微調與 `Alt` 鍵對稱節點拖曳。

#### 多視窗工作區、預設版面與設定中心重構

- **Clip Studio 風格預設版面與即時資訊（Info）面板**：
  - 預設介面升級為工具列最左、子工具／工具屬性與色彩群組左側停靠、導覽器＋全新 **Info 資訊分頁**置於右上、圖層置於右下（佈局 v7 自動平滑遷移既有自訂佈局，`.lumina-workspace.json` 完整攜帶資訊面板）。
  - Info 面板即時呈現 JS 記憶體、GPU 顯存、Undo 歷史用量、本畫布作畫計時、像素與 DPI 印刷實體尺寸及游標座標，並具備光帶展開與錯落進場動效。
- **面板自由拆出獨立視窗（Pop-out Windows）**：
  - 導覽器、子視圖（參考圖）、鏡像視圖、資訊、色彩、歷史紀錄與**圖層面板**皆可透過選單或拖出視窗邊界拆成獨立 OS／瀏覽器視窗，保留即時狀態與跨視窗快捷鍵轉發，支援一鍵或拖曳停靠回主視窗，重啟軟體自動於原座標與內容尺寸還原。
  - 獨立圖層視窗內開啟之確認對話框、尺規控制視窗與**調整圖層對話框（`AdjustmentLayerDialog`）**皆透過 `PanelWindowPortal` 原生開於該視窗內，攔截 `Esc`/`Enter` 不穿透主畫布，並在停靠或關閉視窗時保留草稿與位置自動回退主視窗。
- **設定視窗（SettingsModal）9 大分類與全域搜尋**：
  - 依使用場景重整為 **9 大專注分類**搭配桌面左側導覽欄，並新增涵蓋 **25 個設定區塊**的即時關鍵字搜尋快跳；修復錄製快捷鍵時按 `Esc` 誤關整個設定視窗。
- **原生體驗與 UI 統一**：
  - 全面以 Lumina 自訂風格 `AtelierModal` 取代系統原生 `confirm`／`alert` 彈窗。
  - 新增 **`F11` Electron 原生全螢幕**（完整覆蓋系統工作列，網頁端支援全螢幕回退）；單機離線模式頂部列隱藏 P2P 開房與連線按鈕保持畫布專注。

#### 圖層、變形、選區、富文本與動畫／縮時強化

- **圖層多選、智慧參考線與系統剪貼簿透明 PNG**：
  - 圖層多選具備專屬青色光帶、4px 左標記條與勾選徽章（相容深／淺色主題），與單一作用中圖層明確區分。
  - 自由變形加入磁吸智慧參考線（畫布邊緣／中心／三等分與其他可見圖層外框，按住 `Ctrl` 暫停吸附）、`X / Y / W / H`（等比鎖定）／旋轉角度數值列及水平／垂直翻轉。
  - 選區新增**內／中／外描邊**（單步復原）、平滑選區與單畫布儲存選區插槽；複製與全新「合併拷貝（`Ctrl+Shift+C`）」可將**透明背景 PNG**直接寫入系統剪貼簿。
- **富文本樣式大幅強化**：新增外層雙描邊、自由旋轉角度、底線／刪除線（同時相容橫排與直排）、文字背景方塊（顏色／不透明度／內距／圓角）、線性漸層填色與文字彎曲變形（弧形／波浪／旗幟）。
- **動畫、縮時成品與滾動自動備份**：
  - 動畫新增 **8-bit 透明背景 APNG 動態貼圖**與 **Sprite Sheet 精靈圖＋JSON Atlas ZIP** 匯出、一鍵淡入／淡出不透明度關鍵影格，以及洋蔥皮「僅顯示關鍵原畫（Keys Only）」。
  - 縮時回放匯出新增結尾停格（`0 / 1.5 / 3` 秒）、`15 / 30 / 60` 秒精準定長配速、原圖／`1:1`／`4:5`／`9:16` 社群裁切與簽名浮水印。
  - 單作品自動滾動保存最新 **5 份時間戳備份（Rolling Autosave）**，可於復原視窗自由挑選開啟。

#### 多人繪茶互動、P2P 權限平權與生態互通

- **房間懸浮計時器、即時投票、雷射筆與傳送圖層到聊天**：
  - 新增可拖曳房間懸浮計時器（含 Web Audio 提示鈴聲與「回合紀念圖 PNG」含主題／日期／繪師簽名匯出）與即時房間投票（角色權限控管、防灌票與聊天室結果公告），同步支援伺服器與 P2P 房間。
  - 聊天室支援從圖層選單一鍵「傳送圖層到聊天」（自動裁切至 1280px 以內、WebP/PNG `< 1.5 MB`、棋盤格預覽、檢視原圖、下載 PNG 與一鍵匯入為新圖層）。
  - 新增多人即時雷射筆（2.5 秒發光漸隱軌跡，不寫入圖層與歷史）。
- **P2P 無伺服器房全面平權**：房主權威圖層 ACL（認領／釋放／轉移／鎖定與越權筆畫自動回滾）、完整中繼聊天室／共用色票／接龍分格／房間參考板，並比照伺服器房間每 30 秒與結束時靜默自動存檔。
- **生態互通與自動更新檢查**：
  - 支援匯入 Adobe `.ase` 二進位色票（RGB／CMYK／GRAY／LAB 自動轉換）；筆刷面板新增關鍵字即時搜尋與分類 `.asbrushpack` 一鍵匯出。
  - 新增全平台 GitHub Releases 自動更新檢查器（啟動延遲 5 秒背景檢查、每日快取、SemVer 比對、自動推薦對應 OS／架構安裝檔、支援略過此版本與手動檢查）。
- **四語系完整覆蓋**：`zh-TW`、`zh-CN`、`en-US`、`ja-JP` 全數 **3,654** 項翻譯鍵 100% 同步齊全。

---

## 简体中文

### Lumina Drift Paint v1.6.0（多窗口工作区・ColorDrop 封口填色・多人互动平权・富文本与动画强化版）

> **范围说明**：`v1.6.0` 是自 `v1.5.9` 以来的重大里程碑版本，涵盖面板自由拆出独立窗口与重启还原、开放线稿 ColorDrop 封口填色（含超大画布分瓦片加速）、9 大分类设置中心与全局搜索、鼠标／触控模拟压感与采样率无关防抖、Clip Studio 风格默认布局与信息面板、富文本特效、APNG／精灵图与延时视频包装、多人计时器／投票／发送图层／激光笔／P2P 权限平权，以及 `.ase` 色板导入与自动更新检查。按项目方向不包含 3D 基础几何与 3D 人偶参考功能。

- **ColorDrop 封口填色、模拟压感与防抖修复**：新增 `0–12 px` 距离场封口填色与 16M px 以上超大画布逐瓦片分块封口（`13000×7000` 约 1.7s）、果冻水滴与图层范围扩散动画、跨独立色轮窗口拖色、即刻注册撤销历史与 `alphaLock` 修复；新增鼠标／触控模拟压感微调及采样率无关防抖平滑下限（修复高回报率与 Electron 下鼠标／手指防抖失效，数位笔路径完整保留）；新增笔刷速度动态与前景色／背景色抖动、30° 等角轴测透视尺规、10 组渐变映射预设与网格变形触控／键盘／对称微调。
- **多窗口工作区、Info 面板与 9 分类设置中心**：默认布局升级为 Clip Studio 风格并新增实时 Info 信息面板（内存／显存／撤销／计时／印刷尺寸／坐标）；导航器、子视图、镜像视图、信息、色彩、历史记录与**图层面板**均支持拆出独立窗口并记住位置与内容尺寸自动重启还原，独立图层窗口内的确认框、尺规窗口与调整图层弹窗均通过 `PanelWindowPortal` 原生内嵌显示；设置中心重组为 **9 大分类＋侧边导航＋25 区块全局搜索**；全面以 `AtelierModal` 取代原生 `confirm`/`alert`，新增 `F11` Electron 原生全屏覆写任务栏，单机模式顶栏精简隐藏联机按钮。
- **图层／变换／选区／富文本与动画延时升级**：图层多选青色高亮识别、自由变换磁吸参考线与数值栏、选区描边／平滑／插槽、透明 PNG 剪贴板互通（含 `Ctrl+Shift+C` 合并拷贝）；富文本新增双层描边、旋转、下划线／删除线、背景框、渐变填充与弧形／波浪／旗帜弯曲；动画新增透明 APNG 贴图与 Sprite Sheet＋JSON Atlas ZIP 导出、一键淡入／淡出关键帧、洋葱皮仅显示关键原画；延时导出新增结尾定格、15/30/60 秒精准定长、多比例裁切与签名水印；每张作品自动滚动保留最新 5 份时间戳备份。
- **多人互动、P2P 平权与生态互通**：新增房间悬浮计时器（含提示音与回合纪念图 PNG 导出）、实时投票、发送图层至聊天室与 2.5 秒激光笔；P2P 无服务器房全面补齐房主权威图层 ACL、聊天／色板／接龙分格／参考板中继与 30 秒静默自动保存；新增 Adobe `.ase` 色板导入、笔刷搜索与 `.asbrushpack` 分类导出，以及全平台 GitHub Releases 自动更新检查。四语系全数 **3,654** 项翻译键 100% 同步。

---

## English

### Lumina Drift Paint v1.6.0 (Pop-out Multi-Window Workspace, Gap-Closing ColorDrop, Multiplayer Parity, Rich Text & Studio Release)

> **Scope note**: `v1.6.0` is a major milestone release building on `v1.5.9`, introducing detachable multi-window panels with restart restore, gap-closing ColorDrop fill (including huge tiled canvases), a 9-category searchable Settings center, simulated mouse/touch pressure and rate-independent stabilizer smoothing, Clip Studio–style default layout with a live Info panel, advanced text styling, APNG / Sprite Sheet & time-lapse finishing, multiplayer room timer / polls / layer-to-chat / laser pointer / full P2P room parity, Adobe `.ase` palette import, and automatic update checking. 3D primitive geometry and 3D mannequin references remain excluded by design.

#### Painting Feel, ColorDrop Gap-Closing & Rulers / Warp

- **Gap-Closing ColorDrop & Huge-Canvas Tiled Acceleration**:
  - Added distance-transform gap closing (`0–12 px` configurable range) so dragged color fills stay inside open line art, with automatic reference/line-art layer detection (or all layers / bucket-synced modes).
  - Implemented **per-tile gap-closing fill** for massive canvases (`≥16M px`, 1024 px blocks with overlap borders, pixel-identical across tile boundaries; fills an open square on a `13000×7000` canvas in ~1.7 s).
  - Added jelly droplet physics and layer-scoped spread animation, cross-window color drag from detached Color panels, immediate undo registration on fill write, and `alphaLock` fix.
- **Simulated Pressure & Rate-Independent Stabilizer for Mouse / Touch**:
  - Added configurable simulated pressure controls for mouse and touch input.
  - Enabled a **rate-independent stabilizer floor** for non-pen (mouse & touch) pointers, fixing near-zero smoothing under Electron desktop and high-polling-rate / coalesced input while keeping the stylus/pen pipeline untouched.
- **Brush Velocity Dynamics & FG/BG Jitter**: Added configurable velocity dynamics (full-speed threshold and smoothing shared by worker and renderer, also driving color dynamics) and foreground/background color jitter.
- **Isometric Ruler, 10 Gradient Presets & Mesh Warp Ergonomics**:
  - Added **30° isometric axonometric mode**, vanishing-point position lock (`vpLocked`), and forced single-axis snap lock (`Auto / VP1 / VP2 / VP3 / Vertical`) to Perspective Rulers.
  - Expanded Gradient Map presets from 3 to **10 curated presets** with persisted custom presets and one-click "Load Ramp from Current Swatches".
  - Enlarged Mesh Warp touch hit zones (`≥32 px`), added Arrow / `Shift+Arrow` (1px / 10px) keyboard nudging, and `Alt`-drag symmetric node movement.

#### Multi-Window Workspace, Default Layout & Settings Redesign

- **Clip Studio–Style Default Layout & Live Info Panel**:
  - Upgraded the default workspace to a Clip Studio–inspired layout (tool rail far left; sub-tools/properties and color dock on the left; navigator + new **Info** tab top-right; layers bottom-right) with Layout v7 migration and portable `.lumina-workspace.json` export/import.
  - Added the live **Info panel** showing JS heap memory, GPU memory, Undo usage, active canvas drawing timer, canvas pixel & DPI print dimensions, and live cursor coordinates.
- **Detachable Pop-out Panel Windows**:
  - Navigator, Sub View (reference images), Mirror View, Info, Color, History, and **Layers** can be popped out into resizable standalone OS/browser windows via menu or tab drag, preserving live state and canvas shortcut forwarding, docking back cleanly, and reopening at their saved content bounds on next launch.
  - Dialogs triggered from a detached Layers window—confirmations, Ruler Controls, and **`AdjustmentLayerDialog`**—render directly inside that window via `PanelWindowPortal` with isolated `Esc`/`Enter` handling and draft-preserving fallback to the main window on close or dock.
- **9-Category SettingsModal with Sidebar & Global Search**:
  - Reorganized Settings into **9 focused categories** with a desktop sidebar and instant global search jumping across **25 setting sections**; fixed `Esc` closing the modal while recording a keyboard shortcut.
- **Native Polish & UI Consistency**:
  - Replaced native browser `confirm`/`alert` popups with unified Lumina **`AtelierModal`** dialogs.
  - Added **`F11` native Electron fullscreen** covering the OS taskbar (with web Fullscreen API fallback), and removed multiplayer P2P/Connect buttons from the top bar in solo offline mode.

#### Layers, Transform, Selection, Rich Text & Animation / Time-Lapse

- **Layer Multi-Select, Smart Guides & Transparent PNG Clipboard**:
  - Distinct cyan highlight wash, 4px accent bar, and check badge for multi-selected layers (light & dark themes).
  - Free Transform gains magenta magnetic smart guides (canvas edges/center/thirds and visible layer bounds, `Ctrl` to bypass), numeric `X / Y / W / H` (ratio-locked) / angle bar, and H/V flip buttons.
  - Selection adds **Inside / Center / Outside stroke** (single undo), selection smoothing, and per-canvas saved selection slots; Copy and **Copy Merged (`Ctrl+Shift+C`)** now write transparent PNGs directly to the system clipboard.
- **Rich Text Styling**: Added outer double stroke, rotation angle, underline/strikethrough (horizontal & vertical text), customizable background box (color/opacity/padding/radius), linear gradient fill, and text warp (`Arc / Wave / Flag`).
- **Animation, Time-Lapse Finishing & Rolling Autosave**:
  - Added 8-bit transparent **APNG animated sticker** export and **Sprite Sheet + JSON Atlas ZIP** export, one-click opacity Fade-In / Fade-Out keyframes, and **Keys-Only** onion skin mode.
  - Time-lapse export adds end hold (`0 / 1.5 / 3 s`), accurate `15 / 30 / 60 s` target pacing, `Original / 1:1 / 4:5 / 9:16` social crops, and signature watermark.
  - Rolling autosave preserves the **5 most recent timestamped backups** per artwork with a dedicated restore picker.

#### Multiplayer Interaction, P2P Parity & Ecosystem

- **Room Timer, Live Polls, Laser Pointer & Send Layer to Chat**:
  - Added draggable Room Floating Timer (Web Audio chime + round keepsake PNG export with theme, date, and artist signatures) and Live Room Polls (role-checked, anti-ballot-stuffing, chat summary) across both Server and P2P rooms.
  - Added **"Send Layer to Chat"** in multiplayer/P2P rooms (auto-cropped ≤1280 px, WebP/PNG `< 1.5 MB`, full preview, PNG download, and one-click import as a new layer) and a real-time **Laser Pointer** (2.5 s glowing fade trail, never written to layers or history).
- **Full Serverless P2P Room Parity**: Host-authoritative layer ACL (claim/release/transfer/lock with `OP_REJECTED` stroke rollback), relayed chat/swatches/grid slots/reference board, and silent 30 s + session-end autosave matching server rooms.
- **Ecosystem & Auto-Update Checker**:
  - Added **Adobe `.ase`** binary palette import (RGB/CMYK/GRAY/LAB), instant brush keyword search, and one-click category `.asbrushpack` export.
  - Added cross-platform **GitHub Releases Update Checker** (5 s deferred background check, 24 h cache, strict SemVer, OS/arch asset recommendation, skip-version persistence, and Settings controls).
- **Full 4-Locale Parity**: 100% key parity across `zh-TW`, `zh-CN`, `en-US`, and `ja-JP` (**3,654 keys** each).

---

## 日本語

### Lumina Drift Paint v1.6.0（マルチウィンドウ作業環境・隙間閉じ ColorDrop・マルチプレイ完全対応・リッチテキスト＆アニメーション強化版）

> **対象範囲**：`v1.6.0` は `v1.5.9` からの大型マイルストーン版であり、パネルの独立ウィンドウ化と再起動復元、隙間閉じ対応 ColorDrop（超大型キャンバスのタイル分割高速化対応）、9 カテゴリー＋横断検索対応の設定センター、マウス／タッチ擬似筆圧＆ポーリングレート非依存手ぶれ補正、Clip Studio 風標準レイアウト＆情報パネル、リッチテキスト装飾、APNG／スプライトシート＆タイムラプス仕上げ、ルームタイマー／投票／レイヤー送信／レーザーポインター／P2P 権限同等化、`.ase` カラーパレット読み込みおよび自動アップデート確認機能を含みます。3D プリミティブ／3D デッサン人形機能は対象外です。

- **描画体験・ColorDrop 隙間閉じ・定規＆メッシュ変形**：距離場ベースの隙間閉じ（`0–12 px`）と 16M px 超キャンバス向けタイル分割隙間閉じ（`13000×7000` 約 1.7 秒）、ゼリードロップ演出、独立カラーウィンドウからのドラッグ塗りつぶし、即座の Undo 登録と `alphaLock` 修正を実装。マウス／タッチ向け擬似筆圧微調整とポーリングレート非依存の手ぶれ補正下限を導入（スタイラス経路はそのまま維持）。速度ダイナミクス・前後景色ジッター、30° 等角投影（アイソメトリック）パース定規、グラデーションマップ 10 種プリセット、メッシュ変形のタッチ領域拡大・矢印キー微調整・`Alt` 対称移動を追加。
- **マルチウィンドウ作業環境・情報パネル・9 カテゴリー設定**：Clip Studio 風の標準レイアウト（Layout v7 自動移行）とリアルタイム **情報（Info）パネル**（メモリ・VRAM・Undo・作画時間・印刷サイズ・座標）を追加。ナビゲーター／サブビュー／ミラービュー／情報／カラー／履歴／**レイヤーパネル**を独立ウィンドウへ切り離し可能にし、位置とサイズを再起動復元。切り離したレイヤーウィンドウから開く確認ダイアログ・定規設定・調整レイヤーダイアログ（`AdjustmentLayerDialog`）は `PanelWindowPortal` により同ウィンドウ内に表示。設定画面を **9 カテゴリー＋サイドバー＋25 セクション横断検索**へ再編。ネイティブ `confirm`/`alert` を `AtelierModal` に統一し、`F11` ネイティブフルスクリーン（タスクバー覆い）およびソロ時のマルチボタン非表示を実装。
- **レイヤー／変形／選択範囲／テキスト＆アニメーション**：レイヤー複数選択ハイライト、自由変形のスマートガイド＆数値バー、選択範囲の境界線描画／滑らか化／保存スロット、透過 PNG のシステムクリップボード対応（`Ctrl+Shift+C` 結合コピー）。テキストに二重縁取り・回転・下線／取り消し線・背景ボックス・グラデーション塗り・ワープ（アーチ／ウェーブ／フラッグ）を追加。透過 **APNG**・**Sprite Sheet＋JSON Atlas ZIP** 書き出し、フェードイン／アウトキーフレーム、原画のみオニオンスキン、タイムラプス尺合わせ（15/30/60 秒）・SNS クロップ・署名透かし・末尾ホールド、作品ごと最新 5 世代ローリング自動保存を追加。
- **マルチプレイ拡張・P2P 完全同等化・エコシステム**：ルームタイマー（効果音＋記念 PNG 書き出し）、リアルタイム投票、レイヤーのチャット送信、2.5 秒レーザーポインターをサーバー＆P2P 双方に実装。P2P サーバーレスルームでホスト権威レイヤー ACL、チャット／パレット／リレー枠／参考ボード中継、30 秒自動保存を完全同等化。Adobe `.ase` 読み込み、ブラシ検索＆`.asbrushpack` 書き出し、GitHub Releases 自動更新チェッカーを追加。4 言語 **3,654 キー** 100% 同期済み。
