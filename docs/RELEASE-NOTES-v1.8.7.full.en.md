# Lumina Drift v1.8.7

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.8.7.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.8.7.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.8.7.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.8.7.full.ja.md)

#### [![Short](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.8.7.en.md) [![Detailed](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.8.7.full.en.md)

Jump to: [1. Arrange the interface your way](#1-arrange-the-interface-your-way) · [2. Your own theme and background picture](#2-your-own-theme-and-background-picture) · [3. Work with the controls you like](#3-work-with-the-controls-you-like) · [4. Brushes](#4-brushes) · [5. Foil and rainbow shine](#5-foil-and-rainbow-shine) · [6. 3D](#6-3d) · [7. More dependable](#7-more-dependable) · [8. Selections](#8-selections) · [9. Layer styles](#9-layer-styles) · [10. Pages](#10-pages) · [11. Animation](#11-animation)

### 1. Arrange the interface your way
- **Float any panel**: in the phone, pocket, tablet and professional layouts, pull a panel out into its own window or shrink it to a floating ball. The sub view and navigator do this too.
- **Layer properties in their own panel**: a tab beside the layers by default, and you can drag it out. Borders, tones and filters now add up in order, and a folder border can follow the whole group or each layer.
- **The brush button opens a brush list**, so changing brushes on a phone takes one tap. Liquify is now among the default quick tools.
- **Opacity sliders show the current colour**, and preferences can be opened from the pocket and tablet minimal layouts.
- **Updated help**: everything new is explained in the app, and the help window now speaks four languages. Press F1 to search it.

| ![Help window: press F1 to search](images/release-1.8.7/help.jpg)<br>**Help window: press F1 to search** |
| :---: |

### 2. Your own theme and background picture
- Mix a theme from brightness, tint and accent, with six interface finishes.
- **Import a picture as the background**: drag it into place, adjust zoom, blur and fade, or take the interface colours from it. It stays on your device and never becomes part of the artwork.

### 3. Work with the controls you like
- **Custom shortcuts**: rebind keys in preferences, and add your own workflow buttons to the shortcut panel.
- **Gamepad as shortcuts**: map buttons to actions, hold one button for a second set, and use the sticks for a four-way menu or to change brush size by circling.
- **Right-click wheel**: right-click on a computer or long-press on a phone. All 6 to 12 outer slots can be changed and show brush previews.
- **Pen buttons**: assign actions to the side buttons, double press and tail of an Android pen. Pens that report barrel rotation can turn the brush.

### 4. Brushes
- Finer, steadier tapers, with no more thick and thin patches mid-stroke. Automatic endings are now opt-in.
- The stabilizer feels the same at every zoom, and pressure smoothing has its own setting.
- Brushes go up to 2000 px.
- **More tip variation**: roundness, count, scatter in every direction and flips, driven by pressure, tilt, barrel rotation or time if you like.
- **Grain and airbrush**: grain can deepen with pressure or drag along with the stroke, and an airbrush can keep spraying while you hold still.
- Hold-to-shape keeps the width you drew, can be undone, and recognises hearts and stars.
- **Vector lines are easier to adjust**: pressure width can be turned off, new lines have far fewer points, and a slider adds or removes them. The line follows at once as you drag a point, a handle or the line itself. See-through lines no longer show darker patches where their parts meet.
- **Mouse lines are no longer thin and pale**: with simulated pressure for the mouse turned off, the mouse now draws at full strength. With it on, lines follow your speed: slow lines are full and quick lines are thinner, but they no longer fade until you can hardly see them. Simulated pressure for fingers works the same way. Holding still for a moment and then moving on quickly no longer breaks the line into dots.
- **Better starts and ends for ink lines**: both ends of a line narrow smoothly to a point and the ink stays solid all the way. This also holds with strong stabilization and with simulated pressure for the mouse or a finger, and quick short strokes no longer have a thick head and a thin tail.
- **The Crisp Inking Pen is now the default brush**, only for people who have not picked a brush yet. The brush and tool in use are clearly highlighted, the toolbar shows the name of the brush, and you still find it after a restart.
- **Stabilization now runs from 0 to 100**: finer steps, smooth and still quick around 30, steadier and slower above that. Old brushes feel the same and only show a new number (4 is now 12). Quick curves no longer end in a straight line, and finger lines on a zoomed-out canvas no longer lose their last bit.

| ![Stabilizer from left to right: 0, 12, 30, 50, 100](images/release-1.8.7/stabilizer.jpg)<br>**Stabilizer from left to right: 0, 12, 30, 50, 100** | ![Vector lines: drag points, handles or the line](images/release-1.8.7/vector.jpg)<br>**Vector lines: drag points, handles or the line** |
| :---: | :---: |

### 5. Foil and rainbow shine
- **Foil layers**: tick Foil in the Style tab of Layer Properties and everything on the layer turns to foil: gold, matte gold, silver, brushed, or silver, white and black with a rainbow shine. Colour, roughness, raised or pressed edges and the light can be changed at any time. Turn it off and your own colours are back.
- **Tilt preview**: hold the picture like a card, turn it and watch the light run over the foil, then keep the angle you like.
- **From a selection**: "Make a foil layer" in the selection's advanced menu fills the selection with foil on a new layer.
- The foil switch of the canvas brush is gone: any brush paints foil on a foil layer. Foil painted earlier stays as it is.
- 3D models can wear foil too, and its shine moves with the view.
- **Foil mask**: export the foil on your 3D models as a black and white picture, black for foil, ready for a stamping plate.
- Foil and rainbow shine now show in cel shading as well, as flat patches of light.
- **Foil as a material**: pick Gold Foil or Matte Foil and tap lettering or a shape on a model with the wand. Everything in that colour turns to foil and keeps its colour. Low Roughness is a mirror, high is frosted metal, and the part you tapped follows the slider.
- **Turn 3D models into glass**: clear, tinted, crystal or frosted. It bends what is behind it and lets the canvas show through. Paint it on, or change a finished model to glass and keep its colours.

| ![Foil layers: gold, silver and rainbow shine](images/release-1.8.7/foil.jpg)<br>**Foil layers: gold, silver and rainbow shine** | ![Tilt preview: the shine moves with the angle](images/release-1.8.7/foil-tilt.jpg)<br>**Tilt preview: the shine moves with the angle** |
| :---: | :---: |

| ![Roughness of 3D foil from left to right: 10%, 30%, 50%, 70%, 90%](images/release-1.8.7/foil-roughness.jpg)<br>**Roughness of 3D foil from left to right: 10%, 30%, 50%, 70%, 90%** |
| :---: |

### 6. 3D
- New character, hand and prop models, smoother shadow edges, and finger control on phones.
- **Remade cat, car, bag and umbrella**: the cat bends its legs and stands, sits and lies down naturally. Files you saved before keep the shapes they had.
- 3D line art no longer draws the lines hidden behind an object.
- **Paint 3D models**: directly on the model, on its flat map, or from the canvas. Paste pictures, or circle an area and change its material.
- **Paint 3D models together**: in shared and direct rooms, colour, foil and 3D scenes reach everyone right away. Two people can paint one model at once without covering each other, and latecomers see it all. Model files you import are not sent. In shared rooms, only the person who has claimed a 3D layer paints on it; in direct rooms, everyone can paint on unclaimed layers.
- **Paint each quality on its own**: colour, gloss, metal, rainbow, relief and the new glow can be switched on and off, and looked at one at a time.
- **Textures of 1024, 2048 or 4096** (up to 2048 on phones). Changing the size can be undone and keeps the foil creases as they are.
- **Export textures and models**: a ZIP with colour, roughness, metal, height, normal and more, or a .glb with its textures.
- Large brushes run more smoothly on models, and no line shows where two parts of the texture meet.
- **The perspective ruler and 3D share one camera**: turn it from either side and the other side and your 3D layers follow, one Ctrl+Z back. A ruler that is off no longer moves 3D, and switching layers does not make the camera jump.
- **Rulers can be undone and are saved with the file**: vanishing points you placed by hand are still there after a visit to camera mode, and locked points say so and offer to unlock.
- **Turn hand-placed perspective into a camera** with one press: the vanishing points stay put and 3D objects are seen from the same angle. If no camera could see them that way, it says which point to move.
- **Normal, wide angle, fisheye and little planet** are the same buttons with the same values in the ruler options, the ruler window and the 3D panel. Fisheye rulers in older files open as before, with the same lines and snapping.
- **A 3D layer can have its own camera** or share one with the whole canvas. In a room, someone else turning their ruler does not turn your 3D layers.
- **3D camera keyframes** also keep the roll and the lens type.

| ![The remade 3D models and their line art](images/release-1.8.7/models.jpg)<br>**The remade 3D models and their line art** | ![3D models can turn into glass](images/release-1.8.7/glass.jpg)<br>**3D models can turn into glass** |
| :---: | :---: |

### 7. More dependable
- **Pick up after a crash**: the next start tells you when your artwork was last saved, and lets you keep drawing or save a copy. Strokes that could not be sent while offline can be sent when you return to the room.
- **Opens on tablets with an older system**: tablets whose system browser component was never updated no longer stop at a black screen. If the app really cannot start, it says why and how to update.
- **Room codes are more reliable**: friends can still get in after the host switches to another app to send the code. When joining fails, you see whether the room was not found or the network is blocked, and can switch to an invite code. The share link copied from the top bar works again.
- **Canvas snapshots can be restored**: deleted layers, layer order, folders, blend modes and 3D scenes return to how they were, and one undo takes you back. Snapshots can be named, stay after a restart and are saved in the .lumina project file.
- **Everything that changes your artwork can be undone and redone**: adding, copying, merging and deleting layers, making folders, changing order and settings, timeline frames, moves, camera and audio tracks, paper colour, and 3D cameras, models and paint on models. Ctrl+Z goes back and Ctrl+Shift+Z goes forward. One drag is one step, and undo on the timeline returns to the frame you were on.
- Changing the canvas size can be undone too: what was cut off comes back, on other people's layers in a room as well.
- Text and 3D layers turned into pixels become editable again with undo.
- 3D shadows no longer change direction when the picture is made again.
- Undo after changing a 3D layer now returns to the previous scene instead of removing the whole layer. Undoing the deletion of a 3D layer brings its scene back too.
- Changing a layer's settings after deleting another layer no longer moves it in the list.
- On desktop, recent changes to 3D scenes survive a crash.
- Before exporting to PSD, PNG or anything other than .lumina, a notice says that 3D layers become plain pictures and lists the reference-only ones that will be left out.
- Reference-only 3D layers are saved as hidden layers in PSD, ORA and .kra files, and no longer appear in exported animations.
- Opening a PSD keeps layer outlines, shadows, glows and colour overlays, and shadows in exported PSD files no longer point the wrong way up.
- Shadows and glows that reach the canvas edge no longer run on past it, and exported ORA files match the canvas there.
- A new 3D layer, and 3D painting, show the chosen model on the canvas straight away instead of a grey stand-in or nothing.
- Exporting ORA now also says that adjustment layers are left out.
- Borders, shadows, glows and watercolor edges look exactly the same on the canvas and in exported pictures.
- Brushes installed from asset packs keep their pressure and paper settings.
- A two-finger pinch only fits the canvas to the screen when it really is a quick snap.
- **Layer filters look the same everywhere**: the canvas, rasterizing, merging and exports now match, and a blur keeps its size as you zoom. Rasterizing runs in the background, can be cancelled, and one undo brings everything back.
- Painted filter areas are saved with the canvas, so they show up on other devices, in shared rooms and in project files.
- Reference pictures pinned to the canvas are saved in project files and come back where you left them, separately for each copy.
- Local adjustments, patching, smart coloring and channel splitting run in the background, show progress and can be cancelled. See-through paint keeps its color, split layers undo in one step, and smart coloring lands right under the line art.
- Text in a balloon follows the outline of its frame, shrinks when it doesn't fit, and tells you when there is too much of it.
- Project stacks can be renamed. Pressing Enter in a search or name field no longer starts a new canvas.
- If storage runs out while updating or removing an asset pack, everything stays as it was and you are told why.
- GLSL plugin filters work on very large canvases, and an error names the plugin.
- Fixed 3D scenes and models that could go missing when the desktop app reopened a .lumina project file.
- Fixed opening artwork with large areas of one colour sometimes repeating a small piece of another area across them.
- Fixed importing `.clip` animation: cels keep the order and length they have in the file, collapsed cels are no longer split into one frame per layer, and cels that are not on the timeline are kept in a hidden folder.
- **Large files open much faster**: artwork with many layers opens about three times as fast, and turning a video into cels is about five times as fast.
- A video linked in a `.clip` file is found for you. One click turns it into cels at its original place, size and frames; if it is missing, you can choose the file yourself.
- Automatic colouring across cels now reads several line-art layers together, and works with faint lines, coloured lines, marker patches and scans on white paper. You can also accept every suggestion at once.
- **Smoother large canvases**: on an 8600×6000 canvas, adding an adjustment layer no longer pauses, ORA and .kra exports no longer hold up the screen, and merging chosen layers is several times faster.
- Fixed merging chosen layers sometimes being refused by mistake.
- When a phone stutters, a line you are still drawing no longer snaps to a shape or opens the long-press menu by mistake.
- **The brush size and opacity strip can be dragged anywhere**. It sticks to the left or right edge and no longer runs off a phone held sideways.
- In the professional layout, a phone held sideways folds away the bars above and below for a larger canvas. A button on the tool bar shows them again.
- Switching to another app while adjusting a snapped shape now confirms and saves it.
- Time-lapse videos no longer lose or misplace parts of lines after the canvas is cropped or resized partway through. Export an older piece again and it ends on the same picture as the canvas.
- When the canvas size changes, vanishing points, layer rulers, text, camera frames and in-between arcs move with the picture.
- Fixed: in a direct room, everyone else stayed at the old size after the host resized the canvas, and the host could miss strokes others drew after the canvas was reloaded.
- Fixed ordinary brushes painting gold, or turning pale in parts of the canvas: painting in 3D also gave every brush a metal shine that stayed on, with no switch for it on phones. It clears by itself after updating, no reinstall needed. Metal shine is now a setting of the layer, so it no longer follows the brush.
- Changing the size of a large canvas such as 8600×6000, or undoing and redoing it, no longer freezes the screen for more than a second.
- Fixed a slow two-finger zoom getting stuck at 100%, touchpad zoom being too slow, and phones not being able to zoom a huge canvas back out to fit.
- In a small window, tools such as cel colouring, spacing, in-betweens, camera, light table and filters open where they do not cover the drawing, and the X-sheet no longer covers the canvas and the buttons above it. A window you have moved still opens where you left it.

### 8. Selections
- **Intersect**: every selection tool can now keep only the overlap, also by holding Shift + Alt. The cursor shows whether you are adding, subtracting or intersecting.
- **Project selections**: save up to 64 selections per canvas, name and reorder them, and load them as new, add, subtract or intersect. They travel in the .lumina file, and selections you saved before move over by themselves.
- **Pen pressure in Quick Mask**: press lightly for a thin line and harder for a thick one, which makes edges like hair easier to refine. Thin lines are smoother too.

### 9. Layer styles
- **Five new effects**: inner shadow, inner glow, bevel and emboss, gradient overlay and pattern overlay join border, shadow, glow and color in the Style tab of Layer Properties, for layers and folders alike.
- **Shared light**: turn the light once and every shadow and bevel that follows it turns too.
- **Aim gradients on the canvas**: up to 16 colors, straight, round or oval. Patterns come as built-in shapes, paper textures or your own picture.
- **Style presets**: eight to start from (gold foil, jelly, neon, sticker and more). Save your own, export them as a file, or copy a style and paste it onto many layers at once.
- A PSD keeps the styles it has a place for editable. The rest is drawn into the pixels, and the export window lists those layers first.
- Fixed: the handles of live fill layers such as focus lines did not line up with the canvas.

### 10. Pages
- **A whole comic or zine in one file**: choose Turn Into Pages in the File menu. The page bar below lets you add, copy, delete and drag pages into order, and every step can be undone.
- **Turning pages**: use the pictures, Page Up and Page Down, or swipe along the page bar on a phone.
- **Shared layers**: draw paper or guides once and they show on every page. You can leave them out of a page.
- **Pages before and after, and facing pages**: read left to right or right to left, with page 1 as a cover if you like.
- **Numbered images**: pick the pages and save them together as PNG, JPG or WEBP.

### 11. Animation
- **An easier timeline**: the wheel scrolls along time, Ctrl + wheel changes how wide each frame is, Shift + wheel moves between tracks, Alt + wheel goes frame by frame, and the middle button drags the timeline.
- **On phones and tablets**, drag the timeline with one finger and pinch to change the frame width. Hold a frame for a moment to move it, so a swipe no longer shifts your drawings.
- **The last drawing stays to the end**: on every new track the last drawing is shown until the end of the timeline, with no stretching. Drag its right edge to end it sooner, or add a blank frame to make it disappear.
- Older and imported files keep the length they had. To use it there, right-click the last cel (long-press on a phone) and tick Show to End of Timeline.
- Drag the ruler to scrub through the motion. The ends of the playback range, the end of the timeline and the height of the panel can all be dragged, and one button fits the whole animation in view.
- **Spacing chart**: pick two key drawings, then set how many in-betweens go between them and how close each is to either key. Choose even, slow out, slow in or both, or drag the marks yourself. Apply adds the empty in-betweens.
- Applying again keeps every cel that has a drawing or a note, and every cel someone else made. Only empty ones are added or removed.
- A blue line on the canvas shows where each in-between belongs, and you can bend it into an arc. The X-sheet shows the percentages.
- **Edit several frames together**: select two or more frames on the timeline, and transforms, filters, line cleanup, recoloring, fills and clearing a selection apply to all of them. It's one undo step, and cancelling puts everything back.
- Turn on Gradual to set the first and last frame differently, with the ones between spread out. Locked frames are skipped and listed. Reused frames change once, or you can separate them.
- **Color across frames**: color one frame, and the frames after it are colored by comparing the line art. Areas it isn't sure about are striped, and you can jump from one to the next to check them.
- It comes with a character palette: change a color there and it changes in the whole animation. The colors sit on their own layer under the line art, and areas you confirmed are never overwritten.
- **Auto in-between**: draws the frames between two keys from their lines, following the timing and arc of the spacing chart. The canvas shows both keys with a preview, red boxes mark what doesn't match, and two clicks tell it which part is which.
- The results are ordinary frames, and vector layers get editable strokes. Frames you changed by hand are kept when you draw again. Turning around, parts passing in front of each other, and opening fingers still need to be drawn by hand.
- Fixed layers ending up outside their folder or in the wrong order after redoing a step that had made several folders or layers.
- Fixed: in a direct room, an animation folder you made did not appear on your timeline.
- Pressing 3D Keyframe on the timeline by mistake no longer puts a 3D figure on the canvas. While 3D is shown, the timeline has a Hide 3D button, and showing or hiding it can be undone.
- Fixed cels drawn in the wrong place on the timeline after a clip was moved to the right, and cels added to such a track landing on the wrong frame.
- Fixed the paint bucket and "visible layers" also counting the lines of nearby frames while onion skin is on.
- Storyboard captures, canvas snapshots and artwork thumbnails no longer include the tinted onion skin frames.
- Fixed undo stopping partway when one step changed more than about 50 frames.
- **Save the storyboard as a PDF**: A4 portrait, five cuts per page, with cut number, picture, action, dialogue and time laid out for you, and the page time and running total at the bottom.
- **Storyboard cards show the picture by themselves**: once something is drawn in a shot, its card shows it. A picture you captured or sketched yourself comes first.
- Going to a shot from its card now selects the cel you can draw on.

| ![Spacing chart: decide where each in-between sits](images/release-1.8.7/spacing.jpg)<br>**Spacing chart: decide where each in-between sits** | ![Automatic in-betweens](images/release-1.8.7/in-between.jpg)<br>**Automatic in-betweens** |
| :---: | :---: |

| ![Colouring across frames](images/release-1.8.7/auto-colour.jpg)<br>**Colouring across frames** | ![Edit several frames at once](images/release-1.8.7/animation.jpg)<br>**Edit several frames at once** |
| :---: | :---: |

| ![The camera and its movement curve](images/release-1.8.7/camera.jpg)<br>**The camera and its movement curve** |
| :---: |

### [繁體中文](RELEASE-NOTES-v1.8.7.md) · [简体中文](RELEASE-NOTES-v1.8.7.zh-CN.md) · **English** · [日本語](RELEASE-NOTES-v1.8.7.ja.md)

- **Foil layers**: one checkbox turns a layer into gold, silver or rainbow foil.
- **Less work in animation**: automatic in-betweens and colouring across frames.
- **Better brush feel**: cleaner tapered ends, fuller mouse lines, stabilizer up to 100.
- **More 3D**: paint models, add foil or turn them into glass. The perspective ruler and 3D share one camera.
- **Pages**: draw a whole comic or zine in one file and export numbered pictures.
- **More dependable**: every change to your artwork can be undone, work comes back after a crash, and big files open faster.

| ![Foil layers: gold, silver and rainbow shine](images/release-1.8.7/foil.jpg)<br>Foil layers: gold, silver and rainbow shine | ![Tilt preview: the shine moves with the angle](images/release-1.8.7/foil-tilt.jpg)<br>Tilt preview: the shine moves with the angle |
| :---: | :---: |
| ![Animation: edit several frames at once](images/release-1.8.7/animation.jpg)<br>**Animation: edit several frames at once** | ![3D models can turn into glass](images/release-1.8.7/glass.jpg)<br>**3D models can turn into glass** |

### Downloads

| Platform | File |
| --- | --- |
| Windows installer | [Lumina-Drift-Paint-Setup-1.8.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Setup-1.8.7.exe) |
| Windows portable | [Lumina-Drift-Paint-Portable-1.8.7.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Portable-1.8.7.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.8.7-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Mac-1.8.7-arm64.pkg), [Lumina-Drift-Paint-Mac-1.8.7-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Mac-1.8.7-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.8.7-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Linux-1.8.7-amd64.deb), [Lumina-Drift-Paint-Linux-1.8.7-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Linux-1.8.7-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.8.7.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Android-1.8.7.apk) |
| Web offline package | [Lumina-Drift-Paint-Web-1.8.7.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.8.7/Lumina-Drift-Paint-Web-1.8.7.zip) |

You can install it over 1.8.6. Your artwork and settings are kept.
