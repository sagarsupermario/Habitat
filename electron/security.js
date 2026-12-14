// Locks the window down. The page runs sandboxed with no Node (see
// webPreferences in main.js) and a Content-Security-Policy (index.html); this
// adds what has to be set from here:
//   · the window can't navigate away from Habitat, and can't open windows —
//     web links go to the default browser instead
//   · no <webview>s, and no permissions (camera, location, notifications…)
//     beyond fullscreen for video players and writing to the clipboard
//   · every IPC call must come from Habitat's own page (the top frame) — not
//     from an embedded YouTube player, a PDF or any other frame
const { app, ipcMain, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const links = require('./links');

const PAGE_URL = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);

const isOwnPage = (url) => typeof url === 'string' && url.split(/[?#]/)[0] === PAGE_URL;

function hardenWindow(win) {
  const contents = win.webContents;
  contents.on('will-navigate', (event, url) => {
    if (isOwnPage(url)) return;
    event.preventDefault();
    if (links.isWebUrl(url)) shell.openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (links.isWebUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());

  const session = contents.session;
  session.setPermissionRequestHandler((_contents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  session.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));
}

// The same for windows made some other way (there are none today).
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

function isTrustedSender(event) {
  const frame = event.senderFrame;
  return Boolean(frame) && frame.parent === null && isOwnPage(frame.url);
}

// ipcMain.handle, refusing calls that don't come from Habitat's page.
function handle(channel, listener) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error(`Refused ${channel}: not from Habitat's page`);
    return listener(event, ...args);
  });
}

module.exports = { hardenWindow, handle, PAGE_URL };
