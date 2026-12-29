# Lumina Drift v1.10.4

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.4.full.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.10.4.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.4.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.4.full.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.10.4.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN-on.svg)](RELEASE-NOTES-v1.10.4.full.zh-CN.md)

多人合绘请由主持人和所有画者一同升级至 1.10.4。

### 1. 全平台 2D 摄像机操作与触控升级

- 修复选中摄像机图层时，外层橙色关键帧框、重复运动路径与「原位作画」提示条重叠并拦截触控的问题。
- 整个蓝色摄像机框内部均可直接拖拽平移；在窄屏幕或缩小的摄像机框上会自动扩大触控热区、外推旋转把手并调整 `CAM` 标签位置避免重叠。
- 画布底部新增可收起的摄像机控制栏：支持「全部／移动／缩放／旋转」模式隔离防误触、水平（X）／垂直（Y）锁轴、缩放与旋转微调滑杆、方向微移钮、上／下关键帧切换、实时镜内预览与一键归零。
- 新增「空白区手势控镜」开关：开启后可在屏幕任意空白处单指平移摄像机、双指捏合缩放与扭转旋转，手机上再也不怕手指遮挡小镜头框。

### 2. 工具与图层分页悬浮弹窗

- 平板极简、手机口袋单手与电脑极简模式的所有工具与图层按钮均支持贴边悬浮弹窗，并内置分页切换（工具附带「工具属性」、图层附带「图层属性与效果」、色彩附带色轮／色板／历史色）。
- 设置页的触控与工作区标签页新增「工具悬浮弹窗开启方式」三段选项：点击开启、长按开启、关闭。

### 3. 全模式图片／视频导入与 iOS／iPadOS 修复

- 专业、平板与手机模式全面补齐「导入图片／视频到当前画布」入口（文件菜单、图层面板栏与极简胶囊均可直接使用，无需依赖桌面拖放）。
- 修复 iOS／iPadOS Safari 文件选择器无法勾选视频、未挂载 DOM 的 `<video>` 无法解码首帧、以及非 HTTPS 局域网缺少 `crypto.subtle` 导致导入失败的问题。

### 4. 自由变形分步撤销、细虚线外框与窗口菜单同步

- 自由变形内置独立步进历史（最多 100 步）：依次执行缩放、旋转或翻转后，按撤销（`Ctrl+Z`、双指点击或变形栏撤销钮）只会退回上一步操作并留在变形界面，亦可逐步重做。
- 变形框外框改为锐利的 1 px 双层 SVG 虚线，不再遮挡线稿细节。
- 极简模式自定义胶囊新增「自由变形」、「矢量」、「尺规」与「时间轴」快捷按钮。
- 修复顶部「窗口」菜单与设置页勾选「对齐」、「滤镜」、「洋葱皮与透光台」时窗口未弹出的同步问题。

### 5. 精简动画时间轴、横向滑动提示与动画文件夹强化

- 动画时间轴两排工具栏全面精简冗长文字、改为紧凑图标与完整悬停提示，避免功能按钮被挤出可视范围。
- 将「新建动画文件夹」与「新建动画胶片」移至第二排最前端；即使画布上仅有视频轨，也可直接一键建立动画文件夹或首张胶片。
- 工具栏横向超出屏幕宽度时，左右边缘会显示渐变遮罩与可点击的 `‹` / `›` 滚动提示箭头。
- 强化 `.clip` 动画文件夹的导入容错（支持非 1 的正整数标志、无 CMT／空排格轨道与纯 JS 解压备援）；离线模式下图层面板改以蓝紫色胶片图标盒与 `fps` 徽章清楚区分动画文件夹，并新增「新建动画文件夹」按钮与右键「转为动画文件夹」。

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Setup-1.10.4.exe) |
| Windows 便携版 | [Lumina-Drift-Paint-Portable-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Portable-1.10.4.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.4-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.4-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.4.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Android-1.10.4.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.10.4.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Web-1.10.4.zip) |

升级前请先备份作品、笔刷与设置。
