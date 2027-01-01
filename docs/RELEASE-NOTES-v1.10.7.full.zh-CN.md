# Lumina Drift v1.10.7（详细更新说明）

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.7.full.md) [![简体中文](images/notes-buttons/zh-CN-on.svg)](RELEASE-NOTES-v1.10.7.full.zh-CN.md) [![English](images/notes-buttons/en.svg)](RELEASE-NOTES-v1.10.7.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.7.full.ja.md)

#### [![精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.10.7.zh-CN.md) [![详细版](images/notes-buttons/full-zh-CN-on.svg)](RELEASE-NOTES-v1.10.7.full.zh-CN.md)

- **笔画混合模式扩充至 27 种。** 普通栅格画笔与铅笔可在工具属性里选用与图层相同的六组模式。
- **修复硬笔抗锯齿和矩形纸纹。** 改善渐尖线条的边缘，让纸纹仅作用于笔迹。点击放大镜即可搜索画笔。
- **矢量线可以直接设置形状关键帧。** 拖动锚点调整线形，选择线性或变速曲线。修复变形动画无法在时间轴播放的问题。
- **改善清稿和跨帧上色。** 可从已完成的线稿取样线宽与平滑度，减少多余锚点，改善细线、短笔画和新出现的小色块。
- **新增 3D 显示风格和法线贴图。** 可以从图片或图层载入法线，或用滤镜蒙版将明暗、透明度转成凹凸细节。
- **修复导入动画后另存项目失败、取色后第一笔仍使用旧颜色等问题。** 编辑蒙版时也能查看受保护区域。

**多人合绘请由主持人和所有画者一同升级至 1.10.7。**

## 画笔、取色与蒙版

- 在工具属性中选择笔画混合模式。同一笔折返与抬笔后再次叠画分开计算。橡皮擦、透明擦除和部分特殊画笔保留专用合成方式。
- 普通参数和图片硬笔尖（硬度至少 85%、设置尺寸不超过 256 px）能区分弱、中、强。选择“无”保留原有采样。双笔尖、渐变映射和特殊引擎沿用原设置。
- 纸纹的正片叠底及叠加保留笔迹原有透明度。导出原生画笔时，可区分当前调整与已保存的预设。
- 触控界面更容易找到描边和套索填色抗锯齿选项。蒙版可用叠色或灰度查看，支持反相、平移及缩放。

## 动画与清稿

- 在普通固定画布选择一条矢量线，打开时间轴的形状关键帧面板。先在起始帧和目标帧分别添加关键帧，再拖动目标帧的锚点。在起始关键帧选择变速曲线。两端锚点数和闭合状态须相同，不支持带孔路径。
- 支持复制、移动、删除和撤销形状关键帧。改善变形播放、画帧烘焙、删除轨道后撤销和帧率同步。
- 快速清稿改善衣褶衔接、睫毛和交叉发丝的判断。单张插画可独立使用。跨帧上色改善移动和分割区域的匹配，新形成的微小区域保留邻接色判断。

## 项目与 3D 参考

- 修复部分导入的 .clip 动画另存为流光项目时发生的对象克隆错误，改善重新打开项目后的时间轴图像恢复。作品库可直接管理本地作品。
- 3D 参考可切换无光照、灰模和卡通风格，为选中对象设置法线贴图。高度转法线滤镜可调整强度、平滑度及方向，并实时预览。

### 下载

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | [Lumina-Drift-Paint-Setup-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Setup-1.10.7.exe) |
| Windows 免安装版 | [Lumina-Drift-Paint-Portable-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Portable-1.10.7.exe) |
| macOS（Apple Silicon／Intel） | [Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.7-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.7-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.7.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Android-1.10.7.apk) |
| Web 离线包 | [Lumina-Drift-Paint-Web-1.10.7.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Web-1.10.7.zip) |

升级前请先备份作品、笔刷与设置。

#### [![返回精简版](images/notes-buttons/short-zh-CN.svg)](RELEASE-NOTES-v1.10.7.zh-CN.md)
