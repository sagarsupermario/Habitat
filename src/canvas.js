// The canvas core: a fixed-size "world" you pan and zoom around, the card
// layer on it, and the minimap. What the cards are arranged *by* comes from
// the active view (src/views/) — Canvas, 2×2, Line or List.
//
//   #canvas-files (viewport, fills the window, never scrolls)
//     .canvas-world (WORLD-sized, moved/scaled with a CSS transform; data-view = active view)
//       .structure-layer  axis lines (2×2, Line) — beneath the cards
//       .frame-layer      frames (Canvas) — under the cards they hold
//       .card-layer       every file as a card, at the active view's position for it
//       .list-layer       the List view's rows and groups
//       .note-layer       sticky notes (Canvas)
//       .arrow-layer      arrows between cards / notes / rows (every view)
//       .ink-layer        pen and highlighter strokes (Canvas)
//       .topic-layer      topic labels (Canvas) — above everything
//     .view-overlay       screen-fixed bits, e.g. axis labels pinned to the edges
//   #minimap (bottom-right: the world in miniature, a dot for where you are;
//             click it for the view menu, drag across it to jump)
//
// Navigation: two-finger scroll pans, pinch or ⌘-scroll zooms toward the
// cursor, Space + drag pans. Dragging empty canvas draws a lasso (lasso.js).
// Dragging a card moves it within the world — with every other selected card,
// if it's selected; a click without movement opens it. Shift-, ⌘- or
// two-finger click selects instead (selection.js).
import { state } from './data/state.js';
import { el } from './ui/util.js';
import { isArrowKey, nearestInDirection, takeRovingStop, ensureRovingStop } from './ui/a11y.js';
import { displayTitle } from './data/metadata.js';
import { labelForType } from './data/file-types.js';
import { buildCard, keepsAspect, CARD_MAX_DIMENSION } from './cards/cards.js';
import { openFocus } from './focus/focus.js';
import { matchesFilters, hasActiveFilters } from './data/filters.js';
import { activeView, activeViewId, startInitialView, onViewChange, VIEWS, VIEW_TRANSITION_MS } from './views/index.js';
import { toggleViewMenu } from './panels/view-menu.js';
import { minimapGlyph } from './views/minimap-glyphs.js';
import { savePositions, saveLayoutParts } from './data/persist.js';
import { isSelected, selectionSize, selectedIds, toggleSelected, paintSelection } from './selection/selection.js';
import { startLasso } from './selection/lasso.js';
import { renderAnnotations, annotationPointerDown, openCanvasMenu, addCommentBadge, initAnnotations, INTERACTIVE_ANNOTATIONS } from './annotations/index.js';

// ---- Config ----------------------------------------------------------------------

// 4:3, the same shape as the minimap (--minimap-width/height in styles/).
export const WORLD = { width: 12000, height: 9000 };
const MAX_ZOOM = 2;
// Movement (screen px) before a press counts as a drag, not a click.
export const DRAG_THRESHOLD_PX = 4;
// Wheel-to-zoom sensitivity: a trackpad pinch arrives as small ctrl+wheel
// deltas, a mouse wheel with ⌘ as large ones.
const PINCH_ZOOM_SPEED = 0.01;
const WHEEL_ZOOM_SPEED = 0.002;
// Minimap dot diameter limits (px): smallest when zoomed in, largest zoomed out.
const MINIMAP_DOT_MIN = 4;
const MINIMAP_DOT_MAX = 32;
const MINIMAP_INSET = 6; // --space-1: keeps the dot clear of the box's rounded corners
const CAMERA_SAVE_DELAY_MS = 400;

// Where new files are placed on the Canvas view: a grid of cells, each big
// enough for any card. New files fill the first free cells; each folder
// starts on a new row the first time it's laid out.
export const GRID = {
  origin: 68, // clears the toolbar at 100% zoom: 12px padding + 32px button + 24px
  cell: CARD_MAX_DIMENSION,
  gapX: 24, // --space-4
  gapY: 48, // --space-6, leaves room for the hover caption
  columns: 10, // fills these columns first, then the rest of the world's width
};

// Elements that handle their own pointer input — pressing on them never pans.
const INTERACTIVE = `.file-card-wrapper, .topic-pill, .axis-label, .list-row, .list-group__header, button, [contenteditable="true"], ${INTERACTIVE_ANNOTATIONS}`;

// ---- State -------------------------------------------------------------------------

