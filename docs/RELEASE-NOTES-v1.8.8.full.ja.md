# Lumina Drift v1.8.8

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.8.8.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.8.8.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.8.8.full.en.md) [![日本語](images/notes-buttons/ja-on.svg)](RELEASE-NOTES-v1.8.8.full.ja.md)

#### [![かんたん版](images/notes-buttons/short-ja.svg)](RELEASE-NOTES-v1.8.8.ja.md) [![詳細版](images/notes-buttons/full-ja-on.svg)](RELEASE-NOTES-v1.8.8.full.ja.md)

**オンラインルームでは全員の更新が必要です**：ホストと参加者全員が 1.8.8 を使ってください。古い版と混ぜると線が欠けることがあります。

### 1. 箔カードのアニメーション
- 箔レイヤーの傾きプレビューでアニメーション設定を開くと、カードの角度にキーフレームを打ち、速度カーブを調整できます。
- 用意された動きは 5 種類：左右に揺れる、上下に揺れる、円を描く、ゆっくり光が流れる、めくって戻る。
- 動画は 1080p、2K、4K と 24、30、60 FPS、最長 30 秒。GIF と APNG は最大 1080p、最長 10 秒で、背景を透明にできます。
- 動きは作品と一緒に保存され、ルームの参加者にも見えます。

| ![箔カード：キーフレームを打って動画に](images/release-1.8.8/foil-motion.jpg)<br>**箔カード：キーフレームを打って動画に** |
| :---: |

### 2. 画像、動画、変形
- 読み込んだ画像は「ファイルオブジェクト」になり、いつも元ファイルから描き直します。元のサイズに戻す、差し替え、外部ファイルへのリンク、ラスタライズができます。
- 動画は 1 つのレイヤーと連動する音声トラックです。移動、前後のカット、0.25～4 倍速、コマへの変換ができます。
- 変形は 4 種類から選べ、同じレイヤーを何度変形してもぼやけていきません。
- 48 MB までの元ファイルは作品に保存されます。それより大きい動画は自分の端末に残り、ほかの人には小さい版が表示されます。

| ![変形：くっきり、シャープ、なめらか、ハードエッジ](images/release-1.8.8/transform.jpg)<br>**変形：くっきり、シャープ、なめらか、ハードエッジ** |
| :---: |

### 3. アニメーションと自動彩色
- トラックの高さ変更、折りたたみ、並べ替えができ、複数トラックのコマを囲んでまとめて移動、長さ変更、コピー、削除できます。
- フォルダーで作ったコマにもサムネイルが付き、アニメーション付きのファイルではタイムラインが自動で開きます。
- コマをまたぐ自動彩色は、影、ハイライト、色トレス線を別々のレイヤーに置きます。色トレス線は非表示、隣の色、単色から選べます。
- 自動中割りは複数の線画レイヤーをまとめて読み取れます。

| ![動画とコマを同じタイムラインに](images/release-1.8.8/timeline.jpg)<br>**動画とコマを同じタイムラインに** |
| :---: |

### 4. 色、ブラシ、ベクター線
- カラーパレットと色の履歴が独立したパネルになり、ドッキング、フロート、別ウィンドウにできます。
- グレー値を固定すると、色を拾っても色相と鮮やかさだけが変わり、明るさは変わりません。
- ベクター線の制御点を囲んで複数選択でき、ドラッグも滑らかです。
- タブレットではタッチツールバーをキャンバスの上に置き、ツールを選べます。

### 5. Web 版
- 固定アドレスでひとり用モードを選べ、一度開けばオフラインで使えます。
- 新しい版があるとボタンが出ます。勝手に再読み込みすることはなく、バックアップもお知らせします。
- iPhone と iPad の実機ではまだ十分に確認できていません。大切な作品は保存してください。

| ![タブレットの Web 版](images/release-1.8.8/web.jpg)<br>**タブレットの Web 版** |
| :---: |

### 6. より速く、メモリも節約
- 3 分のアニメーション（981 MB）は 23 → 3 秒、220 レイヤー・8600×6000 の作品は 13.5 → 6.5 秒で開きます。
- フィルターは選択範囲の周辺だけを計算します。8600×6000 全体のガウスぼかしは 2.3 → 1.0 秒になりました。
- レイヤーが多くてもズーム、移動、タイムラインの操作が滑らかになり、ブラシと素材のライブラリも速く開きます。
- 情報パネルで性能の確認、メモリの解放、診断ファイルの書き出しができます。

### 7. 修正
- 2 人が近い場所を同時に描いても、片方の線が欠けなくなりました。
- 直接接続のルームで、元に戻してもほかの人が後から描いた線が消えなくなりました。自分のレイヤーの削除も元に戻せ、レイヤーの順序、表示、ロック、用紙の色も同期します。
- ズーム中、読み込み前の部分の色が抜けなくなりました。
- 素材ライブラリの画像が、合計約 5 MB を超えると再起動後に消える問題を直しました。
- レイヤー名や文字の絵文字がまれに壊れて保存される問題と、GIF の長さのずれを直しました。

### ダウンロード

| プラットフォーム | ファイル |
| --- | --- |
| Windows インストーラー版 | [Lumina-Drift-Paint-Setup-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Setup-1.8.8.exe) |
| Windows ポータブル版 | [Lumina-Drift-Paint-Portable-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Portable-1.8.8.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg), [Lumina-Drift-Paint-Mac-1.8.8-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.8.8-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-amd64.deb), [Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.8.8.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Android-1.8.8.apk) |
| Web オフライン版 | [Lumina-Drift-Paint-Web-1.8.8.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Web-1.8.8.zip) |

1.8.7 に上書きインストールできます。作品と設定はそのまま残ります。
