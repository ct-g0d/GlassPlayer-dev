/**
 * Glass Player - Electron Main Process
 * 
 * Features:
 * - Registers custom 'app' scheme with standard, secure, stream, supportFetchAPI, corsEnabled
 * - Intercepts 'app://glassplayer/db/*' and delegates to glassplayer-vault.cjs
 * - Serves static assets from application root (index.html, build/app.js, app.css, etc.)
 * - Implements RFC 7233 Range headers (HTTP 206 Partial Content) for high-performance audio streaming
 * - Frameless BrowserWindow with acrylic / glass background material
 * - IPC handlers for window controls, vault persistence, and PiP/popup windows
 */

const { app, BrowserWindow, protocol, ipcMain, screen, dialog, globalShortcut, powerSaveBlocker } = require('electron');
require('./userdata-d.cjs')(app, 'glassplayer');   // Chromium profile (Local Storage, IndexedDB, caches) on D (D:/Dev/Nexus/UserData), not C
require('./gpu-warmup.cjs')(app);   // first animations smooth: shaders compiled as each page loads
try { app.commandLine?.appendSwitch?.('autoplay-policy', 'no-user-gesture-required'); } catch {}
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');
const vault = require('./glassplayer-vault.cjs');
let createSmtcPriorityGuard = null;
try { createSmtcPriorityGuard = require('./smtc-guard.cjs').createSmtcPriorityGuard; } catch {}

// 1. Register privileged 'app' scheme prior to app ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      corsEnabled: true,
      bypassCSP: false
    }
  }
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.bin': 'application/octet-stream'
};

let mainWindow = null;

// Global F9 / F10 / F11 transport hotkeys (work everywhere: before first manual play, after pausing,
// unfocused, minimized to taskbar, or hidden in background/tray).
// IMPORTANT: NEVER register MediaPreviousTrack / MediaPlayPause / MediaNextTrack via Electron's
// globalShortcut. Doing so routes into Chromium's MediaKeysListenerManagerImpl::StartWatchingMediaKey
// and disables Chromium's native Windows SMTC session (causing Windows SMTC session count to drop to 0
// and breaking Bluetooth AVRCP earbud controls such as Bose QuietComfort Earbuds).
// Leave hardware/Bluetooth media keys to Windows SMTC -> navigator.mediaSession while smtc-guard.cjs
// keeps MacX.Planner prioritized as the active SMTC session whenever Glass Player is open.
// Track only keys we successfully registered so closing Glass Player cleanly returns them to Windows.
const MEDIA_HOTKEYS = [
  ['F9', 'prev'],
  ['F10', 'toggle'],
  ['F11', 'next']
];
const INPUT_KEY_TO_MEDIA = {
  F9: { accelerator: 'F9', action: 'prev' },
  F10: { accelerator: 'F10', action: 'toggle' },
  F11: { accelerator: 'F11', action: 'next' }
};
const MEDIA_HOTKEY_DEBOUNCE_MS = 120;
const registeredMediaHotkeys = new Set();
const lastMediaHotkeyAt = new Map();
let playbackPowerBlockerId = null;
let smtcPriorityGuard = null;

function startSmtcPriorityGuard() {
  stopSmtcPriorityGuard();
  if (typeof createSmtcPriorityGuard !== 'function') return;
  let targetAumid = 'MacX.Planner';
  try {
    const appId = require('./native-window.cjs').appId;
    if (appId) targetAumid = appId;
  } catch {}
  smtcPriorityGuard = createSmtcPriorityGuard({
    targetAumid,
    onStolen: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      try { mainWindow.webContents.send('gp-reclaim-smtc'); } catch {}
    }
  });
  smtcPriorityGuard.start();
}

function stopSmtcPriorityGuard() {
  if (!smtcPriorityGuard) return;
  try { smtcPriorityGuard.stop(); } catch {}
  smtcPriorityGuard = null;
}

function sendMediaControl(action) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const now = Date.now();
  const last = lastMediaHotkeyAt.get(action) || 0;
  if (now - last < MEDIA_HOTKEY_DEBOUNCE_MS) return;
  lastMediaHotkeyAt.set(action, now);
  try {
    mainWindow.webContents.send('gp-media-control', action);
  } catch {}
}

