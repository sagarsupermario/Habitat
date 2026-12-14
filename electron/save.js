// The Save menu's work on disk:
//   saveLinkedItems  download linked items into real folders (file + sidecar)
//   canvas files     write / read a whole canvas as one .habitat.json —
//                    folders, every view's arrangement, linked items
const path = require('node:path');
const fs = require('node:fs/promises');
const files = require('./files');
const linked = require('./linked');
const links = require('./links');
const workspace = require('./workspace');
const layout = require('./layout');
const { readSettings, updateSettings } = require('./settings');

const USER_AGENT = 'Mozilla/5.0 (Macintosh) Habitat/1.0 (personal research app)';
const CONTENT_TYPE_EXTENSIONS = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/ogg': '.ogv',
  'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'application/ogg': '.ogg',
  'application/pdf': '.pdf',
};
const CANVAS_VERSION = 1;

// ---- Linked items → files ----------------------------------------------------------

async function download(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
  if (!res.ok) throw new Error(`The source returned an error (${res.status})`);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const fromUrl = path.extname(new URL(res.url).pathname).toLowerCase();
  const extension = CONTENT_TYPE_EXTENSIONS[type] || (files.typeForPath(`x${fromUrl}`) ? fromUrl : null);
  if (!extension) throw new Error(`Unsupported file type (${type || 'unknown'})`);
  return { extension, data: Buffer.from(await res.arrayBuffer()) };
}

// What gets written for one linked item → { extension, data }.
async function contentFor(item) {
  if (item.type === 'link') return { extension: '.webloc', data: links.weblocContent(item.url) };
  if (item.type === 'markdown') return { extension: '.md', data: item.text || '' };
  if (!item.fileUrl) throw new Error('Nothing to download for this item');
  return download(item.fileUrl);
}

// entries: [{ id, folder }] → { saved: [{ id, path }], failed: [{ id, message }] }
// Saved items stop being linked; the folders they went into join the
// workspace if they aren't in it already. Each source remembers its folder.
async function saveLinkedItems(entries) {
  const store = await linked.readStore();
  const byId = new Map(store.items.map((item) => [item.id, item]));
  const saved = [];
  const failed = [];
  const rememberedFolders = {};

  for (const { id, folder } of entries || []) {
    const item = byId.get(id);
    if (!item || !folder) continue;
    try {
      const { extension, data } = await contentFor(item);
      const metadata = { ...item.metadata };
      if (!metadata.Source && item.url) metadata.Source = item.url;
      if (!metadata.Collection && item.source) metadata.Collection = item.source;
      const base = files.buildBaseFilename(metadata, metadata.title || item.type);
      await fs.mkdir(folder, { recursive: true });
      const filePath = path.join(folder, await files.resolveAvailableName(folder, base, extension));
      await fs.writeFile(filePath, data);
      await files.writeSidecar(filePath, metadata);
      saved.push({ id, path: filePath });
      rememberedFolders[item.source] = folder;
    } catch (error) {
      failed.push({ id, message: error.message || 'Couldn’t save' });
    }
  }

  await linked.removeItems(saved.map((s) => s.id));
  for (const folder of new Set(saved.map((s) => path.dirname(s.path)))) {
    if (!(await workspace.containingFolder(folder))) await workspace.addFolder(folder);
  }
  if (Object.keys(rememberedFolders).length) {
    await updateSettings((settings) => {
      settings.linkedFolders = { ...(settings.linkedFolders || {}), ...rememberedFolders };
    });
  }
  return { saved, failed };
}

async function linkedFolders() {
  return (await readSettings()).linkedFolders || {};
}

// ---- Canvas files ------------------------------------------------------------------

async function canvasSnapshot(renderedLayout) {
  const settings = await readSettings();
  const stored = await layout.getLayout();
  return {
    habitatCanvas: CANVAS_VERSION,
    savedAt: new Date().toISOString(),
    folders: settings.folders,
    // The renderer's copy is newest (e.g. a camera not yet written); fall back to disk.
    layout: { ...stored, ...(renderedLayout || {}) },
    linked: (await linked.readStore()).items,
  };
}

async function writeCanvas(filePath, renderedLayout) {
  await fs.writeFile(filePath, JSON.stringify(await canvasSnapshot(renderedLayout), null, 2), 'utf8');
}

// Replaces the current folders, arrangement and linked items with a saved canvas.
async function readCanvas(filePath) {
  let canvas;
  try {
    canvas = JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    throw new Error('That file isn’t a readable Habitat canvas');
  }
  if (!canvas || canvas.habitatCanvas == null || !canvas.layout) throw new Error('That file isn’t a Habitat canvas');
  await updateSettings((settings) => {
    settings.folders = Array.isArray(canvas.folders) ? canvas.folders.filter((f) => typeof f === 'string') : [];
  });
  await layout.replaceLayout(canvas.layout);
  await linked.replaceAll(canvas.linked);
}

module.exports = { saveLinkedItems, linkedFolders, writeCanvas, readCanvas };
