// What you can do to files from the canvas — each one undoable (history.js):
//   trashFiles       Delete/Backspace: local files → the Trash, linked items removed
//   moveFilesTo      "Move to…": local files → a folder you pick
//   copyFiles        ⌘C: the files (or, for linked items, their web addresses)
//                    on the clipboard, for Finder, Mail, Slack, Figma…
//   pasteFiles       ⌘V: files copied elsewhere, or an image (a screenshot,
//                    an image copied from a web page) → the first workspace
//                    folder, placed where you're looking
//   addTag / removeTag   on several files at once (the selection bar's Tag)
//   recordAdded      makes adding items (paste, links, Browse) undoable
// Files already in the workspace are never duplicated.
// The disk side is electron/file-ops.js.
import { state } from '../data/state.js';
import { loadWorkspace } from '../data/workspace.js';
import { placeNearView, centerOnCard, refreshCard } from '../canvas.js';
import { renameLayoutKeys } from '../data/persist.js';
import { record, isLatest, undo, commitMetadata } from '../data/history.js';
import { showToast, showBatchToast } from '../ui/toast.js';
import { tagsOf } from '../data/metadata.js';
import { pluralize } from '../ui/util.js';
import { matchesFilters, hasActiveFilters } from '../data/filters.js';
import { selectedFiles, selectedAnnotationIds, selectionSize, setSelection, clearSelection } from './selection.js';
import { removeAnnotations } from '../annotations/index.js';

const UNDO_HINT = 'Click to undo · ⌘Z';
const folderName = (p) => p.split('/').filter(Boolean).pop() || p;
const findFiles = (paths) => {
  const wanted = new Set(paths);
  return state.workspace.files.filter((file) => wanted.has(file.path));
};

// A toast for an undoable action; clicking it undoes, while it's still the latest.
function undoToast(entry, title, detail = UNDO_HINT) {
  showToast({
    lines: [{ text: title, className: 'toast__title toast__title--action' }, { text: detail, className: 'toast__detail' }],
    onClick: () => { if (isLatest(entry)) undo(); },
  });
}

// Files that came back under a new name keep their place in every view.
function followRenames(pairs) {
  renameLayoutKeys(new Map(pairs.filter((p) => p.from !== p.to).map((p) => [p.from, p.to])));
}

// ---- Trash -------------------------------------------------------------------------

async function trashFiles(files) {
  if (!files.length) return;
  const result = await window.habitat.trashFiles(files.map((f) => f.path));
  if (!result.trashed.length) {
    showToast({ lines: [{ text: 'Couldn’t move to Trash', className: 'toast__title toast__title--action' }, { text: result.failed[0]?.message, className: 'toast__detail' }] });
    return;
  }
  let token = result.token;
  let paths = result.trashed;
  const local = files.filter((f) => !f.linked && paths.includes(f.path)).length;
  const linked = paths.length - local;
  await loadWorkspace();

  const entry = {
    label: 'Delete',
    async undo() {
      const { restored } = await window.habitat.restoreTrashed(token);
      followRenames(restored);
      paths = restored.map((r) => r.to);
      await loadWorkspace();
      setSelection(paths);
    },
    async redo() {
      ({ token } = await window.habitat.trashFiles(paths));
      await loadWorkspace();
    },
  };
  record(entry);
  const parts = [local && `${pluralize(local, 'file')} moved to Trash`, linked && `${pluralize(linked, 'linked item')} removed`].filter(Boolean);
  undoToast(entry, parts.join(', '), result.failed.length ? `${result.failed.length} couldn’t be moved · ${UNDO_HINT}` : UNDO_HINT);
}

// ⌫ / Delete on the selection bar: files to the Trash, annotations removed.
export async function deleteSelection() {
  const annotationIds = selectedAnnotationIds();
  const files = selectedFiles();
  if (annotationIds.length) removeAnnotations(annotationIds);
  if (files.length) await trashFiles(files);
}

// ---- Move to… ----------------------------------------------------------------------

export async function moveFilesTo(files) {
  const local = files.filter((f) => !f.linked);
  if (!local.length) {
    showToast({ lines: [{ text: 'Linked items aren’t files yet', className: 'toast__title toast__title--action' }, { text: 'Save them first (Save → Save linked items…)', className: 'toast__detail' }] });
    return;
  }
  const result = await window.habitat.moveFiles(local.map((f) => f.path));
  if (result.canceled) return;
  if (!result.moved.length) {
    showToast({ lines: [{ text: 'Nothing moved', className: 'toast__title toast__title--action' }, { text: 'They’re already in that folder', className: 'toast__detail' }] });
    return;
  }
  const apply = async (pairs) => {
    followRenames(pairs);
    await loadWorkspace();
  };
  await apply(result.moved);
  if (result.inWorkspace) setSelection(result.moved.map((m) => m.to));

  const entry = {
    label: 'Move to folder',
    undo: async () => apply(await window.habitat.moveBack(result.token)),
    redo: async () => apply(await window.habitat.moveAgain(result.token)),
  };
  record(entry);
  const destination = folderName(result.moved[0].to.split('/').slice(0, -1).join('/'));
  undoToast(entry, `${pluralize(result.moved.length, 'file')} moved to ${destination}`,
    result.inWorkspace ? UNDO_HINT : `Outside your workspace, so no longer shown · ${UNDO_HINT}`);
}

