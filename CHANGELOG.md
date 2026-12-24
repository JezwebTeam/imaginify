# Changelog

All notable changes to Imaginify. Newest first. Each `## [X.Y.Z]` section is the
GitHub release body for that tag, so keep it short, user-facing and ASCII.

## [1.2.1] - 2026-12-25

- Opens HEIC/HEIF photos (from iPhones and many Android phones), in both Optimise and Design. Photos are turned upright and their colours converted to standard sRGB, like other photos.
- HEIC can't be saved: with "Keep original", a HEIC photo is saved as JPG (or PNG if it has transparency), and the file list says so.
- A HEIC that was only partly copied or downloaded is reported as incomplete instead of being saved as a black picture. Files holding several images (bursts, live sequences) keep the main image, with a note.
- On Windows, HEIC needs two Microsoft Store apps: "HEIF Image Extensions" (free) and "HEVC Video Extensions" (many PCs already have it). Imaginify says what to install if they are missing.

## [1.2.0] - 2026-11-29

- New Design screen: switch between Optimise and Design at the top of the window. Start a design at any size up to 8192 px per side, or pick a preset (Instagram post and portrait, Story / Reel, YouTube thumbnail, Full HD, A4 at 300 dpi), with a background colour or a transparent background.
- Place images (Add image, or drop files on the canvas) and text. Drag to move with snap guides, drag a corner to resize, and set exact positions, opacity and layer order. Hide, lock, duplicate and delete layers, with undo and redo for every change.
- Text in eight bundled fonts (Inter, Roboto, Montserrat, Poppins, Playfair Display, Lora, Bebas Neue, Pacifico) with size, colour, bold, italic, alignment, line and letter spacing, outline and shadow.
- Export a design as PNG, JPG or WebP to the same output folder as the Optimise screen. Like everything else in Imaginify it never replaces an existing file. Images are reloaded sharper when a design was enlarged after they were placed.
- Designs can't be saved and reopened yet: Imaginify asks before you quit or start a new design if a design hasn't been exported.
- Saving JPG and WebP files uses less memory.
- The macOS Apple Silicon download is built on a newer GitHub build machine (the old one was retired).

## [1.1.0] - 2026-10-14

- Rebuilt from the ground up (Rust + Tauri): a much smaller download, and batches process several images at once.
- Never overwrites anything: if a file name is taken (including your original), the output is saved as "name (2)" instead, and quitting mid-batch never leaves a half-written image.
- Crop is now per image, with optional 1:1, 4:5, 4:3 and 16:9 shapes, and "Use crop for all ticked" to copy one crop to a batch (a locked shape stays that shape on every image).
- iPhone and other wide-colour photos keep their colours (converted to sRGB), and photos are turned upright using their camera orientation.
- Animated GIF, WebP and PNG files keep their animation when saved as GIF or WebP.
- Smaller files: JPEG via mozjpeg, PNG via oxipng; small images are no longer enlarged, and a file is kept as-is when re-saving would make it bigger.
- Cancel button, a report listing any files that failed, an "Open output folder" button, and settings remembered between launches.
- Fixed: TIFF files with "Keep original", CMYK, 16-bit and premultiplied-alpha TIFF images, and crops drifting when the window was resized.
- Safer with damaged or oversized files: most are now reported as an error for that file while the rest of the batch carries on. Files over 512 MB are not opened.
- macOS downloads are now DMG only; the Windows installer upgrades 1.0.x in place and installs the WebView2 runtime if needed.

## [1.0.1] - 2026-07-02

- Drag and drop: drop images or folders from Finder / File Explorer onto the window. Folders are scanned recursively for supported images.
- Windows installer wizard (Inno Setup) and macOS installer wizard (.pkg), alongside the portable .exe and the .dmg.

## [1.0.0] - 2026-05-15

- First release: resize, crop, compress and convert images (JPG, PNG, WEBP) in single or batch mode, with quick presets, a quality slider and per-file selection.
