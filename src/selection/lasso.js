// The lasso: dragging on empty canvas draws a freeform loop that follows the
// pointer; every card (or List row) whose centre falls inside it is selected,
// live, as you draw. Holding Shift or ⌘ when you start adds to the current
// selection instead of replacing it. A click without dragging clears the
// selection. Near a window edge the view keeps panning, so a loop can reach
// beyond what's on screen.
//
// Points are kept in world coordinates, so the loop stays on the same cards
// while the view pans underneath it.
import { screenToWorld, getCamera, autoPanWhileDragging, DRAG_THRESHOLD_PX } from '../canvas.js';
import { activeView } from '../views/index.js';
import { selectedIds, setSelection, clearSelection } from './selection.js';
import { LASSO_ANNOTATIONS } from '../annotations/index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_POINT_GAP_PX = 3; // screen px between recorded points — keeps the path light

let overlay = null;
let pathEl = null;

function ensureOverlay() {
  if (overlay) return;
  overlay = document.createElementNS(SVG_NS, 'svg');
  overlay.classList.add('lasso');
  pathEl = document.createElementNS(SVG_NS, 'path');
  overlay.appendChild(pathEl);
  document.body.appendChild(overlay);
}

// Even-odd ray casting: is (x, y) inside the polygon?
function inside(x, y, points) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

// What the lasso can catch in the current view: cards (plus notes and
// drawings on the Canvas view), or List rows.
function candidates() {
  const view = activeView();
  const selector = !view.usesCards ? '.list-layer .list-row'
    : view.id === 'canvas' ? `.card-layer .file-card-wrapper, ${LASSO_ANNOTATIONS}` : '.card-layer .file-card-wrapper';
  return [...document.querySelectorAll(selector)];
}

export function startLasso(event) {
  ensureOverlay();
  const additive = event.shiftKey || event.metaKey;
  const base = additive ? selectedIds() : [];
  const start = { x: event.clientX, y: event.clientY };
  const points = [screenToWorld(event.clientX, event.clientY)];
  let lastScreen = start;
  let drawing = false;
  let frame = 0;

  const toScreen = (p) => {
    const camera = getCamera();
    return { x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y };
  };

  // Redraws the loop and re-selects, at most once per frame.
  const refresh = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const screen = points.map(toScreen);
      pathEl.setAttribute('d', `M${screen.map((p) => `${p.x},${p.y}`).join('L')}Z`);
      const caught = candidates()
        .filter((node) => {
          const rect = node.getBoundingClientRect();
          return inside(rect.left + rect.width / 2, rect.top + rect.height / 2, screen);
        })
        .map((node) => node.dataset.fileId || node.dataset.annotationId);
      setSelection([...new Set([...base, ...caught])]);
    });
  };

  const pan = autoPanWhileDragging(() => refresh());

  const move = (e) => {
    if (e.buttons === 0) { up(); return; } // released outside the window
    if (!drawing) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      drawing = true;
      overlay.classList.add('is-drawing');
    }
    pan.update(e);
    if (Math.hypot(e.clientX - lastScreen.x, e.clientY - lastScreen.y) < MIN_POINT_GAP_PX) return;
    lastScreen = { x: e.clientX, y: e.clientY };
    points.push(screenToWorld(e.clientX, e.clientY));
    refresh();
  };

  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    pan.stop();
    cancelAnimationFrame(frame);
    overlay.classList.remove('is-drawing');
    pathEl.removeAttribute('d');
    if (!drawing && !additive) clearSelection(); // a plain click on empty canvas
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}
