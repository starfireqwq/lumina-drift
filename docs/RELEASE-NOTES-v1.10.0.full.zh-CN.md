# Lumina Drift v1.10.0

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.0.full.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.10.0.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.0.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.0.full.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.10.0.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN-on.svg)](RELEASE-NOTES-v1.10.0.full.zh-CN.md)

多人合绘时，请主持人和所有画者一起升级到 1.10.0。

### 1. 在不同设备上接着画

- 在「设置」中打开「云同步」，选择已由云服务同步的文件夹，或输入 WebDAV 服务器地址、账号、密码和可选的文件夹路径。应用 WebDAV 设置后，先点「测试连接」。
- 点「扫描作品」查看本地和云端的状态，再选择要上传或下载的作品。如果同一作品在两端都改过，同步时会创建冲突副本，保留两个版本供你比较。请先关闭正在编辑的画布，再下载这件作品。协作房间内的作品不在同步范围内。
- 勾选「关闭画布时询问是否同步」后，可在退出画布时选择同步后关闭或直接关闭。启用笔刷与设置包的同步后，可手动上传，或下载并应用。在应用不同的云端设置前，可先导出本地备份。
- 网页版连接 WebDAV 需要 HTTPS，服务器还须允许来自应用网址的 CORS 请求。网页密码仅保留在当前标签页的内存中。原生应用会在设备上加密存储 WebDAV 密码。网页的云同步功能只在固定的应用网址开放，临时通道和其他非固定站点会停用此功能。
- 如果浏览器无法选择同步文件夹，可以通过「文件」App 或系统文件选择器手动导出、导入 `.lumina` 作品。笔刷与设置包也可以通过文件转移。

### 2. 无限画布、32K 固定尺寸与高色深

- 在单机绘画工作区点「新建画布」。选择「无限画布」即可向四周展开，也可设定固定宽高，单边最高 32K 像素。大范围填色或导出大尺寸图像仍可能占用大量内存。
- 用画布顶部的「输出框」圈定导出区域。填色、魔棒和全画布滤镜需要有限范围，可以先建立选区。动画时间轴使用固定尺寸，可以沿输出框转换成固定画布。
- 新建单机画布时，在「色深」中选择 16 位。支持广色域的屏幕可开启 Display P3 显示，这项显示设置只影响预览。导出 PNG 或 PSD 时可选择 16 位输出，仅处理原尺寸的栅格图层，合成时不应用图层效果或混合模式。部分移动设备的 16 位画布尺寸上限更低。
- 设备不支持 RGBA16F 时会以 8 位显示。16 位多人房要求所有成员的设备均支持 RGBA16F，否则会暂停编辑。

### 3. 公开大厅与局域网快速房

- 通过 HTTPS 打开公开大厅，挑选房间后可直接加入，或点击「敲门加入」，等待房主或管理员批准。建房时可设定可见性、密码、加入方式和新成员的绘画权限。房主或管理员可审核敲门申请、调整编辑权限、移出并封禁成员，也可以下架房间。跨站发布房间需要服务器支持。
- 大家连上同一局域网后，在 Android 应用或电脑版的直连面板选择「局域网快速开房」。同一局域网支持以太网和 Wi-Fi 混用。局域网内的朋友可搜索附近房间、扫房主的二维码，或输入房主地址和房间号。局域网快速房不会展示在公开大厅，Android 应用可直接开房。网页版可以扫房主的二维码加入，开房和搜索附近房间需使用应用。如果 HTTPS 网页拦截局域网连接，可改用支持信令的 6 位房间码或交换离线邀请码。
- 如需用电脑主持局域网协作，请在主持电脑上启动流光桌面版，再让同一网络的画者通过这台电脑分享的局域网地址加入。

### 4. 自定义分镜 PDF 和截取范围

- 在时间轴打开分镜表，点「画面比例」选择预设，或输入宽高比或像素宽高。自定义范围为 1 比 4 到 4.5 比 1。导出 PDF 前，可设置统一填满画框，或按每个镜头自己的截取比例显示。
- 在镜头上选择截取画布，可跟随分镜表比例、使用整张画布，或对齐摄像机框。拖动框内可以移动位置，拖动四角可等比缩放，完成后确认截取。

### 5. 变形图钉、3D 姿势和材质

- 打开变形关键帧，选择图钉变形。在画布空白处双击，或先开启添加图钉，再点按画布。拖动黄色图钉可以移动，选中后可用手柄旋转。通过删除按钮或右键移除图钉，至少保留一枚。
- 在 3D 人偶上选中左手或右手的手掌，展开手指关节，逐节调整姿势。四款可动载具可在车辆关节面板操作，按车型调整轮胎转动、前轮转向或车把方向。
- 调整金属材质的周围环境倒影，可以让附近的物体和地面映在表面。调节 3D 材质的彩光及其模糊程度，可做出随观察角度变化的虹彩。

### 6. 移动工作区、教程和性能

- 在设置中打开新手教程，可在练习板上熟悉工具。手机和平板可在触控设置中编辑多条浮动工具栏，加入常用工具后拖动手柄调整位置。切到纯粹模式可腾出更多绘画空间。
- 改进了选区操作和缓存管理。可在性能与内存设置中关闭选区边线动画，减少重绘，也可在该页面释放缓存内存。本版修复了 Android 保存流程和 Safari 动态作品导出的问题。

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.10.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Setup-1.10.0.exe) |
| Windows 免安装版 | [Lumina-Drift-Paint-Portable-1.10.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Portable-1.10.0.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.0-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Mac-1.10.0-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.0-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Mac-1.10.0-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.0-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Linux-1.10.0-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.0-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Linux-1.10.0-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.0.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Android-1.10.0.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.10.0.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Web-1.10.0.zip) |

升级前请先备份作品、笔刷和设置。
