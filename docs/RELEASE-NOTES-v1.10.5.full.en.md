# Lumina Drift v1.10.5 (Full Release Notes)

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.5.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.5.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.10.5.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.5.full.ja.md)

#### [![Summary](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.5.en.md) [![Full notes](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.10.5.full.en.md)

## 1. Foil Tilt Preview Performance Optimization for Constrained Tablets
- **Static Under-Foil GPU Base Bake**: Layers below the lowest active foil layer (safely backing up over clipping chains and groups) are baked once into a single GPU texture, avoiding per-frame redraws of 100+ static layers.
- **Tilt-Session Relief Height Cache**: When raised/pressed foil relief is active, intermediate edge and height passes are cached during tilt preview and cleanly released on close or invalidation.
- **Direct GPU Card & Shadow Rendering**: Background fill and smooth card drop shadow are rendered directly in WebGL shaders without software 2D canvas readbacks or heavy CPU `shadowBlur`, while keeping video/GIF exports visually identical.
- **Adaptive Tablet Resolution**: Constrained tablets use interactive resolution during drags and playback, then automatically sharpen to higher resolution ~180 ms after release.

## 2. 2D Object Select Mode Upgrade
- Clicking any non-transparent 2D layer pixels automatically selects that layer and allows immediate direct dragging without a blocking 3D hint banner when the 3D overlay is off.
- Added **Click / Marquee** mode toggle, **Pierce-Through (Multi-Layer)** picking, and **Auto / 2D Layers / 3D Objects** target selector in both the Tool Options bar and anchored tool popovers.
- Displays crisp cyan union bounds, dashed per-layer bounds, and layer count labels synced with the Layers panel; all single- and multi-layer moves commit as a single undo/redo step with multiplayer room sync.

## 3. Clear Layer Content Button Upgrade (All & Simple Modes)
- Clears only the selection when a selection exists or full layer content otherwise, across multi-selected layers, vector layers, regular folders, and animation folders.
- Selecting an animation folder opens a safety confirmation dialog separating **Current Frame Only** from **Entire Animation Folder (All Frames)** to prevent accidental loss of animation frames.
- Accessible from the Layers panel toolbar, batch bar, layer context menu, Edit menu, mobile Pocket mode drawer, and tablet/desktop minimal capsules as a single undoable step.

## 4. Expanded Interactive Onboarding & Settings Search
- Added a dedicated **Perspective Ruler & 3D Perspective** module and extended **Animation Flow** with four interactive practice pads: **2D Skeleton Rig**, **2D Camera**, **Perspective Ruler**, and **3D Perspective Sync**.
- Added multilingual keywords to Settings search so users can jump straight to these lessons from the search bar.

## 5. Automatic System Theme & System Language Detection
- Added **Follow System** theme option tracking `prefers-color-scheme` in real time without affecting manual theme presets.
- Added **Follow System (Auto)** language option supporting `navigator.languages` preference ordering, `zh-Hans` / `zh-Hant` / `zh-HK` / `zh-MO` script disambiguation, live `languagechange` updates, and sync via the settings bundle.

## 6. Local MCP Server Upgrade (53 Tools) & Seamless Restart Reconnect
- Added preferred port persistence (default `47831` with automatic fallback), persistent Bearer token, auto-start on launch, remembered canvas write permission, and live `mcp-connection.json` discovery so `mcp-stdio-bridge.mjs` reconnects automatically after app restarts while strictly preserving loopback-only, Host/Origin, stabilizer-immutability, and offline-only security invariants.
- Expanded to 53 read/write tools including `canvas.capture_preview`, `pixels.sample_color`, `pixels.flood_fill` (with gap closing & expansion), `pixels.write_region` (RGBA/PNG), `pixels.draw_stroke`, `pixels.draw_shape`, full layer & selection management, filters, `animation.inbetween`, `animation.auto_color`, `animation.create_folder`, `animation.add_cel`, `camera.get_state` / `camera.set`, `layers.set_effects` (including 2D foil), and `history.undo` / `history.redo`.

**For multiplayer rooms, the host and all painters should update to 1.10.5 together.**

#### [![Back to summary](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.5.en.md)
