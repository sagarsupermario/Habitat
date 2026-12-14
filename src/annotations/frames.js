// Frames (Canvas view): a named, faintly tinted area that carries whatever
// sits inside it. Made with Frame on the selection bar — it wraps the
// selected cards, notes and drawings — and named straight away.
//   drag its name        moves the frame and everything inside it
//   click its name       select it (⌫ removes the frame, not what's in it)
//   double-click name    rename
//   corner handle        resize
// "Inside" means a thing's centre is within the frame when the drag starts.
import { el } from '../ui/util.js';
import { state } from '../data/state.js';
import { layers, getCamera, startGroupDrag, addMoverProvider, isSpacePanning, canvasPosition, findCardElement, clamp, WORLD } from '../canvas.js';
import { isSelected, selectedIds, selectionSize, setSelection, toggleSelected, paintSelection } from '../selection/selection.js';
import { annotations, newId, saveAnnotations, kindOf } from './index.js';
import { boundsOf as noteBounds } from './notes.js';
import { boundsOf as strokeBounds } from './ink.js';

const PADDING = 48; // --space-6: room around what a new frame wraps (and for its name, top left)
const MIN = { w: 160, h: 120 };

const nodeFor = (id) => layers.frames.querySelector(`[data-annotation-id="${CSS.escape(id)}"]`);
// A frame's name lives in its own layer above the cards (.frame-label-layer).
const labelFor = (id) => layers.frameLabels.querySelector(`[data-frame-id="${CSS.escape(id)}"]`);

function place(node, frame) {
  node.style.left = `${frame.x}px`;
  node.style.top = `${frame.y}px`;
  node.style.width = `${frame.w}px`;
  node.style.height = `${frame.h}px`;
  const label = labelFor(frame.id);
  if (label) {
    label.style.setProperty('--frame-x', `${frame.x}px`);
    label.style.setProperty('--frame-y', `${frame.y}px`);
    label.style.setProperty('--frame-w', `${frame.w}px`);
  }
}

// World bounds of a card on the Canvas view.
function cardBounds(id) {
  const file = state.workspace.files.find((f) => f.id === id);
  const card = file && findCardElement(id);
  if (!card) return null;
  const pos = canvasPosition(file);
  return { left: pos.x, top: pos.y, right: pos.x + card.offsetWidth, bottom: pos.y + card.offsetHeight };
}

function boundsOf(id) {
  if (kindOf(id) === 'note') return noteBounds(id);
  if (kindOf(id) === 'stroke') return strokeBounds(id);
  if (kindOf(id) === 'frame') {
    const f = annotations().frames.find((x) => x.id === id);
    return f ? { left: f.x, top: f.y, right: f.x + f.w, bottom: f.y + f.h } : null;
  }
  return cardBounds(id);
}

// Everything whose centre is inside the frame (cards, notes, strokes, smaller frames).
function contents(frame) {
  const inside = (b) => {
    if (!b) return false;
    const cx = (b.left + b.right) / 2;
    const cy = (b.top + b.bottom) / 2;
    return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h;
  };
  const all = annotations();
  return [
    ...state.workspace.files.map((f) => f.id),
    ...all.notes.map((n) => n.id),
    ...all.strokes.map((s) => s.id),
    ...all.frames.filter((f) => f !== frame && f.w * f.h < frame.w * frame.h).map((f) => f.id),
  ].filter((id) => inside(boundsOf(id)));
}

function rename(frame) {
  const label = labelFor(frame.id);
  label.contentEditable = 'plaintext-only';
  label.focus();
  const range = document.createRange();
  range.selectNodeContents(label);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  let cancelled = false;
  const onKey = (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); label.blur(); }
    if (event.key === 'Escape') { cancelled = true; label.blur(); }
  };
  label.addEventListener('keydown', onKey);
  label.addEventListener('blur', () => {
    label.removeEventListener('keydown', onKey);
    label.contentEditable = 'false';
    const value = label.textContent.trim();
    if (!cancelled && value && value !== frame.name) {
      frame.name = value;
      saveAnnotations();
    }
    label.textContent = frame.name;
  }, { once: true });
}

