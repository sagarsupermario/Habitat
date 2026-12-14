// Things that come from the web: link previews, PDFs, linked items (on the
// canvas but not saved to disk yet), Browse's collections and Are.na imports.
const fs = require('node:fs/promises');
const files = require('../files');
const workspace = require('../workspace');
const links = require('../links');
const linked = require('../linked');
const thumbs = require('../thumbs');
const save = require('../save');
const browse = require('../browse');
const settings = require('../settings');
const arena = require('../arena');
const { pickFolder, sendTo } = require('./dialogs');

// handle(channel, listener): registers one IPC call (main.js passes the
// guarded one from security.js).
function register(handle) {
  // ---- Links, PDFs, linked items ---------------------------------------------------------

  handle('habitat:linkPreview', (_event, url, options) => (links.isWebUrl(url) ? links.fetchPreview(url, options) : null));

  // A PDF's bytes for pdf.js to draw its first page: a workspace file, or a
  // linked item's remote PDF (capped, so a huge scan can't stall the app).
  const MAX_REMOTE_PDF_BYTES = 60 * 1024 * 1024;
  handle('habitat:pdfBytes', async (_event, source) => {
    if (links.isWebUrl(source)) {
      const res = await fetch(source, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) Habitat/1.0' } });
      const size = Number(res.headers.get('content-length') || 0);
      if (!res.ok || size > MAX_REMOTE_PDF_BYTES) return null;
      return new Uint8Array(await res.arrayBuffer());
    }
    if (files.typeForPath(source) !== 'pdf' || !(await workspace.containingFolder(source))) return null;
    return new Uint8Array(await fs.readFile(source));
  });

  handle('habitat:saveThumb', (_event, source, dataUrl, info) => thumbs.saveThumb(source, dataUrl, info));

  // items: [{ type, source, url, fileUrl, text, metadata }] → their file records
  handle('habitat:addLinked', async (_event, items) => {
    const added = await linked.addItems((items || []).filter((item) => item && item.type));
    return added.map(linked.toRecord);
  });

  handle('habitat:removeLinked', (_event, ids) => linked.removeItems(ids || []));

  handle('habitat:linkedFolders', () => save.linkedFolders());

  handle('habitat:pickFolder', (event, title) => pickFolder(event, {
    title: title || 'Choose a folder',
    buttonLabel: 'Choose',
  }));

  // entries: [{ id, folder }] → { saved: [{ id, path }], failed: [{ id, message }] }
  handle('habitat:saveLinked', (_event, entries) => save.saveLinkedItems(entries));

  // ---- Browse (online collections) ---------------------------------------------------

  handle('habitat:browseCatalog', () => browse.listCatalog());
  handle('habitat:sourceSwitches', () => browse.listSourceSwitches());
  handle('habitat:setSourceEnabled', (_event, categoryId, name, on) => browse.setSourceEnabled(String(categoryId), String(name), Boolean(on)));
  handle('habitat:sourceKeyStatus', () => settings.sourceKeyStatus());
  handle('habitat:saveSourceKey', (_event, name, value) => settings.saveSourceKey(name, value));
  handle('habitat:browseSearch', (_event, params) => browse.search(params || {}));
  handle('habitat:browseResolve', (_event, keys) => browse.resolve(keys));

  // ---- Are.na ------------------------------------------------------------------------

  // Asks where to save, imports the channel there (progress is pushed as
  // 'habitat:arenaProgress' events), and adds the folder to the workspace if it
  // isn't already covered by a listed one.
  // → { status: 'canceled' } | { status: 'error', message } |
  //   { status: 'ok', title, folder, addedPaths, updated, skipped }
  handle('habitat:importArena', async (event, url) => {
    const destDir = await pickFolder(event, {
      title: 'Choose a folder for this channel',
      buttonLabel: 'Import here',
      defaultPath: await workspace.firstExistingFolder(),
    });
    if (!destDir) return { status: 'canceled' };

    try {
      const result = await arena.importChannel({
        url,
        destDir,
        onProgress: (progress) => sendTo(event, 'habitat:arenaProgress', progress),
      });
      if (!(await workspace.containingFolder(destDir))) await workspace.addFolder(destDir);
      return { status: 'ok', folder: destDir, ...result };
    } catch (error) {
      const message = error instanceof arena.ArenaError ? error.message : 'Couldn’t reach Are.na — check your connection';
      return { status: 'error', message };
    }
  });
}

module.exports = { register };
