// The four ways of looking at the workspace, and switching between them.
//
// A view is an object:
//   id, label, icon, shortcut   for the view menu (src/panels/view-menu.js) and ⌘1–⌘4
//   usesCards                   true: cards are shown, placed by positionOf(file)
//   positionOf(file)            → { x, y } in the world      (usesCards views)
//   moveCard(file, pos)         a card was dragged there     (usesCards views)
//   enter() / leave()           build / tear down the view's own structure
//   render()                    redraw after the workspace is re-read
//   firstCamera()               camera for the very first visit (else the saved one)
//   onEmptyDoubleClick(point)   double-click on empty space, in world coords
//   onFileChanged(file)         a file's metadata changed
//   resetPositions()            optional; shown as "Reset positions" in the menu
//
// To add a view: write one of these and add it to VIEWS.
import { state } from '../data/state.js';
import { layers, relayoutCards, setView, animateNextView } from '../canvas.js';
import canvasView from './canvas-view.js';
import { quadView, lineView } from './chart-view.js';
import listView from './list-view.js';
import { saveLayoutParts } from '../data/persist.js';

export const VIEWS = [canvasView, quadView, lineView, listView];

// Matches --view-transition-duration in styles/.
export const VIEW_TRANSITION_MS = 450;

let currentId = null;
const changeListeners = [];

export function activeViewId() {
  return currentId;
}

export function activeView() {
  return VIEWS.find((view) => view.id === currentId) || canvasView;
}

export function onViewChange(listener) {
  changeListeners.push(listener);
}

// Cards glide between Canvas, 2×2 and Line; switching to or from List
// cross-fades instead (CSS keys off .canvas-world[data-view]). The camera
// animates to the view's remembered spot — or, on a first visit to 2×2 or
// Line, out to the whole chart.
// `force` re-enters the current view (e.g. an Organize preview rebuilt its
// layout); `camera` overrides where it lands.
export function switchView(id, { initial = false, force = false, camera: cameraOverride = null } = {}) {
  const next = VIEWS.find((view) => view.id === id) || canvasView;
  if (!initial && !force && next.id === currentId) return;
  const previous = currentId ? activeView() : null;

  previous?.leave?.();
  currentId = next.id;
  layers.world.dataset.view = next.id;
  next.enter?.();

  const crossFade = previous && previous.id !== next.id && (previous.id === 'list' || next.id === 'list');
  if (next.usesCards) relayoutCards({ animate: !initial && !crossFade });

  const camera = cameraOverride || state.layout.cameras[next.id] || next.firstCamera?.() || { x: 0, y: 0, zoom: 1 };
  if (!initial) animateNextView(VIEW_TRANSITION_MS);
  setView(camera.x, camera.y, camera.zoom);

  if (!initial) {
    state.layout.currentView = next.id;
    saveLayoutParts({ currentView: next.id });
  }
  changeListeners.forEach((listener) => listener(next));
}

export function startInitialView() {
  switchView(state.layout.currentView || 'canvas', { initial: true });
}

// ⌘1–⌘4 switch views (not while a file is open in focus).
document.addEventListener('keydown', (event) => {
  if (!event.metaKey || event.shiftKey || event.altKey || event.ctrlKey) return;
  const index = Number(event.key) - 1;
  if (!VIEWS[index] || !document.getElementById('focus-overlay').hidden) return;
  event.preventDefault();
  switchView(VIEWS[index].id);
});
