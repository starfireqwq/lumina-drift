# Lumina Drift Paint v1.6.6 Release Notes（四語系發布說明）

2026-12-10

---

## 繁體中文

### 合併多個圖層與圖層組

- 多選圖層後可以一次「合併所選圖層」成一層。
- 選一個圖層組可以「合併圖層組」，整組（含巢狀群組）壓成一層；選多個圖層組會一起合成一層。
- 合併後畫面不變，整次合併按一次 Ctrl+Z 就能復原、按一次 Ctrl+Y 就能重做。
- 多人模式只會合併自己的圖層，選到別人的圖層會擋下並提示。
- 用 Cloudflare 公開本機伺服器失敗時，會說明是哪裡出問題，不再一律要你安裝 cloudflared（安裝版本來就內建）。
- 手機上畫布無法復原時，會提示關閉其他分頁或 App，並提供「重新整理頁面」；切回頁面時會自動再試。

---

## 简体中文

### 合并多个图层与图层组

- 多选图层后可以一次“合并所选图层”成一层。
- 选一个图层组可以“合并图层组”，整组（含嵌套组）压成一层；选多个图层组会一起合成一层。
- 合并后画面不变，整次合并按一次 Ctrl+Z 就能撤销、按一次 Ctrl+Y 就能重做。
- 多人模式只会合并自己的图层，选到别人的图层会被拦下并提示。
- 用 Cloudflare 公开本机服务器失败时，会说明是哪里出问题，不再一律要你安装 cloudflared（安装版本来就内置）。
- 手机上画布无法恢复时，会提示关闭其他标签页或 App，并提供“刷新页面”；切回页面时会自动再试。

---

## English

### Merge several layers and layer groups

- Select several layers and use "Merge Selected Layers" to combine them into one.
- Select a layer group and use "Merge Layer Group" to flatten it, nested groups included; selecting several groups merges them all into one layer.
- The picture stays the same, and the whole merge undoes with one Ctrl+Z and redoes with one Ctrl+Y.
- In multiplayer you only merge your own layers; a selection that includes someone else's layer is refused with a message.
- When sharing the local server through Cloudflare fails, the app now says why instead of always asking you to install cloudflared, which the installer already includes.
- When a phone cannot restore the canvas, the app now suggests closing other tabs or apps, offers a Reload page button, and retries automatically when you return to the page.

---

## 日本語

### 複数のレイヤーとレイヤーフォルダーの結合

- 複数のレイヤーを選んで「選択中のレイヤーを結合」で 1 枚にまとめられます。
- レイヤーフォルダーを選ぶと「レイヤーフォルダーを結合」で中のフォルダーも含めて 1 枚に統合できます。複数のフォルダーを選ぶとまとめて 1 枚になります。
- 結合しても見た目は変わらず、Ctrl+Z 1 回で元に戻し、Ctrl+Y 1 回でやり直せます。
- マルチプレイでは自分のレイヤーだけを結合します。他の人のレイヤーが含まれていると、理由を表示して結合しません。
- Cloudflare でローカルサーバーを公開できなかったとき、cloudflared のインストールを求めるのではなく原因を表示するようにしました（インストーラーには cloudflared が同梱されています）。
- スマートフォンでキャンバスを復元できないときは、ほかのタブやアプリを閉じるよう案内し、「ページを再読み込み」ボタンを表示します。ページに戻ると自動で再試行します。
