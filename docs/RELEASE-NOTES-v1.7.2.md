# Lumina Drift Paint v1.7.2 Release Notes（四語系發布說明）

2026-12-14

---

## 繁體中文

### Android / Samsung DeX 外接電繪螢幕感壓與筆觸修復

- 新增「將具有壓力感應的手指輸入轉換為感應筆輸入」開關（預設開啟）與 Android 原生輸入正規化處理：當外接電繪螢幕（如 Huion Kamvas 16 Gen 3 等）在 Android 或 Samsung DeX 下被系統識別為觸控／滑鼠時，依然能完整保留筆壓並繞過單指手勢阻擋。
- 修正重壓筆尖（感壓值輕微超過 1.0）時筆壓瞬間跌落導致斷線的問題，改為平滑夾限至滿壓並鎖定單筆狀態，維持穩定出墨。
- 修正 Android 端快速運筆與過彎時出現斷線、鋸齒折返或生硬轉折的問題：改用單調遞增時間戳批次取樣、停用會與系統重取樣衝突的雙通道事件，並在開啟防抖時保持流暢曲線補間。
- 數位筆與感壓設定頁新增 Android 原生輸入診斷列，方便排查外接裝置感壓訊號。

### 外接電繪螢幕側面按鍵與 USB 滾輪自訂快捷鍵

- 偏好設定「快捷鍵設定」新增「外接電繪板側面按鍵與滾輪」設定區塊（支援 Android / DeX 與桌面端）：按下「偵測側面按鍵／滾輪」即可直接擷取硬體按鍵或滾輪訊號並綁定至任意快捷鍵動作，操作時同步顯示提示。
- Android 端新增「連接 USB 滾輪」輔助介面直讀功能：只安全接管輔助按鍵／滾輪介面（完全不影響繪圖筆感壓），統一順／逆時針旋轉訊號不受轉速影響，並支援滾輪中心按鈕。
- 快捷鍵動作選擇器升級為可搜尋清單，可直接輸入中文／英文動作名稱、快捷鍵組合或關鍵字快速篩選。

### 描邊筆刷、套索描邊與停筆自動形狀畫質修復（全平台）

- 修正描邊筆刷與套索填充描邊在色塊外部無關反鋸齒邊緣產生紅點／雜點，以及內凹轉角長出小凸點的問題。
- 修正描邊與原色塊交界處在不透明底色上殘留淺色縫隙的問題，讓描邊與色塊緊密貼合（同步修復桌面端、網頁端與 Android）。
- 修正同一個圖層上觸發「停筆自動形狀（QuickShape）」時，原本既有筆畫因備份瓦片退化為低解析度預覽圖而變得模糊粗糙的問題，並為瓦片備份複製加上最近鄰（`nearest`）取樣保護，避免拖曳調整形狀時累積模糊。

---

## 简体中文

### Android / Samsung DeX 外接数位屏压感与笔触修复

- 新增"将具有压力感应的手指输入转换为感应笔输入"开关（默认开启）与 Android 原生输入归一化处理：当外接数位屏（如 Huion Kamvas 16 Gen 3 等）在 Android 或 Samsung DeX 下被系统识别为触控／鼠标时，依然能完整保留笔压并绕过单指手势拦截。
- 修复重压笔尖（压感值轻微超过 1.0）时笔压瞬间跌落导致断线的问题，改为平滑限幅至满压并锁定单笔状态，保持稳定出墨。
- 修复 Android 端快速运笔与过弯时出现断线、锯齿折返或生硬折角的问题：改用单调递增时间戳批次采样、停用会与系统重采样冲突的双通道事件，并在开启防抖时保持流畅曲线插值。
- 数位笔与压感设置页新增 Android 原生输入诊断栏，方便排查外接设备压感信号。

### 外接数位屏侧面按键与 USB 滚轮自定义快捷键

- 偏好设置"快捷键设置"新增"外接数位板侧面按键与滚轮"设置区域（支持 Android / DeX 与桌面端）：点击"侦测侧面按键／滚轮"即可直接捕获硬件按键或滚轮信号并绑定至任意快捷键动作，操作时同步显示提示。
- Android 端新增"连接 USB 滚轮"辅助接口直读功能：仅安全接管辅助按键／滚轮接口（完全不影响绘图笔压感），统一顺／逆时针旋转信号不受转速影响，并支持滚轮中心按钮。
- 快捷键动作选择器升级为可搜索列表，可直接输入中英文动作名称、快捷键组合或关键词快速筛选。

### 描边笔刷、套索描边与停笔自动形状画质修复（全平台）

- 修复描边笔刷与套索填充描边在色块外部无关抗锯齿边缘产生杂点，以及内凹转角出现小凸点的问题。
- 修复描边与原色块交界处在不透明底色上残留浅色缝隙的问题，使描边与色块紧密贴合（同步修复桌面端、网页端与 Android）。
- 修复同一个图层上触发"停笔自动形状（QuickShape）"时，原有笔触因备份瓦片退化为低分辨率预览图而变得模糊粗糙的问题，并为瓦片备份复制加上最近邻（`nearest`）采样保护，避免拖动调整形状时累积模糊。