// screen position = world position × zoom + (x, y)
const camera = { x: 0, y: 0, zoom: 1 };
const cameraListeners = [];
let topZ = 1; // the last-dragged card sits above the rest (as --card-z, see styles/)
let viewStarted = false;
let viewport;
let world;
let cardLayer;
let emptyHint;
let minimap;
let minimapDot;
let minimapGlyphEl;
export const layers = {}; // structure, cards, topics, list, overlay — filled in initCanvas

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// ---- Camera (pan / zoom) ---------------------------------------------------------------

// The window's size, read once and again only after a resize: reading
// clientWidth mid-gesture forces the browser to lay the page out right away.
let viewSize = null;
export function viewportSize() {
  viewSize ??= { width: viewport.clientWidth, height: viewport.clientHeight };
  return viewSize;
}

// Zoomed all the way out, the world exactly covers the window — never smaller.
function minZoom() {
  const { width, height } = viewportSize();
  return Math.max(width / WORLD.width, height / WORLD.height);
}

export function getCamera() {
  return { ...camera };
}

// Called after every pan/zoom — e.g. to keep axis labels pinned to the edges.
export function onCameraChange(listener) {
  cameraListeners.push(listener);
}

let saveCameraTimer = null;

// A camera kept inside the world: no empty space past its edges.
function clampedView(x, y, zoom) {
  const { width, height } = viewportSize();
  const z = clamp(zoom, minZoom(), MAX_ZOOM);
  return { x: clamp(x, width - WORLD.width * z, 0), y: clamp(y, height - WORLD.height * z, 0), zoom: z };
}

let shownZoom = null;
export function setView(x, y, zoom = camera.zoom) {
  Object.assign(camera, clampedView(x, y, zoom));
  world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
  // Lets hairlines and labels keep their screen size at any zoom (see
  // .chart-axis, .frame__label). Set only when the zoom changes: every
  // element under the world restyles when it does.
  if (camera.zoom !== shownZoom) {
    shownZoom = camera.zoom;
    world.style.setProperty('--canvas-zoom', camera.zoom);
  }
  updateMinimap();
  cameraListeners.forEach((listener) => listener(camera));

  // Each view remembers its own camera.
  const viewId = activeViewId();
  if (!viewId) return;
  state.layout.cameras[viewId] = { ...camera };
  clearTimeout(saveCameraTimer);
  saveCameraTimer = setTimeout(() => saveLayoutParts({ cameras: state.layout.cameras }), CAMERA_SAVE_DELAY_MS);
}

// Zooms while keeping the world point under (screenX, screenY) fixed.
function zoomAt(screenX, screenY, zoom) {
  const next = clamp(zoom, minZoom(), MAX_ZOOM);
  const worldX = (screenX - camera.x) / camera.zoom;
  const worldY = (screenY - camera.y) / camera.zoom;
  setView(screenX - worldX * next, screenY - worldY * next, next);
}

function centerOnWorldPoint(worldX, worldY) {
  const { width, height } = viewportSize();
  setView(width / 2 - worldX * camera.zoom, height / 2 - worldY * camera.zoom);
}

export function screenToWorld(screenX, screenY) {
  return { x: (screenX - camera.x) / camera.zoom, y: (screenY - camera.y) / camera.zoom };
}

// The whole world in view, centred.
export function fitWorldCamera() {
  const zoom = minZoom();
  return {
    zoom,
    x: (viewportSize().width - WORLD.width * zoom) / 2,
    y: (viewportSize().height - WORLD.height * zoom) / 2,
  };
}

// While something is dragged near a window edge, keep panning toward it so
// far-away targets can be reached. `onPan(pointer)` runs after each step, so
// the drag can re-check what's under the pointer.
const EDGE_PAN_ZONE = 48; // px from the window edge where panning starts
const EDGE_PAN_SPEED = 14; // px per frame at the very edge

export function autoPanWhileDragging(onPan) {
  let pointer = null;
  let frame = requestAnimationFrame(function tick() {
    if (pointer) {
      const { width, height } = viewportSize();
      const push = (pos, size) => (pos < EDGE_PAN_ZONE ? 1 - pos / EDGE_PAN_ZONE
        : pos > size - EDGE_PAN_ZONE ? -(1 - (size - pos) / EDGE_PAN_ZONE) : 0);
      const dx = push(pointer.x, width) * EDGE_PAN_SPEED;
      const dy = push(pointer.y, height) * EDGE_PAN_SPEED;
      if (dx || dy) {
        setView(camera.x + dx, camera.y + dy);
        onPan?.(pointer);
      }
    }
    frame = requestAnimationFrame(tick);
  });
  return {
    update(event) { pointer = { x: event.clientX, y: event.clientY }; },
    stop() { cancelAnimationFrame(frame); },
  };
}

