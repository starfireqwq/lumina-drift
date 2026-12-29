# Lumina Drift v1.10.4

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.4.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.4.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.10.4.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.4.full.ja.md)

#### [![Short](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.4.en.md) [![Full](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.10.4.full.en.md)

For multiplayer sessions, please upgrade both the host and all participants to 1.10.4.

### 1. Cross-Platform 2D Camera Controls & Touch UX

- Fixed overlapping orange keyframe boxes, duplicate motion paths, and "Draw in place" banners stealing touch events when editing a 2D Camera layer.
- The entire interior of the camera frame can now be dragged to pan; compact frames automatically widen touch hit targets, push the rotate knob outward, and reposition the `CAM` badge to prevent collisions.
- Added a collapsible bottom Camera Control HUD with mode isolation (All / Move / Zoom / Rotate), horizontal (X) & vertical (Y) axis locks, zoom/rotation sliders, directional nudge buttons, prev/next keyframe stepping, camera preview toggle, and one-tap reset.
- Added a Gesture Pad toggle so mobile and tablet artists can drag anywhere in the empty canvas margin with one finger to pan and use two-finger pinch/twist to zoom and rotate without blocking the frame.

### 2. Tabbed Floating Popovers for Tools & Layers

- All tool and layer buttons in tablet minimal, phone pocket, and desktop minimal modes now support anchored tabbed popovers (with Tool Properties for tools, Layer Properties/Effects for layers, and Swatches/History for color).
- Added a 3-way popover trigger preference (Click / Long-Press / Off) synced across Touch and Workspace Settings.

### 3. Unified Image & Video Import + iOS/iPadOS Fixes

- Added consistent "Import Image / Video" entry points to the File menu, Layer Panel toolbar, and minimal mode quick bars across all layouts.
- Fixed iOS/iPadOS Safari file picker video filtering, off-DOM `<video>` metadata/frame decoding, and non-HTTPS SHA-256/UUID fallbacks.

### 4. Free Transform Per-Step Undo, Crisp 1 px Outline & Window Sync

- Added a 100-step internal Undo/Redo stack inside Free Transform (`Ctrl+Z` / `Ctrl+Shift+Z`, two/three-finger taps, and dedicated step buttons) so undoing a rotation preserves an earlier resize and stays inside the transform overlay.
- Replaced the thick transform outline with a crisp 1 px non-scaling dual-stroke SVG dashed outline.
- Added Free Transform, Vector, Ruler, and Timeline actions to the minimal capsule customizer.
- Synchronized Window menu and Settings toggles bidirectionally for Align, Filters, and Light Table windows.

### 5. Compact Animation Timeline, Scroll Hints & Animation Folders

- Converted verbose animation toolbar buttons into compact icons with full tooltips so essential controls fit cleanly without crowding.
- Moved New Animation Folder and New Cel to the front of the edit row and allowed one-click folder/cel creation even when only a video track is present.
- Added left/right horizontal overflow fade masks and clickable scroll arrows on timeline toolbars.
- Improved `.clip` animation folder import resilience (positive non-1 folder flags, empty `TrackKind=2000` tracks, and pure-JS inflate fallback); offline canvases now clearly display indigo film icons and `fps` badges for animation folders, plus a Layer Panel creation button and right-click "Convert to Animation Folder".

### Downloads

| Platform | File |
| --- | --- |
| Windows Installer | [Lumina-Drift-Paint-Setup-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Setup-1.10.4.exe) |
| Windows Portable | [Lumina-Drift-Paint-Portable-1.10.4.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Portable-1.10.4.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.4-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Mac-1.10.4-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.4-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Linux-1.10.4-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.4.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Android-1.10.4.apk) |
| Web Offline Bundle | [Lumina-Drift-Paint-Web-1.10.4.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.4/Lumina-Drift-Paint-Web-1.10.4.zip) |

Back up your projects, brushes, and settings before upgrading.
