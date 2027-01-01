# Lumina Drift v1.10.7（詳細更新說明）

#### [![繁體中文](images/notes-buttons/zh-TW-on.svg)](RELEASE-NOTES-v1.10.7.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.7.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.7.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.7.full.ja.md)

#### [![精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.10.7.md) [![詳細版](images/notes-buttons/full-zh-TW-on.svg)](RELEASE-NOTES-v1.10.7.full.md)

- **筆畫混合模式擴充至 27 種。** 一般點陣筆刷與鉛筆可在工具屬性選用與圖層相同的六組模式。
- **修正硬筆抗鋸齒與矩形紙紋。** 改善漸尖線的邊緣，讓紙紋只作用在筆跡內。筆刷搜尋改由放大鏡開啟。
- **向量線可直接設定形狀鍵。** 以錨點調整不同畫格的線形，選擇線性或變速曲線。修正變形動畫無法在時間軸播放的問題。
- **改善清稿和跨格上色。** 可從已完成的線稿取樣線寬與平滑度，減少多餘錨點，改善細線、短筆畫及新出現的小色塊。
- **新增 3D 顯示風格及法線貼圖。** 可從圖片或圖層載入法線，或用濾鏡遮罩將明暗、透明度轉成凹凸細節。
- **修正匯入動畫後另存專案失敗、取色後第一筆仍套用舊色等問題。** 遮罩編輯時也能檢視受保護區域。

**多人合繪請由主持人和所有畫者一同升級至 1.10.7。**

## 筆刷、取色與遮罩

- 在工具屬性的「筆畫混合模式」選擇效果。同一筆折返和抬筆後重新疊畫分開計算。橡皮擦、透明擦除與部分特殊筆刷維持專用的合成方式。
- 一般參數與圖片硬筆尖（硬度至少 85%、設定尺寸 256 px 以內）現在能區分弱、中、強。選「無」保留原有取樣。雙筆尖、漸層映射和特殊引擎沿用原本的設定。
- 紙紋的乘算及覆蓋保留筆跡原有透明度。匯出原生筆刷時，可區分目前調整與已儲存的預設。
- 改善觸控版描邊和套索填色抗鋸齒入口。遮罩可用疊色或灰階檢查，支援反相、平移及縮放。

## 動畫與清稿

- 在一般固定畫布選取一條向量線，開啟時間軸的「形狀鍵」。在起始格和目標格先各新增一個鍵，再拖曳目標格的錨點。在起始鍵選擇變速曲線。兩端的錨點數目與閉合狀態須相同，帶孔路徑不支援。
- 形狀鍵可複製、移動、刪除與復原。改善變形播放、畫格烘焙、刪除軌道後復原與幀率同步。
- 快速清稿改善衣褶接合、睫毛及交叉髮絲的判斷。單張插畫可獨立使用。跨格上色改善移動與分割區域的配對，新形成的微小區域保留鄰接色判斷。

## 專案與 3D 參考

- 修正部分匯入的 .clip 動畫另存為流光專案時發生的物件複製錯誤，改善重開專案後的時間軸影像還原。作品庫可直接整理本機作品。
- 3D 參考可切換無光照、灰模與卡通風格，為選取的物件設定法線貼圖。高度轉法線濾鏡可調整強度、平滑度及方向，並即時預覽。

### 下載

| 平台 | 檔案 |
| --- | --- |
| Windows 安裝版 | [Lumina-Drift-Paint-Setup-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Setup-1.10.7.exe) |
| Windows 免安裝版 | [Lumina-Drift-Paint-Portable-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Portable-1.10.7.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.7-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.7-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.7.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Android-1.10.7.apk) |
| Web 離線包 | [Lumina-Drift-Paint-Web-1.10.7.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Web-1.10.7.zip) |

升級前請先備份作品、筆刷與設定。

#### [![返回精簡版](images/notes-buttons/short-zh-TW.svg)](RELEASE-NOTES-v1.10.7.md)
