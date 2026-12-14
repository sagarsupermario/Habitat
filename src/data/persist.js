// Every layout save goes through here. While an Organize preview is showing,
// saves are held back — the preview lives only in memory until Apply (which
// saves the whole layout) or Discard (which restores the snapshot).
//
// Each save is also noted in the undo history (history.js). Pass
// { tracked: false } for saves that aren't something you did — cards placed
// automatically, layout keys following a renamed file.
import { state } from './state.js';
import { noteLayoutSave } from './history.js';

let holding = false;

export function holdSaves(on) {
  holding = on;
}

export function savePositions(positions, options) {
  if (holding) return;
  window.habitat.savePositions(positions);
  noteLayoutSave(options);
}

export function saveLayoutParts(parts, options) {
  if (holding) return;
  window.habitat.saveLayoutParts(parts);
  // Where you're looking isn't an edit.
  if (Object.keys(parts).some((key) => key !== 'cameras' && key !== 'currentView')) noteLayoutSave(options);
}

// Writes the entire current layout (used by Apply, and by renames below).
export function saveWholeLayout(options) {
  const { positions, currentView, cameras, topics, boards, list, annotations, comments, sizes, colors } = state.layout;
  window.habitat.savePositions(positions);
  window.habitat.saveLayoutParts({ currentView, cameras, topics, boards, list, annotations, comments, sizes, colors });
  noteLayoutSave(options);
}

// Files that changed path (Move to…, saving a linked item, a restore that
// needed a new name) keep their place in every view: their layout entries
// move to the new path. mapping: Map(from → to)
export function renameLayoutKeys(mapping) {
  if (!mapping.size) return;
  const { layout } = state;
  const moveIn = (positions) => {
    for (const [from, to] of mapping) {
      if (positions?.[from]) { positions[to] = positions[from]; delete positions[from]; }
    }
  };
  moveIn(layout.positions);
  Object.values(layout.boards || {}).forEach((board) => moveIn(board.positions));
  const renameIn = (groups) => groups.forEach((group) => {
    group.files = group.files.map((p) => mapping.get(p) || p);
    renameIn(group.groups);
  });
  renameIn(layout.list?.groups || []);
  // Comments are kept by path; arrows point at paths.
  for (const [from, to] of mapping) {
    if (layout.comments?.[from]) { layout.comments[to] = layout.comments[from]; delete layout.comments[from]; }
    if (layout.sizes?.[from]) { layout.sizes[to] = layout.sizes[from]; delete layout.sizes[from]; }
    if (layout.colors?.[from]) { layout.colors[to] = layout.colors[from]; delete layout.colors[from]; }
  }
  for (const arrow of layout.annotations?.arrows || []) {
    arrow.from = mapping.get(arrow.from) || arrow.from;
    arrow.to = mapping.get(arrow.to) || arrow.to;
  }
  saveWholeLayout({ tracked: false });
}
