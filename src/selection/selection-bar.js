// The selection bar: a small floating bar just above whatever is selected
// (below it if there's no room). It follows the cards as you pan, zoom or drag.
//   "3 selected" · Connect · Frame · ●●●●●●● · Tag · Move to… · Copy · Delete · ×
// Each control shows only when it applies: Connect for 2+ cards or notes,
// Frame on the Canvas view, colour swatches (like the pen dock's) for sticky
// notes, drawings and coloured cards (notes, audio, links), Tag / Move to… /
// Copy when files are selected. Tag opens a panel that adds or removes a tag
// on every selected file.
import { el, createIconButton, pluralize } from '../ui/util.js';
import { createChip, createTagChip } from '../ui/chip.js';
import { state } from '../data/state.js';
import { activeView, onViewChange } from '../views/index.js';
import { toggleAnchoredPanel } from '../panels/panel.js';
import { tagsOf } from '../data/metadata.js';
import { selectedFiles, selectedIds, selectedAnnotationIds, selectionSize, onSelectionChange, clearSelection } from './selection.js';
import { addTag, removeTag, deleteSelection, moveFilesTo, copyFiles } from './file-actions.js';
import { arrows, frames, notes, ink, kindOf, saveAnnotations, annotations } from '../annotations/index.js';
import { paletteColor, cardColorName, currentColorName, PALETTE_NAMES } from '../cards/card-colors.js';
import { saveLayoutParts } from '../data/persist.js';
import { refreshCard } from '../canvas.js';

const GAP = 12; // --space-2: between the bar and the selection, and from the window edges
const TOP_CLEARANCE = 56; // keeps it below the top toolbar row

let bar = null;
let countLabel = null;
let buttons = {};
let swatches = null;
let frame = 0;

function actionButton(icon, label, onClick) {
  const button = createIconButton('selection-bar__button', icon, label);
  button.title = label;
  button.addEventListener('click', () => onClick(button));
  return button;
}

function build() {
  bar = el('div', 'selection-bar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Selection');
  bar.hidden = true;
  countLabel = el('span', 'selection-bar__count');
  buttons = {
    connect: actionButton('arrow_right_alt', 'Connect with arrows', () => arrows.connect(selectedIds().filter(arrows.connectable))),
    frame: actionButton('crop_free', 'Frame', () => frames.frameAround(selectedIds().filter((id) => kindOf(id) !== 'arrow' && kindOf(id) !== 'frame'))),
    tag: actionButton('sell', 'Tag', (button) => toggleAnchoredPanel(button, buildTagPanel)),
    move: actionButton('drive_file_move', 'Move to…', () => moveFilesTo(selectedFiles())),
    copy: actionButton('content_copy', 'Copy (⌘C)', () => copyFiles(selectedFiles())),
    delete: actionButton('delete', 'Delete (⌫)', () => deleteSelection()),
  };
  swatches = buildSwatches();
  const { connect, frame: frameButton, ...rest } = buttons;
  bar.append(countLabel, connect, frameButton, swatches, ...Object.values(rest), el('span', 'selection-bar__divider'), actionButton('close', 'Clear selection (Esc)', clearSelection));
  // Presses on the bar never start a lasso or a pan underneath it.
  bar.addEventListener('pointerdown', (event) => event.stopPropagation());
  document.body.appendChild(bar);
  onViewChange(update); // Frame is Canvas-only
}

// Screen rectangle around the selected cards (or List rows) and annotations that are drawn.
function selectionBounds() {
  const ids = new Set(selectedIds());
  const selector = `${activeView().usesCards ? '.card-layer .file-card-wrapper' : '.list-layer .list-row'}, [data-annotation-id].is-selected`;
  let bounds = null;
  for (const node of document.querySelectorAll(selector)) {
    if (!ids.has(node.dataset.fileId || node.dataset.annotationId)) continue;
    const r = node.getBoundingClientRect();
    if (!r.width) continue;
    bounds = bounds
      ? { left: Math.min(bounds.left, r.left), top: Math.min(bounds.top, r.top), right: Math.max(bounds.right, r.right), bottom: Math.max(bounds.bottom, r.bottom) }
      : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }
  return bounds;
}