function registerMediaHotkeys() {
  if (!globalShortcut || typeof globalShortcut.register !== 'function') return;
  for (const [accelerator, action] of MEDIA_HOTKEYS) {
    if (registeredMediaHotkeys.has(accelerator)) continue;
    try {
      const ok = globalShortcut.register(accelerator, () => sendMediaControl(action));
      if (ok) {
        registeredMediaHotkeys.add(accelerator);
      } else {
        console.warn(`[GP Hotkeys] Could not register global shortcut ${accelerator} (already in use)`);
      }
    } catch (err) {
      console.warn(`[GP Hotkeys] Failed to register ${accelerator}:`, err?.message || err);
    }
  }
}

function unregisterMediaHotkeys() {
  if (!globalShortcut || typeof globalShortcut.unregister !== 'function') {
    registeredMediaHotkeys.clear();
    return;
  }
  for (const accelerator of registeredMediaHotkeys) {
    try { globalShortcut.unregister(accelerator); } catch {}
  }
  registeredMediaHotkeys.clear();
}

function setPlaybackPowerBlocker(active) {
  if (!powerSaveBlocker || typeof powerSaveBlocker.start !== 'function') return;
  if (active) {
    if (playbackPowerBlockerId === null) {
      try { playbackPowerBlockerId = powerSaveBlocker.start('prevent-app-suspension'); } catch {}
    }
  } else if (playbackPowerBlockerId !== null) {
    try {
      if (typeof powerSaveBlocker.isStarted !== 'function' || powerSaveBlocker.isStarted(playbackPowerBlockerId)) {
        powerSaveBlocker.stop(playbackPowerBlockerId);
      }
    } catch {}
    playbackPowerBlockerId = null;
  }
}

/* The music folder: chosen once in Settings (a native folder dialog), remembered in data/music-folder.json, listed again at
   every start-up so the library is there without picking anything. Its songs are served as app://glassplayer/music/<path>
   through the same range-capable handler as the app's own files, and nothing outside the folder can be reached that way */
const AUDIO_EXT = /\.(mp3|wav|m4a|flac|ogg|aac|wma|opus)$/i;
/* Glass Player's own data (the vault and this file): inside Mac X it lives in Mac X's data folder, data/glassplayer, with
   everything else Mac X keeps (one storage folder, on D). On its own it stays in its folder's data/ as before */
const macxData = process.env.MACX_DATA || process.env.NEXUS_DATA;
const ownData = macxData ? path.join(macxData, 'glassplayer') : path.join(__dirname, 'data');
const folderMetaFile = (kind = 'music') => path.join(ownData, kind === 'study' ? 'study-folder.json' : 'music-folder.json');
const musicFolderFile = () => folderMetaFile('music');
const musicManifestFile = () => path.join(ownData, 'music-manifest.json');
const rememberedFolderCache = { music: undefined, study: undefined };
function rememberedFolder(kind = 'music') {
  const key = kind === 'study' ? 'study' : 'music';
  if (rememberedFolderCache[key] !== undefined) return rememberedFolderCache[key];
  try {
    const dir = JSON.parse(fs.readFileSync(folderMetaFile(key), 'utf8')).path;
    rememberedFolderCache[key] = dir && fs.statSync(dir).isDirectory() ? dir : null;
  } catch {
    rememberedFolderCache[key] = null;
  }
  return rememberedFolderCache[key];
}
const musicFolder = () => rememberedFolder('music');
async function readMusicManifest() {
  try {
    const raw = await fsp.readFile(musicManifestFile(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.entries !== 'object') return null;
    return parsed;
  } catch { return null; }
}
async function writeMusicManifest(payload) {
  if (!payload || typeof payload !== 'object' || typeof payload.entries !== 'object') return false;
  await fsp.mkdir(path.dirname(musicManifestFile()), { recursive: true });
  const tmp = musicManifestFile() + '.' + Date.now() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({
    version: 1,
    folder: typeof payload.folder === 'string' ? payload.folder : (musicFolder() || ''),
    savedAt: Date.now(),
    entries: payload.entries
  }), 'utf8');
  await fsp.rename(tmp, musicManifestFile());
  return true;
}
async function rememberFolder(kind, dir) {
  const key = kind === 'study' ? 'study' : 'music';
  const file = folderMetaFile(key);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.' + Date.now() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ path: dir, savedAt: Date.now() }, null, 2), 'utf8');
  await fsp.rename(tmp, file);
  rememberedFolderCache[key] = dir || null;
}
const rememberMusicFolder = (dir) => rememberFolder('music', dir);
async function scanMusicFolder(root) {
  const out = [];
  async function visit(dir) {
    let entries; try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && AUDIO_EXT.test(entry.name)) {
        try { const s = await fsp.stat(full); const addedAt = Number.isFinite(s.birthtimeMs) && s.birthtimeMs > 0 ? Math.round(s.birthtimeMs) : Math.round(s.mtimeMs); out.push({ rel: path.relative(root, full).split(path.sep).join('/'), name: entry.name, size: s.size, lastModified: Math.round(s.mtimeMs), addedAt }); } catch {}
      }
    }
  }
  await visit(root);
  return { path: root, name: path.basename(root), files: out };
}

