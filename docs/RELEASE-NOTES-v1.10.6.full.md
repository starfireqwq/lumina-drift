# Lumina Drift v1.10.6（詳細更新說明）

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.10.6.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.6.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.6.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.6.full.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.10.6.md) [![詳細版](images/notes-buttons/full-zh-TW-on.svg)](RELEASE-NOTES-v1.10.6.full.md)

- **插畫與動畫都能用「快速清稿」。** 可保留尖角重新描線，或直接整理原線。支援缺口檢查與整個動畫資料夾批次清稿，也修正自動中割磨圓尖角、閉合線條出現缺口的問題。
- **畫格可直接拖入時間軸。** 新增獨立「動畫畫格視窗」，可在律表直接輸入畫格。畫格視窗與時間軸都能自由浮動、縮成懸浮球。
- **修正用筆後雙指手勢失效與重開作品時畫格消失的問題。** 改善 iOS／iPadOS 網頁版及手機上的雙指縮放與復原，並修正離線作品重新載入時可能遺失動畫畫格的情況。
- **改善 Android 平板的多圖層繪製與切換。** 針對 134 層這類大型作品減少重複運算，並修正強制重啟後用紙底色與顯示狀態被重設的問題。
- **降低 Android 儲存縮時影片時的記憶體用量。** 修正進度到 100% 封裝影片或再次儲存時，可能因記憶體不足而閃退的問題。
- **修正圖層貼邊彈窗與多選操作。** 手機和平板可在彈窗調整用紙顏色、材質與顯示狀態，也能將多選圖層一起加入動畫資料夾。

**多人合繪請由主持人和所有畫者一同升級至 1.10.6。**

| ![桌面版快速清稿的局部筆刷與缺口標記](images/release-1.10.6/sketch-cleanup-desktop.png)<br>**桌面版快速清稿的局部筆刷與缺口標記** | ![手機版快速清稿面板與懸浮球](images/release-1.10.6/sketch-cleanup-mobile.png)<br>**手機版快速清稿面板與懸浮球** |
| :---: | :---: |
| ![動畫畫格視窗與作品建立、修改時間](images/release-1.10.6/cel-studio-desktop.png)<br>**動畫畫格視窗與作品建立、修改時間** | ![可自由移動或縮成懸浮球的時間軸](images/release-1.10.6/timeline-floating.png)<br>**可自由移動或縮成懸浮球的時間軸** |

## 1. 快速清稿與自動中割

- 「精準保角描線」可直接沿用向量草稿的路徑，輸出可編輯向量或點陣圖層。限長尖接（miter）保留轉角，也避免尖端拉得過長。「原線整理」則在原有筆跡上調整粗細，輸出點陣圖層。
- 描線線寬最低可設為 0.5 px，可隨時切換是否跟隨原稿粗細。邊緣可選平滑抗鋸齒、微抗鋸齒或動畫硬邊，後者可減少 1 px 細線在播放時的閃爍。
- 將自動封口範圍設為 0–16 px，描線時會依端點方向判斷是否連接，減少平行髮絲誤黏。可標出未閉合的缺口並試填，找出漏色位置。
- 用「主線引導」「保護」「排除」筆刷標出要保留或略過的區域。可分割預覽清稿前後、按住暫看原稿，或高亮顯示差異。
- 批次清稿只處理每張獨立原畫一次，保留拍數與畫格參照。跨格穩定可減少線條抖動，整批操作可一步復原或重做。
- 修正自動中割在尖角處過度平滑，以及閉合輪廓在接點處斷開的問題。

## 2. 畫格管理、律表與浮動時間軸

- 可把一般圖層或資料夾拖到時間軸指定格，也能將多選圖層轉成動畫資料夾、批次重新命名、依序排列，或匯入連號圖片序列。
- 在「動畫畫格視窗」指定既有畫格，或建立可獨立編輯的副本，連資料夾內的子圖層也會一起複製。只解除指定時，原圖層仍會保留。
- 單層畫格可轉為資料夾畫格。僅含一個圖層且未套用額外效果的基本資料夾可無損轉回，保留向量與遮色片。較複雜的資料夾則以合併方式處理。
- 在律表抽屜直接輸入畫格名稱，變更會與時間軸雙向同步。畫格視窗與時間軸都能拖離停靠區或縮成懸浮球。資訊面板新增作品的建立時間與最後修改時間。

## 3. 手寫筆、雙指手勢與畫格儲存

- 分開追蹤筆尖和手指，調整手掌判定，避免用筆畫過一筆後把正常指腹當成手掌。改善 Safari 原生手勢攔截與畫布上方浮層擋住觸控的問題。
- 修正網頁版冷啟動時舊資料覆蓋離線作品，以及畫格變更延遲寫入的問題。直連房間也補上純向量畫格，以及初始同步即將完成時收到的修改。

## 4. 多圖層作品與用紙設定

- 在中低階 Android 平板的顯示記憶體預算內，分別快取目前圖層上、下方的合成結果。多圖層作品移動畫布時可重用快取，並略過空圖層、降低背景縮圖更新頻率、重用圖層清單運算結果。
- 修正強制關閉後重開作品時，紙張背景色或用紙顯示狀態回到預設值的問題。

## 5. Android 縮時回放儲存

- 封裝前先釋放回放預覽快取，影片以固定大小分段暫存至磁碟，再透過系統儲存存取架構（SAF）串流寫入。首次與再次儲存都不必把整段影片載入記憶體或轉為 Base64。

## 6. 圖層面板與貼邊彈窗

- 修正用紙顏色、材質與隱藏設定在貼邊彈窗中無法操作或未同步的問題。點選選單外即可關閉圖層右鍵選單，並減少長按縮圖誤觸系統圖片辨識的情況。
- 修正多選圖層後無法一次加入動畫資料夾的問題。

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Setup-1.10.6.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Portable-1.10.6.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.6-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.6-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.6.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Android-1.10.6.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.10.6.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Web-1.10.6.zip) |

升級前請先備份作品、筆刷與設定。

#### [![返回精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.10.6.md)
