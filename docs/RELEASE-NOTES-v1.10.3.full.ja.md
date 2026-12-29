# Lumina Drift v1.10.3

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.3.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.3.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.3.full.en.md) [![日本語](images/notes-buttons/ja-on.svg)](RELEASE-NOTES-v1.10.3.full.ja.md)

#### [![かんたん版](images/notes-buttons/short-ja.svg)](RELEASE-NOTES-v1.10.3.ja.md) [![詳細版](images/notes-buttons/full-ja-on.svg)](RELEASE-NOTES-v1.10.3.full.ja.md)

共同制作では、ホストも参加して描く方も全員 1.10.3 にアップデートしてください。

### 1. コマをまたぐ自動彩色 v2 と自動中割り v2

- 自動彩色では 2 段階のしきい値で細い線を保護し、線の端点の位置と向きから隙間をつなぎます。塗りの範囲は線の中心までわずかに広がります。外側の背景を塗りの対象から外し、はみ出しを検出するとすぐに拡張を止めます。
- 幅が 3～4 px しかない領域も、領域同士のつながりと周辺のオプティカルフローを使ってコマ間で対応付け、細い隙間の塗り残しを減らします。
- 自動中割りでは曲率の特徴と線の交差関係から対応点を求めます。弧長と回転を別々に補間することで、大きく回転しても絵が縮みにくくなりました。メッシュには折り返しを抑える剛性制約を加えました。
- 3 つの制御点をドラッグして動きのガイド曲線を調整できます。線が自己交差すると、その箇所に警告が表示されます。

### 2. 手描き 2D アニメーションとライトテーブル（A6）

- アニメーション専用の作業画面にワンタッチで切り替えられます。イラストとアニメーションでウィンドウの配置を別々に記憶します。
- 「オニオンスキンとライトテーブル」ウィンドウの上部で、位置をずらしてトレースするモードや前後の絵を切り替えられます。離れたコマの参照セルや外部画像でも、軸ピンをドラッグして回転の中心を決め、四隅の外側にあるハンドルで回転できます。
- 位置のずれを一時的に無効にして元の位置と見比べ、移動量を保ったまま再開できます。すべての参照を元に戻すこともできます。Esc キーで調整を終了します。
- 描き始めにコマを自動分割する Auto-Break と、繰り返しコマを一括で再計算する機能を追加しました。高速パラパラめくり、原画ブックマーク、コマをまたぐ軌道表示（Arc Tracker）で動きを確認できます。
- ラフな線画はスマート塗りつぶしレイヤーで元の線を変えずに彩色できます。スキャン原稿のクリーニングと 4 色の線の分離に対応し、ビデオコンテ（Animatic）を複数カットのプロジェクトに変換できます。
- 2D ボーンアニメーション v2 では Z-Order キーフレームでレイヤーの重なり順を変更できます。メッシュの細分化と Aim／Scale 制約にも対応しました。音声トラックからの自動リップシンクでは A／I／U／E／O と閉じた口の 6 種を切り替えます。

### 3. 小さなキャンバスでのドット絵制作

- キャンバスの最小サイズを 64 px から 8 px に引き下げました。新規作成時に 16×16 から 128×128 までのドット絵プリセットを選べます。
- 小さなキャンバスでは輪郭をぼかさずに最大 12800% まで拡大できます。1 px のピクセルパーフェクトブラシと 1 px グリッドをすぐに使えます。
- 書き出し時には 1～16 倍の整数倍率を選べます。最近傍法で拡大するため、ドットの境界がくっきりと残ります。

### 4. 文字サイズの個別設定とテーマ用フォント

- 設定画面でインターフェースの文字サイズを 85%～150% に調整できます。表示倍率を下げて作画スペースを広げても、文字だけを大きくできます。
- テーマではシステム標準、丸ゴシック、手書き風、太字、明朝体、等幅の 6 種をその場でプレビューできます。フォントの設定はクラウドの設定パッケージで同期できます。

### 5. 小さな画面でのウィンドウ操作と入力の修正

- 小さな画面では 23 個のツールウィンドウをタップするか画面端までドラッグすると、移動可能なフローティングボタンに縮小できます。そのままキャンバス上でボーン、ピン、カメラ枠の操作を続けられます。
- 画面下部の引き出しと自由に動かせる小窓を切り替えられます。引き出しの高さはハンドルで調整できます。上部の「ウィンドウ」メニューと設定画面を機能別に 4 つのサブメニューに整理し、タッチ操作では各項目を開閉できるようにしました。
- カメラ枠を含む数値入力欄で、Backspace キーで値を消すと 64 に戻る問題を修正しました。
- ボーンや変形のウィンドウを開くと、元の位置に描くモードが自動で解除され、変形結果がすぐに反映されます。操作中に誤って線を描いたり、フォルダーへの描画警告が出たりするのを防ぎます。

### 6. ブラシの読み込みと性能チェック

- 一部の `.brushset`、`.brush`、`.abr` 形式の線画ブラシを読み込む際に流量を 5% と誤認し、筆跡がほとんど見えなくなる問題を修正しました。
- 大きな画像の処理やアニメーションのアルゴリズムで性能が低下していないかを確認する自動ベンチマークスクリプトを追加しました。

### ダウンロード

| プラットフォーム | ファイル |
| --- | --- |
| Windows インストーラー版 | [Lumina-Drift-Paint-Setup-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Setup-1.10.3.exe) |
| Windows ポータブル版 | [Lumina-Drift-Paint-Portable-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Portable-1.10.3.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.3-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.3-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.3.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Android-1.10.3.apk) |
| Web オフライン版 | [Lumina-Drift-Paint-Web-1.10.3.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Web-1.10.3.zip) |

アップデート前に、作品、ブラシ、設定をバックアップしてください。