// Eases the next camera change instead of jumping (Search, switching views).
export function animateNextView(duration = 400) {
  world.classList.add('is-animating');
  clearTimeout(animateNextView.timer);
  animateNextView.timer = setTimeout(() => world.classList.remove('is-animating'), duration);
}

// ---- Minimap -----------------------------------------------------------------------

// The dot sits at the centre of what you're looking at; its size tracks how
// much of the world is in view — small zoomed in, large zoomed out.
let minimapSize = null; // like viewSize: read once, again after a resize
function updateMinimap() {
  minimapSize ??= { width: minimap.clientWidth, height: minimap.clientHeight };
  const { width: mapWidth, height: mapHeight } = minimapSize;
  const { width, height } = viewportSize();
  const visibleWidth = width / camera.zoom;
  const centerX = (width / 2 - camera.x) / camera.zoom;
  const centerY = (height / 2 - camera.y) / camera.zoom;

  const size = clamp((visibleWidth / WORLD.width) * mapWidth, MINIMAP_DOT_MIN, MINIMAP_DOT_MAX);
  // The centre maps onto the box inset by MINIMAP_INSET, then the dot is kept
  // fully inside — so it's never clipped by the box's edge or rounded corners.
  const place = (ratio, length) => clamp(
    MINIMAP_INSET + ratio * (length - MINIMAP_INSET * 2) - size / 2,
    MINIMAP_INSET,
    Math.max(MINIMAP_INSET, length - MINIMAP_INSET - size),
  );
  minimapDot.style.width = `${size}px`;
  minimapDot.style.height = `${size}px`;
  minimapDot.style.left = `${place(centerX / WORLD.width, mapWidth)}px`;
  minimapDot.style.top = `${place(centerY / WORLD.height, mapHeight)}px`;
}

// Redraws the view symbol — on view switches, and when Canvas topics change.
export function refreshMinimapGlyph() {
  if (!minimapGlyphEl) return;
  minimapGlyphEl.innerHTML = minimapGlyph(activeViewId(), { topics: state.layout.topics, world: WORLD, outline: activeView().outline?.() });
}

// A click (no movement) opens the view menu; dragging across it jumps the view.
function onMinimapPointerDown(event) {
  const start = { x: event.clientX, y: event.clientY };
  let jumping = false;
  const jump = (e) => {
    const rect = minimap.getBoundingClientRect();
    centerOnWorldPoint(
      clamp((e.clientX - rect.left) / rect.width, 0, 1) * WORLD.width,
      clamp((e.clientY - rect.top) / rect.height, 0, 1) * WORLD.height,
    );
  };
  const move = (e) => {
    if (e.buttons === 0) { up(e); return; }
    if (!jumping && Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
    jumping = true;
    jump(e);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (!jumping) toggleViewMenu(minimap);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// ---- Viewport input ----------------------------------------------------------------

// Wheel and trackpad: a trackpad sends several events a frame, so they add
// up into one target and the view moves once per frame. (No GPU layer while
// zooming: switching one on and off made cards and their halos flicker.)
let wheelTarget = null;
let wheelFrame = 0;

function onWheel(event) {
  event.preventDefault(); // the canvas never scrolls natively
  const from = wheelTarget || camera;
  if (event.ctrlKey || event.metaKey) {
    const speed = event.ctrlKey ? PINCH_ZOOM_SPEED : WHEEL_ZOOM_SPEED;
    const next = clamp(from.zoom * Math.exp(-event.deltaY * speed), minZoom(), MAX_ZOOM);
    // Keep the world point under the pointer fixed.
    const worldX = (event.clientX - from.x) / from.zoom;
    const worldY = (event.clientY - from.y) / from.zoom;
    wheelTarget = clampedView(event.clientX - worldX * next, event.clientY - worldY * next, next);
  } else {
    wheelTarget = clampedView(from.x - event.deltaX, from.y - event.deltaY, from.zoom);
  }
  wheelFrame ||= requestAnimationFrame(() => {
    wheelFrame = 0;
    const target = wheelTarget;
    wheelTarget = null;
    setView(target.x, target.y, target.zoom);
  });
}

// Space held: dragging anywhere pans (Figma-style), even over cards.
let spaceHeld = false;
const isTyping = () => {
  const node = document.activeElement;
  return node?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node?.tagName);
};
export const isSpacePanning = () => spaceHeld;
function setSpaceHeld(on) {
  spaceHeld = on;
  viewport.classList.toggle('is-space-pan', on);
}
document.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || isTyping() || !document.getElementById('focus-overlay').hidden) return;
  event.preventDefault(); // no page scroll, no pressing a focused button
  if (!event.repeat) setSpaceHeld(true);
});
document.addEventListener('keyup', (event) => { if (event.code === 'Space') setSpaceHeld(false); });
window.addEventListener('blur', () => setSpaceHeld(false));