// ---- Clipboard -----------------------------------------------------------------------

export async function copyFiles(files) {
  if (!files.length) return;
  const { kind, count } = await window.habitat.copyFiles(files.map((f) => f.path));
  if (kind === 'none') return;
  showToast({
    lines: [
      { text: kind === 'files' ? `${pluralize(count, 'file')} copied` : `${pluralize(count, 'link')} copied`, className: 'toast__title toast__title--action' },
      { text: kind === 'files' ? 'Paste into Finder, Mail, Slack, Figma…' : 'Linked items copy as their web addresses', className: 'toast__detail' },
    ],
  });
}

// Adding items is undoable: undo moves them to the Trash (or removes linked
// ones), redo brings them back.
export function recordAdded(paths, label = 'Add') {
  let current = paths;
  let token = null;
  record({
    label,
    async undo() {
      ({ token } = await window.habitat.trashFiles(current));
      await loadWorkspace();
    },
    async redo() {
      const { restored } = await window.habitat.restoreTrashed(token);
      followRenames(restored);
      current = restored.map((r) => r.to);
      await loadWorkspace();
    },
  });
}

export async function pasteFiles() {
  const result = await window.habitat.pasteFiles();
  if (result.status === 'empty') return;
  if (result.status === 'no-folder') {
    showToast({ lines: [{ text: 'Add a folder first', className: 'toast__title toast__title--action' }, { text: 'Pasted files are saved into your workspace', className: 'toast__detail' }] });
    return;
  }
  if (result.added.length) {
    placeNearView(result.added);
    await loadWorkspace();
    setSelection(result.added);
    recordAdded(result.added, 'Paste');
    const files = findFiles(result.added);
    showBatchToast({
      files,
      title: `${pluralize(result.added.length, 'file')} pasted`,
      detail: [folderName(files[0]?.folder || ''), result.existing.length && `${result.existing.length} already here`].filter(Boolean).join(' · '),
    });
    return;
  }
  if (result.existing.length) {
    setSelection(result.existing);
    centerOnCard(result.existing[0]);
    showToast({ lines: [{ text: 'Already in your workspace', className: 'toast__title toast__title--action' }, { text: 'Selected on the canvas', className: 'toast__detail' }] });
  }
}

// ---- Tags on several files -----------------------------------------------------------------

async function retag(files, change, label) {
  for (const file of files) {
    const next = change(tagsOf(file.metadata));
    if (next.length) file.metadata.tags = next.join(', ');
    else delete file.metadata.tags;
    await window.habitat.updateMetadata(file.path, file.metadata);
    refreshCard(file);
  }
  commitMetadata(files, label);
}

export function addTag(files, tag) {
  const lower = tag.toLowerCase();
  return retag(files, (tags) => (tags.some((t) => t.toLowerCase() === lower) ? tags : [...tags, tag]), 'Tag');
}

export function removeTag(files, tag) {
  const lower = tag.toLowerCase();
  return retag(files, (tags) => tags.filter((t) => t.toLowerCase() !== lower), 'Remove tag');
}

// ---- Keys ----------------------------------------------------------------------------

// The canvas has the keyboard: nothing open over it, no text being typed.
function canvasHasKeys() {
  const node = document.activeElement;
  return document.getElementById('focus-overlay').hidden
    && document.getElementById('anchored-panel').hidden
    && !state.previewReasons
    && !node?.isContentEditable
    && !['INPUT', 'TEXTAREA', 'SELECT'].includes(node?.tagName);
}

document.addEventListener('keydown', (event) => {
  if (!canvasHasKeys()) return;
  const key = event.key.toLowerCase();
  const command = event.metaKey && !event.ctrlKey && !event.altKey;

  if ((event.key === 'Delete' || event.key === 'Backspace') && !command && selectionSize()) {
    // A selected topic or List group handles its own Delete.
    if (document.querySelector('.topic-pill.is-selected, .list-group__header.is-selected')) return;
    event.preventDefault();
    deleteSelection();
  } else if (command && !event.shiftKey && key === 'c' && selectionSize() && window.getSelection().isCollapsed) {
    event.preventDefault();
    copyFiles(selectedFiles());
  } else if (command && !event.shiftKey && key === 'a') {
    // Everything shown — with filters on, just what matches.
    event.preventDefault();
    const filtering = hasActiveFilters();
    setSelection(state.workspace.files.filter((f) => !filtering || matchesFilters(f)).map((f) => f.id));
  } else if (event.key === 'Escape' && selectionSize()) {
    clearSelection();
  }
});