function setupProtocolHandler() {
  vault.init({ appRoot: __dirname, vaultDir: path.join(ownData, 'db') });

  protocol.handle('app', async (request) => {
    try {
      const parsedUrl = new URL(request.url);
      let pathname = decodeURIComponent(parsedUrl.pathname);

      // a) Intercept /db/* and delegate to glassplayer-vault.cjs
      if (pathname.startsWith('/db/') || pathname.startsWith('db/') || pathname === '/db' || pathname === 'db') {
        return await vault.handleProtocolRequest(request);
      }

      let safePath, filePath;
      if (pathname.startsWith('/music/') || pathname.startsWith('/study/')) {
        // a2) A song in the remembered music/study folder, and only inside it
        const kind = pathname.startsWith('/study/') ? 'study' : 'music';
        const prefix = `/${kind}/`;
        const root = rememberedFolder(kind);
        if (!root) return new Response('Not Found', { status: 404, statusText: 'Not Found' });
        safePath = path.normalize(pathname.slice(prefix.length));
        filePath = path.join(root, safePath);
        const normalizedRoot = path.normalize(root).replace(/[\\/]+$/, '') + path.sep;
        if (!path.normalize(filePath).startsWith(normalizedRoot) || !AUDIO_EXT.test(filePath)) {
          return new Response('Forbidden', { status: 403, statusText: 'Forbidden' });
        }
      } else {
        // b) Serve static files from app root
        if (pathname.startsWith('/')) pathname = pathname.slice(1);
        safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
        if (!safePath || safePath === '.' || safePath === '/') {
          safePath = 'index.html';
        }

        // Prevent raw filesystem inspection into internal data directory
        if (/^data([\\/]|$)/i.test(safePath)) {
          return new Response('Not Found', { status: 404, statusText: 'Not Found' });
        }

        filePath = path.join(__dirname, safePath);
        const normalizedAppRoot = path.normalize(__dirname);
        const normalizedFilePath = path.normalize(filePath);

        // Path traversal security check
        if (!normalizedFilePath.startsWith(normalizedAppRoot)) {
          return new Response('Forbidden', { status: 403, statusText: 'Forbidden' });
        }
      }

      let stats;
      try {
        stats = await fsp.stat(filePath);
        if (stats.isDirectory()) {
          const indexPath = path.join(filePath, 'index.html');
          stats = await fsp.stat(indexPath);
          safePath = path.join(safePath, 'index.html');
        }
      } catch {
        return new Response('Not Found', { status: 404, statusText: 'Not Found' });
      }

      const totalSize = stats.size;
      const ext = path.extname(safePath).toLowerCase();
      const mimeType = MIME_TYPES[ext] || 'application/octet-stream';

      // c) Implement RFC 7233 Range headers (HTTP 206 Partial Content) for audio streaming
      const rangeHeader = request.headers.get('range') || request.headers.get('Range');
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (match) {
          let start = match[1] ? parseInt(match[1], 10) : undefined;
          let end = match[2] ? parseInt(match[2], 10) : undefined;

          if (start === undefined && end !== undefined) {
            // Suffix byte range: bytes=-500 (last 500 bytes)
            start = Math.max(0, totalSize - end);
            end = totalSize - 1;
          } else if (start !== undefined && end === undefined) {
            // Prefix byte range: bytes=500- (from byte 500 to end)
            end = totalSize - 1;
          }

          if (start === undefined || end === undefined || isNaN(start) || isNaN(end) || start > end || start >= totalSize) {
            return new Response(null, {
              status: 416,
              statusText: 'Range Not Satisfiable',
              headers: {
                'Content-Range': `bytes */${totalSize}`,
                'Accept-Ranges': 'bytes'
              }
            });
          }

          end = Math.min(end, totalSize - 1);
          const chunkSize = end - start + 1;
          const nodeStream = fs.createReadStream(filePath, { start, end });
          const webStream = Readable.toWeb(nodeStream);

          return new Response(webStream, {
            status: 206,
            statusText: 'Partial Content',
            headers: {
              'Content-Range': `bytes ${start}-${end}/${totalSize}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(chunkSize),
              'Content-Type': mimeType,
              'Cache-Control': 'no-cache'
            }
          });
        }
      }

      // Full static file stream (HTTP 200 OK)
      const nodeStream = fs.createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream);

      return new Response(webStream, {
        status: 200,
        statusText: 'OK',
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(totalSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache'
        }
      });
    } catch (err) {
      console.error('[GP Protocol] Request error:', request.url, err);
      return new Response('Internal Server Error', { status: 500 });
    }
  });
}

function setupIpcHandlers() {
  // Window controls
  ipcMain.handle('window-minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.minimize();
  });

  ipcMain.handle('window-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
      return win.isMaximized();
    }
    return false;
  });

  ipcMain.handle('window-unmaximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && win.isMaximized()) win.unmaximize();
  });

  ipcMain.handle('window-close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.close();
  });

  ipcMain.handle('window-is-maximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? win.isMaximized() : false;
  });

  // Vault persistence methods
  ipcMain.handle('vault-get-path', () => vault.getVaultDir());
  ipcMain.handle('vault-get-manifest', async () => vault.getManifest());
  ipcMain.handle('vault-read', async (_, docName) => vault.readDocument(docName));
  ipcMain.handle('vault-write', async (_, docName, data, base) => vault.writeDocument(docName, data, base));
  ipcMain.handle('vault-get-stats', async () => vault.getStats());

  // Music and Study folders: which one, choose one (native dialog), list its songs
  function registerFolderIpc(prefix, kind) {
    ipcMain.handle(`${prefix}-get`, () => rememberedFolder(kind));
    ipcMain.handle(`${prefix}-choose`, async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: rememberedFolder(kind) || app.getPath('music') });
      if (result.canceled || !result.filePaths[0]) return null;
      await rememberFolder(kind, result.filePaths[0]);
      return result.filePaths[0];
    });
    ipcMain.handle(`${prefix}-scan`, async () => { const root = rememberedFolder(kind); return root ? scanMusicFolder(root) : null; });
  }
  registerFolderIpc('music-folder', 'music');
  registerFolderIpc('study-folder', 'study');
  ipcMain.handle('music-manifest-get', async () => readMusicManifest());
  ipcMain.handle('music-manifest-save', async (_event, payload) => writeMusicManifest(payload));

  // Keep Windows from suspending Glass Player's background audio/SMTC thread while playing minimized
  ipcMain.on('gp-playback-state', (_event, playing) => {
    setPlaybackPowerBlocker(Boolean(playing));
    if (playing) smtcPriorityGuard?.resetBackoff?.();
  });

  // Popup PiP sizing & corner monitoring
  const POPUP_SIZES = ['480x270', '340x84'];
  const CORNER_PX = 72;

  ipcMain.on('popup-size', (event, width, height) => {
    const popup = BrowserWindow.fromWebContents(event.sender);
    if (!popup || !POPUP_SIZES.includes(`${width}x${height}`)) return;
    const bounds = popup.getContentBounds();
    const top = screen.getDisplayMatching(bounds).workArea.y;
    const current = bounds.height < 130 ? 84 : 270;
    popup.setContentBounds({
      x: bounds.x,
      y: Math.max(top, bounds.y + current - height),
      width,
      height
    });
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 550,
    // Opaque frameless window like Savings/Reader: Windows resizes it and rounds its corners natively
    frame: false,
    thickFrame: true,
    backgroundColor: '#000000',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      webSecurity: true
    }
  });

  require('./native-window.cjs')(mainWindow); // native Windows min/max animations
  require('./app-splash.cjs')(mainWindow, { name: 'Glass Player', icon: path.join(__dirname, 'app-icon.ico'), plate: true });   // loading screen until everything has loaded

  // PiP / floating popup window support
  mainWindow.webContents.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: 480,
      height: 270,
      useContentSize: true,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      backgroundMaterial: 'acrylic',
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: {
        backgroundThrottling: false,
        preload: path.join(__dirname, 'preload.cjs')
      }
    }
  }));

  mainWindow.webContents.on('did-create-window', (popup) => {
    popup.setAlwaysOnTop(true, 'floating');
    popup.once('ready-to-show', () => popup.show());

    let wasInside = false;
    const watch = setInterval(() => {
      const point = screen.getCursorScreenPoint();
      const box = popup.getBounds();
      const right = box.x + box.width;
      const inside = point.x >= right - 72 && point.x < right && point.y >= box.y && point.y < box.y + 72;
      if (inside !== wasInside) popup.webContents.send('popup-corner', inside);
      wasInside = inside;
    }, 80);
    popup.on('closed', () => clearInterval(watch));
  });

  registerMediaHotkeys();

  // Fallback when a global F9/F10/F11 shortcut could not be claimed: intercept bare keys
  // on the focused window before Electron's application menu (e.g. F11 togglefullscreen) handles them.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (!input || input.type !== 'keyDown') return;
    if (input.control || input.alt || input.meta || input.shift) return;
    const mapping = INPUT_KEY_TO_MEDIA[input.key];
    if (!mapping || registeredMediaHotkeys.has(mapping.accelerator)) return;
    event.preventDefault();
    if (!input.isAutoRepeat) sendMediaControl(mapping.action);
  });

  // Keep Windows SMTC (and Bluetooth AVRCP earbud controls) anchored to Glass Player whenever it is open.
  mainWindow.webContents.once('did-finish-load', () => {
    startSmtcPriorityGuard();
  });

  // Notify renderer on minimize/hide/restore/show so Media Session stays fresh AND visual
  // rAF/canvas/CSS loops pause completely while the window is off-screen (backgroundThrottling
  // stays false for glitch-free background audio, so Chromium keeps document.hidden === false).
  const notifyWindowHidden = (hidden) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('gp-window-minimized', Boolean(hidden)); } catch {}
    }
  };
  mainWindow.on('minimize', () => notifyWindowHidden(true));
  mainWindow.on('hide', () => notifyWindowHidden(true));
  mainWindow.on('restore', () => notifyWindowHidden(false));
  mainWindow.on('show', () => {
    const stillMinimized = typeof mainWindow.isMinimized === 'function' && mainWindow.isMinimized();
    notifyWindowHidden(stillMinimized);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('closed', () => {
    stopSmtcPriorityGuard();
    unregisterMediaHotkeys();
    setPlaybackPowerBlocker(false);
    mainWindow = null;
  });

  mainWindow.loadURL('app://glassplayer/index.html');
}

// App lifecycle
app.whenReady().then(() => {
  setupProtocolHandler();
  setupIpcHandlers();
  require('./theme-sync.cjs').main(ipcMain, BrowserWindow);   // the theme shared with Nexus and its apps (D:/Dev/Nexus/data/hub.settings.json)
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('will-quit', () => {
  stopSmtcPriorityGuard();
  unregisterMediaHotkeys();
  setPlaybackPowerBlocker(false);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
