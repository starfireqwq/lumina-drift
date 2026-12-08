# Lumina Drift Paint

[繁體中文](README.md) · **简体中文** · [English](README.en.md) · [日本語](README.ja.md)

Lumina Drift Paint 是一款免费开源的专业绘画与多人实时共绘软件。你可以离线绘画，也可以跨设备在同一张画布上同步创作。软件支持数位笔压感、高级图层、笔刷导入和插件。

[下载最新版本](https://github.com/starfireqwq/lumina-drift/releases/latest) · [版本更新记录](docs/CHANGELOG.md) · [插件说明](docs/PLUGINS.md)

![Lumina Drift Paint 的多人共绘和画布界面](docs/images/screenshot.jpg)

## 核心功能

- **专业工具组、笔刷引擎与图层系统**。14 个主工具分类（含独立文字、漫画、动画与橡皮擦工具集）与辅助工具集支持经典展开模式、重复按快捷键循环切换，并记住各子工具设置；填充组整合单一油漆桶、智能填色（包围涂抹／间隙补涂）与套索涂抹，橡皮擦提供 5 款独立预设与四段抗锯齿。笔刷引擎支持双笔刷、色彩动态、水彩湿边、减色颜料混色、多笔尖轮播、抖动修正、`.sut`／`.brushset` 深度还原导入及 `.abr`（v6.2）笔刷组导出。提供 8 色图层色标、非破坏性草稿染色、“纸张”底色切换、快速蒙版（`Q`）、色域选取、矢量橡皮擦，以及 4K～8K+ 大画布 Tile GPU LRU 显存池化与超大画布保护机制。
- **标尺系统、效率面板与变形工具**。内置集中线／放射状标尺、曲线／贝塞尔特殊标尺、图层绑定标尺与纯 2D 1/2/3 点透视空间网格。浮动工具面板可缩为图标小球并磁吸合并成横／纵向胶囊 Dock；提供图层搜索多维筛选（`Ctrl+Shift+F`）、同画布独立镜像视图（`Alt+Shift+M`）、可视化历史面板（`Alt+Shift+H`）与工作区预设（`.lumina-workspace.json`），另有实时画布导航器、子视图（Sub View）、色域遮罩、颜色历史（`.aco`／`.gpl`）、迷你混色盘、弹出调色盘、ColorDrop 拖色填色、快速形状（QuickShape）、操控变形（Puppet Warp）与四方连续平铺（Wrap-Around）。
- **非破坏性调整、笔触质感、自动动作与专业 2D 动画**。提供 6 种实时调整图层（含实时直方图与滤镜分屏对比）、4 种非破坏性图层样式、起收笔收尖／后修正、非破坏性纸张纹理，以及剪贴蒙版与图层／组蒙版。全局快速命令面板可用 `Ctrl+K`（macOS `Cmd+K`）打开并模糊搜索命令。自动动作（`.lumina-action`）新增 7 种步骤，批量向导支持对多个图层应用动作并一次撤销，也支持批量处理多个文件。富文本支持本地字体检索与横竖排标点避头尾；2D 动画内置**分镜表（Storyboard）**（卡片／日式竖式分镜、草稿画布、Animatic 预演、PNG／HTML／CSV 导出与一键应用到时间轴）与**竖式律表（X-Sheet）**，时间轴支持片段分割／组合、头尾非破坏性修剪、Ctrl 多选批量平移、图层色标联动、1,600 帧停帧去重 24fps 滑动窗口 RAM Proxy、隐藏胶片蒙版休眠、洋葱皮 Out-of-Pegs、高速翻页键（`Shift+\` `）、音频波形与 MP4／WebM 混音导出，另有矢量线简化／自动接线、漫画分格与对话气泡。
- **商业印刷色彩管理、防盗保护与文件互通**。本地实时预览 CMYK 软打样与超色域警告（支持自定义 `.icc`／`.icm`），支持真 4 通道 CMYK 分色导出（Baseline TIFF 6.0 与 CMYK PSD，含 GCR／UCR 与 TAC 警告限墨）。支持 Web Worker 离线程加速与全局加载防误触锁定（`CanvasBusyLock`）读写 `.lumina`／`.kra`／`.psd`，其中 `.psd` 和 `.kra` 可保留图层色标，`.kra` 动画支持读写。支持 `.clip` 只读导入（非官方兼容，采用洁净室独立实现），可导入图层、色标、多组时间轴、2D 摄像机、音频轨道信息和可编辑矢量，并将 3D 内容栅格化。`.svg` 支持导入可编辑矢量，并可导出中心线或变宽轮廓，`.ora`（OpenRaster）支持双向读写，`.procreate` 提供洁净室只读导入（非官方兼容）。另支持标准 `.xdts` 律表、动画互通导出包（`.zip`），以及将 `.clip`／`.kra`／`.ora`／`.procreate` 项目批量迁移至 `.lumina`。提供专业图像导出设置、**可保存自定义导出预设与批量导出**（多画布／顶层分组自动命名打包、可选保存位置、自定义缩放／尺寸与写入 PPI／DPI、水印／Noise Shield 保护）以及多图层 PNG ZIP、BMP、TGA、WebP、PNG 与 JPEG（可嵌入 RGB ICC）。
- **延时回放、无服务器 P2P 与多人共绘 2.0、跨设备无损加速**。可用 1×～64× 回放绘画并导出 WebM／MP4 延时视频。支持**纯手机无服务器 WebRTC P2P 一键开房**（6 位房间码星状直连、64 KB 分片、离线 SDP 邀请码、断线重连与房主离线自动保档）以及桌面版一键本地开房，并通过 MessagePack 与视口优先分块流式传输加速 4K～8K 多人大画布同步；提供公开邀请／房间密码／白名单切换、跟随画师视角、接龙分格、共享色板与共享参考图板。P2P 提供通俗的跨网络连接和离线交换码指南，并在交换码粘贴到错误输入框时提示。针对移动端打造本地／多人双轨无损 GPU 渲染（Sandwich Cache、OPFS／IndexedDB 冷瓦片磁盘交换与稀疏瓦片 8K 零 OOM 防护），完整支持 Android 原生流式保存与手掌防误触、纯粹模式、120Hz 笔触预测、数位笔压感、六大界面材质、四语系动态按需加载与帮助中心实战工作流指南。

## 下载与安装

- **Windows**（安装版 Setup、免安装便携版 Portable）
- **macOS**（Apple Silicon `arm64`、Intel `x64` 的 `.pkg` 安装包）
- **Linux**（`x64` AppImage、`.deb`）
- **Android**（APK）
- **Web**（网页版 ZIP）

请前往 [GitHub Releases](https://github.com/starfireqwq/lumina-drift/releases/latest) 下载适合你设备的版本。

## 插件支持

打开画布后，在顶部菜单选择 **插件 → 管理插件…**，即可安装和管理 `.lumina-plugin` 插件。请参阅[插件说明](docs/PLUGINS.md)。

## 自建服务器与 Docker 快速启动

```bash
docker compose up -d
docker compose logs -f
docker compose down
```

启动后，在浏览器打开 `http://localhost:3000`。

## 隐私声明与许可证

[隐私声明](apps/client/installer/LICENSE.txt)介绍如何处理离线作品和协作数据。

源代码采用 [MIT 许可证](LICENSE)。第三方组件的许可证请参阅 [THIRD_PARTY_NOTICES.txt](apps/client/public/THIRD_PARTY_NOTICES.txt)。用户作品的权利归创作者所有。
