# Lumina Drift Paint v1.5.8 Release Notes（四語系發布說明）

---

## 繁體中文

### Lumina Drift Paint v1.5.8（熱修復與聯機閉環版）

> **範圍說明**：本版本為 Phase 1 穩定性熱修與聯機體驗升級版，依專案方向不包含 3D 基礎幾何與 3D 人偶參考功能。

#### 重點修復與升級

- **根治畫布縮放時紙張底色短暫消失**：讓 `backgroundGraphic` 與透明棋盤格永久獨立常駐於底層、不再被三明治快取隱藏烘焙，並改為僅烘焙 `layersContainer` 與補齊 `MipmapView` WebGL2 狀態還原；通過 4096×4096 10 圖層多倍率縮放與靜止像素回歸驗證，底色零閃失。
- **修復多人模式關閉軟體誤跳「尚有未儲存修改」彈窗**：伺服器自動持久化的多人畫布關閉前自動送出待存筆畫後直接靜默關閉（不掛 `*` 標記）；離線單機與 P2P 無伺服器房維持未儲存確認保護。
- **管理後台支援安全移除任意帳號與一鍵清理空殼帳號**：於 SQLite 交易中將名下畫布／群組／操作歷史安全轉移給管理員、解除個人圖層擁有者鎖定防孤兒層、保留 100% 既有作品並即時踢線；支援一鍵預覽並批次清理 0 畫布／0 圖層／0 筆畫空殼帳號。
- **網頁端連 Cloudflare / HTTPS 穿透換網址免重複輸入帳密**：透過固定靜態網頁入口（`?server=<origin>&room=<id>`）搭配 ECDSA 伺服器公鑰簽章自動續登，畫友換隨機網址即可秒進畫布；本地 Wi-Fi 與純 HTTP FRP 自動維持直連不中斷，後端並新增 CORS 預檢快取（24 小時）確保繪圖零額外延遲。
- **手機端／離線頂部列一鍵 P2P 開房快捷**：新增 `WorkspaceP2PToggle` 快捷膠囊，一鍵建立 6 位房間碼、加入房間或顯示即時人數與複製連結，並支援內建預設 Cloudflare Worker 信令注入。
- **全平台語音連線穿透升級＋P2P 無伺服器房語音整合**：語音全面共用 Cloudflare STUN 與自訂 TURN 設定、新增非加密 HTTP 網頁與嚴格 NAT 連線診斷提示，並正式支援於 P2P 無伺服器房間開啟語音聊天。

---

## 简体中文

### Lumina Drift Paint v1.5.8（热修复与联机闭环版）

> **范围说明**：本版本为 Phase 1 稳定性热修与联机体验升级版，按项目方向不包含 3D 基础几何与 3D 人偶参考功能。

#### 重点修复与升级

- **根治画布缩放时纸张底色短暂消失**：让 `backgroundGraphic` 与透明棋盘格永久独立常驻底层、不再被三明治缓存隐藏烘焙，改为仅烘焙 `layersContainer` 并补齐 `MipmapView` WebGL2 状态还原；通过 4096×4096 10 图层多倍率缩放像素回归验证，底色零闪失。
- **修复多人模式关闭软件误弹“尚有未保存修改”弹窗**：服务器自动持久化的多人画布在关闭前自动刷出待存笔画后直接静默关闭（不挂 `*` 标记）；离线单机与 P2P 无服务器房保持未保存确认保护。
- **管理后台支持安全移除任意账号与一键清理空壳账号**：在 SQLite 事务中将名下画布／分组／操作历史安全转移给管理员、解除个人图层所有者锁定防孤儿层、100% 保留既有作品并即时踢线；支持一键预览并批量清理 0 画布／0 图层／0 笔画空壳账号。
- **网页端连 Cloudflare / HTTPS 穿透换网址免重复输入账密**：通过固定静态网页入口（`?server=<origin>&room=<id>`）搭配 ECDSA 服务器公钥签名自动续登，换随机网址秒进画布；本地 Wi-Fi 与纯 HTTP FRP 自动维持直连防 Mixed Content 阻断，后端并新增 CORS 预检缓存（24 小时）保障零额外绘图延迟。
- **手机端／离线顶部栏一键 P2P 开房快捷**：新增 `WorkspaceP2PToggle` 快捷胶囊，一键创建 6 位房间码、加入房间或显示实时人数与复制链接，并支持默认 Cloudflare Worker 信令注入。
- **全平台语音连接穿透升级＋P2P 无服务器房语音整合**：语音全面共用 Cloudflare STUN 与自定义 TURN 配置、新增非加密 HTTP 网页与严格 NAT 连接诊断提示，并正式支持在 P2P 无服务器房间开启语音聊天。

---

## English

### Lumina Drift Paint v1.5.8 (Hotfix & Connectivity Release)

> **Scope note**: This release delivers Phase 1 stability hotfixes and multiplayer/P2P connectivity upgrades. 3D primitive geometry and 3D mannequin references remain excluded by design.

#### Key Fixes & Improvements

