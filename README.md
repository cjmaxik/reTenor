# reTenorX for X/Twitter

- Adds Tenor GIFs back to X/Twitter search alongside the native ones.
- Adds more GIFs to the search results (250 vs 50).
- Adds the ability to pin favorite GIFs.
- Makes the best effort to use the most high-quality one.
- Uploads the GIF directly if native picker fails.

The Tenor functionality comes from the [mobile API](https://support.google.com/tenor/answer/10455265#zippy=%2Chow-will-this-affect-users).

## Installation

For now, the extension is not available in Chrome or Firefox stores. Download the ZIP file from Releases page, extract it to a folder. Then, follow the instructions below.

### Chrome / Chromium

1. Open `chrome://extensions`.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked** and select the extracted folder (the one containing `manifest.json`).

### Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `manifest.json` inside the extracted folder.
> Temporary add-ons are unloaded when Firefox restarts — load it again after each restart.

## Limitations

1. Only supports the new verison of X frontend.
2. Favorites might require a page reload to properly show in UI.

## Original extension

Originally created by [@Lunascaped](https://twitter.com/Lunascaped) as [reTenor](https://github.com/Lunascaped/reTenor). Icon made by [BlobMedia](https://youtube.com/@blob8556).
