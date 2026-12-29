# Lumina Drift v1.10.4

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.4.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.4.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.4.full.en.md) [![日本語](images/notes-buttons/ja-on.svg)](RELEASE-NOTES-v1.10.4.full.ja.md)

#### [![概要版](images/notes-buttons/short-ja.svg)](RELEASE-NOTES-v1.10.4.ja.md) [![詳細版](images/notes-buttons/full-ja-on.svg)](RELEASE-NOTES-v1.10.4.full.ja.md)

マルチプレイ合作では、ホストと参加者全員を 1.10.4 にアップデートしてください。

### 1. 全端末向け 2D カメラ操作・タッチ UX 改善

- 2D カメラレイヤー選択時に外側のオレンジのキーフレーム枠、重複モーションパス、「元の位置で描画」バナーが重なって操作を妨げる不具合を修正しました。
- カメラ枠の内側全体でドラッグ移動できるようになり、小さい枠ではタッチ判定の自動拡大、回転ハンドルの外側配置、`CAM` ラベルの自動退避を行います。
- キャンバス下部に折りたたみ可能なカメラ操作バーを追加：モード分離（すべて／移動／拡縮／回転）、水平（X）・垂直（Y）軸固定、拡縮／回転スライダー、方向微調整、前後キーフレーム移動、カメラ内プレビュー、ワンタップリセットに対応しました。
- 「ジェスチャー操作」トグルを追加し、画面の余白エリアで 1 本指移動・2 本指ピンチ拡縮＆回転でカメラを自在に操作できます。

### 2. ツール・レイヤーのタブ付きフローティングポップオーバー

- タブレット・スマホ・PC ミニマルモードの全ツールとレイヤーボタンで、ツールプロパティやレイヤー効果・カラーパレットを切り替えられるポップオーバーに対応しました。
- 設定のタッチ・ワークスペース画面から、ポップオーバーの起動方法（クリック／長押し／オフ）を切り替えられます。

### 3. 全モード対応の画像・動画読み込みと iOS／iPadOS 修正

- プロ・タブレット・スマホの各モードで、ファイルメニュー・レイヤーパネル・ミニマルカプセルから画像や動画を直接キャンバスへ読み込めます。
- iOS／iPadOS Safari での動画ファイル選択不可、DOM 外 `<video>` のフレーム読み込み失敗、非 HTTPS 環境でのハッシュ／UUID フォールバックを修正しました。

### 4. 自由変形のステップ別取り消し・1 px 細破線・ウィンドウ同期

- 自由変形中に最大 100 ステップの独立履歴を持ち、拡大→回転のあとに取り消しを行っても回転のみ戻して変形モードを維持できます。
- 変形枠のアウトラインを鮮明な 1 px 非スケーリング SVG 破線へ刷新しました。
- ミニマルモードのカスタムカプセルに自由変形・ベクター・定規・タイムラインを追加しました。
- 「ウィンドウ」メニューおよび設定画面から整列・フィルター・ライトテーブルを開閉した際の同期不具合を修正しました。

### 5. タイムラインのアイコン化・横スクロール提示・アニメーションフォルダー強化

- タイムラインツールバーの冗長なテキストを省き、コンパクトなアイコンとツールチップに整理しました。
- 新規アニメーションフォルダーと新規セルを編集行の先頭に配置し、動画トラックのみのキャンバスでもワンタップで作成できるようにしました。
- 横幅が溢れる際に左右エッジのグラデーションとクリック可能な `‹` / `›` スクロール矢印を表示します。
- `.clip` アニメーションフォルダーの読み込み耐性を強化し、オフラインキャンバスでもインディゴ色のフィルムアイコンと `fps` バッジで明確に識別可能に。レイヤーパネルへの新規作成ボタンと右クリック「アニメーションフォルダーに変換」も追加しました。

### ダウンロード

| プラットフォーム | ファイル |
| --- | --- |
| Windows インストーラー | [Lumina-Drift-Paint-Setup-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Setup-1.10.4.exe) |
| Windows ポータブル版 | [Lumina-Drift-Paint-Portable-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Portable-1.10.4.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.4-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.4-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.4.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Android-1.10.4.apk) |
| Web オフラインパッケージ | [Lumina-Drift-Paint-Web-1.10.4.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Web-1.10.4.zip) |

アップデート前に作品・ブラシ・設定をバックアップしてください。
