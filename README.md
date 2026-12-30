# Gemini/ChatGPT Local Folders

A lightweight, privacy-first Chrome/Edge/Brave extension (Manifest V3) that adds a local nested folder organizer directly onto `gemini.google.com` and ChatGPT.

No external servers, no tracking, and no API keys required—your folder structure stays entirely in your browser (`chrome.storage.local`).

## Features

- **Nested folders & subfolders:** Organize chats into an unlimited folder tree inside a collapsible Shadow DOM drawer.
- **Drag & drop:** Drag chats straight from Gemini's left sidebar onto any folder (hover over the closed **Folders** button for ~0.3s to auto-open the drawer). Drag saved chats between folders or onto empty space to move them to the top level.
- **3-dot menu integration:** Click a chat's `⋮` menu and select **Save to folder...** to rename the link and pick a destination folder.
- **Left-panel folder badges:** Shows compact folder pills in front of saved chats in Gemini's sidebar, with a hover tooltip displaying the full nested path. Toggle between **Folder name**, **Icon only**, and **Hidden** from inside the drawer.
- **Multi-tab sync & JSON backups:** Changes sync instantly across open Gemini tabs. Use **Export JSON** and **Import JSON** to back up or move your setup.

## Installation (Developer Mode)

1. Download this repository:
   - Click the green **Code** button → **Download ZIP** and extract it, **or** run:
     ```bash
     git clone [https://github.com/SujeetKrJha/gemini-local-folders.git](https://github.com/SujeetKrJha/gemini-local-folders.git)
     ```
2. Open your browser's extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the extracted `gemini-local-folders` folder (the folder containing `manifest.json`).
5. Open or refresh `https://gemini.google.com`—you'll see a **Folders** button in the top-right corner.

## Quick Usage

- **Create a folder:** Open **Folders** → click **+ Folder** (or **+📁** on a row for a subfolder).
- **Save a chat:** Drag it onto a folder, open its `⋮` menu and choose **Save to folder...**, or click **+💬** on a folder while the chat is open.
- **Toggle sidebar badges:** Click the **Sidebar badges** button inside the drawer to cycle between **Folder name**, **Icon only**, and **Hidden**.
- **Back up your data:** Click **Export JSON** before switching browsers or reinstalling.

## Privacy & Permissions

- **Only permission requested:** `storage` (local browser storage only via `chrome.storage.local`).
- Runs solely on `https://gemini.google.com/*`.
- Sends zero data to any third-party server.

## Disclaimer

This is an unofficial community project and is not affiliated with or endorsed by Google. Because Google periodically updates Gemini's web layout, sidebar badge placement or 3-dot menu injection may occasionally need selector updates—feel free to open an Issue or Pull Request if something breaks.

## License

[MIT](LICENSE)