- **Fixed Canvas Paper Background Flashing/Disappearing on Zoom**: Kept `backgroundGraphic` and `paperCheckerGraphic` permanently renderable beneath `belowCacheSprite`, switched `SandwichCacheController.bakeSegment()` to render `layersContainer` directly without forcing nested RenderGroups on `rootContainer`, and completed WebGL2 state restoration in `MipmapView.buildSharpMips()`. Verified via isolated Electron 4096×4096 10-layer multi-zoom pixel regression tests.
- **Fixed False Unsaved-Changes Prompt When Closing Multiplayer Rooms**: Distinguished server-persisted multiplayer canvases from offline solo and P2P rooms—server-backed canvases flush pending edits/writes and close silently without a `*` dirty flag, while local solo and P2P canvases retain full unsaved-change protection.
- **Admin Dashboard Account Removal & One-Click Empty-Shell Purge**: Upgraded `DELETE /api/admin/users/:id` to safely delete any non-self, non-last-active-admin account in a single SQLite transaction (transferring canvases, groups, and op history to the acting admin, unlocking personal layers to `shared_all`, and disconnecting active sockets), and added `POST /api/admin/users/purge-empty` with a preview confirmation modal to clean up zero-artwork accounts in one click.
- **Skip Repeated Web Login Across Changing Cloudflare / HTTPS Tunnel URLs**: Added fixed static web portal routing (`?server=<origin>&room=<id>`) paired with ECDSA P-256 server identity verification so browser painters automatically restore sessions across changing HTTPS tunnel URLs (while plain HTTP LAN/FRP links automatically stay direct to avoid Mixed Content blocks). Added 24-hour CORS preflight caching (`maxAge: 86400`), password-manager input metadata, and a GitHub Pages portal deployment workflow.
- **Mobile & Offline Top-Bar Quick P2P Hosting**: Added `WorkspaceP2PToggle` quick-host/join popover and live status pill to the top bar, plus `VITE_DEFAULT_P2P_SIGNALING_URL` built-in signaling support.
- **Upgraded Voice Connectivity & Serverless P2P Voice Chat**: Switched `VoiceChatManager` to share `buildRtcConfiguration()` (Cloudflare STUN + custom TURN), added HTTP insecure-context and strict NAT/TURN diagnostics, and integrated voice signaling over `P2PStarSession` so serverless P2P rooms support built-in voice chat.

---

## 日本語

### Lumina Drift Paint v1.5.8（ホットフィックス＆接続強化版）

> **対象範囲**：本バージョンは Phase 1 の安定性修正およびマルチプレイ／P2P 接続強化リリースです。3D プリミティブ／3D デッサン人形機能は対象外です。

#### 主な修正・改善内容

- **ズーム時に用紙背景が一瞬消える不具合を根本修正**：`SandwichCacheController` で用紙背景と透過市松を常に最背面に常駐させ、`layersContainer` を直接ベイクする方式へ変更。あわせて `MipmapView.buildSharpMips()` の WebGL2 状態復元を補完し、隔離 Electron 環境（4096×4096・10 レイヤー・多倍率ズーム）でピクセル回帰検証を完了しました。
- **マルチプレイ終了時の「未保存の変更」誤表示を修正**：サーバー自動永続化キャンバスとローカル単独／P2P キャンバスを明確に分離。マルチプレイ終了時は未送信操作をフラッシュして静かに終了し、単独／P2P キャンバスのみ未保存確認を保持します。
- **管理パネルでのアカウント安全削除＆空アカウント一括整理**：SQLite トランザクション内でキャンバス・グループ・操作履歴を管理者へ安全に移管し、個人レイヤーの所有者ロックを解除して既存作品を 100% 保護した上で任意アカウントを削除・即時切断可能にしました。0 作品の空アカウントをプレビュー付きで一括削除できます。
- **Cloudflare／HTTPS トンネル URL 変更時の Web 再ログイン不要化**：固定静的 Web ポータル（`?server=<origin>&room=<id>`）と ECDSA サーバー公開鍵検証により、URL が変わってもブラウザ利用者のログインを自動復元します（ローカル HTTP／HTTP FRP は Mixed Content 防止のため自動直結を維持）。CORS プリフライトキャッシュ（24 時間）と GitHub Pages デプロイ workflow も追加しました。
- **モバイル／オフライン上部バー P2P ワンクリック開室ショートカット**：6 桁ルーム作成・参加・人数表示・リンクコピーをすぐ行える `WorkspaceP2PToggle` と既定シグナリング URL 注入（`VITE_DEFAULT_P2P_SIGNALING_URL`）を追加しました。
- **全プラットフォーム音声接続強化＆P2P サーバーレス音声チャット統合**：音声通話を共通 `buildRtcConfiguration()`（Cloudflare STUN＋カスタム TURN）へ統一し、HTTP 制限／厳格 NAT 診断ヒントを追加。さらに `P2PStarSession` 経由の音声シグナリングにより、P2P ルームでも内蔵音声通話が利用可能になりました。
