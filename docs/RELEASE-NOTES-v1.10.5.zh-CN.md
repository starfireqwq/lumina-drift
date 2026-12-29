# Lumina Drift v1.10.5

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.5.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.10.5.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.5.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.5.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN-on.svg)](RELEASE-NOTES-v1.10.5.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN.svg)](RELEASE-NOTES-v1.10.5.full.zh-CN.md)

- **中低端平板烫金“倾斜预览”流畅度大幅加速。** 引入静态底层一次 GPU 烘焙、凸起高度图缓存、纯 GPU 柔和阴影直出（移除软件模糊与额外回读），并针对受限平板提供拖动降分辨率与停手自动锐化，百层烫金作品转动更跟手。
- **物件选取模式支持 2D 画布点选、穿透多选、框选与直接拖动。** 点击画布颜色即可自动切换至该图层并原地拖动，工具属性新增“穿透选取（多图层）”与“框选模式”，并保留一步撤销／重做与 3D 物件兼容切换。
- **清空图层内容按钮全面升级（全模式与简单模式可用）。** 有选区时仅清空选区、无选区时清空图层内容，支持多选图层、矢量图层、普通文件夹与动画文件夹（安全区分“仅清空当前帧”与“清空整个动画文件夹”），在图层面板、批量栏、手机口袋模式与极简胶囊均可一键操作。
- **新手教学新增 4 门互动课程并接入设置搜索。** 补齐“2D 骨骼动画”、“2D 摄影机”、“透视尺规”与“3D 透视联动”专属互动练习板，在设置搜索栏输入关键词即可直达。
- **自动检测系统主题与系统语言。** 新增“跟随系统”深浅色主题与“跟随系统（自动）”语言检测，修正移动端简繁体识别并实时监听系统切换，一并纳入跨设备设置同步包。
- **本地 MCP 服务器功能全开（53 项工具）与重启自动重连。** 支持固定偏好端口、持久化验证码、启动自动开启与记住写入权限，并开放防缺口油漆桶填色、像素与 PNG 读写、画布预览截取、一键自动中割、一键防溢色跨帧自动上色、2D 摄影机与图层烫金效果。

**多人合绘请由主持人和所有画者一同升级至 1.10.5。**

| ![物件选取 2D 穿透多图层选取与外框显示](images/release-1.10.5/object-select-pierce.png)<br>**物件选取 2D 穿透多图层选取与外框显示** | ![新手教学透视尺规与 3D 透视互动练习板](images/release-1.10.5/onboarding-perspective.png)<br>**新手教学：透视尺规与 3D 透视互动练习板** |
| :---: | :---: |
| ![跟随系统主题与自动检测系统语言](images/release-1.10.5/system-theme-lang.png)<br>**跟随系统主题与自动系统语言检测** | ![手机口袋简单模式一键清空图层内容](images/release-1.10.5/mobile-pocket-clear.png)<br>**手机口袋简单模式一键清空图层内容** |

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Setup-1.10.5.exe) |
| Windows 免安装版 | [Lumina-Drift-Paint-Portable-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Portable-1.10.5.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.5-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.5-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.5.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Android-1.10.5.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.10.5.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Web-1.10.5.zip) |

升级前请先备份作品、笔刷与设置。

#### [![查看详细更新内容](images/notes-buttons/more-zh-CN.svg)](RELEASE-NOTES-v1.10.5.full.zh-CN.md)
