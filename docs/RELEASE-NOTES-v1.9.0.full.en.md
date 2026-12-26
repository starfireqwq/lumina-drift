# Lumina Drift v1.9.0

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.9.0.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.9.0.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.9.0.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.9.0.full.ja.md)

#### [![Short](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.9.0.en.md) [![Detailed](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.9.0.full.en.md)

**Online rooms: everyone needs to update.** The host and all painters should use 1.9.0 so rigs, deform data, LUT layers, and new layer attachments stay in sync.

### 1. 2D Skeleton Rig, Deform Keyframes & Motion Blur
- **2D skeleton animation**: place character bones right on the canvas (with humanoid and quadruped templates), bind whole layers or use smooth weighted bending with a weight brush, IK solving, angle limits, a pose library (save, mirror, reuse across characters), and switchable parts.
- **Deform keyframes**: animate puppet pins and mesh points using the shared easing curves. Meshes and weights are stored as layer attachments, deformed live on the GPU during playback, and can be baked to cels in one click.
- **Motion blur & afterimages**: computes directional shutter motion blur and configurable afterimages (count, interval, fade, color) from keyframe, group, rig, and camera motion; lightweight in preview, high-quality on export, with an estimated export-time multiplier shown in the export dialog.

| ![2D skeleton rig and deform keyframes](images/release-1.9.0/rig-deform.jpg)<br>**2D skeleton rig and deform keyframes** |
| :---: |

### 2. Long-Shot Audio Sync, Multiplane Depth, Direct Recording & Subtitles
- **Long-shot audio sync**: replaced per-frame Web Audio restarts and stall freezes with a hardware audio-clock master, plus loop-wrap lookahead scheduling and in-place volume updates.
- **Multiplane depth**: layers and groups now carry keyframeable distance values, with a side-view diagram, auto-scale compensation when moving in depth, focus-distance blur, and edge-exposure warnings.
- **Direct timeline recording**: record directly from the current frame while playing back, with countdown, VU meter, latency calibration, multiple kept takes, and a warning when used alongside voice chat.
- **Subtitles & dialogue**: import/export SRT and VTT files, create subtitle tracks linked to storyboard shots, render inside safe margins, and either burn into video or export sidecar subtitle files.

| ![Multiplane depth, subtitles and playback cache](images/release-1.9.0/animation-suite.jpg)<br>**Multiplane depth, subtitles and playback cache** |
| :---: |

### 3. High-Quality Video Export & Disk-Backed Playback Cache
- **High-quality video & mezzanine output**: desktop adds an optional zero-bundle system FFmpeg bridge, pure-TS lossless alpha MOV (PNG-RGBA), dual-encoder alpha WebM, image sequence + 16/24-bit WAV bundles, bitrate controls, and color metadata tags.
- **Multi-shot export queue**: export shots sequentially with pause, resume, retry, and failing-frame reporting; canceling leaves no broken files.
- **Disk-backed playback cache**: spills overflow frames compressed onto local disk with configurable capacity and manual clear, direction-aware prefetch, idle next-shot warm-up, per-layer-version invalidation, and a three-state timeline ruler (memory / disk / uncached).

### 4. Vector Brushes, Color Tools, Live Fills & PDF/PSD Output
- **Advanced brushes on vector strokes**: bind brushes to vector paths with deterministic seeds, per-anchor width handles, start/end taper presets, and localized tile-cached redraws.
- **`.cube` 3D LUT & frequency separation**: import/export 17/33/65-grid `.cube` LUT adjustment layers with strength control (reporting exact line numbers on errors), and split a layer into color and texture layers with a live radius preview.
- **Harmony anchors, palette extraction & color views**: interactive five-mode harmony anchors directly on the main color wheel, role-based palette extraction (dominant/accent/shadow) from the canvas or references, plus three color-vision simulations and 3–7 value-step views (view-only, never affecting exports or other painters).
- **Gradient/pattern live fills & path booleans**: new gradient and pattern live fills with on-canvas handles; closed paths support union, subtract, intersect, and exclude while remaining editable or committing to a merged shape.
- **Multi-page PDF & editable-text PSD**: streaming multi-page PDF output (bleed, crop marks, page numbers, single/spreads) and storyboard PDFs (including special effects & audio columns with CJK wrapping); PSD export keeps text content, font, size, color, and position with a raster fallback.

