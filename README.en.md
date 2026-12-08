# Lumina Drift Paint

[繁體中文](README.md) · [简体中文](README.zh-CN.md) · **English** · [日本語](README.ja.md)

Lumina Drift Paint is a free, open-source app for professional digital painting and real-time collaborative drawing. Work offline or share a live canvas across devices with pressure-sensitive input, advanced layer controls, brush imports, and plugins.

[Download the latest release](https://github.com/starfireqwq/lumina-drift/releases/latest) · [Changelog](docs/CHANGELOG.md) · [Plugin guide](docs/PLUGINS.md)

![The Lumina Drift Paint canvas and collaborative drawing interface](docs/images/screenshot.jpg)

## Core features

- **Drawing tools, brush engine, and layer workflow.** Subtools are organized into 14 main categories (including dedicated Text, Comic, Animation, and a 5-preset Eraser toolset with 4-level anti-aliasing) with an optional classic layout, shortcut cycling, and per-subtool memory, alongside 3 unified fill subtools (Paint Bucket, Smart Fill combining Enclose & Gap Fill, and Lasso Fill). The brush engine supports Dual Brush, color dynamics, wet edges, subtractive pigment mixing, multi-tip cycling, stroke stabilization, deep `.sut` / `.brushset` import, and `.abr` (v6.2) single/group export. Layer tools include 8-color panel tags, non-destructive draft tinting, Paper background switching, Quick Mask (`Q`), Color Range selection, a three-mode vector eraser, and Tile GPU LRU pooling with OOM/WebGL guards for 4K–8K+ canvases.
- **Rulers, workflow panels, and deformation.** Draw with radial/focus-line rulers, curve/Bézier special rulers, layer-scoped rulers, and pure 2D 1/2/3-point perspective grids. Collapse panels into icon pills or a capsule dock, and speed up production with multi-filter Layer Search (`Ctrl+Shift+F`), local Mirror / New View (`Alt+Shift+M`), Visual History (`Alt+Shift+H`), Workspace Presets (`.lumina-workspace.json`), Canvas Navigator, Sub View, Gamut Mask, ColorDrop, QuickShape, Puppet Warp, and seamless Wrap-Around painting.
- **Non-destructive adjustments, brush feel, Auto Actions, and 2D animation.** Combine six live adjustment layers (with real-time histograms and before/after filter split), four non-destructive layer effects, stroke taper & post-correction, non-destructive paper textures, clipping masks, and layer/group masks. Open the global command palette with `Ctrl+K` (`Cmd+K` on macOS) to find commands with fuzzy search. Auto Actions (`.lumina-action`) adds seven steps and a wizard for running actions on selected layers with a single undo or across multiple files. Format rich text and produce animation with a built-in **Storyboard panel** (card/vertical Japanese sheet views, mini sketchpad, audio-synced Animatic preview, PNG/HTML/CSV export, and one-click Apply to Timeline) and live vertical **X-Sheet**, plus clip split/merge, head/tail non-destructive trimming, Ctrl multi-clip batch shifting, label color syncing, 1,600-frame deduplicated 24fps sliding-window RAM Proxy, hidden cel mask hibernation, Out-of-Pegs, fast flipping (`Shift+\` `), audio waveform timeline, mixed-audio MP4/WebM export, vector Simplify/Connect, and comic panels.
- **Print color management, artwork protection, and file compatibility.** Preview local CMYK soft proofs and gamut warnings (`.icc`/`.icm`) and export true 4-channel CMYK Baseline TIFF 6.0 and CMYK PSD files with GCR/UCR and live TAC limits. Open and save `.lumina`, `.kra`, and `.psd` with Web Worker acceleration and a global loading input guard (`CanvasBusyLock`). Both `.psd` and `.kra` preserve layer color labels, and `.kra` animation can be read and written. Read-only `.clip` import provides unofficial compatibility through an independent clean-room implementation that supports layers, color labels, multiple timelines, 2D cameras, audio track information, editable vectors, and rasterization of 3D content. Import `.svg` as editable vectors and export centerlines or variable-width outlines, read and write `.ora` (OpenRaster), and import `.procreate` through a clean-room, read-only implementation (unofficial compatibility). Work with standard `.xdts` timesheets, export animation interchange packages (`.zip`), and batch-migrate `.clip`, `.kra`, `.ora`, and `.procreate` projects to `.lumina`. Configure advanced image export settings with **persistent custom Export Presets and Batch Export** (open canvases or top-level groups with naming templates, zero-recompression ZIP, native save location picker, scale/dimensions/PPI metadata embedding, watermarks / Noise Shield), and export layered PNG ZIP, BMP, TGA, WebP, PNG, or JPEG with embedded RGB ICC profiles.
- **Time-lapse, Serverless P2P & Multiplayer Collab 2.0, and lossless mobile acceleration.** Replay artwork at 1×–64× and export WebM/MP4 time-lapse videos. Host rooms anywhere via **phone-only serverless WebRTC P2P** (6-char star rooms, 64 KB LZ4 chunking, offline SDP codes, auto-reconnect & host-left `.lumina` preservation) or one-click desktop hosting, accelerated by binary MessagePack snapshots and viewport-first chunked streaming for 4K–8K canvases. The P2P guide walks you through connecting across networks and exchanging offline codes. The interface flags codes pasted into the wrong field. Collaboration features include public/password/whitelist access switching, Follow Camera, Grid Slots, Room Swatches, Shared Reference Board, dual-track lossless mobile GPU rendering (Sandwich Cache, OPFS/IndexedDB cold-tile disk swap & zero-OOM 8K sparse tiles), zero-block Android streaming saves, palm rejection, Simple Mode, 120Hz prediction, on-demand 4-locale UI, and practical workflow guides.

## Download and install

- **Windows** (Setup installer or Portable build)
- **macOS** (`.pkg` installers for Apple Silicon `arm64` or Intel `x64`)
- **Linux** (`x64` AppImage or `.deb`)
- **Android** (APK)
- **Web** (ZIP)

Download the build for your device from [GitHub Releases](https://github.com/starfireqwq/lumina-drift/releases/latest).

## Plugins

Open a canvas and choose **Plugins → Manage Plugins…** from the top menu to install and manage `.lumina-plugin` packages. See the [plugin guide](docs/PLUGINS.md).

## Self-hosting with Docker

```bash
docker compose up -d
docker compose logs -f
docker compose down
```

Once the server is running, open `http://localhost:3000` in your browser.

## Privacy and licensing

The [privacy notice](apps/client/installer/LICENSE.txt) explains how the app handles offline artwork and collaboration data.

The source code is available under the [MIT license](LICENSE). See [THIRD_PARTY_NOTICES.txt](apps/client/public/THIRD_PARTY_NOTICES.txt) for third-party licenses. Creators retain the rights to their artwork.