---

## English

### Android / Samsung DeX External Pen Display Pressure & Stroke Fixes

- Added a "Convert pressure-sensitive finger input to stylus input" toggle (enabled by default) along with native Android `StylusInputNormalizer`: external USB pen displays (such as Huion Kamvas 16 Gen 3) downgraded by Android or Samsung DeX to `touch`/`mouse` now retain full analog pressure and bypass finger-gesture blocking.
- Fixed heavy pen pressure slightly exceeding `1.0` dropping abruptly near zero and breaking strokes; overdrive values now clamp smoothly to full pressure while keeping per-stroke state locked.
- Fixed fast-stroke breaks, sawtooth zigzags, and sharp polygonal corners on Android by disabling conflicting `pointerrawupdate` delivery on Android, preserving coalesced batches with monotonic timestamps, and keeping smooth curve interpolation active with stabilization.
- Added a live Android native input diagnostic readout in Pressure settings to help inspect external tablet signals.

### External Tablet Express Keys & USB HID Dial Shortcuts

- Added an "External Tablet Express Keys & Dials" section under Shortcuts settings (Android / DeX & Desktop): capture side buttons and dials live and map them to any shortcut action with instant on-canvas toast feedback.
- Added an Android "Connect USB Dial" auxiliary HID reader that safely claims only the auxiliary key/dial interface without interfering with the pen digitizer, unifying clockwise/counter-clockwise rotation signals regardless of turn speed and supporting dial center buttons.
- Upgraded the shortcut action dropdown to a searchable picker supporting instant filtering by action name, description, shortcut combo, or ID.

### Outline Brush, Lasso Outline & QuickShape Crispness Fixes (All Platforms)

- Fixed stray outline dots appearing on unrelated anti-aliased contours outside the painted region and concave-corner bumps by tightening core color tolerance and filtering lasso outlines to connected seed components.
- Eliminated the pale seam gap between outlines and color fills over opaque backgrounds across Desktop, Web, and Android.
- Fixed existing strokes on the same layer turning blurry or blocky when QuickShape snaps on Android or large canvases: clean-cached backup tiles are now restored in-place on the GPU instead of falling back to the low-res sparse preview, and `TileAtlas.copy()` enforces `nearest` sampling to prevent cumulative softening while adjusting shapes.

---

## 日本語

### Android / Samsung DeX 外部液タブの筆圧・ストローク修正

- 「筆圧対応の指入力をスタイラス入力に変換」スイッチ（既定でオン）と Android ネイティブ入力正規化を追加：Android や Samsung DeX でタッチ／マウス扱いになる外部液タブ（Huion Kamvas 16 Gen 3 など）でも完全な筆圧を保持し、指ジェスチャーの干渉を回避できます。
- 強く押し込んだ際に筆圧値が `1.0` をわずかに超えて `0` 付近に落ち込み線が途切れる不具合を修正し、最大筆圧へ滑らかにクランプしつつストローク状態を安定維持するようにしました。
- Android で素早く描いた際やカーブでの線切れ・ギザギザ・カクつきを修正：競合する `pointerrawupdate` 経路を Android で無効化し、単調増加タイムスタンプで履歴サンプルを保持、手ぶれ補正時も滑らかな曲線補間を維持します。
- 筆圧設定ページに Android ネイティブ入力診断バーを追加しました。

### 外部液タブの側面キー・USB ダイヤルカスタムショートカット

- 環境設定の「ショートカット設定」に「外部ペンタブレット側面キー＆ダイヤル」セクションを追加（Android / DeX およびデスクトップ対応）：側面ボタンやダイヤルをライブ検出して任意のショートカット動作を割り当てでき、実行時にトースト通知を表示します。
- Android 向けに「USB ダイヤル接続」補助 HID 直接読み取りを追加：ペンのデジタイザーに一切干渉せず補助キー／ダイヤルインターフェースのみを安全に取得し、回転速度に依存しない統一的な左右回転シグナルとダイヤル中央ボタンに対応しました。
- ショートカット動作の選択メニューを検索対応ピッカーへ刷新し、日本語・英語の動作名やショートカット表記で素早く絞り込めます。

### フチ取りブラシ・投げなわ塗り・クイックシェイプ画質修正（全プラットフォーム）

- コア色許容差の最適化と連結領域シード判定により、無関係なアンチエイリアス線上に飛び散るノイズ点や内角の小さな突起を解消しました。
- 不透明背景上でフチ取り線と元の塗り領域の間に生じていた淡い隙間を修正し、デスクトップ・Web・Android の全環境で密着したフチ取りを実現しました。
- Android や大キャンバスで同一レイヤー上にクイックシェイプを適用した際、既存の描線が低解像度プレビューへ落ちてぼやけ・粗くなる不具合を修正（GPU タイルへの直接復元と `TileAtlas.copy()` の `nearest` サンプリング保護を追加）。
