# Lumina Drift v1.10.3

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.10.3.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.3.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.3.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.3.full.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.10.3.md) [![詳細版](images/notes-buttons/full-zh-TW-on.svg)](RELEASE-NOTES-v1.10.3.full.md)

多人合繪請由主持人和所有畫者一同升級至 1.10.3。

### 1. 跨格自動上色 v2 與自動中割 v2

- 跨格自動上色用雙門檻保護細線，依線段端點的方向與位置橋接缺口。填色範圍會自適應地微幅擴張到線稿中線，並排除外部背景，一旦偵測到溢色就立即停止擴張。
- 寬度僅 3–4 px 的狹長區域也能依區域拓撲與鄰近光流跨格配對，減少細縫漏塗。
- 自動中割依曲率特徵與線條交叉處的拓撲關係配對，分開內插弧長與旋轉，減少大角度轉動時的縮水。網格加入剛性約束，降低翻折風險。
- 拖曳三個控制點即可調整動態導引弧線。線條若與自身交叉，會在發生交叉的位置顯示警告。

### 2. 手繪 2D 動畫工作區與透光台（A6）

- 一鍵切換到「動畫專屬工作區」。插畫與動畫各自記住上次的視窗配置。
- 在「洋蔥皮與透光台」視窗頂部即可切換離位描繪與前後張。時間軸上相隔較遠的參考膠片與外部圖片也能拖曳軸心釘設定旋轉中心，再用四角外側的把手旋轉。
- 一鍵暫停偏移即可對照原位，恢復時會沿用原本的位移數值。也可將全部參考歸位，按 Esc 完成調整。
- 下筆自動拆格（Auto-Break），也能一鍵重算重複格。搭配高速翻頁、原畫書籤與跨格動態弧線軌跡（Arc Tracker）檢查動作。
- 塗鴉線可用獨立的智慧填色層非破壞性上色。掃描稿支援清理與四色線分離，動態分鏡（Animatic）可轉為多鏡頭工程。
- 2D 骨架動畫 v2 可用 Z-Order 關鍵影格改變圖層前後順序，並支援網格細分與 Aim／Scale 約束器。音軌自動對口型可切換 A／I／U／E／O 與閉嘴六種嘴形。

### 3. 小畫布像素畫

- 畫布最小尺寸由 64 px 降至 8 px。「新建畫布」新增 16×16 至 128×128 的像素畫預設。
- 小畫布支援最高 12800% 硬邊縮放，可直接使用 1 px 像素完美畫筆與 1 px 像素格線。
- 匯出時可選 1×–16× 整數倍率，以最近鄰取樣保留像素邊緣。

### 4. 獨立介面字體大小與主題字型

- 在設定頁將「介面字體大小」調至 85%–150%。縮小介面顯示比例以騰出畫布空間後，仍能單獨放大文字。
- 主題提供系統預設、圓潤體、手寫體、醒目粗體、典雅明體與俐落等寬 6 款介面字型，可即時預覽，並透過雲端設定包同步。

### 5. 小螢幕視窗與操作修正

- 小螢幕上的 23 個工具視窗可一鍵縮成可拖曳的懸浮球，拖到螢幕側邊也會自動縮球。收起視窗後仍能接著操作畫布上的骨架、圖釘與攝影機框。
- 可在底部抽屜與自由懸浮小視窗間切換，拖曳把手調整抽屜高度。頂部「視窗」選單與設定頁依功能分成 4 類次級選單，觸控版可逐類展開或收合。
- 修正攝影機框與其他數字輸入框用退格鍵清空後跳回 64 的問題。
- 開啟骨骼或變形視窗時會自動解除「原位作畫」，即時顯示變形。操作期間會防止誤畫，也不再誤跳資料夾作畫警告。

### 6. 筆刷匯入與效能檢查

- 修正部分 `.brushset`、`.brush` 與 `.abr` 一般線稿筆刷匯入時流量被誤判為 5%，導致筆跡幾乎看不見的問題。
- 新增自動化效能基準腳本，持續檢查大圖處理與動畫演算法是否出現效能退步。

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Setup-1.10.3.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Portable-1.10.3.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.3-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.3-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.3.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Android-1.10.3.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.10.3.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Web-1.10.3.zip) |

升級前請先備份作品、筆刷與設定。
