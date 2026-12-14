// Shows an Organize plan as a live preview: the layout is rearranged in
// memory (saves are held back — see persist.js), each card's hover caption
// gains the AI's reason for its spot, and a pop-up shows the summary with
// Apply and Discard. Discard restores exactly what was there before.
//
// How each view's plan becomes positions:
//   Canvas  one cluster per topic: the topic label, then its cards in a grid
//           (or, with frames on, a named frame and a note of what the group is)
//   2×2     x/y between -1 and 1 map onto the chart; overlapping cards are nudged apart
//   Line    x maps onto the line; overlapping cards stack above and below it
//   List    groups (nested one level) with their files
// A selection (paths given) is arranged on the Canvas within the area it
// already covers; nothing else moves.
//
// The plan's extras, when present: connections → arrows; sizes (L / S) →
// bigger / smaller cards (they take more grid room); tags and details are
// only written to the files on Apply. Things Organize made are marked
// (organize: true) so the next run replaces them instead of piling up.
import { state } from '../data/state.js';
import { el, createPanelButton, createTextButton } from '../ui/util.js';
import { holdSaves, saveWholeLayout } from '../data/persist.js';
import { switchView, activeViewId, VIEWS } from '../views/index.js';
import { renderCanvas, applyFilters, fitWorldCamera, viewportSize, findCardElement, refreshCard, canvasPosition, WORLD, GRID } from '../canvas.js';
import { annotations, newId as newAnnotationId } from '../annotations/index.js';
import { PALETTE_NAMES } from '../cards/card-colors.js';
import { commitMetadata } from '../data/history.js';
import { tagsOf, splitAuthor } from '../data/metadata.js';
import { facets, updateFilterButton } from '../data/filters.js';
import { parseDateInterval } from '../../shared/dates.mjs';

const VIEW_LABELS = { canvas: 'Canvas', quad: '2×2', line: 'Line', list: 'List' };
// Functions, not constants: GRID isn't readable while modules are still loading.
const cellX = () => GRID.cell + GRID.gapX;
const cellY = () => GRID.cell + GRID.gapY;
const cardBox = () => GRID.cell; // cards fit within 400 × 400
const CLUSTER_COLUMNS = 3; // cards per row inside a topic cluster
const CLUSTERS_PER_ROW = 3;
const CLUSTER_GAP = 240; // between clusters (world px)
const TOPIC_HEADROOM = 120; // space above a cluster's cards for its topic label
const CHART_MARGIN = 500; // keeps cards off the chart's very edges
const SIZE_FACTOR = { L: 1.6, S: 0.7 }; // importance → card size
const FRAME_PAD = 48; // around a group's cards, inside its frame
const FRAME_NOTE = { top: 56, height: 96, maxWidth: 480 }; // the group's note, under the frame's name
const FRAME_HEADROOM = FRAME_NOTE.top + FRAME_NOTE.height + 32;
const FRAME_TOP_CLEARANCE = 140; // frames start at least this far in from the world's top and left, so names clear the toolbars

let snapshot = null;
let bar = null;

const newId = (prefix) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const sameText = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ---- Plan → layout -----------------------------------------------------------------

// Slots a card takes in its cluster's grid: a big card 2×2, others 1.
const slotsFor = (path, sizes) => (sizes?.[path] === 'L' ? 2 : 1);

// First-fit packing on a grid `columns` wide → { [path]: { col, row } }, rows used.
function pack(paths, columns, sizes) {
  const taken = new Set();
  const spots = {};
  let rows = 0;
  for (const path of paths) {
    const n = Math.min(slotsFor(path, sizes), columns);
    for (let cell = 0; ; cell += 1) {
      const col = cell % columns;
      const row = Math.floor(cell / columns);
      if (col + n > columns) continue;
      const cells = [];
      for (let dy = 0; dy < n; dy += 1) for (let dx = 0; dx < n; dx += 1) cells.push(`${col + dx},${row + dy}`);
      if (cells.some((c) => taken.has(c))) continue;
      cells.forEach((c) => taken.add(c));
      spots[path] = { col, row };
      rows = Math.max(rows, row + n);
      break;
    }
  }
  return { spots, rows };
}

