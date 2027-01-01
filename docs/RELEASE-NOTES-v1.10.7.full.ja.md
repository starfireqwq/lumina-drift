# Lumina Drift v1.10.7（詳細リリースノート）

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.7.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.7.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.7.full.en.md) [![日本語](images/notes-buttons/ja-on.svg)](RELEASE-NOTES-v1.10.7.full.ja.md)

#### [![概要版](images/notes-buttons/short-ja.svg)](RELEASE-NOTES-v1.10.7.ja.md) [![詳細版](images/notes-buttons/full-ja-on.svg)](RELEASE-NOTES-v1.10.7.full.ja.md)

- **ストロークの合成モードが27種類に。** 通常のラスターブラシと鉛筆で、レイヤーと同じ6グループから選べます。
- **硬いペン先のアンチエイリアスと紙目を修正。** 線の入り抜きを滑らかにし、紙目が描画範囲の外に広がる問題を解消しました。ブラシ検索は虫眼鏡から開けます。
- **ベクター線に形状キーを追加。** アンカーを動かし、直線補間や速度カーブを指定できます。変形アニメーションのタイムライン再生も修正しました。
- **清書とフレーム間の彩色を改善。** 清書済みの線から線幅と平滑化の設定を取得できます。余分なアンカーを減らし、細い線や小さな色領域の処理を改善しました。
- **3D表示スタイルと法線マップを追加。** 画像やレイヤーから法線を読み込んだり、フィルターマスクで明度や不透明度から凹凸を生成したりできます。
- **アニメーションの読み込み後に別名保存できない問題を修正。** 色を拾った直後の一筆にも新しい色を反映します。マスクの保護範囲も確認できます。

**マルチペイントではホストと参加画師全員で 1.10.7 へアップデートしてください。**

## ブラシ・スポイト・マスク

- ツールプロパティでストロークの合成モードを選べます。一筆の往復とペンを離してからの重ね塗りを区別します。消しゴム、透明色、一部の特殊ブラシは固有の合成方法を使います。
- 硬さ85%以上、設定サイズ256 px以下の標準パラメトリックペン先と画像ペン先で、弱・中・強の違いを反映します。「なし」、デュアルブラシ、グラデーションマップ、特殊エンジンの処理は従来どおりです。
- 紙目の乗算とオーバーレイで筆跡の不透明度を維持します。独自形式のブラシを書き出す際に現在の調整と保存済みプリセットを区別できます。
- タッチ操作で縁取りとなげなわ塗りのアンチエイリアス設定を見つけやすくしました。マスクは重ね表示やグレースケールで確認でき、反転、移動、拡大縮小にも対応します。

## アニメーション・清書

- 通常の固定サイズのキャンバスでベクター線を1本選び、開始フレームと移動先の両方に形状キーを追加します。移動先のアンカーを動かし、開始キーで速度カーブを選びます。両端でアンカー数と開閉状態を揃えてください。穴のあるパスには対応していません。
- 形状キーの複製、移動、削除、取り消しに対応しました。変形再生、フレームのベイク、トラック削除の取り消し、フレームレートの同期も改善しました。
- 清書時の服のしわ、まつ毛、交差する髪の線を改善しました。イラスト1枚でも利用できます。フレーム間の彩色では移動や分割に対応し、新しくできた微小領域には隣接色を利用します。

## プロジェクト・3D資料

- 一部の .clip アニメーションを読み込んで独自形式で保存する際の複製エラーを修正しました。プロジェクトを開き直した際のタイムライン画像の復元も改善しました。ギャラリーから端末内の作品を整理できます。
- 3D資料で照明なし、グレー、トゥーン表示を切り替え、選択したオブジェクトに法線マップを設定できます。高さから法線を生成する際は、強さ、平滑化、方向をプレビューしながら調整できます。

### ダウンロード

| プラットフォーム | ファイル |
| --- | --- |
| Windows インストーラー | [Lumina-Drift-Paint-Setup-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Setup-1.10.7.exe) |
| Windows ポータブル版 | [Lumina-Drift-Paint-Portable-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Portable-1.10.7.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.7-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.7-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.7.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Android-1.10.7.apk) |
| Web オフライン版 | [Lumina-Drift-Paint-Web-1.10.7.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Web-1.10.7.zip) |

アップデート前に作品・ブラシ・設定のバックアップをおすすめします。

#### [![概要版に戻る](images/notes-buttons/short-ja.svg)](RELEASE-NOTES-v1.10.7.ja.md)
