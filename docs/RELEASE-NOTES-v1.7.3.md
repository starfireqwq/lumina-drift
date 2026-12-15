# Lumina Drift Paint v1.7.3 Release Notes（四語系發布說明）

2026-12-16

---

## 繁體中文

### 筆刷匯入與筆刷面板

- 修正 Android 老平板匯入大型 Procreate 筆刷集（`.brushset`）或 `.asbrushpack` 時閃退的問題：改為分段讀取檔案，相同的筆尖與材質只處理一次，舊版系統瀏覽器元件也能正確解壓。實測 167 支筆刷的筆刷集，匯入時記憶體用量減少約 7 成。
- 筆刷庫與匯出的 `.asbrushpack` 相同圖片只存一份，同一套筆刷從 217 MB 降到 38 MB。舊的筆刷檔照樣能匯入。
- 筆刷面板底部只留「新增、匯入、匯出」三個按鈕，原本的打包按鈕已併進匯出選單。
- 匯入單支筆刷時直接放進目前所在的筆刷組，不再另開新組。

### 快捷鍵

- 新增長按工具快捷鍵暫時切換：按住工具快捷鍵（例如抓手 H、橡皮擦 E）就能暫時使用該工具，放開後自動切回原本的工具；短按照常切換。可在偏好設定「快捷鍵設定」關閉。

### 修正

- 修正畫到一半未存檔就回到單機／多人選擇畫面後，關閉視窗沒有儲存提示、也關不掉的問題。

> 注意：1.7.2 以前的版本開啟 1.7.3 匯出的 `.asbrushpack` 會缺少筆尖與材質圖片，分享前請對方先更新。

---

## 简体中文

### 笔刷导入与笔刷面板

- 修复 Android 旧平板导入大型 Procreate 笔刷集（`.brushset`）或 `.asbrushpack` 时闪退的问题：改为分段读取文件，相同的笔尖与纹理只处理一次，旧版系统浏览器组件也能正确解压。实测 167 支笔刷的笔刷集，导入时内存占用减少约 7 成。
- 笔刷库与导出的 `.asbrushpack` 相同图片只存一份，同一套笔刷从 217 MB 降到 38 MB。旧的笔刷文件照样能导入。
- 笔刷面板底部只保留“新建、导入、导出”三个按钮，原本的打包按钮已并入导出菜单。
- 导入单支笔刷时直接放进当前所在的笔刷组，不再另开新组。

### 快捷键

- 新增长按工具快捷键临时切换：按住工具快捷键（例如抓手 H、橡皮擦 E）即可临时使用该工具，松开后自动切回原来的工具；短按照常切换。可在偏好设置“快捷键设置”中关闭。

### 修复

- 修复画到一半未保存就回到单机／多人选择画面后，关闭窗口没有保存提示、也关不掉的问题。

> 注意：1.7.2 及更早版本打开 1.7.3 导出的 `.asbrushpack` 会缺少笔尖与纹理图片，分享前请对方先更新。

---

## English

### Brush import and the brush panel

- Fixed the app closing on older Android tablets when importing a large Procreate brush set (`.brushset`) or `.asbrushpack`: files are now read in pieces, each tip and grain is processed once, and older system web views can unpack the archive. Importing a 167-brush set now uses about 70% less memory.
- The brush library and exported `.asbrushpack` files store each image once, taking the same set from 217 MB to 38 MB. Older brush files still import.
- The brush panel footer now has three buttons: New, Import and Export. The pack button moved into the Export menu.
- A single imported brush goes into the brush group you are viewing instead of a new group.

### Shortcuts

- Hold a tool shortcut (such as H for Hand or E for Eraser) to use that tool for a moment; release it to return to your previous tool. A short press still switches tools. You can turn this off under Preferences → Shortcuts.

### Fixes

- Fixed the window not closing, with no save prompt, after leaving an unsaved canvas for the solo / multiplayer screen.

> Note: versions 1.7.2 and earlier open `.asbrushpack` files exported by 1.7.3 without their tip and grain images. Ask others to update before sharing.

---

## 日本語

### ブラシの読み込みとブラシパネル

- 古い Android タブレットで大きな Procreate ブラシセット（`.brushset`）や `.asbrushpack` を読み込むとアプリが終了する問題を修正しました。ファイルを分割して読み込み、同じブラシ先端とテクスチャは一度だけ処理し、古いシステムのブラウザー部品でも展開できるようにしました。167 本のブラシセットで読み込み時のメモリ使用量が約 7 割減りました。
- ブラシライブラリと書き出した `.asbrushpack` では同じ画像を一つだけ保存し、同じセットが 217 MB から 38 MB になりました。以前のブラシファイルもそのまま読み込めます。
- ブラシパネル下部のボタンを「新規・読み込み・書き出し」の三つにまとめ、パック書き出しボタンは書き出しメニューに移しました。
- ブラシを 1 本だけ読み込むと、新しいグループを作らず表示中のグループに追加します。

### ショートカット

- ツールのショートカット（手のひら H、消しゴム E など）を押している間だけそのツールを使い、離すと元のツールに戻るようにしました。短く押すと通常どおり切り替わります。環境設定「ショートカット」でオフにできます。

### 修正

- 保存せずにシングル／マルチの選択画面へ戻ったあと、ウィンドウを閉じても保存確認が出ず閉じられない問題を修正しました。

> 注意：1.7.2 以前のバージョンで 1.7.3 が書き出した `.asbrushpack` を開くと、ブラシ先端とテクスチャ画像が欠けます。共有する前に相手にアップデートしてもらってください。