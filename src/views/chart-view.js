// 2×2 and Line views: the whole world is the chart. 2×2 has two faint lines
// crossing at the centre; Line has one horizontal line through the middle.
// Each axis end has a label you double-click to rename; labels are pinned to
// the screen edge they point to, so they stay visible however you pan or zoom.
//
// Cards are sorted by hand. A card you haven't moved in this view sits at its
// Canvas position (and follows it); once dragged here it keeps its own spot.
// "Reset positions" (view menu) puts every card back to following Canvas.
import { state } from '../data/state.js';
import { el } from '../ui/util.js';
import {
  layers, canvasPosition, relayoutCards, onCameraChange, getCamera, viewportSize, fitWorldCamera, WORLD, clamp,
} from '../canvas.js';
import { saveLayoutParts } from '../data/persist.js';

// Screen-edge insets for pinned labels. Left and right match (12px); the
// left one would step out past the toolbar (12px padding + 32px button +
// 24px) if the axis could reach the top-left row of buttons or Organize —
// with one row up top, the axis's own limits keep it clear of both. The top one clears the Add button; the minimap bottom-
// right keeps the axis lines' labels above and left of it.
const LABEL_INSET = { left: 12, right: 12, top: 56, bottom: 12, minimapClearance: 88 };
const TOOLBAR_CLEAR_X = 68;     // past the left toolbar
const TOP_TOOLBAR_BOTTOM = 54;  // the top-left buttons' one row (12 + 32), plus half a label
const BOTTOM_TOOLBAR_TOP = 56;  // Organize, bottom left: this far up from the bottom

function createChartView({ id, label, icon, shortcut, ends, defaults }) {
  let labelEls = {};
  let active = false;

  const board = () => {
    state.layout.boards[id] ||= { labels: { ...defaults }, positions: {} };
    return state.layout.boards[id];
  };
  const saveBoards = () => saveLayoutParts({ boards: state.layout.boards });

  // Keeps each label at its screen edge, lined up with its axis line.
  function pinLabels() {
    if (!active) return;
    const camera = getCamera();
    const { width, height } = viewportSize();
    const axisY = clamp(WORLD.height / 2 * camera.zoom + camera.y, LABEL_INSET.top, height - LABEL_INSET.minimapClearance);
    // The top label sits level with the toolbar, so it never goes left of it.
    const axisX = clamp(WORLD.width / 2 * camera.zoom + camera.x, TOOLBAR_CLEAR_X, width - LABEL_INSET.minimapClearance);
    const besideToolbar = axisY < TOP_TOOLBAR_BOTTOM || axisY > height - BOTTOM_TOOLBAR_TOP;
    const leftX = besideToolbar ? TOOLBAR_CLEAR_X : LABEL_INSET.left;
    const place = { left: [leftX, axisY], right: [width - LABEL_INSET.right, axisY], top: [axisX, LABEL_INSET.top], bottom: [axisX, height - LABEL_INSET.bottom] };
    for (const end of ends) {
      const [x, y] = place[end];
      labelEls[end].style.left = `${x}px`;
      labelEls[end].style.top = `${y}px`;
    }
  }

  // Double-click to rename; Enter or clicking away keeps it, Escape cancels,
  // and an empty label goes back to its default.
  function editLabel(node, end) {
    node.contentEditable = 'true';
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    let cancelled = false;
    const onKey = (event) => {
      if (event.key === 'Enter') { event.preventDefault(); node.blur(); }
      if (event.key === 'Escape') { cancelled = true; node.blur(); }
    };
    node.addEventListener('keydown', onKey);
    node.addEventListener('blur', () => {
      node.removeEventListener('keydown', onKey);
      node.contentEditable = 'false';
      if (!cancelled) {
        board().labels[end] = node.textContent.trim() || defaults[end];
        saveBoards();
      }
      node.textContent = board().labels[end];
    }, { once: true });
  }

  function buildStructure() {
    layers.structure.innerHTML = '';
    layers.structure.appendChild(el('div', 'chart-axis chart-axis--horizontal'));
    if (ends.includes('top')) layers.structure.appendChild(el('div', 'chart-axis chart-axis--vertical'));

    labelEls = {};
    for (const end of ends) {
      const node = el('div', `axis-label axis-label--${end}`, board().labels[end] || defaults[end]);
      node.title = 'Double-click to rename';
      node.addEventListener('dblclick', () => { if (!node.isContentEditable) editLabel(node, end); });
      labelEls[end] = node;
      layers.overlay.appendChild(node);
    }
    pinLabels();
  }

  let listening = false; // registered on first use — never while modules are still loading

  return {
    id,
    label,
    icon,
    shortcut,
    usesCards: true,

    positionOf(file) {
      return board().positions[file.path] || canvasPosition(file);
    },

    moveCard(file, pos) {
      board().positions[file.path] = pos;
      saveBoards();
    },

    resetPositions() {
      board().positions = {};
      saveBoards();
      relayoutCards({ animate: true });
    },

    enter() {
      active = true;
      if (!listening) { onCameraChange(pinLabels); listening = true; }
      buildStructure();
    },

    leave() {
      active = false;
      layers.structure.innerHTML = '';
      Object.values(labelEls).forEach((node) => node.remove());
      labelEls = {};
    },

    // First visit: out to the whole chart.
    firstCamera: () => fitWorldCamera(),
  };
}

export const quadView = createChartView({
  id: 'quad',
  label: '2×2',
  icon: 'grid_view',
  shortcut: '2',
  ends: ['left', 'right', 'top', 'bottom'],
  defaults: { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' },
});

export const lineView = createChartView({
  id: 'line',
  label: 'Line',
  icon: 'linear_scale',
  shortcut: '3',
  ends: ['left', 'right'],
  defaults: { left: 'Left', right: 'Right' },
});
