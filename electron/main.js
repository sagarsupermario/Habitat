// Electron main process: the app and its window. What the page can ask for
// lives in ipc/ (one module per area, each call matched by preload.js); all
// disk and network access lives there and in the modules next to this file —
// the page itself is sandboxed and never touches files (security.js).
//
//   ipc/files.js     workspace folders, edits, open/reveal, Add, Trash/Move/copy/paste
//   ipc/online.js    link previews, PDFs, linked items, Browse, Are.na
//   ipc/canvas.js    layout, saved canvas files, appearance
//   ipc/organize.js  AI settings, Organize runs, transcripts
//   ipc/media.js     card-sized copies of images
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const settings = require('./settings');
const fileOps = require('./file-ops');
const { hardenWindow, handle } = require('./security');
const { applyAppearance, CANVAS_BG } = require('./appearance');

// Each area registers its calls through the guarded handle (only Habitat's
// own page may call). A new area is one more module in this list.
const IPC_AREAS = [require('./ipc/files'), require('./ipc/online'), require('./ipc/canvas'), require('./ipc/organize'), require('./ipc/media')];
IPC_AREAS.forEach((area) => area.register(handle));

// Set HABITAT_DEBUG=1 to see the page's console (including uncaught errors)
// in this process's output.
const DEBUG = Boolean(process.env.HABITAT_DEBUG);

async function createWindow() {
  const { appearance } = await settings.readSettings();
  const dark = applyAppearance(appearance);
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: dark ? CANVAS_BG.dark : CANVAS_BG.light,
    icon: ICON_PNG, // Windows / Linux; macOS uses the Dock icon
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      plugins: true, // Chromium's built-in PDF viewer (opened PDFs)
    },
  });
  hardenWindow(win);
  // YouTube and Vimeo players (src/cards/embeds.js) refuse to start without a web
  // referrer, and a local page has none — give them one.
  win.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['https://www.youtube-nocookie.com/*', 'https://www.youtube.com/*', 'https://player.vimeo.com/*'] },
    (details, callback) => {
      if (!details.requestHeaders.Referer) details.requestHeaders.Referer = 'https://habitat.app/';
      callback({ requestHeaders: details.requestHeaders });
    },
  );
  // The page reads ?appearance= before its first paint (src/ui/theme.js).
  win.loadFile(path.join(__dirname, '..', 'index.html'), { query: { appearance } });

  if (DEBUG) {
    win.webContents.on('console-message', (_event, _level, message, line, sourceId) => {
      console.log(`[renderer] ${message} (${sourceId}:${line})`);
    });
  }
}

// The app icon (the "h", assets/logo.png). A packaged app gets build/icon.icns from its
// bundle; run from source, the Dock is told directly.
const ICON_PNG = path.join(__dirname, '..', 'build', 'icon.png');

app.whenReady().then(async () => {
  if (!app.isPackaged) app.dock?.setIcon(ICON_PNG);
  await fileOps.clearStaging(); // last session's undo copies
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