// A pan (or drag, or pen stroke) that started over a card mustn't then open it.
export function swallowNextClick() {
  const swallow = (event) => { event.stopPropagation(); event.preventDefault(); };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
}

// Dragging empty canvas draws a lasso; with Space held, any drag pans.
function onViewportPointerDown(event) {
  if (event.button !== 0) return;
  if (!spaceHeld) {
    if (annotationPointerDown(event)) return; // pen mode draws instead
    if (!event.target.closest(INTERACTIVE)) startLasso(event);
    return;
  }
  event.preventDefault();
  let moved = false;
  const start = { x: event.clientX, y: event.clientY, cameraX: camera.x, cameraY: camera.y };
  viewport.classList.add('is-panning');
  const move = (e) => {
    if (e.buttons === 0) { up(); return; } // released outside the window
    moved ||= Math.hypot(e.clientX - start.x, e.clientY - start.y) >= DRAG_THRESHOLD_PX;
    setView(start.cameraX + e.clientX - start.x, start.cameraY + e.clientY - start.y);
  };
  const up = () => {
    if (moved) swallowNextClick();
    viewport.classList.remove('is-panning');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// Double-clicking empty space: the active view decides (new topic, new group…).
function onViewportDoubleClick(event) {
  if (event.target.closest(INTERACTIVE)) return;
  activeView().onEmptyDoubleClick?.(screenToWorld(event.clientX, event.clientY));
}

// Builds the viewport's fixed pieces and wires input. Called once at startup.
export function initCanvas() {
  viewport = document.getElementById('canvas-files');
  world = el('div', 'canvas-world');
  world.style.width = `${WORLD.width}px`;
  world.style.height = `${WORLD.height}px`;
  layers.structure = el('div', 'structure-layer');
  layers.cards = el('div', 'card-layer');
  layers.topics = el('div', 'topic-layer');
  layers.list = el('div', 'list-layer');
  layers.frames = el('div', 'frame-layer');
  layers.notes = el('div', 'note-layer');
  layers.arrows = el('div', 'arrow-layer');
  layers.ink = el('div', 'ink-layer');
  layers.frameLabels = el('div', 'frame-label-layer'); // frame names, over the cards
  cardLayer = layers.cards;
  world.append(layers.structure, layers.frames, layers.cards, layers.list, layers.notes, layers.arrows, layers.ink, layers.frameLabels, layers.topics);
  layers.world = world;

  layers.overlay = el('div', 'view-overlay');
  emptyHint = el('div', 'canvas-empty-hint');
  emptyHint.hidden = true;
  viewport.append(world, layers.overlay, emptyHint);

  minimap = el('div');
  minimap.id = 'minimap';
  minimap.title = 'Views';
  minimapDot = el('div', 'minimap__dot');
  // The current view's symbol, faintly, on top of the dot (see minimap-glyphs.js).
  minimapGlyphEl = el('div', 'minimap__glyph');
  minimap.append(minimapDot, minimapGlyphEl);
  onViewChange(refreshMinimapGlyph);
  document.body.appendChild(minimap);

  viewport.addEventListener('wheel', onWheel, { passive: false });
  viewport.addEventListener('pointerdown', onViewportPointerDown, { capture: true });
  viewport.addEventListener('dblclick', onViewportDoubleClick);
  // Two-finger click on empty canvas: Add note here · Draw · Paste.
  viewport.addEventListener('contextmenu', (event) => {
    if (event.target.closest(INTERACTIVE)) return;
    event.preventDefault();
    openCanvasMenu(event);
  });
  minimap.addEventListener('pointerdown', onMinimapPointerDown);
  window.addEventListener('resize', () => {
    viewSize = null;
    minimapSize = null;
    setView(camera.x, camera.y);
  });
  setView(0, 0, 1);
  initAnnotations();
}

// ---- Placing new files (Canvas view) ---------------------------------------------------

function cellOrigin(row, column) {
  return {
    x: GRID.origin + column * (GRID.cell + GRID.gapX),
    y: GRID.origin + row * (GRID.cell + GRID.gapY),
  };
}

// Every grid cell in fill order: the first GRID.columns columns row by row,
// then the remaining columns, so the starting layout stays compact.
function cellOrder() {
  const rows = Math.floor((WORLD.height - GRID.origin) / (GRID.cell + GRID.gapY));
  const columns = Math.floor((WORLD.width - GRID.origin) / (GRID.cell + GRID.gapX));
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < GRID.columns; c++) cells.push({ r, c });
  for (let r = 0; r < rows; r++) for (let c = GRID.columns; c < columns; c++) cells.push({ r, c });
  return { cells, mainRegionSize: rows * GRID.columns };
}

function overlaps(a, b) {
  return a.x < b.x + GRID.cell && b.x < a.x + GRID.cell && a.y < b.y + GRID.cell && b.y < a.y + GRID.cell;
}

// Gives every file without a saved Canvas position the next free cell,
// grouped by folder. Returns just the newly placed ones, so they can be saved.
function placeNewFiles() {
  const { folders, files } = state.workspace;
  const positions = state.layout.positions;
  const taken = files.map((file) => positions[file.path]).filter(Boolean);
  const { cells, mainRegionSize } = cellOrder();
  const placed = {};
  let cursor = 0;

  for (const folder of folders) {
    let placedAny = false;
    for (const file of files) {
      if (file.folder !== folder.path || positions[file.path]) continue;
      while (cursor < cells.length && taken.some((pos) => overlaps(pos, cellOrigin(cells[cursor].r, cells[cursor].c)))) cursor += 1;
      const cell = cells[Math.min(cursor, cells.length - 1)]; // world full: stack on the last cell
      const pos = cellOrigin(cell.r, cell.c);
      positions[file.path] = pos;
      placed[file.path] = pos;
      taken.push(pos);
      placedAny = true;
      cursor += 1;
    }
    // The next folder starts on a fresh row.
    if (placedAny && cursor < mainRegionSize && cursor % GRID.columns !== 0) {
      cursor = (Math.floor(cursor / GRID.columns) + 1) * GRID.columns;
    }
  }
  return placed;
}

// New items (pasted links, Browse results) go where you're looking: each
// takes the free spot nearest the centre of the view, searching outward ring
// by ring on the card grid, so they never land on top of other cards.
const NEAR_VIEW_SEARCH_RINGS = 12;
export function placeNearView(paths) {
  const center = screenToWorld(viewportSize().width / 2, viewportSize().height / 2);
  const cellX = GRID.cell + GRID.gapX;
  const cellY = GRID.cell + GRID.gapY;
  const origin = { x: center.x - GRID.cell / 2, y: center.y - GRID.cell / 2 };
  const taken = Object.values(state.layout.positions);
  const isFree = (pos) => !taken.some((t) => overlaps(t, pos));
  const placed = {};

  for (const path of paths) {
    let spot = null;
    for (let ring = 0; ring <= NEAR_VIEW_SEARCH_RINGS && !spot; ring += 1) {
      // Cells on this ring, nearest the centre first.
      const cells = [];
      for (let dy = -ring; dy <= ring; dy += 1) {
        for (let dx = -ring; dx <= ring; dx += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) === ring) cells.push({ dx, dy });
        }
      }
      cells.sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy));
      for (const { dx, dy } of cells) {
        const pos = {
          x: Math.round(clamp(origin.x + dx * cellX, 0, WORLD.width - GRID.cell)),
          y: Math.round(clamp(origin.y + dy * cellY, 0, WORLD.height - GRID.cell)),
        };
        if (isFree(pos)) { spot = pos; break; }
      }
    }
    spot ||= { x: Math.round(origin.x), y: Math.round(origin.y) }; // everything's full: stack
    placed[path] = spot;
    taken.push(spot);
  }
  Object.assign(state.layout.positions, placed);
  savePositions(placed, { tracked: false }); // part of adding them, not a move
}

