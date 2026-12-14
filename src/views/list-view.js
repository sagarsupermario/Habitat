// List view: one row per file — a square preview on the left, title,
// author · date, medium · location and a short description on the right —
// organised into an outline of groups you create, nest and reorder.
//
//   Groups      start as one per folder (first visit); "+ Group" at the end of
//               the list, or double-click empty space, makes another.
//               Double-click a heading to rename it; the chevron collapses it.
//               Clearing the name, or selecting it and pressing Delete,
//               removes the group — its contents move up a level. Files are
//               never touched; groups only exist inside Habitat.
//   Ungrouped   files in no group (e.g. new ones), shown first when there are any.
//   Dragging    rows: a line shows where it'll land; drop on a heading to put
//               it in that group. Headings: drop on another heading's middle
//               to nest, near its top/bottom edge to reorder; drop at a
//               column's left edge to move back up to the top level. A column
//               heading's left/right edge places the group as a column beside it.
//   Columns     each top-level group (and Ungrouped) is a column, side by side.
//
// Saved as state.layout.list:
//   { initialized, groups: [{ id, name, collapsed, files: [path], groups: [...] }] }
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { state } from '../data/state.js';
import { el, createIcon, createIconButton, createTextButton } from '../ui/util.js';
import { linkPreview } from '../data/links.js';
import { displayTitle, authorAndDate } from '../data/metadata.js';
import { applyCardColor } from '../cards/card-colors.js';
import { openFocus } from '../focus/focus.js';
import { showCardImage } from '../cards/card-image.js';
import { layers, makeKeyboardReachable, applyFilters, autoPanWhileDragging, refreshMinimapGlyph, WORLD, DRAG_THRESHOLD_PX } from '../canvas.js';
import { saveLayoutParts } from '../data/persist.js';
import { toggleSelected } from '../selection/selection.js';

const LIST_TOP = 68; // clears the toolbar at 100% zoom
const LIST_MARGIN_LEFT = 100; // clears the left toolbar at 100% zoom
// Columns grow rightwards from where the old single column started, so saved
// List cameras still land on the first column. Leaves room for ~13 columns.
// (A function: WORLD isn't readable while modules load.)
const listLeft = () => WORLD.width / 2 - 360;
// How close (screen px) to a column's left edge a dropped group must be to
// move back up to the top level.
const LEFT_EDGE_ZONE = 24;

let active = false;
let selectedGroupId = null;
let dropLine = null;

// ---- Model -------------------------------------------------------------------------

function list() {
  return state.layout.list;
}

function save() {
  saveLayoutParts({ list: list() });
}

