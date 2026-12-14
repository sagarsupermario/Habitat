// Small helpers the IPC handlers share: the window a call came from, and the
// folder picker.
const { BrowserWindow, dialog } = require('electron');

function windowFor(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

// → the chosen folder's path, or null if cancelled
async function pickFolder(event, options) {
  const { canceled, filePaths } = await dialog.showOpenDialog(windowFor(event), {
    properties: ['openDirectory', 'createDirectory'],
    ...options,
  });
  return canceled || filePaths.length === 0 ? null : filePaths[0];
}

// Sends a progress message back to the page that asked, if it's still open.
function sendTo(event, channel, payload) {
  if (!event.sender.isDestroyed()) event.sender.send(channel, payload);
}

module.exports = { windowFor, pickFolder, sendTo };