// A card's spot on the Canvas view — 2×2 and Line fall back to it for cards
// you haven't moved there.
export function canvasPosition(file) {
  return state.layout.positions[file.path] || { x: GRID.origin, y: GRID.origin };
}

// ---- Cards -------------------------------------------------------------------------

function positionCard(card, file) {
  const view = activeView();
  const pos = view.usesCards ? view.positionOf(file) : canvasPosition(file);
  card.style.left = `${pos.x}px`;
  card.style.top = `${pos.y}px`;
}

// Moves every card to where the active view wants it; `animate` glides them.
export function relayoutCards({ animate = false } = {}) {
  if (animate) {
    world.classList.add('is-view-transition');
    clearTimeout(relayoutCards.timer);
    relayoutCards.timer = setTimeout(() => world.classList.remove('is-view-transition'), VIEW_TRANSITION_MS);
  }
  emitMotion(animate ? VIEW_TRANSITION_MS : 0); // arrows follow the gliding cards
  const byId = new Map(state.workspace.files.map((file) => [file.id, file]));
  for (const card of cardLayer.children) {
    const file = byId.get(card.dataset.fileId);
    if (file) positionCard(card, file);
  }
}

// ---- Dragging (cards, and anything else on the canvas) --------------------------------

// Dragging moves a whole selection at once — cards, plus notes, drawings and
// frames (annotations/). Each kind registers a provider:
//   provider(ids, view) → movers [{ lift(), apply(dx, dy), commit() }]
// apply gets the world-space movement so far; commit saves (all commits land
// in the same moment, so the drag is one undo step).
const moverProviders = [];
export function addMoverProvider(provider) {
  moverProviders.push(provider);
}

