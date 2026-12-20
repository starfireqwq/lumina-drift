# Lumina Drift v1.8.1

> 繁體中文 ｜ 简体中文 ｜ English ｜ 日本語

---

## 繁體中文

### 亮點更新

#### 1. 3D 物件表面直繪與白話材質渲染筆刷
- **直接在 3D 物件上作畫**：內建對折賀卡（展開 UV）、立體畫卡、馬克杯等 3D 基底素材（亦支援匯入帶 UV 的 `.glb`／`.gltf`／`.obj`），開啟「3D 作畫」後左鍵直接在 3D 表面塗抹、右鍵轉動即可欣賞即時流動反光，並附「一鍵建立燙金賀卡示範」。
- **零門檻材質渲染筆刷**：內建 6 組視覺化圓球預設（普通霧面、燙金箔、亮面銀、亮漆釉面、磨砂金屬、立體壓紋）與四條白話滑桿（金屬反光、表面光滑度、立體凹凸感、金箔微粒）。
- **物理級環境反射與 2D 預覽**：導入 `PMREMGenerator` 預濾反射貼圖與 ACES 色調映射，讓燙金與金屬筆觸呈現真實鏡面高光反差、紙面保持霧面；2D 畫布亦可開啟「2D 光澤預覽」並與 3D 共用單一光源方向。

#### 2. 左側「物件選取模式」、精準平面吸附與透視地板格線
- 左側工具列頂部新增獨立「物件選取（`Alt+O`）」模式，與畫筆及畫面選區完全分流不誤觸。
- 切入後可直接在畫布浮動操控列切換 3D 物件、**維持平面移動（沿 XZ 水平滑動不浮空）**、畫面移動、**水平旋轉（鎖定 Y 軸不歪斜）**、自由旋轉、縮放，以及攝影機旋轉／平移／**前後推拉（Dolly）**／焦距透視變形。
- **精準平面吸附（地板地平線／建築物表面）**：透過真實 3D 包圍盒最低點與多點向下射線偵測，點擊「貼地」或拖曳時按住 `Shift` 即可讓椅子、人偶或匯入模型精準穩貼於預設地平線或下方建築物地板／桌面表面，不浮空也不穿模；旋轉時按住 `Shift` 以 15° 對齊；內建可開關的**透視地板參考格線**（僅檢視不匯出）。

#### 3. 互動式 3D 光源球、賽璐璐二分光影與多元環境光
- **3D 光源預覽球**：直接拖曳立體圓球即可直覺調整直射光方向（按住 Shift 切換背光），並附受光／投影勾選與直射光顏色／強度。
- **賽璐璐二分／三分光影**：新增寫實柔光、賽璐璐二分、賽璐璐三分著色切換，支援光影銳利度、明暗交界位置、暗部色調與輪廓線寬調整。
- **多元環境光**：支援單色環境光、4 款內建全景反射棚（白棚柔光、暖陽藍天、冷色夜景、金屬反光棚）、本機匯入環境圖片及從素材庫套用全景。

#### 4. 統一「素材庫」面板
- 左側資料夾樹（支援自訂資料夾）＋標籤多選篩選，右側搜尋列與縮圖網格，集中管理圖像／貼紙、紙張／網點、材質筆刷、漸層組、3D 物件／姿勢與環境全景。
- 支援點兩下或直接拖進畫布套用、本機匯入，以及一鍵將目前圖層、筆刷或 3D 姿勢登記為素材。

#### 5. 影片自訂幀率匯入、時間軸 3D 關鍵幀與本機 MCP 擴充
- **影片轉格自訂幀率**：新增「指定幀率（6／8／12／15／24／30 fps 或自訂）」與「按拍數間隔」雙模式，可自動設定延時拍數維持原片播放速度。
- **時間軸 3D 關鍵幀＋一鍵烘焙**：無需先建 2D 動畫資料夾即可對 3D 物件位移／旋轉／縮放、人偶姿勢、攝影機與光源方向／顏色打關鍵幀並自動補間，一鍵「烘焙為動畫圖層」即可直接沿用洋蔥皮、描線與 MP4／GIF／連號匯出。
- **本機 MCP 伺服器擴充**：補齊 3D 場景／光源／平面吸附／關鍵幀、素材庫與材質筆刷共 8 項本機 MCP 工具（維持唯讀預設與寫入授權安全邊界）。