function newId() {
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function makeGroup(name, files = []) {
  return { id: newId(), name, collapsed: false, files, groups: [] };
}

// First visit: one group per workspace folder, in folder-then-name order.
function ensureInitialized() {
  if (list().initialized) return;
  list().groups = state.workspace.folders
    .map((folder) => makeGroup(folder.name, state.workspace.files.filter((f) => f.folder === folder.path).map((f) => f.path)))
    .filter((group) => group.files.length > 0);
  list().initialized = true;
  save();
}

// → { group, siblings (the array it's in), parent (group or null) }
function findGroup(id, groups = list().groups, parent = null) {
  for (const group of groups) {
    if (group.id === id) return { group, siblings: groups, parent };
    const found = findGroup(id, group.groups, group);
    if (found) return found;
  }
  return null;
}

function isInside(groupId, ancestorId) {
  const ancestor = findGroup(ancestorId);
  return Boolean(ancestor && findGroup(groupId, ancestor.group.groups));
}

function topLevelAncestor(groupId) {
  let found = findGroup(groupId);
  while (found?.parent) found = findGroup(found.parent.id);
  return found?.group || null;
}

function removeFileEverywhere(path, groups = list().groups) {
  for (const group of groups) {
    group.files = group.files.filter((p) => p !== path);
    removeFileEverywhere(path, group.groups);
  }
}

function allGroupedPaths(groups = list().groups, into = new Set()) {
  for (const group of groups) {
    group.files.forEach((p) => into.add(p));
    allGroupedPaths(group.groups, into);
  }
  return into;
}

// Its rows and sub-groups move up into its parent (or out to Ungrouped / the
// top level). Files themselves are never touched.
function deleteGroup(id) {
  const found = findGroup(id);
  if (!found) return;
  const { group, siblings, parent } = found;
  siblings.splice(siblings.indexOf(group), 1, ...group.groups);
  if (parent) parent.files.push(...group.files);
  if (selectedGroupId === id) selectedGroupId = null;
  save();
  render();
}

function addGroup() {
  const group = makeGroup('New group');
  list().groups.push(group);
  save();
  render();
  const name = layers.list.querySelector(`[data-group-id="${group.id}"] .list-group__name`);
  if (name) editGroupName(name, group, { isNew: true });
}

// ---- Rows --------------------------------------------------------------------------

// Plain text of a note's opening, for its preview tile. DOMParser documents
// are inert — nothing in them loads or runs.
// A leading heading that repeats the title is skipped (it's right beside it).
function notePlainText(file) {
  const html = DOMPurify.sanitize(marked.parse((file.markdown || '').slice(0, 600)));
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  const first = body.firstElementChild;
  if (first && /^H[1-6]$/.test(first.tagName) && first.textContent.trim() === displayTitle(file).trim()) first.remove();
  return body.textContent.replace(/\s+/g, ' ').trim();
}

// Also used, smaller, by Search's results (search.js).
export function buildPreview(file) {
  const tile = el('div', `list-preview list-preview--${file.type}`);
  if (file.type === 'image') {
    const img = document.createElement('img');
    showCardImage(img, file);
    img.alt = '';
    img.draggable = false;
    tile.appendChild(img);
  } else if (file.type === 'video') {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'metadata';
    video.src = `${file.src}#t=0.1`; // a still first frame
    tile.appendChild(video);
  } else if (file.type === 'audio') {
    // The card's colour, with a working play button.
    applyCardColor(tile, file);
    const audio = document.createElement('audio');
    audio.src = file.src;
    audio.preload = 'none';
    const play = createIconButton('media-control-button media-play-button', 'play_arrow', 'Play');
    const icon = play.querySelector('.material-symbols-rounded');
    play.addEventListener('click', (event) => {
      event.stopPropagation();
      if (audio.paused) audio.play(); else audio.pause();
    });
    audio.addEventListener('play', () => { icon.textContent = 'pause'; });
    audio.addEventListener('pause', () => { icon.textContent = 'play_arrow'; });
    tile.append(audio, play);
  } else if (file.type === 'pdf') {
    // Its first page, if drawn (see pdf.js); otherwise a PDF icon.
    if (file.thumb) {
      const img = document.createElement('img');
      img.src = file.thumb;
      img.alt = '';
      img.draggable = false;
      tile.appendChild(img);
    } else {
      tile.appendChild(createIcon('picture_as_pdf', 'list-preview__icon'));
    }
  } else if (file.type === 'link') {
    // The page's preview image, or the link's colour with a link icon.
    applyCardColor(tile, file);
    tile.appendChild(createIcon('link', 'list-preview__icon'));
    linkPreview(file).then((preview) => {
      if (!preview.image) return;
      const img = document.createElement('img');
      img.src = preview.image;
      img.alt = '';
      img.draggable = false;
      img.addEventListener('load', () => tile.replaceChildren(img));
    });
  } else if (file.type === 'markdown') {
    // The note's colour band, then its first lines.
    applyCardColor(tile, file);
    tile.appendChild(el('div', 'list-preview__band'));
    tile.appendChild(el('div', 'list-preview__text', notePlainText(file)));
  }
  return tile;
}

function buildRow(file) {
  const row = el('div', 'list-row');
  row.dataset.fileId = file.id;
  row.dataset.path = file.path;
  row.appendChild(buildPreview(file));

  const details = el('div', 'list-row__details');
  details.appendChild(el('div', 'list-row__title', displayTitle(file)));
  const m = file.metadata || {};
  const lines = [authorAndDate(file), [m.medium, m.location].filter(Boolean).join(' · ')];
  lines.filter(Boolean).forEach((line) => details.appendChild(el('div', 'list-row__meta', line)));
  if (m.description) details.appendChild(el('div', 'list-row__description', m.description));
  // During an Organize preview: why the AI put it in this group.
  const reason = state.previewReasons?.get(file.path);
  if (reason) details.appendChild(el('div', 'list-row__reason', reason));
  row.appendChild(details);

  makeRowInteractive(row, file);
  return row;
}

// ---- Groups ------------------------------------------------------------------------

function countFiles(group, existing) {
  return group.files.filter((p) => existing.has(p)).length + group.groups.reduce((n, g) => n + countFiles(g, existing), 0);
}

function editGroupName(nameEl, group, { isNew = false } = {}) {
  const before = group.name;
  nameEl.contentEditable = 'true';
  nameEl.focus();
  const range = document.createRange();
  range.selectNodeContents(nameEl);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  let cancelled = false;
  const onKey = (event) => {
    event.stopPropagation(); // Delete/Backspace edit the text, not remove the group
    if (event.key === 'Enter') { event.preventDefault(); nameEl.blur(); }
    if (event.key === 'Escape') { cancelled = true; nameEl.blur(); }
  };
  nameEl.addEventListener('keydown', onKey);
  nameEl.addEventListener('blur', () => {
    nameEl.removeEventListener('keydown', onKey);
    nameEl.contentEditable = 'false';
    const name = cancelled ? before : nameEl.textContent.trim();
    if (!name) { deleteGroup(group.id); return; }
    group.name = name;
    nameEl.textContent = name;
    if (name !== before || isNew) save();
  }, { once: true });
}

function buildHeader({ group, count, ungrouped = false }) {
  const header = el('div', ungrouped ? 'list-group__header list-group__header--ungrouped' : 'list-group__header');
  if (!ungrouped) {
    header.dataset.groupId = group.id;
    const chevron = createIconButton('list-group__chevron', group.collapsed ? 'chevron_right' : 'expand_more', group.collapsed ? 'Expand' : 'Collapse');
    chevron.addEventListener('click', (event) => {
      event.stopPropagation();
      group.collapsed = !group.collapsed;
      save();
      render();
    });
    header.appendChild(chevron);
  }
  const name = el('span', 'list-group__name', ungrouped ? 'Ungrouped' : group.name);
  header.appendChild(name);
  header.appendChild(el('span', 'list-group__count', String(count)));
  if (!ungrouped) {
    header.classList.toggle('is-selected', group.id === selectedGroupId);
    name.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      if (!name.isContentEditable) editGroupName(name, group);
    });
    makeHeaderInteractive(header, group);
  }
  return header;
}

