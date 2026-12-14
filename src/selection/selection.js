// What's selected: cards (by file id) and annotations — notes, strokes,
// arrows, frames (by their ids, e.g. "note:…"). Selecting never opens anything:
//   Shift-click, ⌘-click or a two-finger click   toggles one card (or List row)
//   dragging on empty canvas                     lasso (lasso.js)
//   ⌘A                                           everything shown (filters respected)
//   Escape, or a click on empty canvas           clears it
// Selected cards move together and share the selection bar's actions
// (selection-bar.js). The selection is session-only.
import { state } from '../data/state.js';
import { annotationExists, isAnnotationId } from '../annotations/index.js';

const selected = new Set();
const listeners = [];

export function isSelected(id) {
  return selected.has(id);
}

export function selectedIds() {
  return [...selected];
}

// The selected file records, in workspace order.
export function selectedFiles() {
  return state.workspace.files.filter((file) => selected.has(file.id));
}

export function selectionSize() {
  return selected.size;
}

export function onSelectionChange(listener) {
  listeners.push(listener);
}

function changed() {
  paintSelection();
  listeners.forEach((listener) => listener());
}

export function setSelection(ids) {
  selected.clear();
  ids.forEach((id) => selected.add(id));
  changed();
}

export function toggleSelected(id) {
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  changed();
}

export function clearSelection() {
  if (!selected.size) return;
  selected.clear();
  changed();
}

// Selected annotation ids, in the order they were selected.
export function selectedAnnotationIds() {
  return [...selected].filter(isAnnotationId);
}

// After the workspace is re-read, or annotations change: forget what's gone.
export function pruneSelection() {
  const present = new Set(state.workspace.files.map((file) => file.id));
  let removed = false;
  for (const id of selected) {
    const exists = isAnnotationId(id) ? annotationExists(id) : present.has(id);
    if (!exists) { selected.delete(id); removed = true; }
  }
  if (removed) changed();
}

// Marks selected cards, List rows and annotations (.is-selected). Called
// after anything rebuilds them (canvas.js applyFilters runs after every render).
export function paintSelection() {
  for (const node of document.querySelectorAll('.card-layer .file-card-wrapper, .list-layer .list-row')) {
    node.classList.toggle('is-selected', selected.has(node.dataset.fileId));
  }
  for (const node of document.querySelectorAll('[data-annotation-id]')) {
    node.classList.toggle('is-selected', selected.has(node.dataset.annotationId));
  }
}
