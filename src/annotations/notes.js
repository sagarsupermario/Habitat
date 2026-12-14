// Sticky notes (Canvas view): a box in one of the card colours with text in
// Petrona. Made from the two-finger menu ("Add note here"); typing starts
// straight away, and a note left empty disappears.
//   click             select it (Shift / ⌘ / two-finger click: add to the selection)
//   drag              move it (with the rest of the selection)
//   double-click      edit the text — Escape or clicking away finishes
//   corner handle     resize
//   selection bar     Colour; Delete removes it
import { el } from '../ui/util.js';
import { layers, getCamera, startGroupDrag, addMoverProvider, isSpacePanning, clamp, WORLD } from '../canvas.js';
import { paletteColor, PALETTE_NAMES } from '../cards/card-colors.js';
import { isSelected, setSelection, toggleSelected, paintSelection } from '../selection/selection.js';
import { annotations, newId, saveAnnotations, removeAnnotations } from './index.js';

const SIZE = { w: 240, h: 180 }; // screen px when made — a note looks the same size at any zoom
const MIN = { w: 120, h: 72 };
let nextColor = 0; // new notes cycle through the palette

const nodeFor = (id) => layers.notes.querySelector(`[data-annotation-id="${CSS.escape(id)}"]`);

function place(node, note) {
  node.style.left = `${note.x}px`;
  node.style.top = `${note.y}px`;
  node.style.width = `${note.w}px`;
  node.style.height = `${note.h}px`;
}

function paint(node, note) {
  const { background, ink } = paletteColor(note.color);
  node.style.setProperty('--card-color', background);
  node.style.setProperty('--card-ink', ink);
}

// Double-click (or a brand-new note): type in place.
function edit(node, note, { isNew = false } = {}) {
  const text = node.querySelector('.note-card__text');
  text.contentEditable = 'plaintext-only';
  text.focus();
  const range = document.createRange();
  range.selectNodeContents(text);
  range.collapse(false); // caret at the end
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  const onKey = (event) => {
    event.stopPropagation(); // ⌫ edits the text, not deletes the note
    if (event.key === 'Escape') text.blur();
  };
  text.addEventListener('keydown', onKey);
  text.addEventListener('blur', () => {
    text.removeEventListener('keydown', onKey);
    text.contentEditable = 'false';
    const value = text.innerText.trim();
    if (!value) {
      if (isNew) { annotations().notes = annotations().notes.filter((n) => n !== note); node.remove(); }
      else removeAnnotations([note.id]);
      return;
    }
    if (value !== note.text) {
      note.text = value;
      saveAnnotations();
    }
  }, { once: true });
}

function startResize(event, node, note) {
  event.stopPropagation();
  const start = { x: event.clientX, y: event.clientY, w: note.w, h: note.h };
  const move = (e) => {
    const { zoom } = getCamera();
    note.w = Math.round(Math.max(MIN.w, start.w + (e.clientX - start.x) / zoom));
    note.h = Math.round(Math.max(MIN.h, start.h + (e.clientY - start.y) / zoom));
    place(node, note);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (note.w !== start.w || note.h !== start.h) saveAnnotations();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function build(note) {
  const node = el('div', 'note-card');
  node.dataset.annotationId = note.id;
  place(node, note);
  paint(node, note);
  const text = el('div', 'note-card__text', note.text);
  const handle = el('div', 'note-card__resize');
  node.append(text, handle);

  node.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || isSpacePanning() || text.isContentEditable) return;
    if (event.target === handle) { startResize(event, node, note); return; }
    startGroupDrag(event, note.id, {
      onClick: (e) => {
        if (e.shiftKey || e.metaKey) toggleSelected(note.id);
        else if (!isSelected(note.id)) setSelection([note.id]);
      },
    });
  });
  node.addEventListener('dblclick', (event) => {
    event.stopPropagation(); // not a new topic
    if (!text.isContentEditable) edit(node, note);
  });
  node.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleSelected(note.id);
  });
  return node;
}

export function render() {
  layers.notes.innerHTML = '';
  for (const note of annotations().notes) layers.notes.appendChild(build(note));
  paintSelection();
}

// A new note centred on `point` (world coordinates), ready to type into.
export function addNoteAt(point) {
  const { zoom } = getCamera();
  const w = Math.round(SIZE.w / zoom);
  const h = Math.round(SIZE.h / zoom);
  const note = {
    id: newId('note'),
    x: Math.round(clamp(point.x - w / 2, 0, WORLD.width - w)),
    y: Math.round(clamp(point.y - h / 2, 0, WORLD.height - h)),
    w,
    h,
    color: PALETTE_NAMES[nextColor++ % PALETTE_NAMES.length],
    text: '',
  };
  annotations().notes.push(note); // saved once it has text (see edit)
  const node = build(note);
  layers.notes.appendChild(node);
  edit(node, note, { isNew: true });
}

export function setColor(ids, color) {
  const wanted = new Set(ids);
  let changed = false;
  for (const note of annotations().notes) {
    if (!wanted.has(note.id) || note.color === color) continue;
    note.color = color;
    const node = nodeFor(note.id);
    if (node) paint(node, note);
    changed = true;
  }
  return changed;
}

// Size and place in world coordinates (frames.js wraps them).
export function boundsOf(id) {
  const note = annotations().notes.find((n) => n.id === id);
  return note ? { left: note.x, top: note.y, right: note.x + note.w, bottom: note.y + note.h } : null;
}

export function init() {
  // Notes move with the selection, in the Canvas view.
  addMoverProvider((ids, view) => {
    if (view.id !== 'canvas') return [];
    const wanted = new Set(ids);
    return annotations().notes.filter((n) => wanted.has(n.id)).map((note) => {
      const node = nodeFor(note.id);
      const origin = { x: note.x, y: note.y };
      return {
        lift: () => node?.classList.add('is-dragging'),
        apply(dx, dy) {
          note.x = Math.round(clamp(origin.x + dx, 0, WORLD.width - note.w));
          note.y = Math.round(clamp(origin.y + dy, 0, WORLD.height - note.h));
          if (node) place(node, note);
        },
        commit() {
          node?.classList.remove('is-dragging');
          saveAnnotations();
        },
      };
    });
  });
}
