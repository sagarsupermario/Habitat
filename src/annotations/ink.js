// Drawing (Canvas view): pen, highlighter and eraser. "Draw" in the
// two-finger menu (or P) enters pen mode: a small dock at the bottom shows the
// tools and colours; Escape or Done leaves it. While drawing, any drag on the
// canvas — over cards too — makes a stroke; Space + drag still pans.
// Outside pen mode a stroke is like a card: click to select, drag to move
// (with the selection), ⌫ to delete; the lasso catches them too.
//
// Strokes are stored in world coordinates; their width is set for the
// screen when drawn, so a line looks the same whatever the zoom was.
import { el, createIconButton } from '../ui/util.js';
import { layers, getCamera, screenToWorld, startGroupDrag, addMoverProvider, swallowNextClick, isSpacePanning, WORLD } from '../canvas.js';
import { activeViewId, switchView, onViewChange } from '../views/index.js';
import { paletteColor, PALETTE_NAMES } from '../cards/card-colors.js';
import { isSelected, setSelection, toggleSelected, clearSelection, paintSelection } from '../selection/selection.js';
import { annotations, newId, saveAnnotations } from './index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const WIDTH_PX = { pen: 3, highlighter: 18 }; // on screen, when drawn
const ERASER_PX = 10; // eraser radius on screen
const HIT_PX = 12; // how near a click must be to select a thin stroke
const MIN_POINT_GAP_PX = 2;
const COLORS = ['ink', ...PALETTE_NAMES];

let svg = null;
let dock = null;
let tool = null; // null (not drawing) | 'pen' | 'highlighter' | 'eraser'
let color = 'ink';

const svgEl = (tag, className) => {
  const node = document.createElementNS(SVG_NS, tag);
  if (className) node.setAttribute('class', className);
  return node;
};

const round = (n) => Math.round(n * 10) / 10;

