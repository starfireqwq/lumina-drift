# Lumina Drift v1.10.0

#### [![繁體中文](images/notes-buttons/zh-TW.svg)](RELEASE-NOTES-v1.10.0.full.md) [![简体中文](images/notes-buttons/zh-CN.svg)](RELEASE-NOTES-v1.10.0.full.zh-CN.md) [![English](images/notes-buttons/en-on.svg)](RELEASE-NOTES-v1.10.0.full.en.md) [![日本語](images/notes-buttons/ja.svg)](RELEASE-NOTES-v1.10.0.full.ja.md)

#### [![Short](images/notes-buttons/short-en.svg)](RELEASE-NOTES-v1.10.0.en.md) [![Detailed](images/notes-buttons/full-en-on.svg)](RELEASE-NOTES-v1.10.0.full.en.md)

For collaborative drawing, the host and every artist should update to 1.10.0.

### 1. Pick up your work on another device

- Open Cloud Sync in Settings. Choose a folder that your cloud service already syncs, or enter your WebDAV server URL, username, password, and an optional folder path. Apply your WebDAV settings and select Test Connection.
- Select Scan Projects to compare the local and cloud copies, then upload or download the projects you want. When the same project has changed in both places, sync creates a conflict copy and keeps both versions. Close the canvas before downloading a project you are editing. Projects in collaboration rooms are outside the scope of cloud sync.
- Turn on the prompt to sync when closing a canvas if you want to make that decision as you leave. Choose to sync and close or close without syncing. Enable the brushes and settings bundle to upload it or download and apply it manually. You can export a local backup before applying different settings from the cloud.
- WebDAV needs HTTPS. To use it from the web app, configure your server to allow CORS requests from the app’s origin. The web app keeps the password in the current tab’s memory. Native apps store it encrypted on the device. Cloud sync on the web is available at the fixed app address and is disabled on temporary tunnels and other addresses.
- If your browser cannot select a sync folder, use the Files app or system file picker to export and import `.lumina` projects manually. You can also move brushes and settings as a bundle file.

### 2. Infinite canvas, 32K fixed canvases, and 16-bit color

- Select New Canvas from the offline workspace. Choose Infinite Canvas to draw in any direction, or enter fixed dimensions up to 32K pixels on either side. Filling a large area or exporting a large image can still require substantial memory.
- Use the export frame in the toolbar above an infinite canvas to choose what to export. Fill, Magic Wand, and whole-canvas filters need a bounded area. Make a selection first. The animation timeline uses fixed dimensions, so use the export frame to convert the canvas before animating.
- Choose 16-bit color depth when creating a standalone canvas. Enable Display P3 preview on a compatible screen to see the wider gamut. The display setting affects the preview only. For PNG and PSD, the 16-bit export option uses raster layers at their original size and omits layer effects and blend modes from compositing. Some mobile devices have a lower size limit for 16-bit canvases.
- A device without RGBA16F support displays the canvas in 8-bit. In a 16-bit collaboration room, editing pauses if any member’s device lacks RGBA16F support.

### 3. Public lobby and quick LAN rooms

- Open the public lobby over HTTPS. Join an open room or choose Request to join and wait for the host or a moderator to approve you. When setting up a room, you can choose its visibility, password, admission rules, and drawing permissions for new members. Hosts and moderators can review join requests, change drawing permissions, remove and ban members, and unlist the room. Listing rooms across sites requires server support.
- With everyone on the same LAN, select “Quick LAN Room” in the direct connection panel of the Android or desktop app. Ethernet and Wi-Fi can be mixed on the same LAN. Friends can scan for nearby rooms, scan the host’s QR code, or enter the host address and room code. Quick LAN rooms are private to the local network and stay off the public lobby. An Android device can host one. Browsers can join via the host’s QR code. Starting or discovering nearby rooms requires the app. If an HTTPS page blocks the local connection, use a six-character room code with signaling or exchange offline invite codes.
- For computer-hosted LAN collaboration, start Lumina Drift on the host computer and have artists on the same network join using the LAN address shared by that computer.

### 4. Set a custom storyboard PDF ratio and capture area

- Open the storyboard from the timeline and select the aspect ratio control. Pick a preset, enter a width-to-height ratio, or enter pixel dimensions. Ratios can range from 1 to 4 at the tall end to 4.5 to 1 at the wide end. Before exporting the PDF, choose a uniform frame fill or use each shot’s own capture ratio.
- Select Capture Canvas Area on a shot. Match the storyboard ratio, use the full canvas, or align to the camera frame. Drag inside the frame to move it and drag a corner to resize it with the ratio locked, then confirm the capture.

### 5. Deform pins, 3D posing, and materials

- Open the deform keyframe editor and select Puppet Pins. Double-click an empty spot on the canvas, or turn on Add Pin and tap the canvas. Drag a yellow pin to move it and select it to use the rotation handle. Use its delete button or right-click the pin to remove it. Keep at least one pin.
- Select either palm on a 3D figure to reveal its finger joints and pose them individually. With any of the four articulated vehicles selected, open the vehicle joint controls to turn the wheels, steer the front wheels, or turn the handlebars, depending on the vehicle.
- Adjust a metal material’s environment reflections to show nearby objects and the ground in its surface. Use the iridescence and blur controls in the 3D material settings to create color that shifts with the viewing angle.

### 6. Mobile workspace, tutorials, and performance

- Open the beginner tutorials from Settings to try tools on a practice pad. On a phone or tablet, edit your floating toolbars in the touch settings, add your favorite tools, and drag the handles to position the bars. Switch to Simple Mode when you want more room to draw.
- Selection handling and cache management have been improved. Under Performance & Memory, you can turn off selection outline animation to reduce redraws or release cache memory. This update also fixes Android saving and animated exports in Safari.

### Downloads

| Platform | File |
| --- | --- |
| Windows installer | [Lumina-Drift-Paint-Setup-1.10.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Setup-1.10.0.exe) |
| Windows portable | [Lumina-Drift-Paint-Portable-1.10.0.exe](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Portable-1.10.0.exe) |
| macOS (Apple Silicon / Intel) | [Lumina-Drift-Paint-Mac-1.10.0-arm64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Mac-1.10.0-arm64.pkg), [Lumina-Drift-Paint-Mac-1.10.0-x64.pkg](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Mac-1.10.0-x64.pkg) |
| Linux | [Lumina-Drift-Paint-Linux-1.10.0-amd64.deb](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Linux-1.10.0-amd64.deb), [Lumina-Drift-Paint-Linux-1.10.0-x86_64.AppImage](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Linux-1.10.0-x86_64.AppImage) |
| Android | [Lumina-Drift-Paint-Android-1.10.0.apk](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Android-1.10.0.apk) |
| Web offline package | [Lumina-Drift-Paint-Web-1.10.0.zip](https://github.com/starfireqwq/lumina-drift/releases/download/v1.10.0/Lumina-Drift-Paint-Web-1.10.0.zip) |

Back up your projects, brushes, and settings before upgrading.