function buildGroup(group, byPath, existing) {
  const wrap = el('div', 'list-group');
  wrap.dataset.groupId = group.id;
  wrap.appendChild(buildHeader({ group, count: countFiles(group, existing) }));
  if (!group.collapsed) {
    const children = el('div', 'list-group__children');
    for (const path of group.files) {
      const file = byPath.get(path);
      if (file) children.appendChild(buildRow(file));
    }
    for (const sub of group.groups) children.appendChild(buildGroup(sub, byPath, existing));
    wrap.appendChild(children);
  }
  return wrap;
}

function render() {
  if (!active) return;
  const root = layers.list;
  root.innerHTML = '';
  root.style.left = `${listLeft()}px`;
  root.style.top = `${LIST_TOP}px`;

  const byPath = new Map(state.workspace.files.map((file) => [file.path, file]));
  const existing = new Set(byPath.keys());
  const grouped = allGroupedPaths();

  const ungrouped = state.workspace.files.filter((file) => !grouped.has(file.path));
  if (ungrouped.length > 0) {
    const section = el('div', 'list-group list-group--ungrouped');
    section.appendChild(buildHeader({ count: ungrouped.length, ungrouped: true }));
    const children = el('div', 'list-group__children');
    ungrouped.forEach((file) => children.appendChild(buildRow(file)));
    section.appendChild(children);
    root.appendChild(section);
  }
  for (const group of list().groups) root.appendChild(buildGroup(group, byPath, existing));

  root.appendChild(createTextButton('+ Group', addGroup));
  dropLine = el('div', 'list-drop-line');
  dropLine.hidden = true;
  root.appendChild(dropLine);
  applyFilters();
  refreshMinimapGlyph(); // its outline mirrors the list
}