// A smooth path through the points: quadratic curves between midpoints.
function pathData(points) {
  if (!points.length) return '';
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M${x},${y}L${x + 0.1},${y}`; // a dot
  }
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    d += `Q${x},${y} ${(x + nx) / 2},${(y + ny) / 2}`;
  }
  const [lx, ly] = points[points.length - 1];
  return `${d}L${lx},${ly}`;
}

function build(stroke) {
  const group = svgEl('g', `ink-stroke ink-stroke--${stroke.tool}`);
  group.dataset.annotationId = stroke.id;
  const d = pathData(stroke.points);
  const hit = svgEl('path', 'ink-stroke__hit');
  hit.setAttribute('d', d);
  hit.setAttribute('stroke-width', Math.max(stroke.width, HIT_PX / getCamera().zoom));
  const line = svgEl('path', 'ink-stroke__line');
  line.setAttribute('d', d);
  line.setAttribute('stroke-width', stroke.width);
  line.style.stroke = paletteColor(stroke.color).background;
  group.append(hit, line);

  group.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || tool || isSpacePanning()) return;
    startGroupDrag(event, stroke.id, {
      onClick: (e) => {
        if (e.shiftKey || e.metaKey) toggleSelected(stroke.id);
        else if (!isSelected(stroke.id)) setSelection([stroke.id]);
      },
    });
  });
  group.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleSelected(stroke.id);
  });
  return group;
}

export function render() {
  if (!svg) return;
  svg.innerHTML = '';
  for (const stroke of annotations().strokes) svg.appendChild(build(stroke));
  paintSelection();
}

// ---- Pen mode ----------------------------------------------------------------------

function buildDock() {
  dock = el('div', 'ink-dock');
  dock.setAttribute('role', 'toolbar');
  dock.setAttribute('aria-label', 'Drawing');
  dock.hidden = true;
  const tools = [['pen', 'stylus', 'Pen'], ['highlighter', 'ink_highlighter', 'Highlighter'], ['eraser', 'ink_eraser', 'Eraser']];
  for (const [id, icon, label] of tools) {
    const button = createIconButton('ink-dock__tool', icon, label);
    button.title = label;
    button.dataset.tool = id;
    button.addEventListener('click', () => { tool = id; syncDock(); });
    dock.appendChild(button);
  }
  dock.appendChild(el('span', 'ink-dock__divider'));
  for (const name of COLORS) {
    const swatch = el('button', 'ink-dock__swatch');
    swatch.type = 'button';
    swatch.dataset.color = name;
    swatch.setAttribute('aria-label', name === 'ink' ? 'Dark grey' : name.charAt(0).toUpperCase() + name.slice(1));
    swatch.style.setProperty('--swatch', paletteColor(name).background);
    swatch.addEventListener('click', () => { color = name; if (tool === 'eraser') tool = 'pen'; syncDock(); });
    dock.appendChild(swatch);
  }
  dock.appendChild(el('span', 'ink-dock__divider'));
  const done = el('button', 'ink-dock__done', 'Done');
  done.type = 'button';
  done.addEventListener('click', exitDrawMode);
  dock.appendChild(done);
  dock.addEventListener('pointerdown', (event) => event.stopPropagation());
  document.body.appendChild(dock);
}

function syncDock() {
  const mark = (b, on) => { b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on)); };
  dock.querySelectorAll('.ink-dock__tool').forEach((b) => mark(b, b.dataset.tool === tool));
  dock.querySelectorAll('.ink-dock__swatch').forEach((b) => mark(b, b.dataset.color === color));
  document.getElementById('canvas-files').dataset.inkTool = tool || '';
}

export function enterDrawMode() {
  if (activeViewId() !== 'canvas') switchView('canvas');
  clearSelection();
  tool = 'pen';
  dock.hidden = false;
  syncDock();
  document.addEventListener('keydown', onDrawKey, true);
}

function exitDrawMode() {
  tool = null;
  dock.hidden = true;
  syncDock();
  document.removeEventListener('keydown', onDrawKey, true);
}

function onDrawKey(event) {
  if (event.key === 'Escape') { event.stopPropagation(); exitDrawMode(); }
}

// P toggles pen mode on the Canvas view (not while typing or with anything open).
function onKey(event) {
  if (event.key.toLowerCase() !== 'p' || event.metaKey || event.ctrlKey || event.altKey) return;
  const node = document.activeElement;
  if (node?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node?.tagName)) return;
  if (!document.getElementById('focus-overlay').hidden || !document.getElementById('anchored-panel').hidden) return;
  if (tool) exitDrawMode();
  else if (activeViewId() === 'canvas') enterDrawMode();
}

// The canvas's pointerdown while drawing: a stroke, or erasing. → handled?
export function onViewportPointerDown(event) {
  if (!tool || event.button !== 0) return false;
  event.preventDefault();
  event.stopPropagation(); // cards under the pen don't start dragging (or open: see up)
  if (tool === 'eraser') erase(event);
  else drawStroke(event);
  return true;
}

function drawStroke(event) {
  const { zoom } = getCamera();
  const width = round(WIDTH_PX[tool] / zoom);
  const stroke = { id: newId('stroke'), tool, color, width, points: [] };
  const live = build(stroke);
  svg.appendChild(live);
  const lines = live.querySelectorAll('path');
  let last = null;
  const add = (e) => {
    if (last && Math.hypot(e.clientX - last.x, e.clientY - last.y) < MIN_POINT_GAP_PX) return;
    last = { x: e.clientX, y: e.clientY };
    const p = screenToWorld(e.clientX, e.clientY);
    stroke.points.push([round(p.x), round(p.y)]);
    const d = pathData(stroke.points);
    lines.forEach((line) => line.setAttribute('d', d));
  };
  add(event);
  const move = (e) => { if (e.buttons === 0) up(); else add(e); };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    swallowNextClick();
    annotations().strokes.push(stroke);
    saveAnnotations();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function erase(event) {
  let removed = false;
  const at = (e) => {
    const p = screenToWorld(e.clientX, e.clientY);
    const radius = ERASER_PX / getCamera().zoom;
    const keep = annotations().strokes.filter((stroke) => !stroke.points.some(([x, y]) => Math.hypot(x - p.x, y - p.y) < radius + stroke.width / 2));
    if (keep.length === annotations().strokes.length) return;
    annotations().strokes = keep;
    removed = true;
    render();
  };
  at(event);
  const move = (e) => at(e);
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    swallowNextClick();
    if (removed) saveAnnotations();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// ---- Shared ------------------------------------------------------------------------------

export function setColor(ids, name) {
  const wanted = new Set(ids);
  let changed = false;
  for (const stroke of annotations().strokes) {
    if (wanted.has(stroke.id) && stroke.color !== name) { stroke.color = name; changed = true; }
  }
  if (changed) render();
  return changed;
}

// World-space bounds of a stroke (frames.js wraps them).
export function boundsOf(id) {
  const stroke = annotations().strokes.find((s) => s.id === id);
  if (!stroke) return null;
  const xs = stroke.points.map((p) => p[0]);
  const ys = stroke.points.map((p) => p[1]);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

export function init() {
  svg = svgEl('svg', 'ink-svg');
  svg.setAttribute('width', WORLD.width);
  svg.setAttribute('height', WORLD.height);
  layers.ink.appendChild(svg);
  buildDock();
  document.addEventListener('keydown', onKey);
  // Leaving the Canvas view leaves pen mode.
  onViewChange((view) => { if (tool && view.id !== 'canvas') exitDrawMode(); });

  addMoverProvider((ids, view) => {
    if (view.id !== 'canvas') return [];
    const wanted = new Set(ids);
    return annotations().strokes.filter((s) => wanted.has(s.id)).map((stroke) => {
      const node = svg.querySelector(`[data-annotation-id="${CSS.escape(stroke.id)}"]`);
      let offset = { x: 0, y: 0 };
      return {
        apply(dx, dy) {
          offset = { x: dx, y: dy };
          node?.setAttribute('transform', `translate(${dx} ${dy})`);
        },
        commit() {
          stroke.points = stroke.points.map(([x, y]) => [round(x + offset.x), round(y + offset.y)]);
          saveAnnotations();
          render();
        },
      };
    });
  });
}

