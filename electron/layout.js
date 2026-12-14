// How the canvas is arranged — stored in Habitat's app-data folder (never in
// your workspace folders). File paths are the keys, so a file moved or
// renamed outside Habitat simply gets a fresh spot.
//
//   {
//     positions:   { "/abs/path.jpg": { x, y } },          Canvas view card positions
//     currentView: "canvas" | "quad" | "line" | "list",   reopened on launch
//     cameras:     { canvas: { x, y, zoom }, quad: …, line: …, list: … },
//     topics:      [{ id, text, x, y }],                    Canvas view topic labels
//     boards: {
//       quad: { labels: { left, right, top, bottom }, positions: { path: { x, y } } },
//       line: { labels: { left, right },              positions: { path: { x, y } } },
//     },
//     list:        { initialized, groups: [{ id, name, collapsed, files: [path], groups: […] }] },
//     annotations: {                                         Canvas view, except arrows (every view)
//       notes:   [{ id, x, y, w, h, color, text }],
//       arrows:  [{ id, from, to, label }],                  from/to: a file path or a note id
//       strokes: [{ id, tool: 'pen'|'highlighter', color, width, points: [[x, y], …] }],
//       frames:  [{ id, name, x, y, w, h }],
//     },
//     comments:    { "/abs/path.jpg": [{ id, x, y, text }] },  pins on the open file; x, y are 0–1 of the media
//     sizes:       { "/abs/path.jpg": { w, h } },            a card resized from its corner (world px)
//     colors:      { "/abs/note.md": "pink" },               a card colour you picked (notes, audio, links)
//   }
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

// Everything except `positions` is saved whole, one top-level key at a time.
const PART_KEYS = ['currentView', 'cameras', 'topics', 'boards', 'list', 'annotations', 'comments', 'sizes', 'colors'];

function layoutPath() {
  return path.join(app.getPath('userData'), 'layout.json');
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = (n) => typeof n === 'number' && Number.isFinite(n);

// Every annotation kind present, as a list.
function emptyAnnotations(saved) {
  const out = {};
  for (const kind of ['notes', 'arrows', 'strokes', 'frames']) out[kind] = Array.isArray(saved?.[kind]) ? saved[kind] : [];
  return out;
}

async function readLayoutFile() {
  let parsed = {};
  try {
    parsed = JSON.parse(await fs.readFile(layoutPath(), 'utf8'));
  } catch {
    // first launch, or unreadable — start fresh
  }
  const layout = {
    positions: isObject(parsed.positions) ? parsed.positions : {},
    currentView: typeof parsed.currentView === 'string' ? parsed.currentView : 'canvas',
    cameras: isObject(parsed.cameras) ? parsed.cameras : {},
    topics: Array.isArray(parsed.topics) ? parsed.topics : [],
    boards: isObject(parsed.boards) ? parsed.boards : {},
    list: isObject(parsed.list) ? parsed.list : { initialized: false, groups: [] },
    annotations: emptyAnnotations(parsed.annotations),
    comments: isObject(parsed.comments) ? parsed.comments : {},
    sizes: isObject(parsed.sizes) ? parsed.sizes : {},
    colors: isObject(parsed.colors) ? parsed.colors : {},
  };
  // Older layouts kept a single `view` — that was the Canvas view's camera.
  if (isObject(parsed.view) && !layout.cameras.canvas) layout.cameras.canvas = parsed.view;
  return layout;
}

// Every read and write goes through one queue, so overlapping saves (a drag
// landing while the view is being saved) can't overwrite each other.
let queue = Promise.resolve();

function enqueue(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

function update(mutate) {
  return enqueue(async () => {
    const layout = await readLayoutFile();
    mutate(layout);
    await fs.mkdir(path.dirname(layoutPath()), { recursive: true });
    await fs.writeFile(layoutPath(), JSON.stringify(layout), 'utf8');
  });
}

function getLayout() {
  return enqueue(readLayoutFile);
}

// positions: { [filePath]: { x, y } } — merged into what's stored.
function savePositions(positions) {
  return update((layout) => {
    for (const [filePath, pos] of Object.entries(positions || {})) {
      if (pos && isNumber(pos.x) && isNumber(pos.y)) layout.positions[filePath] = { x: pos.x, y: pos.y };
    }
  });
}

// parts: any of PART_KEYS, each replacing what's stored under that key.
function saveLayoutParts(parts) {
  return update((layout) => {
    for (const key of PART_KEYS) {
      if (parts && key in parts) layout[key] = parts[key];
    }
  });
}

// Replaces the whole layout (used when opening a saved canvas).
function replaceLayout(next) {
  return update((current) => {
    current.positions = isObject(next?.positions) ? next.positions : {};
    for (const key of PART_KEYS) if (next && key in next) current[key] = next[key];
  });
}

module.exports = { getLayout, savePositions, saveLayoutParts, replaceLayout };
