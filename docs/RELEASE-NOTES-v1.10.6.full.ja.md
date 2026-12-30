# Lumina Drift v1.10.6（詳細リリースノート）

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.6.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.6.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.6.full.en.md) [![日本語](images/notes-buttons/ja-on.svg)](RELEASE-NOTES-v1.10.6.full.ja.md)

#### [![概要版](images/notes-buttons/short-ja.svg)](RELEASE-NOTES-v1.10.6.ja.md) [![詳細版](images/notes-buttons/full-ja-on.svg)](RELEASE-NOTES-v1.10.6.full.ja.md)

- **イラストにもアニメにも使える「クイック清書」を追加。** 角を残したトレース、線の隙間の確認、フォルダー単位の一括清書ができます。自動中割りで角が丸くなったり、閉じた線が途切れたりする問題も修正しました。
- **レイヤーをタイムラインに直接ドラッグできるようになりました。** 「アニメーションセルスタジオ」を追加し、タイムシートからもセルを指定できるようにしました。スタジオとタイムラインは自由に移動でき、ボタンに折りたためます。
- **ペン使用後の2本指操作と、開き直すとセルが消える問題を修正。** スマートフォンや iOS／iPadOS のブラウザー版で、描画後にピンチ操作や2本指タップでの取り消しが効かなくなる問題を修正しました。
- **Android タブレットでレイヤーの多い作品を扱いやすくしました。** 134枚のレイヤーを使うような作品で、描画やレイヤー切り替え時の再計算を削減。強制終了後に用紙の色や表示設定が戻る問題も修正しました。
- **Android でタイムラプス保存時のメモリ使用量を削減。** 進捗が 100% に達したときや、同じ動画を再保存したときにアプリが終了することがある問題を修正しました。
- **用紙の設定とレイヤーの複数選択を修正。** スマートフォンやタブレットで画面端のパネルから用紙の色・質感・表示を変更でき、選択したレイヤーをまとめてアニメーションフォルダーに追加できます。

**マルチペイントではホストと参加画師全員で 1.10.6 へアップデートしてください。**

| ![デスクトップ版のクイック清書と端点の表示](images/release-1.10.6/sketch-cleanup-desktop.png)<br>**デスクトップ版のクイック清書と端点の表示** | ![スマートフォン版の清書パネルとフローティングボタン](images/release-1.10.6/sketch-cleanup-mobile.png)<br>**スマートフォン版の清書パネルとフローティングボタン** |
| :---: | :---: |
| ![アニメーションセルスタジオと作品の作成・更新日時](images/release-1.10.6/cel-studio-desktop.png)<br>**アニメーションセルスタジオと作品の作成・更新日時** | ![移動や折りたたみができるタイムライン](images/release-1.10.6/timeline-floating.png)<br>**移動や折りたたみができるタイムライン** |

## 1. クイック清書と自動中割り

- 「角を保ってトレース」では、ベクター下描きのパスを直接利用し、編集可能なベクターまたはラスターで出力できます。角の突き出しには上限（マイターリミット）を設けました。「元の線を整える」では、筆跡を生かして太さを調整し、ラスターレイヤーに出力します。
- 線幅は最小 0.5 px で、元の線の強弱を反映する設定はいつでも切り替えられます。アンチエイリアスは「なめらか」「弱い補間」から選べます。「二値線」はアニメ再生時に 1 px の細線がちらつくのを抑えます。
- 隙間を自動で閉じる範囲は 0～16 px です。端点の向きを見て、並んだ髪の毛などを誤ってつなぎにくくしました。開いた端点を強調表示し、試し塗りで色が漏れる箇所を確認できます。
- 「主線ガイド」「保護」「除外」のブラシで部分ごとに指示できます。清書前後を分割表示で比べたり、長押しで元絵に切り替えたり、差分だけを強調したりできます。
- アニメーションフォルダーの一括清書では、同じ絵は一度だけ処理し、コマ数とセルの参照関係を保ちます。コマ間の線の揺れを抑える機能も追加しました。一括処理は一度に取り消し・やり直しができます。
- 自動中割りで鋭い角が丸くなる問題と、閉じた輪郭の継ぎ目に隙間ができる問題を修正しました。

## 2. セル管理、タイムシート、タイムライン

- 通常のレイヤーやフォルダーを目的のコマにドロップしたり、選択した複数のレイヤーをアニメーションフォルダーに変換したりできます。セル名の一括変更、順番に沿った配置、連番画像の読み込みにも対応しました。
- 「アニメーションセルスタジオ」では既存のセルを指定できるほか、フォルダー内のレイヤーごと独立した複製を作れます。セルの指定だけを解除すると、元のレイヤーは残ります。
- 単一レイヤーのセルをフォルダーに変換できます。追加の効果がない単純な1層のフォルダーは、ベクターやマスクを保ったまま元に戻せます。複雑な構成の場合はレイヤーを結合します。
- タイムシートにセル名を直接入力できます。変更はタイムラインと双方向に同期されます。スタジオとタイムラインは切り離して移動でき、フローティングボタンに折りたためます。情報パネルには作品の作成日時と最終更新日時を追加しました。

## 3. ペンと指の操作、セルの保存と同期

- ペンと指の入力を別々に追跡し、ペンを使った直後に指先を手のひらと誤認しにくくしました。Safari のジェスチャーやキャンバスに重なるパネルにタッチ操作を奪われる問題も改善しました。
- ブラウザー版の起動時にオフラインの作品が古いデータで上書きされたり、書き込みの遅れで再読み込み後にセルが消えたりする問題を修正しました。直接接続のルームでは、ベクターのみのセルや初回同期の完了直前に加えた変更も同期されます。

## 4. レイヤーの多い作品と用紙設定

- エントリークラスやミドルクラスの Android タブレットでは、描画用メモリの上限に合わせて選択レイヤーの上下を別々に合成し、結果を再利用します。キャンバス移動時のキャッシュも活用し、空のレイヤーを描画対象から外しました。バックグラウンドでのサムネイル更新とレイヤー一覧の再計算も減らしました。
- アプリを強制終了してから作品を開き直すと、用紙の背景色や表示状態が初期値に戻る問題を修正しました。

## 5. Android でのタイムラプス保存

- 動画の仕上げに入る前にプレビューのキャッシュを解放します。動画は一定のサイズに分けてディスクに一時保存し、ストレージアクセスフレームワーク（SAF）経由で順次書き込みます。初回保存時も再保存時も、動画全体のメモリへの読み込みや Base64 への変換が不要になりました。

## 6. レイヤーメニューと複数選択

- 画面端のパネルで用紙の色や質感を変えたり、用紙を非表示にしたりしても反映されない問題を修正しました。レイヤーメニューの外をタップして閉じられるようにし、サムネイルの長押しで端末の画像認識が誤作動しにくくなりました。
- 複数選択したレイヤーをまとめてアニメーションフォルダーに追加できない問題を修正しました。

### ダウンロード

| プラットフォーム | ファイル |
| --- | --- |
| Windows インストーラー | [Lumina-Drift-Paint-Setup-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Setup-1.10.6.exe) |
| Windows ポータブル版 | [Lumina-Drift-Paint-Portable-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Portable-1.10.6.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.6-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.6-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.6.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Android-1.10.6.apk) |
| Web オフライン版 | [Lumina-Drift-Paint-Web-1.10.6.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Web-1.10.6.zip) |

アップデート前に作品・ブラシ・設定のバックアップをおすすめします。

#### [![概要版に戻る](images/notes-buttons/short-ja.svg)](RELEASE-NOTES-v1.10.6.ja.md)
