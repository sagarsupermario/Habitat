// The canvas's own state: its layout (card positions, views, annotations…),
// saved canvas files (the Save menu), and the appearance.
const { dialog } = require('electron');
const layout = require('../layout');
const save = require('../save');
const settings = require('../settings');
const { windowFor } = require('./dialogs');
const { applyAppearance } = require('../appearance');

// handle(channel, listener): registers one IPC call (main.js passes the
// guarded one from security.js).
function register(handle) {
  // ---- Canvas layout ------------------------------------------------------------------

  handle('habitat:getLayout', () => layout.getLayout());
  handle('habitat:savePositions', (_event, positions) => layout.savePositions(positions));
  handle('habitat:saveLayoutParts', (_event, parts) => layout.saveLayoutParts(parts));

  // ---- Canvas files (Save menu) ----------------------------------------------------------

  handle('habitat:saveCanvas', async (event, renderedLayout) => {
    const { canceled, filePath } = await dialog.showSaveDialog(windowFor(event), {
      title: 'Save canvas',
      defaultPath: 'Canvas.habitat.json',
      filters: [{ name: 'Habitat canvas', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { status: 'canceled' };
    await save.writeCanvas(filePath, renderedLayout);
    return { status: 'ok', path: filePath };
  });

  handle('habitat:openCanvas', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(windowFor(event), {
      title: 'Open canvas',
      properties: ['openFile'],
      filters: [{ name: 'Habitat canvas', extensions: ['json'] }],
    });
    if (canceled || !filePaths.length) return { status: 'canceled' };
    try {
      await save.readCanvas(filePaths[0]);
      return { status: 'ok' };
    } catch (error) {
      return { status: 'error', message: error.message };
    }
  });

  // ---- Appearance ----------------------------------------------------------------------

  handle('habitat:setAppearance', async (event, appearance) => {
    await settings.saveAppearance(appearance);
    applyAppearance(appearance, windowFor(event));
  });
}

module.exports = { register };
