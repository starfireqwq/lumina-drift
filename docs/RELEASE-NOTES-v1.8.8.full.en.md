# Lumina Drift v1.8.8

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.8.8.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.8.8.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.8.8.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.8.8.full.ja.md)

#### [![Short](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.8.8.en.md) [![Detailed](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.8.8.full.en.md)

**Online rooms: everyone needs to update.** The host and all painters should use 1.8.8. Mixing it with older versions can lose strokes.

### 1. Foil card animation
- Open the animation settings in the tilt preview of a foil layer to set keyframes for the card angle and adjust speed curves.
- Five ready-made motions: sway sideways, sway up and down, circle, slow sweep of light, and flip and return.
- Video comes in 1080p, 2K or 4K at 24, 30 or 60 FPS, up to 30 seconds. GIF and APNG go up to 1080p and 10 seconds, with an optional transparent background.
- The motion is saved with your work and visible to others in the room.

| ![Foil card: set keyframes and export a video](images/release-1.8.8/foil-motion.jpg)<br>**Foil card: set keyframes and export a video** |
| :---: |

### 2. Pictures, videos and transforms
- Imported pictures are file objects that are always redrawn from the original. Reset the size, replace the file, link an external one, or rasterize it.
- A video is one layer with a linked sound track. Move it, trim both ends, play it at 0.25 to 4 times the speed, or turn it into cels.
- Transforms offer clear, sharp, soft and hard edges, and repeated transforms of one layer no longer add blur.
- Originals up to 48 MB are saved in your work. Larger videos stay on your device, and others see a smaller copy.

| ![Transform: clear, sharp, soft or hard edges](images/release-1.8.8/transform.jpg)<br>**Transform: clear, sharp, soft or hard edges** |
| :---: |

### 3. Animation and auto colouring
- Change track height, fold and reorder tracks, and box-select cels across tracks to move, resize, copy or delete them together.
- Cels made from folders now show a thumbnail, and the timeline opens by itself for animated files.
- Auto colouring across cels puts shadows, highlights and colour lines on their own layers. Colour lines can be hidden, take the neighbouring colour, or use a single colour.
- Automatic in-betweens can read several line art layers together.

| ![Video and cels on one timeline](images/release-1.8.8/timeline.jpg)<br>**Video and cels on one timeline** |
| :---: |

### 4. Colours, brushes and vector lines
- Swatches and colour history are now separate panels that you can dock, float or open as a window.
- With the grey value locked, picking a colour or swatch changes only hue and saturation, not brightness.
- Select several control points of a vector line with a box, and drag them more smoothly.
- On tablets, the touch tool strip can sit above the canvas with the tools you choose.

### 5. Web app
- The fixed web address has a solo mode and works offline after one visit.
- A button appears when there is a new version, and the page never reloads by itself. It also reminds you to back up.
- It has not been fully tested on a real iPhone or iPad yet, so please save important work.

| ![The web app on a tablet](images/release-1.8.8/web.jpg)<br>**The web app on a tablet** |
| :---: |

### 6. Faster, with less memory
- A 3-minute animation (981 MB) opens in 3 seconds instead of 23. A work with 220 layers at 8600×6000 opens in 6.5 seconds instead of 13.5.
- Filters only work on the area around your selection. Applying Gaussian blur to a whole 8600×6000 canvas takes 1.0 second instead of 2.3.
- Zooming, panning and scrubbing the timeline are smoother with many layers, and the brush and material libraries open faster.
- The Info panel shows performance figures, frees memory and exports a diagnostic file.

### 7. Fixes
- Strokes are no longer lost when two people draw very close together at the same time.
- In direct rooms, undo no longer wipes strokes someone else drew later, deleting your own layer can be undone, and layer order, visibility, locks and paper colour stay in sync.
- Areas that are still loading no longer lose their colour while you zoom.
- Pictures in the material library no longer disappear after a restart when they total more than about 5 MB.
- Emoji in layer names and text are no longer occasionally saved broken, and exported GIFs have the right length.

### Downloads

| Platform | File |
| --- | --- |
| Windows installer | [Lumina-Drift-Paint-Setup-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Setup-1.8.8.exe) |
| Windows portable | [Lumina-Drift-Paint-Portable-1.8.8.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Portable-1.8.8.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-arm64.pkg), [Lumina-Drift-Paint-Mac-1.8.8-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Mac-1.8.8-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.8.8-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-amd64.deb), [Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Linux-1.8.8-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.8.8.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Android-1.8.8.apk) |
| Web offline package | [Lumina-Drift-Paint-Web-1.8.8.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.8/Lumina-Drift-Paint-Web-1.8.8.zip) |

You can install it over 1.8.7. Your artwork and settings are kept.