// area: { left, top, width } to arrange within (a selection), or null for the whole canvas.
function applyCanvasPlan(plan, { area = null, scope = null } = {}) {
  const byTopic = new Map(plan.topics.map((name) => [name, []]));
  for (const a of plan.assignments) {
    const topic = [...byTopic.keys()].find((name) => sameText(name, a.topic)) || a.topic;
    if (!byTopic.has(topic)) byTopic.set(topic, []);
    byTopic.get(topic).push(a.path);
  }
  const assigned = new Set(plan.assignments.map((a) => a.path));
  const others = (scope || state.workspace.files.map((f) => f.path)).filter((p) => !assigned.has(p));
  if (others.length) byTopic.set('Other', others);

  const framed = Boolean(plan.frames);
  const headroom = framed ? FRAME_HEADROOM : TOPIC_HEADROOM;
  const origin = area ? { x: area.left, y: area.top } : { x: GRID.origin, y: GRID.origin };
  if (framed) { // names clear the toolbars along the top and left edges
    origin.x = Math.max(origin.x, FRAME_TOP_CLEARANCE);
    origin.y = Math.max(origin.y, FRAME_TOP_CLEARANCE);
  }
  // Columns per cluster, and clusters per row — fewer when the area is narrow.
  const columns = area ? Math.max(1, Math.min(CLUSTER_COLUMNS, Math.floor((area.width + GRID.gapX) / cellX()))) : CLUSTER_COLUMNS;
  const clusterWidth = columns * cellX() - GRID.gapX;
  const perRow = area ? Math.max(1, Math.floor((area.width + CLUSTER_GAP) / (clusterWidth + CLUSTER_GAP))) : CLUSTERS_PER_ROW;

  const clusters = [...byTopic.entries()].filter(([, paths]) => paths.length > 0);
  const topics = [];
  const frames = [];
  const notes = [];
  let rowTop = origin.y;
  let rowHeight = 0;
  clusters.forEach(([name, paths], i) => {
    const column = i % perRow;
    if (column === 0 && i > 0) { rowTop += rowHeight + CLUSTER_GAP; rowHeight = 0; }
    const left = origin.x + column * (clusterWidth + CLUSTER_GAP);
    const { spots, rows } = pack(paths, columns, plan.sizes);
    for (const path of paths) {
      const { col, row } = spots[path];
      state.layout.positions[path] = { x: left + col * cellX(), y: rowTop + headroom + row * cellY() };
    }
    const height = headroom + rows * cellY();
    if (framed) {
      frames.push({ id: newAnnotationId('frame'), name, x: left - FRAME_PAD, y: rowTop, w: clusterWidth + FRAME_PAD * 2, h: height - GRID.gapY + FRAME_PAD, organize: true });
      const about = plan.groupNotes?.[name];
      if (about) {
        notes.push({
          id: newAnnotationId('note'), x: left, y: rowTop + FRAME_NOTE.top, w: Math.min(clusterWidth, FRAME_NOTE.maxWidth), h: FRAME_NOTE.height,
          color: PALETTE_NAMES[i % PALETTE_NAMES.length], text: about, organize: true,
        });
      }
    } else {
      topics.push({ id: newId('t'), text: name, x: Math.round(left + clusterWidth / 2), y: rowTop + TOPIC_HEADROOM / 2 });
    }
    rowHeight = Math.max(rowHeight, height);
  });

  // Labels: a whole-canvas run replaces the topics (and Organize's frames
  // and notes); a selection's run adds its own beside the rest.
  const all = annotations();
  if (area) {
    state.layout.topics = [...state.layout.topics, ...topics];
  } else {
    state.layout.topics = topics;
    all.frames = all.frames.filter((f) => !f.organize);
    all.notes = all.notes.filter((n) => !n.organize);
  }
  all.frames.push(...frames);
  all.notes.push(...notes);

  // Frame everything that was arranged.
  const width = Math.min(clusters.length, perRow) * (clusterWidth + CLUSTER_GAP);
  const height = rowTop + rowHeight - origin.y;
  if (area) makeRoom(scope, { left: origin.x - FRAME_PAD, top: origin.y, right: origin.x + width, bottom: origin.y + height + FRAME_PAD });
  const { width: vw, height: vh } = viewportSize();
  const zoom = Math.min(1, vw / (width + GRID.origin * 2), vh / (height + GRID.origin * 2));
  // Centred across, but its left edge (and a frame's, FRAME_PAD further out)
  // and top kept clear of the toolbars (GRID.origin on screen), where the world allows.
  const leftEdge = origin.x - (framed ? FRAME_PAD : 0);
  const x = Math.max((vw - width * zoom) / 2 - origin.x * zoom, GRID.origin - leftEdge * zoom);
  return { x: Math.min(0, x), y: Math.min(0, GRID.origin - origin.y * zoom), zoom };
}