| ![Vector brushes, harmony anchors and color view](images/release-1.9.0/vector-color.jpg)<br>**Vector brushes, harmony anchors and color view** |
| :---: |

### 5. Unified Reference Window, Workspace & Full-Screen UI Polish
- **Unified reference system**: switch references seamlessly between on-canvas pin, floating always-on-top, and pop-out desktop window, keeping full-resolution images, grayscale inspection, cross-window color picking, and shared room references; fixed mobile empty state and opacity pill.
- **Quick-shape upgrades**: rebuilt the heart as symmetric smooth cubic Beziers with no kinks when stretched, plus corner roundness across 8 sharp-corner shapes and heart bottom fullness.
- **Easing curves for multi-cel ramps**: batch multi-cel gradual edits now support linear, ease-in, ease-out, ease-in-out, step, and custom Bezier curves in a single undo step.
- **Square HD thumbnails & sharp split-view**: fixed stale thumbnails returning after restart, switched gallery thumbnails to sharp square framing, and scaled split-view rendering dynamically with zoom and DPR (with a narrow-viewport close button).
- **Full-screen UI audit (U1)**: fixed floating windows being clipped behind sidebars (`ToolWindow` portal), restored the timeline ripple toggle, pinned timeline export/close buttons, added quick shot switching, prevented swatch wrapping, streamlined the bottom bar, refined the default workstation layout, adjusted 3D HUD spacing near perspective rulers, and tightened copy across all four languages.

| ![Unified reference window and split viewport](images/release-1.9.0/workspace-ref.jpg)<br>**Unified reference window and split viewport** |
| :---: |

### 6. Perspective Alignment & 3D Foundations
- **Perspective-plane ellipse & 3D floor grid**: perspective ellipses now snap to floor, left-wall, or right-wall planes while avoiding the horizon; when linked to 3D, the ground grid aligns to the 3D floor in meters.
- **Surrounding reflections & finger-joint foundations**: added a surrounding-reflection strength slider for metal, foil, and glass (defaults to 0, leaving old files pixel-identical); added 30-joint finger data structures, keyframes, and room sync to 9 mannequins, with collapsible palm-tap expansion and independent left/right hand pose presets.

### 7. Notes & Untested Areas
- **Upcoming 3D refinements**: physical material blending for metal/foil/glass surrounding reflections, detailed mannequin finger rigging polish, hollow mug geometry, four new vehicles (van, sports car, scooter, sportbike), and animated props (umbrella open/close, books & bookshelf density) are scheduled for follow-up updates.
- **Not yet tested on real hardware/external tools**: external GUI video editors opening exported files, real iPhone/iPad Safari, real pen tablets, real macOS/Linux machines, and direct in-place upgrades over older installations.

### Downloads

| Platform | File |
| --- | --- |
| Windows installer | [Lumina-Drift-Paint-Setup-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Setup-1.9.0.exe) |
| Windows portable | [Lumina-Drift-Paint-Portable-1.9.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Portable-1.9.0.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-arm64.pkg), [Lumina-Drift-Paint-Mac-1.9.0-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Mac-1.9.0-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.9.0-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-amd64.deb), [Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Linux-1.9.0-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.9.0.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Android-1.9.0.apk) |
| Web offline package | [Lumina-Drift-Paint-Web-1.9.0.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.9.0/Lumina-Drift-Paint-Web-1.9.0.zip) |

You can install it over 1.8.8. Your artwork and settings are kept.
