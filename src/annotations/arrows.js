// Arrows: a line from one card (or note) to another, with an optional label
// at its middle. Made with Connect on the selection bar — 2 selected makes one
// arrow, more make a chain, in the order you selected them. Shown in every
// view: they attach to wherever the two things are drawn — cards, List rows
// (notes only in the Canvas view); if either isn't shown, neither is the arrow.
// Organize reads them as hints (electron/ai/connections.js).
//   click           select (⌫ deletes)
//   double-click    edit the label — Enter or clicking away keeps it
import { el } from '../ui/util.js';
import { state } from '../data/state.js';
import { layers, getCamera, screenToWorld, findCardElement, onMotion, onCameraChange, WORLD } from '../canvas.js';
import { activeView } from '../views/index.js';
import { setSelection, toggleSelected, paintSelection } from '../selection/selection.js';
import { annotations, newId, saveAnnotations, kindOf } from './index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const HEAD_PX = 10; // arrowhead length on screen
const GAP_PX = 6; // space between the arrow's ends and the cards

let svg = null;
let labelLayer = null;

const svgEl = (tag, className) => {
  const node = document.createElementNS(SVG_NS, tag);
  if (className) node.setAttribute('class', className);
  return node;
};

// The element an end is drawn on in the current view, if it's shown.
function nodeFor(id) {
  if (kindOf(id) === 'note') return activeView().id === 'canvas' ? layers.notes.querySelector(`[data-annotation-id="${CSS.escape(id)}"]`) : null;
  if (activeView().usesCards) return findCardElement(id);
  return [...layers.list.querySelectorAll('.list-row')].find((row) => row.dataset.fileId === id) || null;
}

// Its rectangle in world coordinates (it may be mid-glide, so measured live).
function worldRect(node) {
  const r = node?.getBoundingClientRect();
  if (!r || !r.width) return null;
  const a = screenToWorld(r.left, r.top);
  const b = screenToWorld(r.right, r.bottom);
  return { left: a.x, top: a.y, right: b.x, bottom: b.y, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
}

// Where the line from the rect's centre toward (tx, ty) leaves the rect.
function edgePoint(rect, tx, ty) {
  const dx = tx - rect.cx;
  const dy = ty - rect.cy;
  const sx = dx ? (rect.right - rect.cx) / Math.abs(dx) : Infinity;
  const sy = dy ? (rect.bottom - rect.cy) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: rect.cx + dx * s, y: rect.cy + dy * s };
}

function draw() {
  if (!svg) return;
  const { zoom } = getCamera();
  const head = HEAD_PX / zoom;
  const gap = GAP_PX / zoom;
  for (const group of svg.querySelectorAll('.arrow')) {
    const arrow = annotations().arrows.find((a) => a.id === group.dataset.annotationId);
    const label = labelLayer.querySelector(`[data-arrow-id="${CSS.escape(group.dataset.annotationId)}"]`);
    const from = arrow && worldRect(nodeFor(arrow.from));
    const to = arrow && worldRect(nodeFor(arrow.to));
    const shown = Boolean(from && to);
    group.style.display = shown ? '' : 'none';
    if (label) label.style.display = shown ? '' : 'none';
    if (!shown) continue;

    let a = edgePoint(from, to.cx, to.cy);
    let b = edgePoint(to, from.cx, from.cy);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const ux = (b.x - a.x) / (length || 1);
    const uy = (b.y - a.y) / (length || 1);
    a = { x: a.x + ux * gap, y: a.y + uy * gap };
    b = { x: b.x - ux * gap, y: b.y - uy * gap };
    const base = { x: b.x - ux * head, y: b.y - uy * head }; // where the head starts
    const d = `M${a.x},${a.y}L${base.x},${base.y}`;
    group.querySelector('.arrow-hit').setAttribute('d', `M${a.x},${a.y}L${b.x},${b.y}`);
    group.querySelector('.arrow-line').setAttribute('d', d);
    const half = head * 0.45;
    group.querySelector('.arrow-head').setAttribute('points',
      `${b.x},${b.y} ${base.x - uy * half},${base.y + ux * half} ${base.x + uy * half},${base.y - ux * half}`);
    if (label) {
      label.style.left = `${(a.x + b.x) / 2}px`;
      label.style.top = `${(a.y + b.y) / 2}px`;
    }
  }
}

