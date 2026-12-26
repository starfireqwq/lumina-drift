# Lumina Drift v1.9.0

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.9.0.full.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.9.0.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.9.0.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.9.0.full.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.9.0.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN-on.svg)](RELEASE-NOTES-v1.9.0.full.zh-CN.md)

**在线房间请全员更新**：房主和所有画者都要用 1.9.0，避免骨骼、变形、调色文件与新图层附件在旧版房间中同步异常。

### 1. 2D 骨骼、变形关键帧与动态模糊
- **2D 骨骼动画**：可在画布上直接建立骨骼（含人形与四足模板），支持整层绑定或平滑权重弯曲、权重笔刷修正、反向运动（IK）与关节角度限制，并附姿势库（保存、左右镜像、应用到其他角色）及切换部件支持。
- **变形关键帧**：图钉与网格点皆可打关键帧并应用缓动曲线；网格与权重以图层附件保存，播放时由显卡实时变形，可一键烘焙成逐帧画面再细修。
- **动态模糊与残影**：依关键帧、群组、骨骼与摄像机的移动量自动计算快门动态模糊与残影（可调张数、间隔、淡出与颜色）；预览轻量、输出高质量，并在导出窗口显示额外耗时倍率。

| ![2D 骨骼与变形关键帧时间轴](images/release-1.9.0/rig-deform.jpg)<br>**2D 骨骼与变形关键帧时间轴** |
| :---: |

### 2. 长镜头音画同步、多层景深、直接录音与字幕
- **长镜头音画同步**：修复播放途中每帧重启音频节点与长帧卡顿造成的永久脱钩，改以硬件音频时钟主导同步，并补齐循环折返预调度与原地音量更新。
- **多层景深**：图层与群组新增距离值与关键帧，提供侧面示意图拖动远近、移动时自动补偿大小、焦点距离模糊与边缘露出提示。
- **时间轴直接录音**：可从当前帧边播放边录音，支持倒计时、音量表、延迟校正与保留多组录音尝试（takes），并在麦克风与语音聊天同时使用时主动提醒。
- **字幕与对白**：支持导入与导出 SRT／VTT 字幕、建立字幕轨并对应分镜，提供安全框渲染与视频烧录或外挂字幕文件导出。

| ![多层景深、录音字幕与长片缓存时间轴](images/release-1.9.0/animation-suite.jpg)<br>**多层景深、录音字幕与长片缓存时间轴** |
| :---: |

### 3. 高质量视频输出与长片磁盘播放缓存
- **高质量视频与中介输出**：桌面版新增零内嵌系统 FFmpeg 桥接（可选检测），并提供纯前端无损透明 MOV（PNG-RGBA）、双编码器透明 WebM、序列图片＋16/24-bit WAV 打包、比特率与色彩标记设置。
- **多镜头导出队列**：支持多镜头依序输出、暂停、续传、重试与错误帧定位，取消时不留残档。
- **长片磁盘播放缓存**：内存装不下的帧以压缩形式溢出写入本地磁盘，支持容量上限设置与手动清除、方向感知预载、空闲预热下一镜头、依图层版本局部失效，以及时间轴「内存／磁盘／未缓存」三态状态条。

### 4. 矢量进阶笔刷、色彩工具、实时填充与 PDF／PSD 出版
- **矢量线进阶笔刷与局部粗细**：矢量笔画可绑定进阶笔刷（固定种子确保重绘一致），支持节点单独拖动粗细控制点、起收笔曲线预设与局部缓存重绘。
- **调色文件与频率分离**：支持导入／导出 `.cube` 3D LUT（17／33／65 格）作为调整图层并可调强度（错误时指出行号），并新增一键频率分离（拆成色彩层与质感层群组，支持半径预览）。
- **和谐配色锚点、色板萃取与色彩视图**：主色轮直接显示五种和谐配色锚点，支持从画布／参考图萃取主色、点缀色与暗部色，并新增三种色觉模拟与 3–7 阶明度视图（仅影响本地显示，不影响导出与他人）。
- **渐变／图案实时填充与路径布尔运算**：实时填充新增渐变与图案并可在画布拖动方向范围；封闭路径支持并集、相减、交集与排除，保留可编辑组合并可确定合并。
- **多页 PDF 与可编辑文字 PSD**：支持分页流式导出多页 PDF（含出血、裁切标记、页码、单页／跨页）及分镜表 PDF（含特效与音效栏自动换行）；PSD 导出保留文字内容、字体、大小、颜色与位置并附点阵备用图。