// A selection's new arrangement may cover cards that weren't in it: those
// move just below it, keeping their order and spacing — only as far as needed.
function makeRoom(scope, region) {
  const inScope = new Set(scope);
  const boxOf = (file) => {
    const pos = state.layout.positions[file.path];
    const card = findCardElement(file.id);
    return pos && { pos, right: pos.x + (card?.offsetWidth || GRID.cell), bottom: pos.y + (card?.offsetHeight || GRID.cell) };
  };
  const covered = state.workspace.files.filter((file) => {
    if (inScope.has(file.path)) return false;
    const box = boxOf(file);
    return box && box.pos.x < region.right && box.right > region.left && box.pos.y < region.bottom && box.bottom > region.top;
  });
  if (!covered.length) return;
  const top = Math.min(...covered.map((file) => state.layout.positions[file.path].y));
  for (const file of covered) {
    const pos = state.layout.positions[file.path];
    state.layout.positions[file.path] = { x: pos.x, y: Math.round(region.bottom + GRID.gapY + (pos.y - top)) };
  }
}

// Tries spots above/below (and, on 2×2, beside) until a card no longer overlaps one already placed.
function nudgeClear(pos, placed, sideways) {
  const overlaps = (p) => placed.some((q) => Math.abs(p.x - q.x) < cardBox() && Math.abs(p.y - q.y) < cardBox());
  for (let step = 0; step < 40; step += 1) {
    const k = Math.ceil(step / 2) * (step % 2 ? 1 : -1);
    const candidate = sideways && step % 4 >= 2
      ? { x: pos.x + k * cellX() * 0.5, y: pos.y }
      : { x: pos.x, y: pos.y + k * (cardBox() + GRID.gapX) };
    candidate.x = Math.max(0, Math.min(WORLD.width - cardBox(), candidate.x));
    candidate.y = Math.max(0, Math.min(WORLD.height - cardBox(), candidate.y));
    if (!overlaps(candidate)) return candidate;
  }
  return pos;
}

function applyChartPlan(view, plan) {
  const board = (state.layout.boards[view] ||= { labels: {}, positions: {} });
  board.labels = { ...board.labels, ...Object.fromEntries(Object.entries(plan.axes || {}).filter(([, v]) => v)) };
  board.positions = {};
  const placed = [];
  const halfW = WORLD.width / 2 - CHART_MARGIN;
  const halfH = WORLD.height / 2 - CHART_MARGIN;
  for (const p of plan.placements) {
    const target = {
      x: Math.round(WORLD.width / 2 + p.x * halfW - cardBox() / 2),
      y: Math.round(WORLD.height / 2 - (view === 'quad' ? p.y * halfH : 0) - cardBox() / 2),
    };
    const pos = nudgeClear(target, placed, view === 'quad');
    placed.push(pos);
    board.positions[p.path] = pos;
  }
  return fitWorldCamera();
}

function applyListPlan(plan) {
  const groups = [];
  const byName = new Map();
  const make = (name) => ({ id: newId('g'), name, collapsed: false, files: [], groups: [] });
  // Top-level groups first, then sub-groups under them (one level of nesting).
  const topLevel = plan.groups.filter((g) => !g.parent || sameText(g.parent, g.name) || !plan.groups.some((p) => sameText(p.name, g.parent)));
  for (const g of topLevel) {
    const group = make(g.name);
    groups.push(group);
    byName.set(g.name.toLowerCase(), group);
  }
  for (const g of plan.groups.filter((x) => !topLevel.includes(x))) {
    const parent = byName.get(g.parent.toLowerCase());
    const group = make(g.name);
    (parent ? parent.groups : groups).push(group);
    byName.set(g.name.toLowerCase(), group);
  }
  for (const a of plan.assignments) {
    let group = byName.get(a.group.toLowerCase());
    if (!group) {
      group = make(a.group);
      groups.push(group);
      byName.set(a.group.toLowerCase(), group);
    }
    if (!group.files.includes(a.path)) group.files.push(a.path);
  }
  state.layout.list = { initialized: true, groups };
  return VIEWS.find((v) => v.id === 'list').firstCamera();
}