// Redraws now and on every frame for `durationMs` (while cards glide).
let until = 0;
let frame = 0;
function schedule(durationMs = 0) {
  until = Math.max(until, performance.now() + durationMs);
  if (frame) return;
  const tick = () => {
    draw();
    frame = performance.now() < until ? requestAnimationFrame(tick) : 0;
  };
  frame = requestAnimationFrame(tick);
}

function editLabel(arrow) {
  let label = labelLayer.querySelector(`[data-arrow-id="${CSS.escape(arrow.id)}"]`);
  if (!label) { render(); label = labelLayer.querySelector(`[data-arrow-id="${CSS.escape(arrow.id)}"]`); }
  label.hidden = false; // an empty label is hidden until it's typed in (render() hides it again if left empty)
  label.classList.add('is-editing');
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
    label.classList.remove('is-editing');
    const value = label.textContent.trim();
    if (!cancelled && value !== (arrow.label || '')) {
      arrow.label = value;
      saveAnnotations();
    }
    render();
  }, { once: true });
}

function select(event, id) {
  if (event.shiftKey || event.metaKey) toggleSelected(id);
  else setSelection([id]);
}

export function render() {
  if (!svg) return;
  svg.querySelectorAll('.arrow').forEach((node) => node.remove());
  labelLayer.innerHTML = '';
  for (const arrow of annotations().arrows) {
    const group = svgEl('g', 'arrow');
    group.dataset.annotationId = arrow.id;
    const hit = svgEl('path', 'arrow-hit');
    group.append(hit, svgEl('path', 'arrow-line'), svgEl('polygon', 'arrow-head'));
    hit.addEventListener('pointerdown', (event) => { if (event.button === 0) event.stopPropagation(); });
    hit.addEventListener('click', (event) => select(event, arrow.id));
    hit.addEventListener('dblclick', (event) => { event.stopPropagation(); editLabel(arrow); });
    hit.addEventListener('contextmenu', (event) => { event.preventDefault(); event.stopPropagation(); toggleSelected(arrow.id); });
    svg.appendChild(group);

    // An empty label isn't drawn — except while it's being typed.
    const label = el('div', 'arrow-label', arrow.label || '');
    label.dataset.arrowId = arrow.id;
    label.hidden = !arrow.label;
    label.addEventListener('pointerdown', (event) => { if (event.button === 0) event.stopPropagation(); });
    label.addEventListener('click', (event) => select(event, arrow.id));
    label.addEventListener('dblclick', (event) => { event.stopPropagation(); if (!label.isContentEditable) editLabel(arrow); });
    labelLayer.appendChild(label);
  }
  paintSelection();
  draw();
}

// Connects things in the order given (2 → one arrow; more → a chain),
// skipping pairs already connected. → the new arrows' ids
export function connect(ids) {
  const existing = new Set(annotations().arrows.map((a) => `${a.from}→${a.to}`));
  const made = [];
  for (let i = 0; i + 1 < ids.length; i += 1) {
    const [from, to] = [ids[i], ids[i + 1]];
    if (from === to || existing.has(`${from}→${to}`)) continue;
    const arrow = { id: newId('arrow'), from, to, label: '' };
    annotations().arrows.push(arrow);
    made.push(arrow);
  }
  if (!made.length) return [];
  saveAnnotations();
  render();
  setSelection(made.map((a) => a.id));
  if (made.length === 1) editLabel(made[0]); // straight into its label; leave it empty for none
  return made.map((a) => a.id);
}

// Can this be an arrow's end? Files and notes.
export const connectable = (id) => kindOf(id) === 'note' || state.workspace.files.some((f) => f.id === id);

export function init() {
  svg = svgEl('svg', 'arrow-svg');
  svg.setAttribute('width', WORLD.width);
  svg.setAttribute('height', WORLD.height);
  labelLayer = el('div', 'arrow-labels');
  layers.arrows.append(svg, labelLayer);
  onMotion(schedule);
  onCameraChange(() => schedule()); // the head and gap are sized for the screen
}