function startResize(event, node, frame) {
  event.stopPropagation();
  const start = { x: event.clientX, y: event.clientY, w: frame.w, h: frame.h };
  const move = (e) => {
    const { zoom } = getCamera();
    frame.w = Math.round(Math.max(MIN.w, start.w + (e.clientX - start.x) / zoom));
    frame.h = Math.round(Math.max(MIN.h, start.h + (e.clientY - start.y) / zoom));
    place(node, frame);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (frame.w !== start.w || frame.h !== start.h) saveAnnotations();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function build(frame) {
  const node = el('div', 'frame');
  node.dataset.annotationId = frame.id;
  place(node, frame);
  const label = el('div', 'frame__label', frame.name);
  label.dataset.frameId = frame.id;
  layers.frameLabels.appendChild(label);
  const handle = el('div', 'frame__resize');
  node.append(handle);
  place(node, frame); // again, now its label exists

  label.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || isSpacePanning() || label.isContentEditable) return;
    // This frame (or the whole selection, if it's in one) plus what's inside each frame.
    const base = isSelected(frame.id) && selectionSize() > 1 ? selectedIds() : [frame.id];
    const ids = new Set(base);
    for (const id of base) {
      const f = kindOf(id) === 'frame' && annotations().frames.find((x) => x.id === id);
      if (f) contents(f).forEach((inner) => ids.add(inner));
    }
    startGroupDrag(event, frame.id, {
      ids: [...ids],
      onClick: (e) => {
        if (e.shiftKey || e.metaKey) toggleSelected(frame.id);
        else if (!isSelected(frame.id)) setSelection([frame.id]);
      },
    });
  });
  label.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    if (!label.isContentEditable) rename(frame);
  });
  label.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleSelected(frame.id);
  });
  handle.addEventListener('pointerdown', (event) => { if (event.button === 0) startResize(event, node, frame); });
  return node;
}

export function render() {
  layers.frames.innerHTML = '';
  layers.frameLabels.innerHTML = '';
  for (const frame of annotations().frames) layers.frames.appendChild(build(frame));
  paintSelection();
}

// A frame around `ids` (cards, notes, strokes), then straight into naming it.
export function frameAround(ids) {
  const bounds = ids.map(boundsOf).filter(Boolean);
  if (!bounds.length) return null;
  const left = Math.min(...bounds.map((b) => b.left)) - PADDING;
  const top = Math.min(...bounds.map((b) => b.top)) - PADDING;
  const frame = {
    id: newId('frame'),
    name: 'Frame',
    x: Math.round(clamp(left, 0, WORLD.width)),
    y: Math.round(clamp(top, 0, WORLD.height)),
    w: Math.round(Math.max(...bounds.map((b) => b.right)) + PADDING - left),
    h: Math.round(Math.max(...bounds.map((b) => b.bottom)) + PADDING - top),
  };
  annotations().frames.push(frame);
  saveAnnotations();
  render();
  setSelection([frame.id]);
  rename(frame);
  return frame.id;
}

export function init() {
  addMoverProvider((ids, view) => {
    if (view.id !== 'canvas') return [];
    const wanted = new Set(ids);
    return annotations().frames.filter((f) => wanted.has(f.id)).map((frame) => {
      const node = nodeFor(frame.id);
      const origin = { x: frame.x, y: frame.y };
      return {
        apply(dx, dy) {
          frame.x = Math.round(clamp(origin.x + dx, 0, WORLD.width - frame.w));
          frame.y = Math.round(clamp(origin.y + dy, 0, WORLD.height - frame.h));
          if (node) place(node, frame);
        },
        commit: () => saveAnnotations(),
      };
    });
  });
}
