# Lumina Drift v1.10.3

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.3.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.3.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.10.3.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.3.full.ja.md)

#### [![Short](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.3.en.md) [![Detailed](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.10.3.full.en.md)

For collaborative drawing, the host and every artist should update to 1.10.3.

### 1. Cross-frame auto-coloring v2 and auto in-betweening v2

- Auto-coloring uses two thresholds to protect fine lines and bridges gaps based on the position and direction of stroke endpoints. Fills expand slightly, adapting to the centerline of each stroke. Background checks keep the exterior out of the fill, and expansion stops as soon as a spill is detected.
- For regions just 3–4 px wide, matching uses both the way regions connect and nearby optical flow to leave fewer narrow strips unpainted.
- Auto in-betweening matches curves by curvature and by how strokes intersect. Interpolating arc length and rotation separately reduces shrinkage during large turns. Rigidity constraints help prevent the mesh from folding over.
- Drag three control points to shape the motion guide arc. If a line crosses itself, a warning marks the exact location.

### 2. Hand-drawn 2D animation and the light table (A6)

- Switch to the dedicated animation workspace in one step. Illustration and animation each remember their own window layout.
- Toggle shift and trace and choose previous or next drawings at the top of the Onion Skin and Light Table window. Even for distant reference cels and external images, you can drag the pivot pin to set the center of rotation and turn the image using handles beyond the four corners.
- Pause offsets to compare drawings in their original positions, then resume with the same offsets. You can also reset all references. Press Esc to finish adjusting.
- Auto-Break splits a hold when you start drawing. Recalculate repeated frames in one step, flip quickly between drawings, bookmark key drawings, and use the Arc Tracker to check motion across frames.
- Color rough sketches non-destructively on a smart fill layer. Clean up scans, separate lines by four colors, or turn an animatic into a multi-shot project.
- 2D skeletal animation v2 adds Z-Order keyframes to change layer order, mesh subdivision, and Aim and Scale constraints. Automatic lip sync uses an audio track to switch between A, I, U, E, O, and a closed mouth.

### 3. Pixel art on small canvases

- The minimum canvas dimension drops from 64 px to 8 px. New Canvas offers pixel art presets from 16×16 to 128×128.
- Zoom in to 12800% on small canvases with sharp pixel edges. A 1 px pixel-perfect brush and a 1 px grid are ready to use.
- Export at whole-number scales from 1× to 16× with nearest-neighbor sampling to preserve pixel edges.

### 4. Independent text size and theme fonts

- Set interface text size from 85% to 150% in Settings. Reduce the overall interface scale for more drawing space and enlarge just the text for readability.
- Preview six interface fonts in Themes. Choose the system default, rounded, handwritten, bold, classic serif, or monospace style. Your font choice syncs with the cloud settings package.

### 5. Small-screen windows and input fixes

- On small screens, collapse any of 23 tool windows into a draggable bubble with one tap or by dragging the window to the screen edge. Keep adjusting bones, pins, or the camera frame on the canvas.
- Switch between a bottom drawer and a floating window. Drag the drawer handle to change its height. The Window menu and Settings organize tools into four submenus that expand and collapse on touchscreens.
- Clearing a camera frame value or any other numeric field with Backspace no longer resets it to 64.
- Opening the bone or deformation window turns off drawing in the original position so you can see deformations immediately. Manipulating these controls no longer leaves stray strokes or triggers warnings about drawing on a folder.

### 6. Brush imports and performance checks

- Fixed an import issue that set flow to 5% for some standard line brushes in `.brushset`, `.brush`, and `.abr` files, leaving barely visible strokes.
- A new automated benchmark script checks for performance regressions in large-image processing and animation algorithms.

### Downloads

| Platform | File |
| --- | --- |
| Windows installer | [Lumina-Drift-Paint-Setup-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Setup-1.10.3.exe) |
| Windows portable | [Lumina-Drift-Paint-Portable-1.10.3.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Portable-1.10.3.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.3-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Mac-1.10.3-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.3-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Linux-1.10.3-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.3.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Android-1.10.3.apk) |
| Web offline package | [Lumina-Drift-Paint-Web-1.10.3.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.3/Lumina-Drift-Paint-Web-1.10.3.zip) |

Back up your projects, brushes, and settings before upgrading.
