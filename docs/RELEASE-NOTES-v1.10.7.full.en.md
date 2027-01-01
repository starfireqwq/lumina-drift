# Lumina Drift v1.10.7 (Full Release Notes)

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.7.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.7.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.10.7.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.7.full.ja.md)

#### [![Summary](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.7.en.md) [![Full notes](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.10.7.full.en.md)

- **Choose from 27 stroke blend modes.** Standard raster brushes and pencils now use the same six groups as layers.
- **Smoother hard tips and cleaner paper grain.** Tapered lines respond to anti-aliasing levels, and paper textures stay inside the stroke. Use the magnifying glass to search brushes.
- **Animate a vector line with shape keys.** Move anchors between poses and choose linear timing or an easing curve. Deformation animation now plays in the timeline.
- **Refine sketches and carry colors between frames.** Sample line width and smoothing from a finished drawing, reduce excess anchors, and preserve more fine details and small color regions.
- **New 3D display styles and normal maps.** Load normals from an image or layer, or use a filter mask to convert brightness or opacity into surface detail.
- **Save imported animations and paint with the latest sampled color.** Fixes include failed project saves after import and the first stroke using the previous color. Mask views show protected areas.

**For multiplayer rooms, the host and all painters should update to 1.10.7 together.**

## Brushes, colors and masks

- Choose Stroke blend in Tool Properties. Backtracking within one stroke differs from painting a second stroke over it. Erasers, transparent painting and some specialized brushes keep their own compositing rules.
- Standard parametric and image tips at 85% hardness or higher and up to 256 px now distinguish Weak, Medium and Strong. None keeps the previous sampling. Dual tips, gradient maps and specialized engines retain their existing behavior.
- Multiply and Overlay paper grain preserve ink coverage. Native brush exports distinguish current adjustments from the saved preset.
- Outline and lasso fill anti-aliasing controls are easier to find on touch screens. Inspect a mask as an overlay or in grayscale, invert it, pan and zoom.

## Animation and cleanup

- Select one vector stroke on a standard fixed-size canvas. Add a shape key at the start and another at the destination before dragging the destination anchors. Choose the timing curve on the starting key. Both poses must have the same anchor count and closure. Paths with holes are unsupported.
- Copy, move, delete or undo shape keys. This update also improves mesh playback, frame baking, undo after deleting a track and frame rate synchronization.
- Sketch cleanup better separates crossing hair strands and eyelashes and reconnects supported folds. Individual illustrations can use cleanup without a reference. Color transfer handles moving and divided regions and uses adjacent colors for newly formed slivers.

## Projects and 3D references

- Fixed a cloning error when saving some imported .clip animations as native projects. Reopening a project restores timeline images more reliably. Manage local artwork directly in the gallery.
- Switch between unlit, gray and toon views and apply a normal map to the selected object. Preview height-to-normal conversion with adjustable strength, smoothing and direction.

### Downloads

| Platform | File |
| --- | --- |
| Windows Installer | [Lumina-Drift-Paint-Setup-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Setup-1.10.7.exe) |
| Windows Portable | [Lumina-Drift-Paint-Portable-1.10.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Portable-1.10.7.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.7-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Mac-1.10.7-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.7-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Linux-1.10.7-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.7.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Android-1.10.7.apk) |
| Web Offline Bundle | [Lumina-Drift-Paint-Web-1.10.7.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.7/Lumina-Drift-Paint-Web-1.10.7.zip) |

Back up your artworks, brushes, and settings before upgrading.

#### [![Back to summary](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.7.en.md)
