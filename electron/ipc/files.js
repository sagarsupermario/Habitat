// Workspace folders, the files in them, and adding new ones: metadata and
// note edits, opening and revealing, the Add panel's save, Trash / Move to… /
// copy / paste (undoable — see file-ops.js).
const { dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const files = require('../files');
const workspace = require('../workspace');
const linked = require('../linked');
const links = require('../links');
const fileOps = require('../file-ops');
const { windowFor, pickFolder } = require('./dialogs');

// handle(channel, listener): registers one IPC call (main.js passes the
// guarded one from security.js).
function register(handle) {
  // ---- Workspace ------------------------------------------------------------------

  handle('habitat:getWorkspace', () => workspace.loadWorkspace());

  // → { status: 'canceled' | 'duplicate' | 'added', path, name }
  handle('habitat:addFolder', async (event) => {
    const folderPath = await pickFolder(event, { title: 'Add a folder to your workspace', buttonLabel: 'Add' });
    if (!folderPath) return { status: 'canceled' };
    const { status } = await workspace.addFolder(folderPath);
    return { status, path: folderPath, name: path.basename(folderPath) };
  });

  handle('habitat:removeFolder', (_event, folderPath) => workspace.removeFolder(folderPath));

  // ---- Edits ----------------------------------------------------------------------

  // Side-panel edits. Only files inside the workspace can be written to, so a
  // bad call from the renderer can't drop sidecars anywhere on disk.
  handle('habitat:updateMetadata', async (_event, filePath, metadata) => {
    if (linked.isLinkedId(filePath)) {
      await linked.updateItem(filePath, { metadata: files.normalizeMetadata(metadata) });
      return;
    }
    if (!files.typeForPath(filePath) || !(await workspace.containingFolder(filePath))) {
      throw new Error('File is not in the workspace');
    }
    await files.writeSidecar(filePath, metadata);
  });

  // Note edits from the focused view. Same guard as metadata: only notes
  // inside the workspace can be written.
  handle('habitat:saveNote', async (_event, filePath, markdown) => {
    if (linked.isLinkedId(filePath)) {
      await linked.updateItem(filePath, { text: String(markdown ?? '') });
      return;
    }
    if (files.typeForPath(filePath) !== 'markdown' || !(await workspace.containingFolder(filePath))) {
      throw new Error('Note is not in the workspace');
    }
    await files.writeNoteBody(filePath, String(markdown ?? ''));
  });

  // ---- Opening ----------------------------------------------------------------------

  handle('habitat:revealInFinder', (_event, filePath) => shell.showItemInFolder(filePath));

  // Opens a workspace file in its default app (Preview, QuickTime, …) — only
  // files Habitat shows, inside a workspace folder.
  handle('habitat:openFile', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !files.typeForPath(filePath) || !(await workspace.containingFolder(filePath))) return null;
    return shell.openPath(filePath);
  });

  // Opens a web page in the default browser — http(s) only.
  handle('habitat:openExternal', (_event, url) => {
    if (links.isWebUrl(url)) return shell.openExternal(url);
    return null;
  });

  // ---- Trash, Move to…, copy / paste ----------------------------------------------------

  const pathList = (paths) => (Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []);
  handle('habitat:trashFiles', (_event, paths) => fileOps.trash(pathList(paths)));
  handle('habitat:restoreTrashed', (_event, token) => fileOps.restore(token));
  handle('habitat:moveFiles', async (event, paths) => {
    const destDir = await pickFolder(event, {
      title: 'Move to…',
      buttonLabel: 'Move',
      defaultPath: await workspace.firstExistingFolder(),
    });
    if (!destDir) return { canceled: true };
    return { canceled: false, inWorkspace: Boolean(await workspace.containingFolder(destDir)), ...(await fileOps.move(pathList(paths), destDir)) };
  });
  handle('habitat:moveBack', (_event, token) => fileOps.moveBack(token));
  handle('habitat:moveAgain', (_event, token) => fileOps.moveAgain(token));
  handle('habitat:copyFiles', (_event, paths) => fileOps.copyToClipboard(pathList(paths)));
  handle('habitat:pasteFiles', () => fileOps.pasteFromClipboard());
  // The canvas menu's Paste: what ⌘V does (fires the page's paste event).
  handle('habitat:paste', (event) => event.sender.paste());

  // ---- Add ---------------------------------------------------------------------------

  // The renderer builds the metadata + content, then calls this once at final
  // submit. The destination folder is picked here, as the last step; the dialog
  // opens in the first workspace folder. Every file gets a sidecar — notes too;
  // the note itself is written exactly as typed, with no frontmatter.
  handle('habitat:addFile', async (event, payload) => {
    const { type, metadata, sourcePath, markdown, url } = payload;
    const destDir = await pickFolder(event, {
      title: 'Choose a folder to save this file',
      buttonLabel: 'Save',
      defaultPath: await workspace.firstExistingFolder(),
    });
    if (!destDir) return { canceled: true };

    const originalName = sourcePath ? path.basename(sourcePath, path.extname(sourcePath)) : '';
    const baseName = files.buildBaseFilename(metadata, originalName);
    const extension = type === 'markdown' ? '.md' : type === 'link' ? '.webloc' : path.extname(sourcePath).toLowerCase();
    const destPath = path.join(destDir, await files.resolveAvailableName(destDir, baseName, extension));

    if (type === 'markdown') await fs.writeFile(destPath, markdown, 'utf8');
    else if (type === 'link') await fs.writeFile(destPath, links.weblocContent(url), 'utf8');
    else await fs.copyFile(sourcePath, destPath);
    await files.writeSidecar(destPath, metadata);

    const root = await workspace.containingFolder(destPath);
    return {
      canceled: false,
      path: destPath,
      inWorkspace: Boolean(root),
      file: await files.buildFileRecord(destPath, root || destDir),
    };
  });

  // One combined dialog across all supported media types — the Add panel
  // figures out the type from whatever extension you actually pick.
  handle('habitat:pickMediaFile', async (event) => {
    const extensions = Object.entries(files.FILE_TYPES)
      .filter(([type]) => type !== 'markdown')
      .flatMap(([, def]) => def.extensions.map((ext) => ext.slice(1)));
    const { canceled, filePaths } = await dialog.showOpenDialog(windowFor(event), {
      title: 'Choose a file',
      properties: ['openFile'],
      filters: [{ name: 'Supported media', extensions }],
    });
    if (canceled || filePaths.length === 0) return null;
    return { sourcePath: filePaths[0], type: files.typeForPath(filePaths[0]) };
  });
}

module.exports = { register };