// The list's shape, for the minimap: a column per top-level group (Ungrouped
// first, if any), with its row count and sub-groups.
function outline() {
  if (!list()?.groups) return [];
  const existing = new Set(state.workspace.files.map((f) => f.path));
  const grouped = allGroupedPaths();
  const ungrouped = state.workspace.files.filter((f) => !grouped.has(f.path)).length;
  const shape = (group) => ({
    rows: group.files.filter((p) => existing.has(p)).length,
    collapsed: group.collapsed,
    subgroups: group.groups.map((sub) => ({
      // A sub-group's own rows plus any deeper ones, shown as one level.
      rows: countFiles(sub, existing),
      collapsed: sub.collapsed,
    })),
  });
  return [
    ...(ungrouped ? [{ rows: ungrouped, collapsed: false, subgroups: [] }] : []),
    ...list().groups.map(shape),
  ];
}

// ---- Dragging ----------------------------------------------------------------------

// The drop line is positioned in the list's own (world) coordinates.
function showDropLineAt(element, after, { vertical = false } = {}) {
  const layerRect = layers.list.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  const zoom = layerRect.width / layers.list.offsetWidth;
  dropLine.hidden = false;
  dropLine.classList.toggle('is-vertical', vertical);
  if (vertical) {
    // Halfway into the gap beside the column.
    const gap = parseFloat(getComputedStyle(layers.list).columnGap) || 0;
    const x = (after ? rect.right - layerRect.left : rect.left - layerRect.left) / zoom + (after ? gap / 2 : -gap / 2);
    dropLine.style.left = `${x}px`;
    dropLine.style.top = `${(rect.top - layerRect.top) / zoom}px`;
    dropLine.style.width = '';
    dropLine.style.height = `${rect.height / zoom}px`;
    return;
  }
  dropLine.style.height = '';
  dropLine.style.top = `${((after ? rect.bottom : rect.top) - layerRect.top) / zoom}px`;
  dropLine.style.left = `${(rect.left - layerRect.left) / zoom}px`;
  dropLine.style.width = `${rect.width / zoom}px`;
}

function clearDropHints() {
  if (dropLine) dropLine.hidden = true;
  layers.list.querySelectorAll('.is-drop-target').forEach((node) => node.classList.remove('is-drop-target'));
}

// Shared press → threshold → drag → drop loop for rows and headings.
function startDrag(event, { node, findTarget, applyDrop, onClick }) {
  const start = { x: event.clientX, y: event.clientY };
  let dragging = false;
  let target = null;
  // Near the top/bottom edge the list scrolls, so far groups can be reached.
  const pan = autoPanWhileDragging((pointer) => {
    clearDropHints();
    target = findTarget({ clientX: pointer.x, clientY: pointer.y });
  });
  const move = (e) => {
    if (e.buttons === 0) { up(); return; }
    if (!dragging && Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
    dragging = true;
    pan.update(e);
    node.classList.add('is-dragging');
    clearDropHints();
    target = findTarget(e);
  };
  const up = () => {
    pan.stop();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    node.classList.remove('is-dragging');
    clearDropHints();
    if (!dragging) { onClick?.(); return; }
    if (target) {
      applyDrop(target);
      save();
      render();
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function hitAt(e, selector) {
  return document.elementFromPoint(e.clientX, e.clientY)?.closest(selector) || null;
}

function makeRowInteractive(row, file) {
  makeKeyboardReachable(row, file);
  // Two-finger click (or Control-click) selects, as on cards.
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    toggleSelected(file.id);
  });
  row.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button')) return;
    if (event.shiftKey || event.metaKey) { toggleSelected(file.id); return; } // select, don't open
    startDrag(event, {
      node: row,
      onClick: () => openFocus(file),
      // Over a row: before/after it. Over a heading: into that group (end).
      findTarget: (e) => {
        const overRow = hitAt(e, '.list-layer .list-row');
        if (overRow && overRow !== row) {
          const rect = overRow.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          showDropLineAt(overRow, after);
          const groupId = overRow.closest('.list-group')?.dataset.groupId || null;
          return { kind: 'beside-row', groupId, path: overRow.dataset.path, after };
        }
        const overHeader = hitAt(e, '.list-layer .list-group__header');
        if (overHeader) {
          overHeader.classList.add('is-drop-target');
          return { kind: 'into-group', groupId: overHeader.dataset.groupId || null };
        }
        return null;
      },
      applyDrop: (target) => {
        removeFileEverywhere(file.path);
        if (!target.groupId) return; // dropped among Ungrouped
        const { group } = findGroup(target.groupId) || {};
        if (!group) return;
        if (target.kind === 'into-group') { group.files.push(file.path); return; }
        const index = group.files.indexOf(target.path);
        group.files.splice(index < 0 ? group.files.length : index + (target.after ? 1 : 0), 0, file.path);
      },
    });
  });
}