// Re-placed every frame while shown — cheap, and it keeps up with drags,
// pans, zooms and view changes without hooking each one.
function place() {
  frame = requestAnimationFrame(place);
  const focusOpen = !document.getElementById('focus-overlay').hidden;
  const bounds = selectionBounds();
  bar.classList.toggle('is-hidden', focusOpen || Boolean(state.previewReasons));
  const width = bar.offsetWidth;
  const height = bar.offsetHeight;
  let left;
  let top;
  if (bounds) {
    left = (bounds.left + bounds.right) / 2 - width / 2;
    top = bounds.top - height - GAP;
    if (top < TOP_CLEARANCE) top = bounds.bottom + GAP; // no room above
  } else {
    left = window.innerWidth / 2 - width / 2; // all off screen: top centre
    top = TOP_CLEARANCE;
  }
  bar.style.left = `${Math.round(Math.min(Math.max(GAP, left), window.innerWidth - width - GAP))}px`;
  bar.style.top = `${Math.round(Math.min(Math.max(TOP_CLEARANCE, top), window.innerHeight - height - GAP))}px`;
}

function update() {
  if (!bar) build();
  const count = selectionSize();
  countLabel.textContent = `${count} selected`;
  // Which actions apply to this selection.
  const ids = selectedIds();
  const files = selectedFiles().length;
  const kinds = new Set(selectedAnnotationIds().map(kindOf));
  const onCanvas = activeView().id === 'canvas';
  buttons.connect.hidden = ids.filter(arrows.connectable).length < 2;
  buttons.frame.hidden = !onCanvas || !(files || kinds.has('note') || kinds.has('stroke'));
  const coloured = colourTargets();
  swatches.hidden = !coloured.any;
  if (coloured.any) syncSwatches(coloured);
  buttons.tag.hidden = buttons.move.hidden = buttons.copy.hidden = !files;
  if (count && bar.hidden) {
    bar.hidden = false;
    place();
  } else if (!count && !bar.hidden) {
    bar.hidden = true;
    cancelAnimationFrame(frame);
  }
}

onSelectionChange(update);

// ---- Tag panel ---------------------------------------------------------------------

// Tags on the selection as chips (× removes from all; "2 of 3" when only
// some have it), an input to add one to all, and the workspace's other tags
// to add with a click.
function buildTagPanel() {
  const root = el('div', 'panel tag-panel');
  const heading = el('h2', 'panel-heading');
  const input = el('input', 'field-input');
  input.placeholder = 'Add a tag to all — Enter';
  input.spellcheck = false;
  const onSelection = el('div', 'chip-row');
  const othersLabel = el('div', 'ui-label', 'Other tags');
  const others = el('div', 'chip-row');
  root.append(heading, input, onSelection, othersLabel, others);

  const render = () => {
    const files = selectedFiles();
    heading.textContent = `Tags · ${pluralize(files.length, 'file')}`;
    const counts = new Map(); // lower-case tag → { tag, count }
    for (const file of files) {
      for (const tag of tagsOf(file.metadata)) {
        const entry = counts.get(tag.toLowerCase()) || { tag, count: 0 };
        entry.count += 1;
        counts.set(tag.toLowerCase(), entry);
      }
    }
    onSelection.innerHTML = '';
    for (const { tag, count } of counts.values()) {
      onSelection.appendChild(createTagChip(tag, {
        detail: count < files.length ? `${count} of ${files.length}` : '',
        removeLabel: `Remove ${tag} from all`,
        onRemove: async () => { await removeTag(selectedFiles(), tag); render(); },
      }));
    }
    if (!counts.size) onSelection.appendChild(el('span', 'ui-label', 'No tags yet'));

    const rest = new Map();
    for (const file of state.workspace.files) {
      for (const tag of tagsOf(file.metadata)) if (!counts.has(tag.toLowerCase())) rest.set(tag.toLowerCase(), tag);
    }
    others.innerHTML = '';
    for (const tag of [...rest.values()].sort((a, b) => a.localeCompare(b))) {
      others.appendChild(createChip(tag, {
        icon: 'add',
        onClick: async () => { await addTag(selectedFiles(), tag); render(); },
      }));
    }
    othersLabel.hidden = others.hidden = rest.size === 0;
  };

  input.addEventListener('keydown', async (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const tags = input.value.split(',').map((t) => t.trim()).filter(Boolean);
    input.value = '';
    for (const tag of tags) await addTag(selectedFiles(), tag);
    render();
  });

  render();
  requestAnimationFrame(() => input.focus());
  return root;
}

