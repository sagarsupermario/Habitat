// Annotations: what you add on top of your files.
//   notes.js    sticky notes — palette colours, Petrona text        (Canvas view)
//   arrows.js   arrows between cards / notes, with a label          (every view)
//   ink.js      pen, highlighter and eraser                         (Canvas view)
//   frames.js   named frames that carry what's inside them          (Canvas view)
//   ../comments.js  pins with comments on an open file's media
//
// They live in the layout (state.layout.annotations, saved by layout.js), so
// every change is one undo step like any other layout edit (history.js).
// Each has an id "<kind>:<random>" and can be selected, lassoed (notes,
// strokes), dragged with the rest of a selection and deleted with ⌫.
//
// A two-finger click on empty canvas opens a small menu: Add note here ·
// Draw · Paste.
import { state } from '../data/state.js';
import { el, createIcon } from '../ui/util.js';
import { saveLayoutParts } from '../data/persist.js';
import { activeViewId } from '../views/index.js';
import { screenToWorld } from '../canvas.js';
import { pruneSelection } from '../selection/selection.js';
import * as notes from './notes.js';
import * as arrows from './arrows.js';
import * as ink from './ink.js';
import * as frames from './frames.js';

import { refreshOpen } from '../focus/comments.js';

export { addCommentBadge } from '../focus/comments.js';

// Presses on these never start a lasso or pan (see canvas.js INTERACTIVE).
export const INTERACTIVE_ANNOTATIONS = '.note-card, .frame__label, .frame__resize, .ink-stroke, .arrow-hit, .arrow-label';

const LISTS = { note: 'notes', arrow: 'arrows', stroke: 'strokes', frame: 'frames' };

export const isAnnotationId = (id) => typeof id === 'string' && /^(note|arrow|stroke|frame):/.test(id);
export const kindOf = (id) => id.split(':')[0];

export function annotations() {
  state.layout.annotations ||= {};
  for (const list of Object.values(LISTS)) state.layout.annotations[list] ||= [];
  return state.layout.annotations;
}

function findAnnotation(id) {
  return annotations()[LISTS[kindOf(id)]]?.find((a) => a.id === id) || null;
}

export function annotationExists(id) {
  return Boolean(findAnnotation(id));
}

export function newId(kind) {
  return `${kind}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function saveAnnotations() {
  saveLayoutParts({ annotations: annotations() });
}

// Removes annotations (and any arrow left pointing at a removed note).
export function removeAnnotations(ids) {
  if (!ids.length) return;
  const gone = new Set(ids);
  const all = annotations();
  for (const list of Object.values(LISTS)) all[list] = all[list].filter((a) => !gone.has(a.id));
  all.arrows = all.arrows.filter((a) => !gone.has(a.from) && !gone.has(a.to));
  saveAnnotations();
  renderAnnotations();
  pruneSelection();
}

export function renderAnnotations() {
  frames.render();
  notes.render();
  ink.render();
  arrows.render();
  refreshOpen(); // an undo may have changed the open file's comments
}

// Called once from initCanvas, after every module is loaded.
export function initAnnotations() {
  arrows.init();
  ink.init();
  notes.init();
  frames.init();
}

// The canvas's own pointerdown: true if pen mode took it.
export function annotationPointerDown(event) {
  return ink.onViewportPointerDown(event);
}

// What the lasso can catch in the Canvas view besides cards.
export const LASSO_ANNOTATIONS = '.note-layer .note-card, .ink-layer .ink-stroke';

// ---- The two-finger menu on empty canvas ------------------------------------------------

let menu = null;

function closeMenu() {
  menu?.remove();
  menu = null;
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onMenuKey, true);
}

function onOutside(event) {
  if (!menu?.contains(event.target)) closeMenu();
}

function onMenuKey(event) {
  if (event.key === 'Escape') { event.stopPropagation(); closeMenu(); }
}

export function openCanvasMenu(event) {
  closeMenu();
  const point = screenToWorld(event.clientX, event.clientY);
  const onCanvas = activeViewId() === 'canvas';
  menu = el('div', 'canvas-menu');
  const item = (icon, label, action, hint = '') => {
    const button = el('button', 'canvas-menu__item');
    button.type = 'button';
    button.append(createIcon(icon), el('span', null, label));
    if (hint) button.appendChild(el('span', 'canvas-menu__hint', hint));
    button.addEventListener('click', () => { closeMenu(); action(); });
    menu.appendChild(button);
  };
  if (onCanvas) {
    item('sticky_note_2', 'Add note here', () => notes.addNoteAt(point));
    item('stylus', 'Draw', () => ink.enterDrawMode(), 'P');
  }
  item('content_paste', 'Paste', () => window.habitat.paste(), '⌘V');
  if (!onCanvas) menu.appendChild(el('div', 'canvas-menu__note', 'Notes and drawings live in the Canvas view (⌘1)'));
  document.body.appendChild(menu);
  // At the pointer, kept inside the window.
  const left = Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 12);
  const top = Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 12);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onMenuKey, true);
}

export { notes, arrows, ink, frames };
