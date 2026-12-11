# Lumina Drift Paint v1.6.7 Release Notes（四語系發布說明）

2026-12-11

---

## 繁體中文

### 繪圖重播可以跟著 .lumina 換裝置

- 設定新增「繪圖重播紀錄也存進 .lumina」（預設關閉，紀錄只存在這台裝置）。開啟後，作品換到別台裝置繼續畫，重播也能從頭接續，不會少掉中間的過程。
- 重播紀錄會縮小成 1080p（可選 2K、4K，依畫布大小調整，不會放大）並壓縮保存，整個檔案維持在手機打得開的 512MB 內；超過時最早的段落會抽格變稀疏，重播不會中斷。
- 開啟設定後第一次按 Ctrl+S 會另存成「原檔名-replay.lumina」，原本的檔案保持不變；之後就正常存到新檔。
- 開啟沒有重播紀錄的檔案時，重播會從開檔時的畫面開始，不再從空白畫布開始。

### 其他改進

- 開啟已在分頁中的檔案時，如果檔案已在別處（例如雲端同步資料夾）被修改，會重新讀取最新內容，舊分頁也不會再把新檔蓋掉。
- C 鍵改為在描繪色和透明色之間切換；「調整畫布」改為 Ctrl+Alt+R。
- 縮時重播視窗可以按 Esc 關閉。
- 右鍵輪盤加上展開與收起動畫，中心選色器加大，不再和外圈顏色擠在一起。

---

## 简体中文

### 绘图回放可以跟着 .lumina 换设备

- 设置新增“绘图回放记录也存进 .lumina”（默认关闭，记录只存在这台设备）。开启后，作品换到别的设备继续画，回放也能从头接上，不会缺少中间的过程。
- 回放记录会缩小为 1080p（可选 2K、4K，按画布大小调整，不会放大）并压缩保存，整个文件保持在手机能打开的 512MB 内；超过时最早的段落会抽帧变稀疏，回放不会中断。
- 开启设置后第一次按 Ctrl+S 会另存为“原文件名-replay.lumina”，原文件保持不变；之后正常保存到新文件。
- 打开没有回放记录的文件时，回放会从打开时的画面开始，不再从空白画布开始。

### 其他改进

- 打开已在标签页中的文件时，如果文件已在别处（例如云同步文件夹）被修改，会重新读取最新内容，旧标签页也不会再覆盖新文件。
- C 键改为在描绘色和透明色之间切换；“调整画布”改为 Ctrl+Alt+R。
- 缩时回放窗口可以按 Esc 关闭。
- 右键轮盘加上展开与收起动画，中心取色器加大，不再和外圈颜色挤在一起。

---

## English

### The drawing replay can travel with your .lumina file

- New setting "Also keep the drawing replay in the .lumina file" (off by default: the replay stays on this device). Turn it on and the replay carries on from the start when you keep drawing on another device, with nothing missing in between.
- The replay is kept scaled down to 1080p (2K or 4K optional; fitted to the canvas, never enlarged) and compressed, and the whole file stays within the 512 MB a phone can open. Beyond that the oldest part is thinned out without breaking the replay.
- After turning it on, the first Ctrl+S saves to a new "name-replay.lumina" file and leaves the original as it was; later saves go to the new file.
- A file opened without a replay now starts its replay from the opened picture instead of an empty canvas.

### Other improvements

- Opening a file that is already open in a tab now reloads it when it was changed elsewhere (a cloud sync folder, for example), and the old tab can no longer overwrite the newer file.
- C now switches between the drawing color and the transparent color; Resize Canvas moves to Ctrl+Alt+R.
- Esc closes the time-lapse replay window.
- The right-click wheel opens and closes with an animation, and its centre color picker is larger so it no longer crowds the outer colors.

---

## 日本語

### 描画リプレイを .lumina と一緒に別の端末へ

- 設定に「描画リプレイも .lumina に保存」を追加しました（既定はオフで、リプレイはこの端末だけに保存されます）。オンにすると、別の端末で続きを描いてもリプレイが最初からつながり、途中の過程が欠けません。
- リプレイは 1080p（2K・4K も選択可。キャンバスに合わせ、拡大はしません）に縮小・圧縮して保存し、ファイル全体をスマホで開ける 512 MB 以内に収めます。超える分は古い部分を間引き、リプレイは途切れません。
- オンにした後の最初の Ctrl+S では「元の名前-replay.lumina」として別名保存し、元のファイルは変更しません。以降は新しいファイルに保存します。
- リプレイのないファイルを開いた場合、リプレイは空のキャンバスではなく開いたときの絵から始まります。

### そのほかの改善

- タブで開いているファイルを再度開いたとき、別の場所（クラウド同期フォルダーなど）で変更されていれば最新の内容を読み込み、古いタブが新しいファイルを上書きすることもなくなりました。
- C キーで描画色と透明色を切り替えるようになりました。「キャンバスサイズ変更」は Ctrl+Alt+R に変わりました。
- タイムラプスのリプレイウィンドウを Esc で閉じられるようになりました。
- 右クリックのホイールに開閉アニメーションを追加し、中央のカラーピッカーを大きくして外周の色と重ならないようにしました。