// ---- Colour swatches (sticky notes, drawings, coloured cards) ----------------------------

// Cards with a colour of their own: notes (their headline band), audio and links.
const COLOURED_TYPES = new Set(['markdown', 'audio', 'link']);

// What a colour would apply to in this selection.
function colourTargets() {
  const ids = selectedAnnotationIds();
  const notes = ids.filter((id) => kindOf(id) === 'note');
  const strokes = ids.filter((id) => kindOf(id) === 'stroke');
  const cards = selectedFiles().filter((f) => COLOURED_TYPES.has(f.type));
  return { notes, strokes, cards, any: Boolean(notes.length || strokes.length || cards.length) };
}

// Exactly the pen dock's swatches: dark grey (drawings only) and the six card colours.
function buildSwatches() {
  const row = el('div', 'selection-bar__swatches');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Colour');
  for (const name of ['ink', ...PALETTE_NAMES]) {
    const swatch = el('button', 'ink-dock__swatch');
    swatch.type = 'button';
    swatch.dataset.color = name;
    swatch.title = name === 'ink' ? 'Dark grey' : name.charAt(0).toUpperCase() + name.slice(1);
    swatch.setAttribute('aria-label', swatch.title);
    swatch.style.setProperty('--swatch', paletteColor(name).background);
    swatch.addEventListener('click', () => applyColour(name));
    row.appendChild(swatch);
  }
  return row;
}

// Rings the colour everything selected already shares; dark grey only for drawings.
function syncSwatches({ notes, strokes, cards }) {
  const all = annotations();
  const current = new Set([
    ...notes.map((id) => currentColorName(all.notes.find((n) => n.id === id)?.color)),
    ...strokes.map((id) => currentColorName(all.strokes.find((x) => x.id === id)?.color)),
    ...cards.map((f) => cardColorName(f)),
  ]);
  const onlyDrawings = !notes.length && !cards.length;
  for (const swatch of swatches.children) {
    swatch.hidden = swatch.dataset.color === 'ink' && !onlyDrawings && !strokes.length;
    swatch.classList.toggle('is-active', current.size === 1 && current.has(swatch.dataset.color));
    swatch.setAttribute('aria-pressed', String(swatch.classList.contains('is-active')));
  }
}

function applyColour(name) {
  const { notes: noteIds, strokes, cards } = colourTargets();
  // Cards and notes take the six colours; dark grey is for drawings only.
  const forCards = name !== 'ink';
  const changedNotes = forCards && notes.setColor(noteIds, name);
  const changedStrokes = ink.setColor(strokes, name);
  if (changedNotes || changedStrokes) saveAnnotations();
  if (forCards && cards.length) {
    state.layout.colors ||= {};
    cards.forEach((f) => { state.layout.colors[f.path] = name; });
    saveLayoutParts({ colors: state.layout.colors }); // same moment as the notes' save → one undo step
    cards.forEach((f) => refreshCard(f));
  }
  syncSwatches(colourTargets());
}
