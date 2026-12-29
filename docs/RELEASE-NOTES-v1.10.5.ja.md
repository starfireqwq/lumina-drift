# Lumina Drift v1.10.5

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.5.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.5.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.5.en.md) [![日本語](images/notes-buttons/ja-on.svg)](RELEASE-NOTES-v1.10.5.ja.md)

#### [![概要版](images/notes-buttons/short-ja-on.svg)](RELEASE-NOTES-v1.10.5.ja.md) [![詳細版](images/notes-buttons/full-ja.svg)](RELEASE-NOTES-v1.10.5.full.ja.md)

- **中低スペックタブレットでの箔押し「傾きプレビュー」を大幅高速化。** 静的ベースレイヤーの一括 GPU ベイク、エンボス高さマップのキャッシュ、シェーダー柔陰影付き GPU 直接描画（ソフトウェアぼかしと余分な読み戻しを撤廃）に加え、タブレット向け操作時低解像度＋停止時自動シャープ化を導入しました。
- **オブジェクト選択モードが 2D レイヤー選択・貫通複数選択・範囲選択・直接ドラッグに対応。** キャンバス上の塗りをクリックするだけで該当レイヤーへ切り替えてそのまま移動でき、ツールプロパティに「貫通選択（複数レイヤー）」と「範囲選択モード」を追加しました。
- **レイヤー内容消去ボタンを全モード・シンプルモードへ拡充。** 選択範囲がある場合は選択範囲内のみ消去し、複数選択・ベクター・通常フォルダー・アニメーションフォルダー（現在フレームのみ／全フレームの安全確認付き）に対応しました。
- **初心者チュートリアルに 4 つの実践講座を追加し設定検索と連携。** 2D ボーン、2D カメラ、パース定規、3D パース連動のインタラクティブ練習ボードを追加し、設定検索から直接アクセスできます。
- **システムテーマ・システム言語の自動検出に対応。** OS のライト／ダーク切り替えに即時追従する「システムに従う」テーマと、`navigator.languages`・`zh-Hans`／`zh-Hant` を正しく識別する自動言語検出を追加し、設定同期パックにも対応しました。
- **ローカル MCP サーバーを 53 ツールへ拡充し再起動後の自動再接続に対応。** 固定ポート設定・トークン永続化・自動起動・書き込み権限記憶に加え、隙間閉じ塗りつぶし、ピクセル／PNG 読み書き、プレビュー取得、ワンクリック自動中割り、漏れ防止自動彩色、2D カメラ、箔押し効果設定を解放しました。

**マルチペイントではホストと参加画師全員で 1.10.5 へアップデートしてください。**

| ![2D オブジェクト貫通選択と複数レイヤー枠表示](images/release-1.10.5/object-select-pierce.png)<br>**2D オブジェクト貫通選択と複数レイヤー枠表示** | ![パース定規・3D パースの対話型チュートリアル](images/release-1.10.5/onboarding-perspective.png)<br>**パース定規と 3D パースのインタラクティブ練習** |
| :---: | :---: |
| ![システムに従うテーマと言語自動検出](images/release-1.10.5/system-theme-lang.png)<br>**システムテーマと言語の自動検出** | ![モバイルポケットモードのワンタップ消去ボタン](images/release-1.10.5/mobile-pocket-clear.png)<br>**モバイルシンプルモードのワンタップ消去** |

### ダウンロード

| プラットフォーム | ファイル |
| --- | --- |
| Windows インストーラー | [Lumina-Drift-Paint-Setup-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Setup-1.10.5.exe) |
| Windows ポータブル版 | [Lumina-Drift-Paint-Portable-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Portable-1.10.5.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.5-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.5-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.5.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Android-1.10.5.apk) |
| Web オフライン版 | [Lumina-Drift-Paint-Web-1.10.5.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Web-1.10.5.zip) |

アップデート前に作品・ブラシ・設定のバックアップをおすすめします。

#### [![詳細版を見る](images/notes-buttons/more-ja.svg)](RELEASE-NOTES-v1.10.5.full.ja.md)