#### 6. 側邊多欄並排停靠、圖示收合列抽屜與全視窗靈活操作
- **側邊多欄並排停靠**：將任意面板或分頁拖曳至現有停靠列的左右側邊緣（或透過右上 `⋯` 選單），即可在左側或右側並排新增最多 3 欄獨立停靠視窗列，每欄支援獨立拖拉調寬，清空時自動收攏不留空位。
- **側邊圖示收合列與點擊切換抽屜**：每條停靠列頂端新增 `<<`／`>>` 收合按鈕，一鍵將整欄收斂為細長圖示列（按分頁組區隔）；點擊任一圖示即刻彈出可調寬抽屜並快速切換視窗，再點一下即收起，讓畫布空間最大化。
- **全視窗一致支援**：包含全新「素材庫」與「3D 參考」在內，所有標準面板皆支援自由懸浮、分頁合併、多欄並排、一鍵直接縮成懸浮球（含從停靠狀態直接收成小球）以及獨立系統視窗彈出。

---

## 简体中文

### 亮点更新

- **3D 表面直绘与白话材质渲染笔刷**：内置对折贺卡、立体画卡、马克杯等可直绘 3D 素材与「一键创建烫金贺卡示范」；提供 6 组可视化材质预设（普通雾面、烫金箔、亮面银、亮漆釉面、磨砂金属、立体压纹）与四条直觉滑杆（金属反光、表面光滑度、立体凹凸感、金箔微粒）；采用 PMREM 物理环境反射与 ACES 色调映射，转动角度即见真实金属高光流动，并支持 2D 光泽预览。
- **左侧「物件选取模式（`Alt+O`）」**：独立于画笔与选区工具，切入后可直接在画布顶部浮动列切换 3D 物件、移动／旋转／缩放物件与摄影机、贴齐地面与重设。
- **互动式 3D 光源球、赛璐璐二分光影与多元环境光**：拖动立体光球调整直射光方向，支持写实柔光／赛璐璐二分／赛璐璐三分切换、光影锐利度、明暗交界位置、暗部色调、轮廓线宽，以及单色光／4 款内置反光棚／导入图片／素材库全景环境光。
- **统一「素材库」面板**：左侧树状文件夹＋标签多选筛选、右侧搜索与缩略图网格，集中管理图像、纸张／网点、材质笔刷、渐变组、3D 物件／姿势与环境全景，支持双击／拖入画布应用与一键登记当前图层／笔刷／3D 姿势。
- **视频自定义帧率导入、时间轴 3D 关键帧与本地 MCP 扩展**：视频转格支持自定义 FPS（6/8/12/15/24/30 或任意数值）与按拍数双模式；时间轴新增 3D 关键帧补间与「烘焙为动画图层」一键导出；本地 MCP 扩展 8 项 3D／材质／平面吸附／素材库工具。
- **侧边多栏并排停靠与图标折叠列抽屉**：左右侧停靠区支持最多 3 栏并排停靠（拖至停靠列左右边缘或通过 `⋯` 菜单即可新建并排窗口列，每栏独立调宽）；每栏均支持一键折叠为细长图标列、点击图标快速弹出与切换抽屉窗口；包含「素材库」与「3D 参考」在内所有标准面板均支持自由悬浮、标签合并、一键缩成悬浮球与独立系统窗口。

---

## English

### Highlights