| ![矢量进阶笔刷、色轮和谐锚点与色彩视图](images/release-1.9.0/vector-color.jpg)<br>**矢量进阶笔刷、色轮和谐锚点与色彩视图** |
| :---: |

### 5. 整合参考图、工作区与全画面界面优化
- **参考图系统整合**：统一参考图管理，提供「画布内贴图／悬浮置顶／独立窗口」三态切换，保留高清原图、灰度视图、独立窗口跨窗吸色与多人房间共同参考；修复手机空状态与画布不透明度胶囊。
- **停笔成形升级**：重构爱心曲线为对称平滑三次贝塞尔，修复拉长／拉宽产生折角问题，并新增 8 种形状的「尖角圆滑度」与「爱心底部饱满度」调整。
- **多格渐变缓动曲线**：多格批量修改的渐变模式支持线性、缓进、缓出、缓进缓出、阶梯与自定义贝塞尔曲线，单次应用维持单步撤销。
- **缩略图与分割副视口**：修复作品缩略图重开后还原旧图的问题，改为正方形高画质缩略图；分割副视口依缩放与 DPR 动态提高清晰度并补上窄版关闭钮。
- **全画面 UI 检查与修复（U1）**：修复浮动窗口被侧栏遮挡问题（`ToolWindow` 改为 portal 渲染），补回时间轴「顺移」开关与右侧固定导出／关闭钮、多镜头快速切换、单行色票防折行、精简底部视图栏、调整默认工作站布局，并修正 3D HUD 避让透视尺与四语系细节文字。

| ![整合参考图窗口与高分辨率分割副视口](images/release-1.9.0/workspace-ref.jpg)<br>**整合参考图窗口与高分辨率分割副视口** |
| :---: |

### 6. 透视对齐与 3D 基础扩充
- **贴合透视椭圆与 3D 地板网格**：透视椭圆尺新增地面／左墙／右墙贴合模式并避开消失线；联动 3D 时透视地面网格可按米对齐 3D 地板。
- **周围倒影与人偶手指关节基础管线**：材质加入金属／烫金／玻璃「周围倒影」强度滑块（默认 0，旧文件逐像素不变）；9 个人偶加入 30 节手指关节数据结构、关键帧与房间同步，并提供收合式手掌点击展开与左右手独立手势预设界面。

### 7. 已知说明与未测范围
- **3D 后续精修项目**：金属／烫金／玻璃周围倒影的物理质感融合、人偶手指绑定细节、马克杯中空造型、四款新车辆（厢型车／跑车／踏板摩托／档车）与可动道具（雨伞开合、书与书柜密度）已排入后续更新持续完善，不影响本版核心绘图与动画功能。
- **尚未在真机完整验证的项目**：外部专业 GUI 剪辑软件加载导出文件、真实 iPhone／iPad Safari 引擎、真实数位绘图板硬件、macOS 与 Linux 真机操作、从旧版本直接覆盖安装流程。

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Setup-1.9.0.exe) |
| Windows 免安装版 | [Lumina-Drift-Paint-Portable-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Portable-1.9.0.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg), [Lumina-Drift-Paint-Mac-1.9.0-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.9.0-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-amd64.deb), [Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.9.0.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Android-1.9.0.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.9.0.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Web-1.9.0.zip) |

可以直接覆盖安装 1.8.8，作品和设置都会保留。
