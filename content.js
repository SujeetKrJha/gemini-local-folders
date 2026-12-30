(() => {
  const IS_CHATGPT = /(^|\.)(chatgpt\.com|chat\.openai\.com)$/.test(location.hostname);
  const SITE_NAME = IS_CHATGPT ? "ChatGPT" : "Gemini";
  const STORAGE_KEY = IS_CHATGPT ? "chatgpt_local_folders_v1" : "gemini_local_folders_v1";
  const SETTINGS_KEY = "gemini_local_folders_settings_v1";
  const CHAT_PATH_RE = IS_CHATGPT
    ? /\/c\/(?!new(?:\/|$))[^/?#]+/
    : /\/(app|gem)\/[^/?#]+/;
  const CHAT_LINK_SELECTOR = IS_CHATGPT
    ? 'a[href*="/c/"]'
    : 'a[href*="/app/"], a[href*="/gem/"]';
  const MIME_EXTERNAL_CHAT = "application/x-gemini-chat";
  const MIME_SAVED_CHAT = "application/x-gemini-saved-chat";
  const MENU_SELECTOR = '[role="menu"], .mat-mdc-menu-panel, [data-radix-menu-content]';
  const EXCLUDE_LINK_ANCESTORS = IS_CHATGPT
    ? "#gemini-local-folders-host, [role='menu'], [data-radix-popper-content-wrapper], article, main, [data-message-author-role], .markdown"
    : "#gemini-local-folders-host, [role='menu'], .mat-mdc-menu-panel, message-content, model-response, user-query, .markdown";

  const BADGE_MODES = ["name", "icon", "off"];
  const BADGE_LABELS = {
    name: "Folder name",
    icon: "Icon only",
    off: "Hidden"
  };

  let state = {
    folders: [], // { id, name, parentId, collapsed }
    chats: []    // { id, title, url, folderId }
  };
  let settings = {
    badgeMode: "name" // "name" | "icon" | "off"
  };

  let lastContextChat = null;
  let lastHoveredChat = null;
  let pendingSaveChat = null;
  let hoverOpenTimer = null;
  let toastTimer = null;
  let badgeSyncTimer = null;

  // --- Helpers ---
  const uid = (prefix) =>
    `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  function normalizeUrl(raw) {
    try {
      const u = new URL(raw, window.location.origin);
      return u.origin + u.pathname.replace(/\/+$/, "");
    } catch {
      return raw;
    }
  }

  function cleanTitle(raw) {
    return (raw || "")
      .replace(/\s+/g, " ")
      .replace(/\s*[-–|]\s*(Gemini|ChatGPT)$/i, "")
      .trim();
  }

  function getLinkTextWithoutBadge(link) {
    if (!link.querySelector(".glf-folder-badge")) return link.textContent || "";
    const clone = link.cloneNode(true);
    clone.querySelectorAll(".glf-folder-badge").forEach((el) => el.remove());
    return clone.textContent || "";
  }

  function folderNameById(folderId) {
    if (!folderId) return "Root";
    return state.folders.find((f) => f.id === folderId)?.name || "Folder";
  }

  function getFolderPath(folderId) {
    if (!folderId) return "Top level (Root)";
    const parts = [];
    const visited = new Set();
    let curr = state.folders.find((f) => f.id === folderId);
    while (curr && !visited.has(curr.id)) {
      visited.add(curr.id);
      parts.unshift(curr.name);
      curr = curr.parentId ? state.folders.find((f) => f.id === curr.parentId) : null;
    }
    return parts.length ? parts.join(" / ") : "Folder";
  }

  async function loadState() {
    const res = await chrome.storage.local.get([STORAGE_KEY, SETTINGS_KEY]);
    if (res[STORAGE_KEY]) state = res[STORAGE_KEY];
    if (res[SETTINGS_KEY]) settings = { badgeMode: "name", ...res[SETTINGS_KEY] };
    updateBadgeModeUI();
  }

  async function saveState() {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
  }

  async function saveSettings() {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  }

  function navigateToChat(url) {
    try {
      const targetPath = new URL(url).pathname;
      const existingLink = document.querySelector(`a[href="${targetPath}"]`);
      if (existingLink) {
        existingLink.click();
        return;
      }
    } catch (_) {}
    window.location.href = url;
  }

  function extractChatFromLink(link) {
    const href = link.getAttribute("href");
    if (!href || !CHAT_PATH_RE.test(href)) return null;
    const url = normalizeUrl(href);
    const title =
      cleanTitle(link.getAttribute("aria-label")) ||
      cleanTitle(getLinkTextWithoutBadge(link)) ||
      "Gemini Chat";
    return { title, url };
  }

  function extractChatFromElement(node) {
    const el = node && node.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;

    const directLink = el.closest(CHAT_LINK_SELECTOR);
    if (directLink) {
      const info = extractChatFromLink(directLink);
      if (info) return info;
    }

    let current = el;
    for (let depth = 0; depth < 5 && current; depth++) {
      if (current === document.body || current.matches?.("nav, aside, main")) break;
      const links = current.querySelectorAll?.(CHAT_LINK_SELECTOR) || [];
      const unique = new Map();
      for (const a of links) {
        const info = extractChatFromLink(a);
        if (info) unique.set(info.url, info);
      }
      if (unique.size === 1) return unique.values().next().value;
      if (unique.size > 1) break;
      current = current.parentElement;
    }
    return null;
  }

  function getActivePageChat() {
    if (!CHAT_PATH_RE.test(window.location.pathname)) return null;
    return {
      title: cleanTitle(document.title) || "Gemini Chat",
      url: normalizeUrl(window.location.href)
    };
  }

  function closeNativeMenu() {
    const backdrop = document.querySelector(".cdk-overlay-backdrop-showing, .cdk-overlay-backdrop");
    if (backdrop) backdrop.click();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true })
    );
  }

  // --- Page Styles (3-Dot Menu Item + Left-Panel Folder Badges) ---
  if (!document.getElementById("glf-page-styles")) {
    const style = document.createElement("style");
    style.id = "glf-page-styles";
    style.textContent = `
      .glf-injected-menuitem {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        border: none;
        background: transparent;
        color: inherit;
        font: inherit;
        font-size: 14px;
        line-height: 20px;
        text-align: left;
        padding: 10px 16px;
        cursor: pointer;
        box-sizing: border-box;
      }
      .glf-injected-menuitem:hover,
      .glf-injected-menuitem:focus-visible {
        background: rgba(128, 128, 128, 0.16);
        outline: none;
      }
      .glf-menu-divider {
        height: 1px;
        margin: 4px 0;
        background: rgba(128, 128, 128, 0.25);
      }
      .glf-folder-badge {
        display: inline-block;
        max-width: 88px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex-shrink: 0;
        vertical-align: middle;
        margin-right: 6px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 500;
        line-height: 1.3;
        background: rgba(76, 141, 246, 0.18);
        border: 1px solid rgba(76, 141, 246, 0.38);
        color: inherit;
        box-sizing: border-box;
      }
      .glf-folder-badge.glf-icon-only {
        max-width: none;
        padding: 0;
        margin-right: 4px;
        background: transparent;
        border: none;
        font-size: 12px;
      }
    `;
    document.head.appendChild(style);
  }

  // --- Shadow DOM Drawer UI ---
  const host = document.createElement("div");
  host.id = "gemini-local-folders-host";
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      #toggle-btn {
        position: fixed;
        top: 72px;
        right: 16px;
        z-index: 999999;
        background: #1e1f20;
        color: #e3e3e3;
        border: 1px solid #444746;
        border-radius: 20px;
        padding: 8px 14px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
        transition: border-color 0.15s, background 0.15s;
      }
      #toggle-btn:hover { background: #2d2f31; }
      #toggle-btn.drag-over {
        border-color: #4c8df6;
        background: #1c2c4a;
      }
      #drawer {
        position: fixed;
        top: 0;
        right: 0;
        width: 315px;
        height: 100vh;
        background: #131314;
        color: #e3e3e3;
        border-left: 1px solid #333537;
        z-index: 1000000;
        display: flex;
        flex-direction: column;
        transform: translateX(100%);
        transition: transform 0.2s ease;
        box-shadow: -4px 0 16px rgba(0, 0, 0, 0.4);
      }
      #drawer.open { transform: translateX(0); }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 16px;
        border-bottom: 1px solid #282a2c;
      }
      .header h2 { margin: 0; font-size: 15px; font-weight: 600; }
      .toolbar {
        display: flex;
        gap: 6px;
        padding: 10px 12px;
        border-bottom: 1px solid #282a2c;
      }
      button.btn {
        background: #282a2c;
        color: #e3e3e3;
        border: 1px solid #3c4043;
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      button.btn:hover { background: #353739; }
      button.btn.primary { background: #0b57d0; border-color: #0b57d0; color: #fff; }
      button.btn.primary:hover { background: #1b6ef3; }
      #tree {
        flex: 1;
        overflow-y: auto;
        padding: 8px 10px;
        box-sizing: border-box;
      }
      #tree.drag-over-root {
        outline: 2px dashed #4c8df6;
        outline-offset: -4px;
        background: rgba(76, 141, 246, 0.06);
      }
      .folder-row, .chat-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 8px;
        border-radius: 6px;
        font-size: 13px;
        user-select: none;
        border: 1px solid transparent;
      }
      .folder-row:hover, .chat-row:hover { background: #1e1f20; }
      .folder-row.drag-over {
        background: rgba(76, 141, 246, 0.18);
        border: 1px dashed #4c8df6;
      }
      .chat-row { cursor: grab; }
      .chat-row:active { cursor: grabbing; }
      .label {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        cursor: pointer;
      }
      .actions { display: flex; gap: 4px; opacity: 0.7; }
      .folder-row:hover .actions, .chat-row:hover .actions { opacity: 1; }
      .icon-btn {
        background: transparent;
        border: none;
        color: #c4c7c5;
        cursor: pointer;
        font-size: 12px;
        padding: 2px 4px;
        border-radius: 4px;
      }
      .icon-btn:hover { background: #333537; color: #fff; }
      .children {
        margin-left: 14px;
        border-left: 1px solid #282a2c;
        padding-left: 6px;
      }
      .badge-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px;
        border-top: 1px solid #282a2c;
        font-size: 12px;
        color: #c4c7c5;
      }
      .badge-bar .btn {
        padding: 4px 8px;
        font-size: 11px;
      }
      .hint {
        color: #8e918f;
        font-size: 11px;
        text-align: center;
        padding: 6px 12px;
        border-top: 1px solid #282a2c;
      }
      .footer {
        display: flex;
        justify-content: space-between;
        padding: 10px 12px;
        border-top: 1px solid #282a2c;
      }
      .empty {
        color: #8e918f;
        font-size: 12px;
        text-align: center;
        margin-top: 24px;
        line-height: 1.5;
      }
      #toast {
        position: fixed;
        bottom: 20px;
        right: 20px;
        z-index: 1000002;
        background: #282a2c;
        color: #e3e3e3;
        border: 1px solid #444746;
        border-radius: 8px;
        padding: 8px 14px;
        font-size: 12px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s ease;
      }
      #toast.show { opacity: 1; }
      #picker-backdrop {
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.6);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        z-index: 10;
      }
      #picker-backdrop.open { display: flex; }
      #picker-card {
        width: 100%;
        background: #1e1f20;
        border: 1px solid #3c4043;
        border-radius: 10px;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      #picker-card h3 { margin: 0; font-size: 14px; font-weight: 600; }
      #picker-card label { font-size: 11px; color: #c4c7c5; display: flex; flex-direction: column; gap: 4px; }
      #picker-card input, #picker-card select {
        background: #131314;
        color: #e3e3e3;
        border: 1px solid #444746;
        border-radius: 6px;
        padding: 7px 8px;
        font-size: 12px;
        outline: none;
      }
      #picker-card input:focus, #picker-card select:focus { border-color: #4c8df6; }
      .picker-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 4px; }
    </style>

    <button id="toggle-btn">Folders</button>
    <div id="toast"></div>

    <aside id="drawer">
      <div class="header">
        <h2>Local Folders</h2>
        <button class="icon-btn" id="close-btn" title="Close">✕</button>
      </div>
      <div class="toolbar">
        <button class="btn primary" id="new-root-folder">+ Folder</button>
        <button class="btn" id="save-root-chat">+ Save Chat</button>
      </div>
      <div id="tree"></div>
      <div class="badge-bar">
        <span>Sidebar badges</span>
        <button class="btn" id="badge-mode-btn" title="Switch left-panel folder badge style">Folder name</button>
      </div>
      <div class="hint">Tip: Drag a chat from Gemini's sidebar onto any folder</div>
      <div class="footer">
        <button class="btn" id="export-btn">Export JSON</button>
        <button class="btn" id="import-btn">Import JSON</button>
        <input type="file" id="import-file" accept=".json" hidden />
      </div>

      <div id="picker-backdrop">
        <div id="picker-card">
          <h3>Save chat to folder</h3>
          <label>
            Chat title
            <input type="text" id="picker-title" />
          </label>
          <label>
            Destination folder
            <select id="picker-folder"></select>
          </label>
          <div class="picker-actions">
            <button class="btn" id="picker-cancel">Cancel</button>
            <button class="btn primary" id="picker-save">Save</button>
          </div>
        </div>
      </div>
    </aside>
  `;

  const toggleBtn = shadow.getElementById("toggle-btn");
  const drawer = shadow.getElementById("drawer");
  const treeEl = shadow.getElementById("tree");
  const toastEl = shadow.getElementById("toast");
  const badgeModeBtn = shadow.getElementById("badge-mode-btn");
  const pickerBackdrop = shadow.getElementById("picker-backdrop");
  const pickerTitle = shadow.getElementById("picker-title");
  const pickerFolder = shadow.getElementById("picker-folder");

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2200);
  }

  function updateBadgeModeUI() {
    badgeModeBtn.textContent = BADGE_LABELS[settings.badgeMode] || "Folder name";
  }

  // --- Left-Panel Folder Badges ---
  function buildChatFolderMap() {
    const map = new Map();
    for (const c of state.chats) {
      const key = normalizeUrl(c.url);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({
        short: folderNameById(c.folderId),
        full: getFolderPath(c.folderId)
      });
    }
    return map;
  }

  function hasOwnVisibleText(el) {
    for (const child of el.childNodes) {
      if (child.nodeType === 3 && child.nodeValue.trim().length > 0) return true;
    }
    return false;
  }

  function findBadgeHost(link) {
    if (getComputedStyle(link).display.includes("flex")) return link;

    const titleEl = link.querySelector('[class*="title"]');
    if (titleEl && titleEl.textContent.trim().length > 0) return titleEl;

    let curr = link;
    for (let i = 0; i < 4; i++) {
      if (hasOwnVisibleText(curr)) return curr;
      const kids = Array.from(curr.children).filter(
        (el) => !el.classList.contains("glf-folder-badge") && el.tagName !== "SVG"
      );
      if (kids.length !== 1) break;
      const next = kids[0];
      if (getComputedStyle(next).display.includes("flex")) return next;
      curr = next;
    }
    return link;
  }

  function syncSidebarBadges() {
    if (settings.badgeMode === "off") {
      document.querySelectorAll(".glf-folder-badge").forEach((el) => el.remove());
      return;
    }

    const chatMap = buildChatFolderMap();
    const links = document.querySelectorAll(CHAT_LINK_SELECTOR);

    for (const link of links) {
      if (link.closest(EXCLUDE_LINK_ANCESTORS)) continue;

      const href = link.getAttribute("href");
      const existing = link.querySelectorAll(".glf-folder-badge");
      if (!href || !CHAT_PATH_RE.test(href)) {
        existing.forEach((el) => el.remove());
        continue;
      }

      const entries = chatMap.get(normalizeUrl(href));
      if (!entries || !entries.length) {
        existing.forEach((el) => el.remove());
        continue;
      }

      if (!getLinkTextWithoutBadge(link).trim()) continue;

      const tooltip =
        entries.length === 1
          ? `Folder: ${entries[0].full}`
          : `Folders: ${entries.map((e) => e.full).join(", ")}`;
      const labelText =
        settings.badgeMode === "icon"
          ? "📁"
          : entries.length === 1
            ? `📁 ${entries[0].short}`
            : `📁 ${entries[0].short} +${entries.length - 1}`;
      const sig = `${settings.badgeMode}|${labelText}|${tooltip}`;

      if (existing.length === 1 && existing[0].dataset.glfSig === sig) continue;

      existing.forEach((el) => el.remove());

      const badge = document.createElement("span");
      badge.className =
        settings.badgeMode === "icon" ? "glf-folder-badge glf-icon-only" : "glf-folder-badge";
      badge.dataset.glfSig = sig;
      badge.textContent = labelText;
      badge.title = tooltip;

      findBadgeHost(link).prepend(badge);
    }
  }

  function scheduleBadgeSync() {
    clearTimeout(badgeSyncTimer);
    badgeSyncTimer = setTimeout(syncSidebarBadges, 120);
  }

  // --- CRUD Actions ---
  async function saveChatToFolder(title, rawUrl, folderId = null) {
    const url = normalizeUrl(rawUrl);
    if (!CHAT_PATH_RE.test(url)) {
      showToast("Open or drag a specific chat first");
      return;
    }
    const existing = state.chats.find((c) => normalizeUrl(c.url) === url && c.folderId === folderId);
    if (existing) {
      showToast(`Already in "${folderNameById(folderId)}"`);
      return;
    }
    state.chats.push({
      id: uid("c"),
      title: cleanTitle(title) || "Gemini Chat",
      url,
      folderId
    });
    await saveState();
    render();
    showToast(`Saved to "${folderNameById(folderId)}"`);
  }

  async function moveSavedChat(chatId, targetFolderId = null) {
    const chat = state.chats.find((c) => c.id === chatId);
    if (!chat || chat.folderId === targetFolderId) return;

    const dup = state.chats.find(
      (c) =>
        c.id !== chatId &&
        normalizeUrl(c.url) === normalizeUrl(chat.url) &&
        c.folderId === targetFolderId
    );
    if (dup) {
      showToast(`Already in "${folderNameById(targetFolderId)}"`);
      return;
    }
    chat.folderId = targetFolderId;
    await saveState();
    render();
    showToast(`Moved to "${folderNameById(targetFolderId)}"`);
  }

  async function createFolder(parentId = null) {
    const name = prompt("Folder name:");
    if (!name || !name.trim()) return;
    state.folders.push({ id: uid("f"), name: name.trim(), parentId, collapsed: false });
    await saveState();
    render();
  }

  async function saveCurrentChat(folderId = null) {
    const active = getActivePageChat();
    if (!active) {
      alert("Open a specific Gemini chat first before saving it.");
      return;
    }
    const title = prompt("Chat title:", active.title);
    if (!title || !title.trim()) return;
    await saveChatToFolder(title, active.url, folderId);
  }

  async function deleteFolder(folderId) {
    if (!confirm("Delete this folder, its subfolders, and saved links?")) return;
    const toDelete = new Set([folderId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of state.folders) {
        if (f.parentId && toDelete.has(f.parentId) && !toDelete.has(f.id)) {
          toDelete.add(f.id);
          changed = true;
        }
      }
    }
    state.folders = state.folders.filter((f) => !toDelete.has(f.id));
    state.chats = state.chats.filter((c) => !toDelete.has(c.folderId));
    await saveState();
    render();
  }

  async function deleteChat(chatId) {
    state.chats = state.chats.filter((c) => c.id !== chatId);
    await saveState();
    render();
  }

  // --- Drag & Drop Handling ---
  function isAcceptableDrag(dt) {
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return (
      types.includes(MIME_SAVED_CHAT) ||
      types.includes(MIME_EXTERNAL_CHAT) ||
      types.includes("text/uri-list") ||
      types.includes("text/plain")
    );
  }

  async function handleDropInto(e, targetFolderId) {
    const dt = e.dataTransfer;
    if (!dt) return;

    const savedId = dt.getData(MIME_SAVED_CHAT);
    if (savedId) {
      await moveSavedChat(savedId, targetFolderId);
      return;
    }

    const extRaw = dt.getData(MIME_EXTERNAL_CHAT);
    if (extRaw) {
      try {
        const parsed = JSON.parse(extRaw);
        await saveChatToFolder(parsed.title, parsed.url, targetFolderId);
        return;
      } catch (_) {}
    }

    const fallbackUrl = dt.getData("text/uri-list") || dt.getData("text/plain");
    if (fallbackUrl && CHAT_PATH_RE.test(fallbackUrl)) {
      const firstUrl = fallbackUrl.split(/\r?\n/)[0].trim();
      const linkMatch = document.querySelector(
        `a[href="${new URL(firstUrl, location.origin).pathname}"]`
      );
      const title =
        (linkMatch && cleanTitle(getLinkTextWithoutBadge(linkMatch))) ||
        (normalizeUrl(firstUrl) === normalizeUrl(location.href)
          ? cleanTitle(document.title)
          : "Gemini Chat");
      await saveChatToFolder(title, firstUrl, targetFolderId);
    }
  }

  document.addEventListener(
    "dragstart",
    (e) => {
      if (e.composedPath().includes(host)) return;
      const chat = extractChatFromElement(e.target);
      if (!chat || !e.dataTransfer) return;
      e.dataTransfer.setData(MIME_EXTERNAL_CHAT, JSON.stringify(chat));
      e.dataTransfer.setData("text/uri-list", chat.url);
      e.dataTransfer.setData("text/plain", chat.url);
      e.dataTransfer.effectAllowed = "copy";
    },
    true
  );

  const trackPointer = (e, isClick) => {
    if (e.composedPath().includes(host)) return;
    const target = e.target;
    if (target?.closest?.(MENU_SELECTOR)) return;
    const chat = extractChatFromElement(target);
    if (!chat) return;
    const stamped = { ...chat, ts: Date.now() };
    if (isClick) lastContextChat = stamped;
    lastHoveredChat = stamped;
  };
  document.addEventListener("pointerdown", (e) => trackPointer(e, true), true);
  document.addEventListener("pointerover", (e) => trackPointer(e, false), true);

  document.addEventListener("dragend", () => {
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = null;
    toggleBtn.classList.remove("drag-over");
    treeEl.classList.remove("drag-over-root");
    shadow.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
  });

  toggleBtn.addEventListener("dragenter", (e) => {
    if (!isAcceptableDrag(e.dataTransfer)) return;
    e.preventDefault();
    toggleBtn.classList.add("drag-over");
    if (!drawer.classList.contains("open") && !hoverOpenTimer) {
      hoverOpenTimer = setTimeout(() => {
        drawer.classList.add("open");
        hoverOpenTimer = null;
      }, 300);
    }
  });
  toggleBtn.addEventListener("dragover", (e) => {
    if (isAcceptableDrag(e.dataTransfer)) e.preventDefault();
  });
  toggleBtn.addEventListener("dragleave", () => {
    toggleBtn.classList.remove("drag-over");
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = null;
  });
  toggleBtn.addEventListener("drop", () => {
    toggleBtn.classList.remove("drag-over");
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = null;
  });

  treeEl.addEventListener("dragover", (e) => {
    if (!isAcceptableDrag(e.dataTransfer)) return;
    e.preventDefault();
    treeEl.classList.add("drag-over-root");
  });
  treeEl.addEventListener("dragleave", (e) => {
    if (!treeEl.contains(e.relatedTarget)) treeEl.classList.remove("drag-over-root");
  });
  treeEl.addEventListener("drop", async (e) => {
    e.preventDefault();
    treeEl.classList.remove("drag-over-root");
    await handleDropInto(e, null);
  });

  // --- Folder Picker Modal (from 3-dot menu) ---
  function populatePickerOptions(parentId = null, depth = 0) {
    const folders = state.folders.filter((f) => f.parentId === parentId);
    for (const f of folders) {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = `${"  ".repeat(depth)}${depth > 0 ? "↳ " : ""}📁 ${f.name}`;
      pickerFolder.appendChild(opt);
      populatePickerOptions(f.id, depth + 1);
    }
  }

  function openFolderPicker(chat) {
    pendingSaveChat = chat;
    pickerTitle.value = chat.title || "Gemini Chat";
    pickerFolder.innerHTML = "";
    const rootOpt = document.createElement("option");
    rootOpt.value = "";
    rootOpt.textContent = "Top level (Root)";
    pickerFolder.appendChild(rootOpt);
    populatePickerOptions(null, 0);

    drawer.classList.add("open");
    pickerBackdrop.classList.add("open");
    pickerTitle.focus();
  }

  shadow.getElementById("picker-cancel").onclick = () => {
    pickerBackdrop.classList.remove("open");
    pendingSaveChat = null;
  };
  shadow.getElementById("picker-save").onclick = async () => {
    if (!pendingSaveChat) return;
    const destId = pickerFolder.value || null;
    await saveChatToFolder(pickerTitle.value, pendingSaveChat.url, destId);
    pickerBackdrop.classList.remove("open");
    pendingSaveChat = null;
  };

  // --- Inject "Save to folder..." into Gemini's 3-Dot Menu ---
  function tryInjectIntoMenu(menu) {
    if (!menu || menu.querySelector(".glf-injected-menuitem")) return;

    const text = (menu.textContent || "").toLowerCase();
    const looksLikeChatMenu = /\b(pin|unpin|rename|delete|share|archive|move to project)\b/.test(text);
    const hasFreshClick = lastContextChat && Date.now() - lastContextChat.ts < 2000;

    if (!hasFreshClick && !looksLikeChatMenu) return;

    let targetChat = null;
    if (hasFreshClick) {
      targetChat = lastContextChat;
    } else if (lastHoveredChat && Date.now() - lastHoveredChat.ts < 5000) {
      targetChat = lastHoveredChat;
    } else if (lastContextChat && Date.now() - lastContextChat.ts < 5000) {
      targetChat = lastContextChat;
    } else {
      targetChat = getActivePageChat();
    }
    if (!targetChat) return;

    const divider = document.createElement("div");
    divider.className = "glf-menu-divider";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "menuitem");
    btn.className = "glf-injected-menuitem";
    btn.textContent = "📁  Save to folder...";

    const sampleItem = menu.querySelector('[role="menuitem"]');
    if (sampleItem) {
      const cs = getComputedStyle(sampleItem);
      btn.style.fontFamily = cs.fontFamily;
      btn.style.fontSize = cs.fontSize;
      btn.style.color = cs.color;
    }

    const captured = { title: targetChat.title, url: targetChat.url };
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeNativeMenu();
      openFolderPicker(captured);
    });

    const container =
      menu.querySelector(".mat-mdc-menu-content, [data-radix-menu-content]") || menu;
    container.append(divider, btn);
  }

  // Observe 3-dot menus AND sidebar chat list updates (including recycled href links)
  const domObserver = new MutationObserver((mutations) => {
    let shouldSyncBadges = false;

    for (const m of mutations) {
      if (m.type === "attributes" && m.attributeName === "href") {
        const target = m.target;
        if (target?.nodeType === 1 && !target.closest?.(EXCLUDE_LINK_ANCESTORS)) {
          shouldSyncBadges = true;
        }
        continue;
      }

      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.classList?.contains("glf-folder-badge") || node.id === "gemini-local-folders-host") {
          continue;
        }

        if (node.matches?.(MENU_SELECTOR)) tryInjectIntoMenu(node);
        node.querySelectorAll?.(MENU_SELECTOR).forEach(tryInjectIntoMenu);

        if (
          node.matches?.(CHAT_LINK_SELECTOR) ||
          node.querySelector?.(CHAT_LINK_SELECTOR)
        ) {
          shouldSyncBadges = true;
        }
      }
    }

    if (shouldSyncBadges) scheduleBadgeSync();
  });
  domObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href"]
  });

  // --- Recursive Tree Renderer ---
  function renderNode(parentId, container) {
    const folders = state.folders.filter((f) => f.parentId === parentId);
    const chats = state.chats.filter((c) => c.folderId === parentId);

    for (const folder of folders) {
      const row = document.createElement("div");
      row.className = "folder-row";

      row.addEventListener("dragover", (e) => {
        if (!isAcceptableDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        treeEl.classList.remove("drag-over-root");
        row.classList.add("drag-over");
      });
      row.addEventListener("dragleave", (e) => {
        if (!row.contains(e.relatedTarget)) row.classList.remove("drag-over");
      });
      row.addEventListener("drop", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove("drag-over");
        await handleDropInto(e, folder.id);
      });

      const label = document.createElement("span");
      label.className = "label";
      label.textContent = `${folder.collapsed ? "▸" : "▾"} 📁 ${folder.name}`;
      label.onclick = async () => {
        folder.collapsed = !folder.collapsed;
        await saveState();
        render();
      };

      const actions = document.createElement("div");
      actions.className = "actions";

      const addChatBtn = document.createElement("button");
      addChatBtn.className = "icon-btn";
      addChatBtn.textContent = "+💬";
      addChatBtn.title = "Save current chat here";
      addChatBtn.onclick = () => saveCurrentChat(folder.id);

      const addSubBtn = document.createElement("button");
      addSubBtn.className = "icon-btn";
      addSubBtn.textContent = "+📁";
      addSubBtn.title = "New subfolder";
      addSubBtn.onclick = () => createFolder(folder.id);

      const delBtn = document.createElement("button");
      delBtn.className = "icon-btn";
      delBtn.textContent = "🗑";
      delBtn.title = "Delete folder";
      delBtn.onclick = () => deleteFolder(folder.id);

      actions.append(addChatBtn, addSubBtn, delBtn);
      row.append(label, actions);
      container.appendChild(row);

      if (!folder.collapsed) {
        const childrenWrap = document.createElement("div");
        childrenWrap.className = "children";
        renderNode(folder.id, childrenWrap);
        container.appendChild(childrenWrap);
      }
    }

    for (const chat of chats) {
      const row = document.createElement("div");
      row.className = "chat-row";
      row.draggable = true;

      row.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData(MIME_SAVED_CHAT, chat.id);
        e.dataTransfer.setData("text/plain", chat.url);
        e.dataTransfer.effectAllowed = "move";
      });

      const label = document.createElement("span");
      label.className = "label";
      label.textContent = `💬 ${chat.title}`;
      label.title = chat.url;
      label.onclick = () => navigateToChat(chat.url);

      const delBtn = document.createElement("button");
      delBtn.className = "icon-btn";
      delBtn.textContent = "✕";
      delBtn.title = "Remove link";
      delBtn.onclick = () => deleteChat(chat.id);

      row.append(label, delBtn);
      container.appendChild(row);
    }
  }

  function render() {
    treeEl.innerHTML = "";
    if (!state.folders.length && !state.chats.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent =
        "No folders yet. Click '+ Folder', then drag chats in or use a chat's 3-dot menu.";
      treeEl.appendChild(empty);
    } else {
      renderNode(null, treeEl);
    }
    syncSidebarBadges();
  }

  // --- Controls, Multi-Tab Sync & Backup ---
  toggleBtn.onclick = () => drawer.classList.toggle("open");
  shadow.getElementById("close-btn").onclick = () => drawer.classList.remove("open");
  shadow.getElementById("new-root-folder").onclick = () => createFolder(null);
  shadow.getElementById("save-root-chat").onclick = () => saveCurrentChat(null);

  badgeModeBtn.onclick = async () => {
    const nextIdx = (BADGE_MODES.indexOf(settings.badgeMode) + 1) % BADGE_MODES.length;
    settings.badgeMode = BADGE_MODES[nextIdx];
    updateBadgeModeUI();
    await saveSettings();
    syncSidebarBadges();
  };

  shadow.getElementById("export-btn").onclick = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "gemini-folders-backup.json";
    a.click();
  };

  const importInput = shadow.getElementById("import-file");
  shadow.getElementById("import-btn").onclick = () => importInput.click();
  importInput.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (Array.isArray(parsed.folders) && Array.isArray(parsed.chats)) {
        state = parsed;
        await saveState();
        render();
        showToast("Backup imported");
      } else {
        alert("Invalid backup format.");
      }
    } catch {
      alert("Could not parse JSON file.");
    }
    importInput.value = "";
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let dirty = false;
    if (changes[STORAGE_KEY]) {
      state = changes[STORAGE_KEY].newValue || { folders: [], chats: [] };
      dirty = true;
    }
    if (changes[SETTINGS_KEY]) {
      settings = { badgeMode: "name", ...(changes[SETTINGS_KEY].newValue || {}) };
      updateBadgeModeUI();
      dirty = true;
    }
    if (dirty) render();
  });

  loadState().then(render);
})();
