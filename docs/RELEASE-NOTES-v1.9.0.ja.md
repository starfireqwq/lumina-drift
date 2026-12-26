# Lumina Drift v1.9.0

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.9.0.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.9.0.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.9.0.en.md) [![日本語](images/notes-buttons/ja-on.svg)](RELEASE-NOTES-v1.9.0.ja.md)

#### [![かんたん版](images/notes-buttons/short-ja-on.svg)](RELEASE-NOTES-v1.9.0.ja.md) [![詳細版](images/notes-buttons/full-ja.svg)](RELEASE-NOTES-v1.9.0.full.ja.md)

- **2D ボーンと変形アニメーション**：キャンバス上で IK とポーズライブラリ付きのボーンを作成でき、ピンやメッシュ点のキーフレーム・イージング、モーションブラーや残像に対応しました。
- **長尺アニメーション・直接録音・字幕**：ハードウェア音声クロック基準の同期で音ズレを大幅に抑え、多層被写界深度、タイムライン直接録音、SRT/VTT 字幕、ディスク圧縮キャッシュを追加しました。
- **高品質動画・出版向け書き出し**：可逆透過 MOV、透過 WebM、連番画像＋24-bit WAV 束、システム FFmpeg 連携、複数カット書き出しキュー、複数ページ PDF、テキスト保持 PSD に対応しました。
- **ベクターブラシと色彩機能の強化**：ベクター線への高機能ブラシ適用と制御点ごとの太さ調整、`.cube` 3D LUT、周波数分離、ハーモニー配色アンカー、色覚チェック、グラデーション／パターン塗りつぶし、パス論理演算を追加しました。
- **参照画像の統合と UI 全体の磨き上げ**：参照画像を「キャンバス内／最前面フロート／独立ウィンドウ」の 3 状態で切替可能に。高精細な分割ビュー、クイックシェイプのハート平滑・角丸、複数コマ変化のイージングなど全画面の UI と 4 言語を改善しました。
- **パースと 3D の基礎拡張**：パース平面に沿った楕円と 3D 床グリッドのメートル単位合わせ、金属／ガラスの周囲映り込み強度、マネキン指関節 UI を追加しました（質感の追い込みや新規モデルは今後のアップデートで継続改善します）。

**オンラインルームでは全員の更新が必要です**：ホストと参加者全員が 1.9.0 を使ってください。古い版と混ぜると、ボーン・変形・LUT・新レイヤー添付の同期に問題が起きる場合があります。

| ![2D ボーンと変形キーフレーム](images/release-1.9.0/rig-deform.jpg)<br>**2D ボーンと変形キーフレーム** | ![多層被写界深度・字幕・長尺キャッシュ](images/release-1.9.0/animation-suite.jpg)<br>**多層被写界深度・字幕・長尺キャッシュ** |
| :---: | :---: |
| ![ベクターブラシ・配色アンカー・色覚チェック](images/release-1.9.0/vector-color.jpg)<br>**ベクターブラシ・配色アンカー・色覚チェック** | ![統合参照画像ウィンドウと分割ビュー](images/release-1.9.0/workspace-ref.jpg)<br>**統合参照画像ウィンドウと分割ビュー** |

### ダウンロード

| プラットフォーム | ファイル |
| --- | --- |
| Windows インストーラー版 | [Lumina-Drift-Paint-Setup-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Setup-1.9.0.exe) |
| Windows ポータブル版 | [Lumina-Drift-Paint-Portable-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Portable-1.9.0.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg), [Lumina-Drift-Paint-Mac-1.9.0-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.9.0-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-amd64.deb), [Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.9.0.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Android-1.9.0.apk) |
| Web オフライン版 | [Lumina-Drift-Paint-Web-1.9.0.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Web-1.9.0.zip) |

1.8.8 に上書きインストールできます。作品と設定はそのまま残ります。

#### [![詳しい更新内容を見る](images/notes-buttons/more-ja.svg)](RELEASE-NOTES-v1.9.0.full.ja.md)
