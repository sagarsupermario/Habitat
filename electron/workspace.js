// The workspace: the saved list of folders, and reading all of them into
// file records. Folders are re-read on launch, on add, and on Refresh.
const path = require('node:path');
const { readSettings, updateSettings } = require('./settings');
const { scanFolder, isInside, isDirectory } = require('./files');
const linked = require('./linked');

async function loadWorkspace() {
  const { folders } = await readSettings();
  const seen = new Set(); // a file reachable from two listed folders only shows once
  const result = { folders: [], files: [] };

  for (const folderPath of folders) {
    const folder = { path: folderPath, name: path.basename(folderPath), exists: false, fileCount: 0, skipped: 0 };
    result.folders.push(folder);
    if (!(await isDirectory(folderPath))) continue; // stays listed, greyed out as "Folder not found"

    const { files, skipped } = await scanFolder(folderPath);
    const unique = files.filter((file) => !seen.has(file.path) && seen.add(file.path));
    Object.assign(folder, { exists: true, fileCount: unique.length, skipped });
    result.files.push(...unique);
  }

  // Linked items (not on disk yet) appear as one more "folder", last.
  const items = await linked.listItems();
  if (items.length > 0) {
    result.folders.push({ path: linked.LINKED_FOLDER, name: 'Linked', exists: true, fileCount: items.length, skipped: 0, linked: true });
    result.files.push(...items.map(linked.toRecord));
  }
  return result;
}

// The listed folder `p` lives in (or is), if any.
async function containingFolder(p) {
  const { folders } = await readSettings();
  return folders.find((folder) => isInside(p, folder)) || null;
}

// A folder that's already listed, or sits inside one, is skipped — its files
// would otherwise show up twice.
function addFolder(folderPath) {
  return updateSettings((settings) => {
    if (settings.folders.some((existing) => isInside(folderPath, existing))) return { status: 'duplicate' };
    settings.folders.push(folderPath);
    return { status: 'added' };
  });
}

// Only forgets the folder — nothing on disk is touched.
function removeFolder(folderPath) {
  return updateSettings((settings) => {
    settings.folders = settings.folders.filter((folder) => folder !== folderPath);
  });
}

// Where native save/import dialogs should open by default.
async function firstExistingFolder() {
  const { folders } = await readSettings();
  for (const folder of folders) {
    if (await isDirectory(folder)) return folder;
  }
  return undefined;
}

module.exports = { loadWorkspace, containingFolder, addFolder, removeFolder, firstExistingFolder };
