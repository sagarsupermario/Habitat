// Undo / redo (⌘Z, ⇧⌘Z) for what you do on the canvas. Each entry is
// { label, undo(), redo() }; the toast names it ("Undo Move").
//
// Two kinds of change are recorded automatically:
//   layout     every tracked layout save (persist.js calls noteLayoutSave) —
//              moving cards, topics, List groups, chart boards, Organize's
//              Apply. Saves made in the same moment become one entry. The
//              entry restores the layout as it was before / after.
//   metadata   commitMetadata(files) after any field or tag edit — the
//              entry restores each file's fields as they were.
// File changes (Trash, Move to…, paste) record their own entries (file-actions.js).
//
// Text fields keep their own native undo: ⌘Z while typing is left alone.
// Nothing is undoable while an Organize preview is showing.
import { state } from './state.js';
import { renderCanvas, refreshCard, refreshMinimapGlyph } from '../canvas.js';
import { showToast } from '../ui/toast.js';

const LIMIT = 100;
const undoStack = [];
const redoStack = [];
let busy = false; // one undo/redo at a time (some wait on the disk)

export function record(entry) {
  undoStack.push(entry);
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
}

// True when `entry` is the next thing ⌘Z would undo (toasts offer "Undo").
export function isLatest(entry) {
  return undoStack[undoStack.length - 1] === entry;
}

async function step(from, to, method, verb) {
  if (busy || state.previewReasons) return;
  flushLayout(); // a save from this very moment counts as done first
  const entry = from.pop();
  if (!entry) return;
  busy = true;
  try {
    await entry[method]();
    to.push(entry);
    showToast({ lines: [{ text: `${verb} ${entry.label}`, className: 'toast__title toast__title--action' }] });
  } catch (error) {
    console.error(`Could not ${verb.toLowerCase()} ${entry.label}`, error);
    showToast({ lines: [{ text: `Couldn’t ${verb.toLowerCase()} ${entry.label}`, className: 'toast__title toast__title--action' }] });
  } finally {
    busy = false;
  }
}

export const undo = () => step(undoStack, redoStack, 'undo', 'Undo');
export const redo = () => step(redoStack, undoStack, 'redo', 'Redo');

const isTyping = () => {
  const node = document.activeElement;
  return node?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node?.tagName);
};

document.addEventListener('keydown', (event) => {
  if (!event.metaKey || event.altKey || event.ctrlKey || event.key.toLowerCase() !== 'z' || isTyping()) return;
  event.preventDefault();
  if (event.shiftKey) redo();
  else undo();
});

// ---- Layout -------------------------------------------------------------------------

// The parts of the layout an edit can change (cameras and the current view
// are where you're looking, not edits).
const TRACKED = ['positions', 'topics', 'boards', 'list', 'annotations', 'comments', 'sizes', 'colors'];
const LABELS = { positions: 'Move', boards: 'Move', topics: 'Topic change', list: 'List change', annotations: 'Annotation change', comments: 'Comment change', sizes: 'Resize', colors: 'Colour' };

const snapshotLayout = () => structuredClone(Object.fromEntries(TRACKED.map((key) => [key, state.layout[key]])));
let committed = null; // the layout as of the last recorded entry
let pending = null; // { label } while saves from this moment are being gathered

// The layout was just (re)read from disk, or replaced wholesale: start here.
export function resetLayoutBaseline() {
  pending = null;
  committed = snapshotLayout();
}

function flushLayout() {
  if (!pending) return;
  const { label } = pending;
  pending = null;
  const before = committed;
  const after = snapshotLayout();
  committed = after;
  const changed = TRACKED.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  if (!changed.length) return;
  record({
    label: label || LABELS[changed[0]],
    undo: () => applyLayout(before),
    redo: () => applyLayout(after),
  });
}

// persist.js calls this for every layout save. `label` names the entry
// (e.g. "Organize"); untracked saves (cards placed automatically) move the
// baseline without making an entry.
export function noteLayoutSave({ label, tracked = true } = {}) {
  if (!committed) resetLayoutBaseline();
  if (!tracked) {
    flushLayout();
    committed = snapshotLayout();
    return;
  }
  if (!pending) {
    pending = { label };
    setTimeout(flushLayout, 0);
  } else if (label) {
    pending.label = label;
  }
}

function applyLayout(snapshot) {
  const copy = structuredClone(snapshot);
  Object.assign(state.layout, copy);
  committed = snapshotLayout();
  window.habitat.savePositions(copy.positions);
  window.habitat.saveLayoutParts({ topics: copy.topics, boards: copy.boards, list: copy.list, annotations: copy.annotations, comments: copy.comments, sizes: copy.sizes, colors: copy.colors });
  renderCanvas();
  refreshMinimapGlyph();
}

// ---- Metadata -----------------------------------------------------------------------

const metadataBaseline = new Map(); // file id → its fields as last committed

export function resetMetadataBaseline() {
  metadataBaseline.clear();
  for (const file of state.workspace.files) metadataBaseline.set(file.id, structuredClone(file.metadata));
}

async function writeMetadata(changes) {
  for (const [id, metadata] of changes) {
    const file = state.workspace.files.find((f) => f.id === id);
    if (!file) continue;
    file.metadata = structuredClone(metadata);
    metadataBaseline.set(id, structuredClone(metadata));
    await window.habitat.updateMetadata(file.path, file.metadata);
    refreshCard(file);
  }
}

// After `files` had their fields changed in place (and saved): records one
// entry that puts them back.
export function commitMetadata(files, label = 'Edit') {
  const before = new Map();
  const after = new Map();
  for (const file of files) {
    const previous = metadataBaseline.get(file.id) || {};
    if (JSON.stringify(previous) === JSON.stringify(file.metadata)) continue;
    before.set(file.id, previous);
    after.set(file.id, structuredClone(file.metadata));
    metadataBaseline.set(file.id, structuredClone(file.metadata));
  }
  if (!before.size) return;
  record({ label, undo: () => writeMetadata(before), redo: () => writeMetadata(after) });
}