// Things that redraw when something moves (arrows): called on every drag
// frame, and with a duration while cards glide between views.
const motionListeners = [];
export function onMotion(listener) {
  motionListeners.push(listener);
}
function emitMotion(durationMs = 0) {
  motionListeners.forEach((listener) => listener(durationMs));
}

// Starts a drag from a press on the item `primaryId`. If it's selected, the
// whole selection moves (or `ids`, when given — a frame and its contents).
// A release without moving calls onClick(event) instead; after a real drag,
// the click that follows is swallowed.
export function startGroupDrag(event, primaryId, { ids = null, onClick = null } = {}) {
  const view = activeView();
  const moving = ids || (isSelected(primaryId) && selectionSize() > 1 ? selectedIds() : [primaryId]);
  const movers = moverProviders.flatMap((provider) => provider(moving, view));
  const start = { x: event.clientX, y: event.clientY };
  let dragging = false;

  const move = (e) => {
    if (e.buttons === 0) { up(e); return; } // released outside the window
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!dragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      movers.forEach((m) => m.lift?.());
    }
    // Screen movement ÷ zoom = world movement.
    movers.forEach((m) => m.apply(dx / camera.zoom, dy / camera.zoom));
    emitMotion();
  };
  const up = (e) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (!dragging) { onClick?.(e); return; }
    movers.forEach((m) => m.commit());
    emitMotion();
    swallowNextClick();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// Cards: in the views that show them, each kept inside the world. Where a drop
// is saved depends on the view (Canvas, 2×2, Line each keep their own).
addMoverProvider((ids, view) => {
  if (!view.usesCards) return [];
  const wanted = new Set(ids);
  return state.workspace.files.filter((file) => wanted.has(file.id)).flatMap((file) => {
    const card = findCardElement(file.id);
    if (!card) return [];
    const origin = { ...view.positionOf(file) };
    let current = origin;
    return [{
      lift() {
        topZ += 1;
        card.style.setProperty('--card-z', topZ);
        card.classList.add('is-dragging');
      },
      apply(dx, dy) {
        current = {
          x: Math.round(clamp(origin.x + dx, 0, WORLD.width - card.offsetWidth)),
          y: Math.round(clamp(origin.y + dy, 0, WORLD.height - card.offsetHeight)),
        };
        card.style.left = `${current.x}px`;
        card.style.top = `${current.y}px`;
      },
      commit() {
        card.classList.remove('is-dragging');
        view.moveCard(file, current);
      },
    }];
  });
});

// The keyboard: Tab reaches every card (and List row). Enter opens it
// (Shift+Enter or Space selects), like a click and a Shift-click.
// The cards (or rows) are one Tab stop together — arrow keys move between
// them by position — so Tab gets past a canvas of hundreds in one press.
const FIELD_SELECTOR = '.file-card-wrapper, .list-row';
const fieldOf = (item) => [...item.parentElement.closest('.card-layer, .list-layer').querySelectorAll(FIELD_SELECTOR)];

