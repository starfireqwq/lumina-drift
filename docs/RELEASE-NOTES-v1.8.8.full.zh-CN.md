# Lumina Drift v1.8.8

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.8.8.full.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.8.8.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.8.8.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.8.8.full.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.8.8.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN-on.svg)](RELEASE-NOTES-v1.8.8.full.zh-CN.md)

**在线房间请全员更新**：房主和所有画者都要用 1.8.8，和旧版混用可能会漏笔画。

### 1. 烫金卡片动画
- 在烫金图层的倾斜预览里展开动画设置，就能给卡片角度打关键帧、调速度曲线。
- 五种现成动作：左右轻摆、上下轻摆、绕圈、慢慢扫光、翻一下再回正。
- 视频可选 1080p、2K、4K 和 24、30、60 FPS，最长 30 秒；GIF 和 APNG 最大 1080p、最长 10 秒，可以是透明背景。
- 动作会跟着作品保存，房间里的人也看得到。

| ![烫金卡片：打关键帧，直接导出视频](images/release-1.8.8/foil-motion.jpg)<br>**烫金卡片：打关键帧，直接导出视频** |
| :---: |

### 2. 图片、视频与变形
- 导入的图片是“文件对象”，永远从原文件重画；可以回到原始大小、更换、链接外部文件或栅格化。
- 视频是一个图层，加上联动的音轨：可移动、剪头尾、0.25 到 4 倍速，也能转成动画格。
- 变形有清晰、锐利、柔和、硬边四种，同一图层连续变形不会越变越糊。
- 48 MB 以内的原文件会存进作品；更大的视频留在你的设备，别人看到的是小尺寸版本。

| ![变形：清晰、锐利、柔和、硬边](images/release-1.8.8/transform.jpg)<br>**变形：清晰、锐利、柔和、硬边** |
| :---: |

### 3. 动画与自动上色
- 时间轴可调轨道高度、收起、拖动排序，并跨轨道框选多格一起移动、改长度、复制或删除。
- 用文件夹做的动画格现在有缩略图；打开有动画的文件会自动打开时间轴。
- 跨格自动上色把阴影、亮面和色线放在各自的图层；色线可以隐藏、换成旁边的颜色或单一颜色。
- 自动画中间帧可以一起读取多个线稿图层。

| ![视频和动画格放在同一条时间轴](images/release-1.8.8/timeline.jpg)<br>**视频和动画格放在同一条时间轴** |
| :---: |

### 4. 颜色、笔刷与矢量线
- 常用色板和颜色历史是独立面板，可以停靠、悬浮或开成窗口。
- 锁定灰度时，吸色和点色板只换色相和鲜艳度，明暗不变。
- 矢量线可以框选多个控制点，拖动也更顺。
- 平板可以把触控工具栏放到画布上方，并自己挑选工具。

### 5. 网页版
- 固定网址可以选单机模式，打开过一次就能离线使用。
- 有新版本时会出现按钮，不会自己重新加载；也会提醒你备份作品。
- iPhone 和 iPad 还没有在真机上完整测过，重要作品请记得保存。

| ![平板上的网页版](images/release-1.8.8/web.jpg)<br>**平板上的网页版** |
| :---: |

### 6. 更快、更省内存
- 3 分钟动画（981 MB）打开时间 23 → 3 秒；220 个图层、8600×6000 的作品 13.5 → 6.5 秒。
- 滤镜只计算选区附近；8600×6000 整张高斯模糊应用 2.3 → 1.0 秒。
- 很多图层时缩放、平移和拖时间轴都更顺，笔刷库和素材库也打开得更快。
- 信息面板可以看性能数据、释放内存，并导出诊断文件。

### 7. 修复
- 两人同时画在很近的地方，不再漏掉其中一人的笔画。
- 直连房间撤销时，不再擦掉别人后来画的笔画；删除自己的图层可以撤销；图层顺序、隐藏、锁定和纸色会同步。
- 缩放时还没加载的地方不再缺色。
- 素材库的图片不再因为总量超过约 5 MB 而在重开后消失。
- 图层名称和文字里的 emoji 不再偶尔存坏；GIF 导出的长度准确。

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Setup-1.8.8.exe) |
| Windows 免安装版 | [Lumina-Drift-Paint-Portable-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Portable-1.8.8.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg), [Lumina-Drift-Paint-Mac-1.8.8-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.8.8-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-amd64.deb), [Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.8.8.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Android-1.8.8.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.8.8.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Web-1.8.8.zip) |

可以直接覆盖安装 1.8.7，作品和设置都会保留。