function makeHeaderInteractive(header, group) {
  header.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button') || event.target.isContentEditable) return;
    event.stopPropagation();
    startDrag(event, {
      node: header.parentElement,
      onClick: () => {
        selectedGroupId = group.id;
        layers.list.querySelectorAll('.list-group__header').forEach((h) => h.classList.toggle('is-selected', h.dataset.groupId === group.id));
      },
      // Middle of another heading: nest inside it. Near its top/bottom edge:
      // before/after it. At the column's left edge: up to the top level.
      findTarget: (e) => {
        const over = hitAt(e, '.list-layer .list-group__header[data-group-id]');
        if (!over) return null;
        const targetId = over.dataset.groupId;
        if (targetId === group.id || isInside(targetId, group.id)) return null;
        const rect = over.getBoundingClientRect();
        // A column's heading: its left/right quarter places the group as a
        // column beside it; the middle nests.
        if (over.parentElement.parentElement === layers.list) {
          const across = (e.clientX - rect.left) / rect.width;
          if (across > 0.25 && across < 0.75) {
            over.classList.add('is-drop-target');
            return { mode: 'into', targetId };
          }
          showDropLineAt(over.parentElement, across >= 0.75, { vertical: true });
          return { mode: across >= 0.75 ? 'after' : 'before', targetId };
        }
        const zone = (e.clientY - rect.top) / rect.height;
        const column = over.closest('.list-layer > .list-group');
        const atLeftEdge = e.clientX < column.getBoundingClientRect().left + LEFT_EDGE_ZONE;
        if (atLeftEdge) {
          const top = topLevelAncestor(targetId);
          if (!top || top.id === group.id) return null;
          showDropLineAt(layers.list.querySelector(`.list-group[data-group-id="${top.id}"]`), false, { vertical: true });
          return { mode: 'before', targetId: top.id };
        }
        if (zone > 0.25 && zone < 0.75) {
          over.classList.add('is-drop-target');
          return { mode: 'into', targetId };
        }
        showDropLineAt(over.parentElement, zone >= 0.75);
        return { mode: zone >= 0.75 ? 'after' : 'before', targetId };
      },
      applyDrop: ({ mode, targetId }) => {
        const moving = findGroup(group.id);
        moving.siblings.splice(moving.siblings.indexOf(group), 1);
        const target = findGroup(targetId);
        if (!target) { list().groups.push(group); return; }
        if (mode === 'into') {
          target.group.groups.push(group);
          target.group.collapsed = false;
          return;
        }
        const index = target.siblings.indexOf(target.group) + (mode === 'after' ? 1 : 0);
        target.siblings.splice(index, 0, group);
      },
    });
  });
}

// Delete/Backspace removes the selected group (when not typing).
document.addEventListener('keydown', (event) => {
  if (!active || !selectedGroupId || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
  if (document.activeElement?.isContentEditable || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  event.preventDefault();
  deleteGroup(selectedGroupId);
});
document.addEventListener('pointerdown', (event) => {
  if (selectedGroupId && !event.target.closest('.list-group__header')) {
    selectedGroupId = null;
    layers.list?.querySelectorAll('.list-group__header.is-selected').forEach((h) => h.classList.remove('is-selected'));
  }
});

// ---- The view ----------------------------------------------------------------------

export default {
  id: 'list',
  label: 'List',
  icon: 'view_list',
  shortcut: '4',
  usesCards: false,

  enter() {
    active = true;
    ensureInitialized();
    render();
  },

  leave() {
    active = false;
    selectedGroupId = null;
    layers.list.querySelectorAll('audio').forEach((audio) => audio.pause());
  },

  render,
  outline,

  onFileChanged() {
    render();
  },

  onEmptyDoubleClick() {
    addGroup();
  },

  // First visit: the first columns, from the left, at 100%.
  firstCamera() {
    return { x: LIST_MARGIN_LEFT - listLeft(), y: 0, zoom: 1 };
  },
};