// Plan filters name a category and a value; matched loosely against what the
// Filter panel offers, and ignored if nothing matches.
function applyFilterPlan(plan) {
  state.filters = {};
  state.dateRange = null;
  const available = facets();
  for (const { category, value } of plan.filters || []) {
    // A date becomes the slider's range, at whatever precision it was given.
    if (category === 'date') {
      const span = parseDateInterval(value);
      if (span) state.dateRange = { from: span.start, to: span.end };
      continue;
    }
    const facet = available.find((f) => f.key === category);
    const match = facet?.values.find((v) => sameText(v.label, value) || sameText(String(v.value), value));
    if (!match) continue;
    (state.filters[facet.key] ||= new Set()).add(match.value);
  }
}

// Hover captions: why it's there, plus any tags suggested for it.
function reasonsOf(plan) {
  const items = plan.assignments || plan.placements || [];
  return new Map(items.map((i) => {
    const tags = plan.tags?.[i.path];
    return [i.path, [i.reason, tags && `Tags: ${tags.join(', ')}`].filter(Boolean).join(' · ')];
  }).filter(([, text]) => text));
}

// The selection's area on the Canvas: where its cards are, and how wide.
function areaOf(paths) {
  const boxes = paths.map((path) => {
    const file = state.workspace.files.find((f) => f.path === path);
    const card = file && findCardElement(file.id);
    const pos = file && canvasPosition(file);
    return pos && { left: pos.x, top: pos.y, right: pos.x + (card?.offsetWidth || GRID.cell), bottom: pos.y + (card?.offsetHeight || GRID.cell) };
  }).filter(Boolean);
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  return { left, top, width: Math.max(...boxes.map((b) => b.right)) - left };
}

// Arrows: a run replaces Organize's earlier arrows among the files it covered.
function applyConnections(plan, scope) {
  if (!plan.connections) return;
  const covered = new Set(scope || state.workspace.files.map((f) => f.path));
  const all = annotations();
  all.arrows = all.arrows.filter((a) => !(a.organize && covered.has(a.from) && covered.has(a.to)));
  for (const c of plan.connections) all.arrows.push({ id: newAnnotationId('arrow'), from: c.from, to: c.to, label: c.label, organize: true });
}

// Sizes: L / S from each card's own size (or the size Organize last started
// from, so runs don't compound); files no longer marked go back.
function applySizes(plan, scope) {
  if (!plan.sizes) return;
  state.layout.sizes ||= {};
  for (const path of scope || state.workspace.files.map((f) => f.path)) {
    const current = state.layout.sizes[path];
    const mark = plan.sizes[path];
    const base = current?.organize ? { w: current.bw, h: current.bh } : null;
    if (!mark) {
      if (current?.organize) delete state.layout.sizes[path];
      continue;
    }
    const file = state.workspace.files.find((f) => f.path === path);
    const inner = file && findCardElement(file.id)?.querySelector('.file-card');
    const from = base || (current ? { w: current.w, h: current.h } : inner && { w: inner.offsetWidth, h: inner.offsetHeight });
    if (!from?.w) continue;
    const k = SIZE_FACTOR[mark];
    state.layout.sizes[path] = { w: Math.round(from.w * k), h: Math.round(from.h * k), organize: true, bw: from.w, bh: from.h };
  }
}

// On Apply: suggested tags are added; missing details filled in (never overwritten).
async function writeMetadata(plan) {
  const changed = [];
  for (const file of state.workspace.files) {
    const tags = plan.tags?.[file.path];
    const details = plan.details?.[file.path];
    if (!tags && !details) continue;
    const m = file.metadata;
    let touched = false;
    if (tags) {
      const merged = tagsOf({ tags: [...tagsOf(m), ...tags].join(',') });
      if (merged.length !== tagsOf(m).length) { m.tags = merged.join(', '); touched = true; }
    }
    for (const [key, value] of Object.entries(details || {})) {
      if (key === 'author') {
        if (!m.authorFirst && !m.authorLast) { Object.assign(m, splitAuthor(value)); touched = true; }
      } else if (!m[key]) { m[key] = value; touched = true; }
    }
    if (!touched) continue;
    await window.habitat.updateMetadata(file.path, m);
    refreshCard(file);
    changed.push(file);
  }
  commitMetadata(changed, 'Organize details');
}