- **3D Surface Direct Painting & Plain-Language Material Brushes**: Built-in UV-unwrapped 3D surfaces (Folded Card, Flat Card, Mug) plus a one-click Gold Foil Card quick-start; paint color + metallic sheen, smoothness, raised relief, and foil sparkle directly onto 3D objects with real-time `PMREMGenerator` physical reflections and ACES tone mapping, plus 2D sheen preview sharing the same light direction.
- **Left-Toolbar Object Select Mode (`Alt+O`)**: Dedicated 3D object manipulation mode with an on-canvas floating manipulator bar (switch objects, move/rotate/scale objects & camera, snap to floor, reset) and quick top-bar controls.
- **Interactive 3D Light Sphere, Cel Shading & Multi-Source Ambient**: Drag a live 3D light sphere (Shift for backlight), switch Smooth / Cel 2-Tone / Cel 3-Tone shading with sharpness, terminator threshold, shadow tint, and outline width, and choose solid ambient color, 4 built-in reflection studios, custom images, or Materials panoramas.
- **Unified Material Library Panel**: Folder tree + multi-tag filter + searchable thumbnail grid for images, paper/tones, material brushes, gradients, 3D objects/poses, and panoramas, with double-click / drag-to-canvas apply and one-click registration of the current layer, brush, or 3D pose.
- **Custom-FPS Video Import, 3D Timeline Keyframes & Local MCP Expansion**: Import video frames at any custom FPS (6/8/12/15/24/30 or custom) or frame step; animate 3D transforms, mannequin poses, camera, and light along the timeline with one-click Bake to Animation Track; expanded local MCP server with 8 new 3D/material/surface-snap/library tools.
- **Multi-Column Side Docking & Collapsible Icon Strip Drawers**: Dock up to 3 independent resizable columns side by side on both left and right edges (drag to any column edge or use the `⋯` menu); collapse any column into a slim vertical icon strip with click-to-switch flyout drawers; all standard panels (including Materials and 3D Reference) support free floating, tab merging, one-click Floating Pill collapse, and independent pop-out windows.

---

## 日本語

### 主な更新内容

- **3D 直接描画＆わかりやすい質感ブラシ**：二つ折りカード・立体カード・マグカップなどの UV 付き 3D 素材と「金箔カード簡単セット」を内蔵。マット・金箔・光沢シルバー・ツヤ漆・ヘアライン金属・立体エンボスの 6 プリセットと直感スライダー（金属反射・表面の滑らかさ・立体凹凸・金箔粒子）を備え、PMREM 物理環境反射と ACES トーンマッピングにより角度に応じたリアルな金属光沢を再現します。
- **左ツールバー「オブジェクト選択モード（`Alt+O`）」**：キャンバス上のフローティングバーから 3D オブジェクトやカメラの移動・回転・拡大縮小、地面接地、リセットを直接操作できます。
- **3D 光源球・アニメ2階調／3階調シェーディング・環境光**：ドラッグ可能な光源球、滑らか／アニメ2階調／3階調の切替、陰影シャープさ・境界位置・影色・輪郭線幅、単色光／内蔵パノラマ 4 種／画像読込／素材パノラマに対応しました。
- **統合「素材」パネル**：フォルダツリー・タグ絞り込み・検索付きグリッドで画像・紙質・質感ブラシ・グラデーション・3D 素材／ポーズ・環境パノラマを一括管理し、ドラッグ適用や現在のレイヤー／ブラシ／3D ポーズのワンクリック登録に対応します。
- **動画 FPS 指定読み込み・3D キーフレーム・ローカル MCP 拡張**：任意の FPS（6/8/12/15/24/30 など）で動画をセル化でき、タイムラインで 3D モデル・ポーズ・カメラ・光源にキーフレームを打ってセルへ一括書き出し可能。ローカル MCP サーバーにも 3D・接地・素材・質感ブラシ用ツール 8 種を追加しました。
- **左右マルチカラム並置ドック＆アイコン列ドロワー切替**：左右それぞれ最大 3 列の並置ドッキング（列端ドラッグまたは `⋯` メニューで新規列作成・列ごとの幅調整）に対応。各列をスリムなアイコン列に折りたたみ、アイコンクリックで即座にドロワー展開・切替でき、「素材」「3D 参考」を含む全標準パネルでフローティング、タブ統合、ワンクリックのフローティングピル化、独立ウィンドウ化に対応しました。
