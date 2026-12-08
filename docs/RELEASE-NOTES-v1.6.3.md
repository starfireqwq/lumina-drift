# Lumina Drift Paint v1.6.3 Release Notes（四語系發布說明）

2026-12-09

---

## 繁體中文

### 下筆跟手修正

- 修正 Windows 多螢幕時筆畫落後游標的問題。主螢幕更新率較高（例如 200 Hz）、App 開在較慢的副螢幕（例如 60 Hz）時，畫面會依主螢幕節奏出圖並堆積，畫約 1 秒後筆畫落後 80–100 ms。現在 Windows 版預設改用跟隨視窗所在螢幕的畫面合成方式，實測副螢幕落後降到約 0 ms，主螢幕不受影響。滑鼠、Windows Ink 與 WinTab 都適用。如需還原舊行為，可用 `--atelier-dcomp` 啟動。
- 修正圖層面板每切換一次圖層就多出一顆調色盤顏色按鈕、最後把不透明度條擠出面板的問題。
- 修正 Windows 工作列上的 App 圖示有時顯示成 Electron 預設圖示的問題。
- 修正大畫布邊縮放邊畫，或放置一段時間後縮放時，紙張底色突然消失只剩灰色背景的問題。
- 修正切換語言後，右上角指令列、快捷鍵面板、內建筆刷與筆刷組別名稱，以及新建圖層的預設名稱仍顯示中文的問題。
- 一併提供 1.6.2 覆蓋版的改進：筆刷大小／不透明度滑桿可停靠於畫布四周、獨立面板視窗標題列跟隨主題、消除鋸齒邊緣接近 CSP，以及畫線時的掉幀修正。

---

## 简体中文

### 落笔跟手修正

- 修正 Windows 多显示器时笔画落后光标的问题。主显示器刷新率较高（例如 200 Hz）、App 位于较慢的副显示器（例如 60 Hz）时，画面会按主显示器节奏出图并堆积，画约 1 秒后笔画落后 80–100 ms。现在 Windows 版默认改用跟随窗口所在显示器的画面合成方式，实测副显示器落后降到约 0 ms，主显示器不受影响。鼠标、Windows Ink 与 WinTab 均适用。如需还原旧行为，可用 `--atelier-dcomp` 启动。
- 修正图层面板每切换一次图层就多出一个调色盘颜色按钮、最终把不透明度条挤出面板的问题。
- 修正 Windows 任务栏上的 App 图标有时显示为 Electron 默认图标的问题。
- 修正大画布边缩放边画，或放置一段时间后缩放时，纸张底色突然消失只剩灰色背景的问题。
- 修正切换语言后，右上角指令栏、快捷键面板、内置笔刷与笔刷组名称，以及新建图层的默认名称仍显示中文的问题。
- 同时包含 1.6.2 覆盖版的改进：笔刷大小／不透明度滑杆可停靠于画布四周、独立面板窗口标题栏跟随主题、抗锯齿边缘接近 CSP，以及画线时的掉帧修正。

---

## English

### Strokes keep up with the pen

- Fixed strokes trailing the cursor on Windows multi-monitor setups. With a faster primary display (for example 200 Hz) and the app on a slower secondary display (for example 60 Hz), frames were paced to the primary display and queued up, so after about a second of drawing the stroke fell 80–100 ms behind. Windows builds now default to a composition path that follows the window's own display; measured lag on the secondary display dropped to about 0 ms, with no change on the primary display. This applies to mouse, Windows Ink and WinTab. Launch with `--atelier-dcomp` to restore the previous behavior.
- Fixed the layer panel gaining an extra palette color button on every layer switch until the opacity bar was pushed out of view.
- Fixed the Windows taskbar sometimes showing the default Electron icon instead of the app icon.
- Fixed the paper color disappearing, leaving only the gray workspace, when zooming while drawing on a large canvas or after leaving it idle for a while.
- Fixed the command bar, quick keys panel, built-in brush and brush group names, and default names for new layers staying in Chinese after switching the interface language.
- Also includes the improvements from the re-uploaded 1.6.2: the brush size/opacity strip docks around the canvas, popped-out panel windows use themed title bars, anti-aliased edges closer to CSP, and fixes for dropped frames while drawing.

---

## 日本語

### ペン追従の改善

- Windows のマルチモニター環境で、線がカーソルより遅れて描かれる問題を修正しました。メインモニターのリフレッシュレートが高く（例：200 Hz）、アプリを遅いサブモニター（例：60 Hz）で使うと、フレームがメインモニターの周期で出力されて溜まり、描き始めて約 1 秒後から線が 80〜100 ms 遅れていました。Windows 版は既定で、ウィンドウがあるモニターに合わせる合成方式を使うようになり、サブモニターでの遅れは実測でほぼ 0 ms になりました。メインモニターへの影響はありません。マウス、Windows Ink、WinTab のすべてに適用されます。以前の動作に戻すには `--atelier-dcomp` を付けて起動してください。
- レイヤーを切り替えるたびにパレットカラーのボタンが増え、不透明度バーがパネルの外に押し出される問題を修正しました。
- Windows のタスクバーでアプリのアイコンが Electron の既定アイコンになることがある問題を修正しました。
- 大きなキャンバスで描きながらズームしたり、しばらく置いてからズームしたりすると、用紙の色が消えて灰色の背景だけになる問題を修正しました。
- 表示言語を切り替えても、右上のコマンドバー、クイックキーパネル、内蔵ブラシとブラシグループの名前、新規レイヤーの既定名が中国語のままだった問題を修正しました。
- 再アップロード版 1.6.2 の改善も含みます：ブラシサイズ／不透明度スライダーをキャンバスの周囲にドッキング、独立パネルウィンドウのタイトルバーがテーマに追従、アンチエイリアスの縁を CSP に近づけ、描画中のフレーム落ちを修正。