export function makeKeyboardReachable(card, file) {
  card.tabIndex = -1; // applyFilters() picks the field's Tab stop
  // Its own controls (play, scrubber) aren't extra Tab stops — Enter opens
  // the file, where they are.
  card.querySelectorAll('button, [tabindex]').forEach((control) => { control.tabIndex = -1; });
  card.setAttribute('role', 'group');
  card.setAttribute('aria-roledescription', labelForType(file.type));
  card.setAttribute('aria-label', displayTitle(file));
  card.addEventListener('keydown', (event) => {
    if (event.target !== card) return; // its own buttons and fields
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      openFocus(file);
    } else if (event.key === ' ' || (event.key === 'Enter' && event.shiftKey)) {
      event.preventDefault();
      toggleSelected(file.id);
    } else if (isArrowKey(event.key) && !event.metaKey && !event.altKey) {
      event.preventDefault();
      nearestInDirection(card, fieldOf(card), event.key)?.focus();
    }
  });
  // Tabbing to a card off screen glides the camera to it, instead of the
  // browser scrolling the canvas element under the camera's transform.
  card.addEventListener('focus', () => {
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
    takeRovingStop(card, fieldOf(card));
    if (!card.matches(':focus-visible')) return; // a click, not the keyboard
    const box = card.getBoundingClientRect();
    if (box.left < 0 || box.top < 0 || box.right > window.innerWidth || box.bottom > window.innerHeight) centerOnCard(file.id);
  });
}

// Press and move past the threshold to drag; release without moving to open
// (or, with Shift or ⌘, to select). Presses on the card's own controls (play,
// scrubber) are left alone.
function makeInteractive(card, file) {
  card.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || spaceHeld || event.target.closest('button, .media-scrubber')) return;
    if (!activeView().usesCards) return;
    startGroupDrag(event, file.id);
  });

  card.addEventListener('click', (event) => {
    if (event.target.closest('button, .media-scrubber')) return;
    if (event.shiftKey || event.metaKey) toggleSelected(file.id);
    else openFocus(file);
  });
  // Two-finger click (or Control-click) selects too.
  card.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation(); // not the canvas menu
    toggleSelected(file.id);
  });
  // No native image/video drag ghost.
  card.addEventListener('dragstart', (event) => event.preventDefault());

  makeKeyboardReachable(card, file);
}

// ---- Card size (the corner) ----------------------------------------------------------

// Drag a card's bottom-right corner to resize it. Nothing is drawn there —
// the cursor changes on hover. Images, video and PDFs keep their shape;
// notes, links and audio take any width and height, their text reflowing at
// the same size. Corners, icons and controls never change. Saved per file
// (world px); Canvas, 2×2 and Line all show it. Double-click the corner for
// the normal size.
const SIZE_LIMITS = { min: 120, max: 4000 };
// Smallest a card can be made, per type (world px): audio keeps room for its
// waveform above the play button and time; text cards for a line or two.
const MIN_SIZE = { audio: { w: 280, h: 140 }, markdown: { w: 180, h: 140 }, link: { w: 180, h: 140 } };

function addResizeHandle(wrapper, file) {
  const handle = el('div', 'card-resize');
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || spaceHeld) return;
    event.stopPropagation(); // not a card drag
    event.preventDefault();
    const inner = wrapper.querySelector('.file-card');
    const start = { x: event.clientX, y: event.clientY, w: inner.offsetWidth, h: inner.offsetHeight };
    const proportional = keepsAspect(file);
    let size = { w: start.w, h: start.h };
    wrapper.classList.add('is-resizing');
    const move = (e) => {
      if (e.buttons === 0) { up(); return; }
      let w = start.w + (e.clientX - start.x) / camera.zoom;
      let h = start.h + (e.clientY - start.y) / camera.zoom;
      if (proportional) {
        // Along the diagonal: whichever way you pull further wins.
        const grow = Math.max(w / start.w, h / start.h);
        w = start.w * grow;
        h = start.h * grow;
      }
      const min = MIN_SIZE[file.type] || { w: SIZE_LIMITS.min, h: SIZE_LIMITS.min };
      const fitW = (n) => Math.round(clamp(n, min.w, SIZE_LIMITS.max));
      const fitH = (n) => Math.round(clamp(n, min.h, SIZE_LIMITS.max));
      size = proportional
        ? { w: fitW(w), h: Math.round((fitW(w) * start.h) / start.w) }
        : { w: fitW(w), h: fitH(h) };
      inner.style.width = `${size.w}px`;
      inner.style.height = `${size.h}px`;
      inner.classList.add('is-sized');
      emitMotion(); // arrows follow the edge
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      wrapper.classList.remove('is-resizing');
      swallowNextClick();
      if (size.w === start.w && size.h === start.h) return;
      state.layout.sizes ||= {};
      state.layout.sizes[file.path] = size;
      saveLayoutParts({ sizes: state.layout.sizes });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  // Double-click the corner: back to the normal size.
  handle.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    if (!state.layout.sizes?.[file.path]) return;
    delete state.layout.sizes[file.path];
    saveLayoutParts({ sizes: state.layout.sizes });
    refreshCard(file);
    emitMotion();
  });
  wrapper.appendChild(handle);
}

