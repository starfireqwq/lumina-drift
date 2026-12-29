# Lumina Drift v1.10.5

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.5.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.5.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.10.5.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.5.ja.md)

#### [![Summary](images/notes-buttons/short-en-on.svg)](RELEASE-NOTES-v1.10.5.en.md) [![Full notes](images/notes-buttons/full-en.svg)](RELEASE-NOTES-v1.10.5.full.en.md)

- **Much smoother Foil Tilt Preview on mid/low-tier tablets.** Added one-pass GPU static base baking, cached relief height passes during tilt, direct GPU card rendering with shader soft shadows (removing software shadow blur and extra readbacks), plus adaptive interactive downscaling and settle sharpening on constrained tablets.
- **2D Object Select: click-to-layer, direct drag, pierce-through multi-select & marquee mode.** Clicking painted pixels switches to that layer and lets you drag it immediately; tool options add Pierce-Through multi-layer picking, Marquee box selection, and Auto / 2D / 3D target switching with single-step undo/redo.
- **Upgraded Clear Layer Content button across all modes (including simple/pocket modes).** Clears only the selection when a selection is active or the full layer otherwise; supports multi-selected layers, vector layers, regular folders, and animation folders with a safety prompt separating "Current Frame Only" vs. "Entire Animation Folder".
- **Four new interactive onboarding courses & settings search integration.** Added hands-on practice pads for 2D Skeleton Rigging, 2D Camera, Perspective Rulers, and 3D Perspective sync, all directly discoverable via Settings search.
- **Automatic System Theme & System Language detection.** Added "Follow System" theme (`prefers-color-scheme`) and "Follow System (Auto)" language detection with full `navigator.languages` and `zh-Hans` / `zh-Hant` / `zh-HK` / `zh-MO` script handling, live OS switch listeners, and settings bundle sync.
- **Full-featured Local MCP Server (53 tools) with seamless restart reconnect.** Supports preferred port persistence, reusable Bearer token, auto-start, remembered write permission, live connection discovery file for the stdio bridge, plus gap-closing flood fill, RGBA/PNG pixel I/O, canvas preview capture, one-click auto in-betweening, leak-guarded cross-frame auto-coloring, 2D camera, and layer foil effects.

**For multiplayer rooms, the host and all painters should update to 1.10.5 together.**

| ![2D Object Select with pierce-through multi-layer outlines](images/release-1.10.5/object-select-pierce.png)<br>**2D Object Select with pierce-through multi-layer picking** | ![Interactive Perspective Ruler & 3D Perspective onboarding pad](images/release-1.10.5/onboarding-perspective.png)<br>**New interactive onboarding: Perspective Ruler & 3D** |
| :---: | :---: |
| ![Follow System theme and automatic language detection](images/release-1.10.5/system-theme-lang.png)<br>**Follow System theme & automatic language** | ![One-tap Clear Layer in mobile Pocket mode](images/release-1.10.5/mobile-pocket-clear.png)<br>**One-tap Clear Layer in mobile Pocket mode** |

### Downloads

| Platform | File |
| --- | --- |
| Windows Installer | [Lumina-Drift-Paint-Setup-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Setup-1.10.5.exe) |
| Windows Portable | [Lumina-Drift-Paint-Portable-1.10.5.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Portable-1.10.5.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.5-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Mac-1.10.5-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.5-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Linux-1.10.5-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.5.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Android-1.10.5.apk) |
| Web Offline Bundle | [Lumina-Drift-Paint-Web-1.10.5.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.5/Lumina-Drift-Paint-Web-1.10.5.zip) |

Back up your artworks, brushes, and settings before upgrading.

#### [![Read full release notes](images/notes-buttons/more-en.svg)](RELEASE-NOTES-v1.10.5.full.en.md)
