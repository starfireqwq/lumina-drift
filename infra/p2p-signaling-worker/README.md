# Lumina Drift 零畫布流量輕量信令 Worker（免費額度）

此 Cloudflare Worker 僅作為 WebRTC P2P 的 6 位房間碼握手信令（單筆限制 `<= 32 KB` 純文字 SDP / ICE Candidate），**完全不經手任何畫布像素與筆畫流量，零儲存與頻寬成本**。

## 一分鐘免費部署

1. 安裝 Wrangler：`npm i -g wrangler`
2. 登入免費 Cloudflare 帳號：`wrangler login`
3. 在此目錄執行：`wrangler deploy`
4. 將部署產生的 `https://lumina-p2p-signaling.<你的子網域>.workers.dev` 貼入流光（Lumina Drift）「設定 → 伺服器與網路 → P2P 信令伺服器網址」即可與朋友用 6 位房間碼一鍵開房！

> 若不部署任何外部信令伺服器，也可直接在流光 P2P 面板切換「離線邀請碼 / 應答碼模式」，完全零伺服器直連。
