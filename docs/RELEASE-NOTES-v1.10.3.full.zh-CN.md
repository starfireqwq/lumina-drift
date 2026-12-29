# Lumina Drift v1.10.3

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.3.full.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.10.3.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.3.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.3.full.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.10.3.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN-on.svg)](RELEASE-NOTES-v1.10.3.full.zh-CN.md)

多人合绘时，请主持人和所有画者一起升级到 1.10.3。

### 1. 跨帧自动上色 v2 与自动中割 v2

- 跨帧自动上色采用双阈值保护细线，根据线段端点的方向和位置桥接缺口。填色范围自适应地微幅扩张至线稿中线，同时排除外部背景，一旦检测到溢色便立即停止扩张。
- 对于仅宽 3–4 px 的狭长区域，可结合区域拓扑和邻近光流进行跨帧匹配，减少窄缝漏涂。
- 自动中割根据曲率特征和线条交叉处的拓扑关系进行匹配，分别对弧长和旋转进行插值，减少大角度旋转时的收缩。网格加入刚性约束，降低翻折风险。
- 拖动三个控制点即可调整动态引导弧线。线条与自身相交时，会在交叉位置显示警告。

### 2. 手绘 2D 动画工作区与透光台（A6）

- 一键切换到「动画专属工作区」。插画和动画分别记住上次的窗口布局。
- 在「洋葱皮与透光台」窗口顶部即可切换离位描绘和前后帧。时间轴上相隔较远的参考胶片和外部图片也能拖动轴心钉设置旋转中心，再用四角外侧的手柄旋转。
- 一键暂停偏移即可对照原位，恢复时会沿用之前的位移数值。也可将所有参考复位，按 Esc 完成调整。
- 落笔自动拆帧（Auto-Break），也能一键重算重复帧。搭配高速翻页、原画书签和跨帧运动弧线跟踪（Arc Tracker）检查动作。
- 涂鸦线可用独立的智能填色层进行非破坏性上色。扫描稿支持清理和四色线分离，动态分镜（Animatic）可转为多镜头工程。
- 2D 骨骼动画 v2 可用 Z-Order 关键帧改变图层前后顺序，并支持网格细分和 Aim／Scale 约束器。音轨自动对口型可切换 A／I／U／E／O 和闭嘴六种口型。

### 3. 小画布像素画

- 画布最小尺寸从 64 px 降至 8 px。「新建画布」新增 16×16 至 128×128 的像素画预设。
- 小画布支持最高 12800% 硬边缩放，可直接使用 1 px 像素完美画笔和 1 px 像素网格。
- 导出时可选 1×–16× 整数倍率，以最近邻采样保留像素边缘。

### 4. 独立界面字号与主题字体

- 在设置页将「界面字体大小」调至 85%–150%。缩小界面显示比例以腾出画布空间后，仍能单独放大文字。
- 主题提供系统默认、圆体、手写体、醒目粗体、典雅明体和利落等宽 6 款界面字体，可实时预览，并通过云端设置包同步。

### 5. 小屏幕窗口与操作修复

- 小屏幕上的 23 个工具窗口可一键缩成可拖动的悬浮球，拖到屏幕侧边也会自动缩成球。收起窗口后仍能继续操作画布上的骨骼、图钉和摄像机框。
- 可在底部抽屉和自由悬浮小窗口之间切换，拖动手柄调整抽屉高度。顶部「窗口」菜单和设置页按功能分成 4 类子菜单，触控版可逐类展开或折叠。
- 修复了摄像机框及其他数字输入框用退格键清空后跳回 64 的问题。
- 打开骨骼或变形窗口时会自动关闭「原位绘画」，实时显示变形。操作期间会防止误画，也不会再误报在文件夹上绘画的警告。

### 6. 笔刷导入与性能检查

- 修复了部分 `.brushset`、`.brush` 和 `.abr` 普通线稿笔刷导入时流量被误判为 5%，导致笔迹几乎看不见的问题。
- 新增自动化性能基准脚本，持续检查大图处理和动画算法是否出现性能下降。

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Setup-1.10.3.exe) |
| Windows 免安装版 | [Lumina-Drift-Paint-Portable-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Portable-1.10.3.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.3-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.3-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.3.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Android-1.10.3.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.10.3.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Web-1.10.3.zip) |

升级前请先备份作品、笔刷和设置。