function createCardElement(file) {
  const card = buildCard(file);
  if (!card) return null;
  addResizeHandle(card, file);
  positionCard(card, file);
  makeInteractive(card, file);
  addCommentBadge(card, file);
  return card;
}

export function renderCanvas() {
  const { folders, files } = state.workspace;
  cardLayer.innerHTML = '';

  emptyHint.hidden = files.length > 0;
  emptyHint.textContent = folders.length === 0 ? 'Add a folder to get started' : 'No supported files in your folders yet';
  minimap.hidden = files.length === 0;

  const placed = placeNewFiles();
  if (Object.keys(placed).length > 0) savePositions(placed, { tracked: false });

  for (const file of files) {
    const card = createCardElement(file);
    if (card) cardLayer.appendChild(card);
  }

  // Reopen in the last view, where you left it (once — later re-renders
  // keep whatever view and camera are current).
  if (!viewStarted) {
    viewStarted = true;
    startInitialView();
  } else {
    activeView().render?.();
  }
  renderAnnotations();
  applyFilters();
  updateMinimap();
}

export function findCardElement(fileId) {
  return cardLayer.querySelector(`[data-file-id="${CSS.escape(fileId)}"]`);
}

// Rebuilds one card in place — e.g. after its metadata was edited, so the
// hover caption shows the new title. Views showing it differently (List) refresh too.
export function refreshCard(file) {
  const current = findCardElement(file.id);
  const next = createCardElement(file);
  if (current && next) {
    next.style.setProperty('--card-z', current.style.getPropertyValue('--card-z'));
    current.replaceWith(next);
  }
  VIEWS.forEach((view) => view.onFileChanged?.(file));
  applyFilters(); // an edited value may change whether it matches
}

// While filters are on, dims every card (and List row) that doesn't match
// and lifts matching cards above the rest (see .is-filter-match in styles/).
export function applyFilters() {
  const active = hasActiveFilters();
  const byId = new Map(state.workspace.files.map((file) => [file.id, file]));
  for (const node of world.querySelectorAll('.file-card-wrapper, .list-row')) {
    const file = byId.get(node.dataset.fileId);
    const matches = Boolean(file) && matchesFilters(file);
    node.classList.toggle('is-filtered-out', Boolean(file) && !matches);
    node.classList.toggle('is-filter-match', active && matches);
  }
  paintSelection(); // everything that re-renders cards or rows ends up here
  for (const layer of world.querySelectorAll('.card-layer, .list-layer')) ensureRovingStop([...layer.querySelectorAll(FIELD_SELECTOR)]);
  emitMotion(); // …so arrows re-attach to the new cards or rows
}

// Glides the view so the file is centred (used by Search) — its card, or its
// row in List view.
export function centerOnCard(fileId) {
  const selector = activeView().usesCards ? '.card-layer [data-file-id]' : '.list-layer .list-row[data-file-id]';
  const target = [...world.querySelectorAll(selector)].find((node) => node.dataset.fileId === fileId);
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const center = screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
  animateNextView();
  centerOnWorldPoint(center.x, center.y);
}

// Glides in on a card (Search): centred, zoomed so it fills about half the
// window — never past the maximum zoom. In List view, its row is centred.
const ZOOM_TO_FILL = 0.5;
export function zoomToCard(fileId) {
  if (!activeView().usesCards) { centerOnCard(fileId); return; }
  const target = findCardElement(fileId)?.querySelector('.file-card');
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const center = screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
  const { width, height } = viewportSize();
  const worldW = rect.width / camera.zoom;
  const worldH = rect.height / camera.zoom;
  const zoom = clamp(Math.min((width * ZOOM_TO_FILL) / worldW, (height * ZOOM_TO_FILL) / worldH), minZoom(), MAX_ZOOM);
  animateNextView(500);
  setView(width / 2 - center.x * zoom, height / 2 - center.y * zoom, zoom);
}