// ---- Preview lifecycle -------------------------------------------------------------

function cloneFilters(filters) {
  return Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, new Set(v)]));
}

// paths: the selection this plan covers (arranged within its own area), or null.
let pending = null; // the plan, for writing its tags and details on Apply
export function startPreview(plan, { paths = null } = {}) {
  if (snapshot) restore(); // replace an earlier, unapplied preview
  const area = paths ? areaOf(paths) : null; // measured before anything moves
  snapshot = { layout: structuredClone(state.layout), filters: cloneFilters(state.filters), dateRange: state.dateRange, view: activeViewId() };
  holdSaves(true);
  pending = plan;
  applySizes(plan, paths);
  applyConnections(plan, paths);

  let camera;
  if (plan.view === 'canvas') camera = applyCanvasPlan(plan, { area, scope: paths });
  else if (plan.view === 'list') camera = applyListPlan(plan);
  else camera = applyChartPlan(plan.view, plan);
  if (!paths) applyFilterPlan(plan); // a selection's run leaves the filters alone
  state.previewReasons = reasonsOf(plan);

  renderCanvas();
  switchView(plan.view, { force: true, camera });
  updateFilterButton();
  applyFilters();
  showBar(plan);
}

function restore() {
  state.layout = snapshot.layout;
  state.filters = snapshot.filters;
  state.dateRange = snapshot.dateRange;
  state.previewReasons = null;
  const view = snapshot.view;
  snapshot = null;
  holdSaves(false);
  renderCanvas();
  switchView(view, { force: true });
  updateFilterButton();
  applyFilters();
}

function applyPreview() {
  if (!snapshot) return;
  snapshot = null;
  state.previewReasons = null;
  holdSaves(false);
  saveWholeLayout({ label: 'Organize' });
  renderCanvas(); // drops the reason lines
  hideBar();
  const plan = pending;
  pending = null;
  if (plan?.tags || plan?.details) writeMetadata(plan);
}

function discardPreview() {
  if (!snapshot) return;
  pending = null;
  restore();
  hideBar();
}

// ---- The preview pop-up ------------------------------------------------------------

function hideBar() {
  bar?.remove();
  bar = null;
}

function showBar(plan) {
  hideBar();
  bar = el('div', 'organize-preview');
  bar.appendChild(el('div', 'toast__eyebrow', `Organize preview · ${VIEW_LABELS[plan.view]}`));
  bar.appendChild(el('div', 'organize-preview__summary', plan.summary || 'Here’s a proposed arrangement.'));
  // What else it did, if anything: "3 connections · 4 resized · tags for 12 files".
  const count = (o) => Object.keys(o || {}).length;
  const extras = [
    plan.connections?.length && `${plan.connections.length} connection${plan.connections.length === 1 ? '' : 's'}`,
    count(plan.sizes) && `${count(plan.sizes)} resized`,
    plan.frames && 'frames with notes',
    count(plan.tags) && `tags for ${count(plan.tags)} file${count(plan.tags) === 1 ? '' : 's'}`,
    count(plan.details) && `details for ${count(plan.details)} file${count(plan.details) === 1 ? '' : 's'}`,
  ].filter(Boolean);
  if (extras.length) bar.appendChild(el('div', 'organize-preview__extras', extras.join(' · ')));
  bar.appendChild(el('div', 'organize-preview__hint', count(plan.tags) || count(plan.details)
    ? 'Hover a card to see why it’s there. Tags and details are written when you Apply.'
    : 'Hover a card to see why it’s there.'));
  const actions = el('div', 'organize-preview__actions');
  actions.appendChild(createTextButton('Discard', discardPreview));
  actions.appendChild(createPanelButton('Apply', applyPreview));
  bar.appendChild(actions);
  document.body.appendChild(bar);
  requestAnimationFrame(() => bar?.classList.add('is-visible'));
}
