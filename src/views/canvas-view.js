// Canvas view: cards placed freely, plus topic labels — low-contrast grey
// pills that sit above the cards so they're always visible. Topics are just
// labels; nothing is attached to them.
//
//   double-click empty canvas   new topic, ready to type
//   double-click a topic        rename it
//   drag a topic                move it
//   clear its text / select it and press Delete   remove it
import { state } from '../data/state.js';
import { el } from '../ui/util.js';
import { layers, canvasPosition, clamp, getCamera, refreshMinimapGlyph, WORLD, DRAG_THRESHOLD_PX } from '../canvas.js';
import { savePositions, saveLayoutParts } from '../data/persist.js';

let selectedId = null;

function saveTopics() {
  saveLayoutParts({ topics: state.layout.topics });
  refreshMinimapGlyph(); // its dots mirror the topics
}

function newId() {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function select(id) {
  selectedId = id;
  for (const pill of layers.topics.children) pill.classList.toggle('is-selected', pill.dataset.topicId === id);
}

function removeTopic(id) {
  state.layout.topics = state.layout.topics.filter((topic) => topic.id !== id);
  if (selectedId === id) selectedId = null;
  saveTopics();
  renderTopics();
}

// Double-click (or a brand-new topic): type in place. Enter or clicking away
// keeps it, Escape cancels; an empty topic is removed.
function editTopic(pill, topic) {
  const before = topic.text;
  pill.contentEditable = 'true';
  pill.focus();
  const range = document.createRange();
  range.selectNodeContents(pill);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);

  let cancelled = false;
  const onKey = (event) => {
    event.stopPropagation(); // keep Delete/Backspace from removing the topic itself
    if (event.key === 'Enter') { event.preventDefault(); pill.blur(); }
    if (event.key === 'Escape') { cancelled = true; pill.blur(); }
  };
  pill.addEventListener('keydown', onKey);
  pill.addEventListener('blur', () => {
    pill.removeEventListener('keydown', onKey);
    pill.contentEditable = 'false';
    const text = cancelled ? before : pill.textContent.trim();
    if (!text) { removeTopic(topic.id); return; }
    topic.text = text;
    pill.textContent = text;
    saveTopics();
  }, { once: true });
}

function makeDraggable(pill, topic) {
  pill.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pill.isContentEditable) return;
    event.stopPropagation();
    select(topic.id);
    const start = { x: event.clientX, y: event.clientY, topicX: topic.x, topicY: topic.y };
    let dragging = false;
    const move = (e) => {
      if (e.buttons === 0) { up(); return; }
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      const { zoom } = getCamera();
      topic.x = Math.round(clamp(start.topicX + dx / zoom, 0, WORLD.width));
      topic.y = Math.round(clamp(start.topicY + dy / zoom, 0, WORLD.height));
      pill.style.left = `${topic.x}px`;
      pill.style.top = `${topic.y}px`;
      refreshMinimapGlyph();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (dragging) saveTopics();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  pill.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    if (!pill.isContentEditable) editTopic(pill, topic);
  });
}

function createPill(topic) {
  const pill = el('div', 'topic-pill', topic.text);
  pill.dataset.topicId = topic.id;
  pill.style.left = `${topic.x}px`; // centred on (x, y) — see .topic-pill
  pill.style.top = `${topic.y}px`;
  pill.classList.toggle('is-selected', topic.id === selectedId);
  makeDraggable(pill, topic);
  return pill;
}

function renderTopics() {
  layers.topics.innerHTML = '';
  for (const topic of state.layout.topics) layers.topics.appendChild(createPill(topic));
  refreshMinimapGlyph();
}

// Clicking anywhere else deselects; Delete/Backspace removes the selected topic.
document.addEventListener('pointerdown', (event) => {
  if (selectedId && !event.target.closest('.topic-pill')) select(null);
});
document.addEventListener('keydown', (event) => {
  if (!selectedId || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
  if (layers.world?.dataset.view !== 'canvas' || document.activeElement?.isContentEditable
    || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  event.preventDefault();
  removeTopic(selectedId);
});

export default {
  id: 'canvas',
  label: 'Canvas',
  icon: 'scatter_plot',
  shortcut: '1',
  usesCards: true,

  positionOf: (file) => canvasPosition(file),

  moveCard(file, pos) {
    state.layout.positions[file.path] = pos;
    savePositions({ [file.path]: pos });
  },

  enter() {
    renderTopics();
  },

  leave() {
    select(null);
  },

  render() {
    renderTopics();
  },

  onEmptyDoubleClick(point) {
    const topic = { id: newId(), text: '', x: Math.round(point.x), y: Math.round(point.y) };
    state.layout.topics.push(topic);
    const pill = createPill(topic);
    layers.topics.appendChild(pill);
    editTopic(pill, topic);
  },
};
