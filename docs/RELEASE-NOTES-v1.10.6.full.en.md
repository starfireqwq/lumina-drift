# Lumina Drift v1.10.6 (Full Release Notes)

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.6.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.6.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.10.6.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.6.full.ja.md)

#### [![Summary](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.6.en.md) [![Full notes](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.10.6.full.en.md)

- **Sketch Cleanup works on illustrations and animation cels.** Retrace sharp corners or refine existing lines, check for gaps, and clean up a whole animation folder. Automatic inbetweening now preserves corners and keeps closed contours intact.
- **Drag layers straight onto the timeline.** Manage drawings in Animation Cel Studio or enter cel names in the X-Sheet. Both the studio and the timeline can float or collapse to a small button.
- **Fixed two-finger gestures after pen strokes and missing cels on reopen.** Pinch to zoom and two-finger tap to undo work again on affected phones and in the iOS and iPadOS web app. Fixed a loading issue that could discard offline cel edits.
- **Improved drawing and layer switching on Android tablets.** Large projects such as a 134-layer drawing reuse more of the previous render. Paper color and visibility are also restored after a forced restart.
- **Android time-lapse exports use less memory.** Fixed a crash that could occur when export reached 100% or when saving the same video again.
- **Fixed paper controls and multi-layer selection.** Change paper color, texture, and visibility in the anchored popover on phones and tablets, and add multiple selected layers to an animation folder at once.

**For multiplayer rooms, the host and all painters should update to 1.10.6 together.**

| ![Desktop Sketch Cleanup with guide brushes and open ends marked](images/release-1.10.6/sketch-cleanup-desktop.png)<br>**Desktop Sketch Cleanup with guide brushes and open ends marked** | ![Mobile cleanup panel and floating button](images/release-1.10.6/sketch-cleanup-mobile.png)<br>**Mobile cleanup panel and floating button** |
| :---: | :---: |
| ![Animation Cel Studio and project timestamps](images/release-1.10.6/cel-studio-desktop.png)<br>**Animation Cel Studio and project timestamps** | ![Floating timeline with a minimize button](images/release-1.10.6/timeline-floating.png)<br>**Floating timeline with a minimize button** |

## 1. Sketch Cleanup and automatic inbetweening

- “Trace with sharp corners” can use vector sketch paths directly and output editable vectors or a raster layer. A miter limit keeps corners sharp without long spikes. “Clean original lines” adjusts the weight of existing strokes and produces a raster layer.
- Set the trace width as low as 0.5 px or toggle the option to follow the original line weight. Choose smooth or light anti-aliasing, or use hard edges to reduce flicker on 1 px animation lines.
- Set the gap-closing radius to 0–16 px. Tracing checks which way the ends point to avoid joining parallel strands of hair. Highlight open ends and try a test fill to spot leaks.
- Use the Guide, Protect, and Exclude brushes to mark local corrections. Compare the results in a split view, press and hold to see the original, or highlight differences.
- Batch cleanup processes each distinct drawing in an animation folder once, preserving exposure lengths and references to reused cels. Stabilization reduces line jitter across frames. Undo or redo the entire batch in one step.
- Fixed cases where automatic inbetweening rounded off sharp corners or left a gap at the seam of a closed contour.

## 2. Cel management, the X-Sheet, and the floating timeline

- Drop a regular layer or folder onto a specific frame, or turn selected layers into an animation folder. Rename and arrange cels in batches and import numbered image sequences.
- In Animation Cel Studio, assign an existing cel or make an independent copy, including all layers inside a folder cel. Removing an assignment leaves the drawing in the layer list.
- Turn a single layer into a folder cel. A plain folder with one drawing and no extra effects can be converted back without losing vector paths or masks. More complex folders are merged into a single layer.
- Type a cel name in the X-Sheet drawer. Changes sync both ways with the timeline. Float either the studio or the timeline and collapse it to a button to make room for drawing. The Info panel now shows when the project was created and last modified.

## 3. Pen and touch input, local saves, and room sync

- Pen and finger contacts are tracked separately. Adjusted palm rejection so a fingertip is less likely to be ignored after a pen stroke. Fixed cases where Safari gestures or overlays intercepted touches intended for the canvas.
- Fixed a startup race that could overwrite offline work in the web app, along with delayed writes that could leave cels missing on reload. Direct connections now include vector-only cels and edits made as the initial sync finishes.

## 4. Large projects and paper settings

- On entry-level and midrange Android tablets, the renderer caches composites above and below the active layer within the available graphics memory budget. It reuses cached views during navigation, skips empty layers, updates background thumbnails less often, and reuses layer list calculations.
- Fixed an issue that could reset the paper background color or visibility after a forced restart.

## 5. Saving time-lapse videos on Android

- The app releases cached previews before finalizing the video, stages fixed-size chunks on disk, and streams them to the destination through the Storage Access Framework (SAF). Saving and re-saving no longer require loading the whole video into memory or encoding it as Base64.

## 6. Layer menus and multi-selection

- Fixed paper controls in the anchored popover so changes to color, texture, and visibility carry over to the canvas. Tap outside the layer context menu to dismiss it. Long-pressing a thumbnail is less likely to trigger system image recognition.
- Fixed an issue that prevented multiple selected layers from being added to an animation folder together.

### Downloads

| Platform | File |
| --- | --- |
| Windows Installer | [Lumina-Drift-Paint-Setup-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Setup-1.10.6.exe) |
| Windows Portable | [Lumina-Drift-Paint-Portable-1.10.6.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Portable-1.10.6.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.6-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Mac-1.10.6-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.6-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Linux-1.10.6-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.6.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Android-1.10.6.apk) |
| Web Offline Bundle | [Lumina-Drift-Paint-Web-1.10.6.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.6/Lumina-Drift-Paint-Web-1.10.6.zip) |

Back up your artworks, brushes, and settings before upgrading.

#### [![Back to summary](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.6.en.md)
