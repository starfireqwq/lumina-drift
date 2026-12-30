# Lumina Drift v1.10.6（详细更新说明）

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.6.full.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.10.6.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.6.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.6.full.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.10.6.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN-on.svg)](RELEASE-NOTES-v1.10.6.full.zh-CN.md)

- **插画和动画都能用「快速清稿」。** 可以保留尖角重新描线，也可以直接整理原线。支持检查缺口和批量清稿，还修复了自动中割把尖角磨圆、闭合线条出现缺口的问题。
- **画格可直接拖入时间轴。** 新增独立的「动画画格窗口」，可在律表中直接输入画格。画格窗口和时间轴都能自由浮动或缩成悬浮球。
- **修复用笔后双指手势失效和重开作品时画格消失的问题。** 改善了 iOS／iPadOS 网页版和手机上的双指缩放与撤销，修复了重新加载离线作品时可能丢失动画画格的问题。
- **改善 Android 平板上多图层作品的绘制和切换体验。** 针对 134 层这类大型作品减少重复计算，并修复了强制重启后纸张底色和显示状态被重置的问题。
- **降低 Android 保存延时视频时的内存占用。** 修复了进度达到 100% 封装视频或再次保存时，可能因内存不足而闪退的问题。
- **修复图层贴边弹窗和多选操作。** 手机和平板可在弹窗中调整纸张颜色、材质和显示状态，也能把选中的多个图层一起加入动画文件夹。

**多人合绘请由主持人和所有画者一同升级至 1.10.6。**

| ![桌面版快速清稿的局部画笔与缺口标记](images/release-1.10.6/sketch-cleanup-desktop.png)<br>**桌面版快速清稿的局部画笔与缺口标记** | ![手机版快速清稿面板与悬浮球](images/release-1.10.6/sketch-cleanup-mobile.png)<br>**手机版快速清稿面板与悬浮球** |
| :---: | :---: |
| ![动画画格窗口与作品创建、修改时间](images/release-1.10.6/cel-studio-desktop.png)<br>**动画画格窗口与作品创建、修改时间** | ![可自由移动或缩成悬浮球的时间轴](images/release-1.10.6/timeline-floating.png)<br>**可自由移动或缩成悬浮球的时间轴** |

## 1. 快速清稿与自动中割

- 「精准保角描线」可直接沿用矢量草稿的路径，输出可编辑的矢量图层或栅格图层。限长尖接（miter）保留尖角，同时避免尖端拉得过长。「原线整理」可沿原有笔迹调整粗细，输出栅格图层。
- 描线宽度最低可设为 0.5 px，可随时切换是否跟随原稿粗细。边缘可选平滑抗锯齿、微抗锯齿或动画硬边，后者可减少 1 px 细线在播放时的闪烁。
- 自动封口范围可设为 0–16 px。描线时会根据端点方向判断是否连接，减少平行发丝误粘。可以高亮显示未闭合的缺口，通过试填找出漏色位置。
- 用「主线引导」「保护」「排除」画笔标出需要保留或跳过的区域。可分屏对比清稿前后、按住临时查看原稿，或高亮显示差异。
- 批量清稿时，动画文件夹中的每张独立原画只处理一次，保留拍数和画格引用关系。跨帧稳定可减少线条抖动，整批操作可一步撤销或重做。
- 修复了自动中割时尖角被过度平滑、闭合轮廓在接缝处断开的问题。

## 2. 画格管理、律表与浮动时间轴

- 可将普通图层或文件夹拖到时间轴的指定帧，也能把选中的多个图层转为动画文件夹、批量重命名、按顺序排列，或导入连续编号的图片序列。
- 在「动画画格窗口」中指定已有画格，或创建可独立编辑的副本，文件夹内的子图层也会一起复制。仅解除指定时，原图层会保留。
- 单层画格可转为文件夹画格。只含一个图层且未应用额外效果的普通文件夹可无损转回，保留矢量和蒙版。更复杂的文件夹则通过合并转为单层。
- 在律表抽屉中直接输入画格名称，修改会与时间轴双向同步。画格窗口和时间轴均可拖离停靠区或缩成悬浮球。信息面板新增作品的创建时间和最后修改时间。

## 3. 触控笔、双指手势与画格保存

- 分别跟踪笔尖和手指，调整手掌判定，避免用笔画过一笔后把正常指腹当成手掌。改善了 Safari 原生手势拦截和画布上方浮层挡住触控的问题。
- 修复了网页版冷启动时旧数据覆盖离线作品、画格修改延迟写入的问题。直连房间也补上了纯矢量画格和初始同步即将完成时收到的修改。

## 4. 多图层作品与纸张设置

- 在中低端 Android 平板的显存预算内，分别缓存当前图层上方和下方的合成结果。移动多图层画布时可复用缓存，同时跳过空图层、降低后台缩略图更新频率，并复用图层列表的计算结果。
- 修复了强制关闭后重新打开作品时，纸张背景色或显示状态恢复默认值的问题。

## 5. Android 延时回放保存

- 封装前先释放回放预览缓存，将视频按固定大小分段暂存到磁盘，再通过系统存储访问框架（SAF）以流式方式写入文件。首次保存和再次保存都无需将整段视频读入内存或转为 Base64。

## 6. 图层面板与贴边弹窗

- 修复了贴边弹窗中无法调整纸张颜色、材质或隐藏纸张，以及设置未同步的问题。点击菜单外部即可关闭图层右键菜单，并减少了长按缩略图误触系统图片识别的情况。
- 修复了选中多个图层后无法一次加入动画文件夹的问题。

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Setup-1.10.6.exe) |
| Windows 免安装版 | [Lumina-Drift-Paint-Portable-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Portable-1.10.6.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.6-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.6-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.6.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Android-1.10.6.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.10.6.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Web-1.10.6.zip) |

升级前请先备份作品、笔刷与设置。

#### [![返回精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.10.6.zh-CN.md)
