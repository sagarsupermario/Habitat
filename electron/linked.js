// Linked items: things on the canvas that aren't files on disk yet — a
// record (metadata + where the real thing lives online) kept in app data.
// They show up as the "Linked" workspace entry and behave like files
// everywhere; "Save linked items…" downloads them into real folders.
//
// linked.json: { items: [{
//   id:        "linked:<random>"   — also its key in the canvas layout
//   type:      image | video | audio | markdown | pdf | link
//   source:    where it came from, e.g. "Pasted links", "The Met"
//   url:       the page it came from (also the link itself, for links)
//   fileUrl:   the downloadable image/audio/PDF, if any
//   text:      the full text, for short text items (poems, notes)
//   metadata:  the same flat fields as a sidecar
//   createdAt
// }] }
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');

const LINKED_FOLDER = 'linked:'; // the "folder" linked records belong to
const LINKED_PREFIX = 'linked:';

function storePath() {
  return path.join(app.getPath('userData'), 'linked.json');
}

let queue = Promise.resolve();
function enqueue(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

async function readStore() {
  try {
    const parsed = JSON.parse(await fs.readFile(storePath(), 'utf8'));
    return { items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch {
    return { items: [] };
  }
}

async function writeStore(store) {
  await fs.mkdir(path.dirname(storePath()), { recursive: true });
  await fs.writeFile(storePath(), JSON.stringify(store, null, 2), 'utf8');
}

function update(mutate) {
  return enqueue(async () => {
    const store = await readStore();
    const result = mutate(store);
    await writeStore(store);
    return result;
  });
}

const isLinkedId = (id) => typeof id === 'string' && id.startsWith(LINKED_PREFIX);

function listItems() {
  return enqueue(readStore).then((store) => store.items);
}

// items: [{ type, source, url, fileUrl, text, metadata }] → the stored items (with ids)
function addItems(items) {
  return update((store) => {
    const added = items.map((item) => ({
      id: `${LINKED_PREFIX}${crypto.randomUUID()}`,
      type: item.type,
      source: item.source || 'Linked',
      url: item.url || '',
      fileUrl: item.fileUrl || '',
      text: item.text || '',
      metadata: item.metadata || {},
      createdAt: new Date().toISOString(),
    }));
    store.items.push(...added);
    return added;
  });
}

function removeItems(ids) {
  const remove = new Set(ids);
  return update((store) => { store.items = store.items.filter((item) => !remove.has(item.id)); });
}

// Puts removed items back exactly as they were, same ids (undo).
function restoreItems(items) {
  return update((store) => {
    const present = new Set(store.items.map((item) => item.id));
    store.items.push(...items.filter((item) => !present.has(item.id)));
  });
}

function updateItem(id, changes) {
  return update((store) => {
    const item = store.items.find((i) => i.id === id);
    if (item) Object.assign(item, changes);
    return item || null;
  });
}

// Replaces everything (used when opening a saved canvas).
function replaceAll(items) {
  return enqueue(() => writeStore({ items: Array.isArray(items) ? items : [] }));
}

// A linked item in the same shape as a file record (electron/files.js), so
// the renderer treats both alike. `linked: true` marks it; `path` is its id.
function toRecord(item) {
  const title = item.metadata?.title || item.url || 'Untitled';
  const ext = { image: 'Image', video: 'Video', audio: 'Audio', markdown: 'Text', pdf: 'PDF', link: 'Link' }[item.type] || '';
  return {
    id: item.id,
    path: item.id,
    linked: true,
    type: item.type,
    filename: title,
    folder: LINKED_FOLDER,
    relPath: title,
    src: item.type === 'link' ? item.url : (item.fileUrl || item.url),
    url: item.url,
    source: item.source,
    technical: { format: ext, source: item.source },
    metadata: { ...item.metadata },
    ...(item.type === 'markdown' ? { markdown: item.text || '' } : {}),
  };
}

module.exports = {
  LINKED_FOLDER, isLinkedId, listItems, addItems, removeItems, restoreItems, updateItem, replaceAll, toRecord, readStore,
};
