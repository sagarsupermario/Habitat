// Browse (the globe button): search curated online collections and add what
// you pick to the canvas as linked items — nothing is downloaded until you Save.
//
//   Images · Video · Audio · Text   the medium (electron/browse/catalog.js)
//   category chips                  e.g. Graphic design, Photography, Podcasts
//   search                          runs every source in the category at once,
//                                   as you pause typing or on Enter; results
//                                   are mixed, each labelled with its source
//   source chips                    All, or just one; a source that needs a key
//                                   (Settings → Sources) is greyed until it has one
//   Open only                       on by default: hides results that aren't public
//                                   domain or openly licensed (contributed
//                                   sources like Are.na always show)
//   Results                         click to select; hover for date, licence and
//                                   source; scroll to the bottom for more. Items
//                                   already on the canvas are marked.
//   Add                             "Add N to canvas" — placed where you're looking
import { el, createIcon, createPanelButton, createSegmented } from '../ui/util.js';
import { createChip, createToggleChip } from '../ui/chip.js';
import { state } from '../data/state.js';
import { closeAnchoredPanel, onPanelClose, toggleAnchoredPanel } from './panel.js';
import { addLinkedToCanvas } from '../data/linked.js';
import { showBatchToast } from '../ui/toast.js';

const SEARCH_DELAY_MS = 600;
const LOAD_MORE_MARGIN_PX = 300; // start loading the next page this close to the bottom
const TYPE_ICONS = { audio: 'graphic_eq', video: 'movie', markdown: 'article', pdf: 'picture_as_pdf', link: 'link', image: 'image' };

// Remembered while the app is open.
const memory = { mediumId: 'images', categoryId: { images: 'art', video: 'links', audio: 'soundscape', text: 'essays' }, sourceFilter: 'all', query: '', openOnly: true };
let catalog = null;

const onCanvasKeys = () => new Set(state.workspace.files.map((f) => f.metadata?._sourceKey).filter(Boolean));

function tileFor(result, { selected, onCanvas }) {
  const tile = el('button', 'browse-tile');
  tile.type = 'button';
  tile.classList.toggle('is-selected', selected);
  tile.classList.toggle('is-on-canvas', onCanvas);
  tile.disabled = onCanvas;
  tile.setAttribute('aria-pressed', String(selected));
  tile.title = [result.title, [result.maker, result.date].filter(Boolean).join(' · '), result.sourceName, result.licence, onCanvas ? 'Already on the canvas' : '']
    .filter(Boolean).join('\n');

  const picture = el('div', `browse-tile__picture browse-tile__picture--${result.type}`);
  if (result.thumb) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = '';
    img.src = result.thumb;
    img.addEventListener('error', () => img.replaceWith(createIcon(TYPE_ICONS[result.type] || 'draft')));
    picture.appendChild(img);
  } else if (result.excerpt) {
    picture.appendChild(el('div', 'browse-tile__excerpt', result.excerpt));
  } else {
    picture.appendChild(createIcon(TYPE_ICONS[result.type] || 'draft'));
  }
  // A small type icon on pictures/excerpts (a bare tile already shows a big one).
  if (result.type !== 'image' && (result.thumb || result.excerpt)) picture.appendChild(createIcon(TYPE_ICONS[result.type], 'browse-tile__type'));
  const check = el('div', 'browse-tile__check');
  check.appendChild(createIcon('check'));
  picture.appendChild(check);
  if (onCanvas) picture.appendChild(el('div', 'browse-tile__on-canvas', 'On canvas'));

  tile.appendChild(picture);
  tile.appendChild(el('div', 'browse-tile__title', result.title));
  if (result.maker) tile.appendChild(el('div', 'browse-tile__maker', result.maker));
  tile.appendChild(el('div', 'browse-tile__source', result.sourceName));
  return tile;
}

// Several sources' results, mixed: first of each, then second of each, …
function interleave(lists) {
  const out = [];
  for (let i = 0; lists.some((l) => i < l.length); i += 1) lists.forEach((l) => { if (i < l.length) out.push(l[i]); });
  return out;
}

export function buildBrowsePanel() {
  const root = el('div', 'panel browse-panel');
  root.appendChild(el('h2', 'panel-heading', 'Browse'));

  // --- Controls ---
  const mediumRow = el('div', 'browse-media');
  const categoryRow = el('div', 'chip-row browse-chips browse-categories');
  const queryInput = el('input', 'field-input browse-controls__query');
  queryInput.type = 'text';
  queryInput.value = memory.query;
  const sourceRow = el('div', 'chip-row browse-chips browse-sources');
  const openToggle = el('div', 'chip-row browse-controls__open');
  openToggle.appendChild(createToggleChip('Open licences only', {
    on: memory.openOnly,
    info: 'Only results free to reuse (public domain or Creative Commons)',
    onChange: (on) => { memory.openOnly = on; render(); },
  }));
  root.append(mediumRow, categoryRow, queryInput, sourceRow, openToggle);

  const status = el('div', 'ui-label browse-status');
  const grid = el('div', 'browse-grid');
  const footer = el('div', 'browse-footer');
  const selectedLabel = el('span', 'ui-label');
  const addButton = createPanelButton('Add to canvas');
  footer.append(selectedLabel, addButton);
  root.append(status, grid, footer);

  // --- State for this panel ---
  // Per source: { results, page, cursor, hasMore, loading, error, message }
  let runs = new Map();
  let requestId = 0;
  const selected = new Map(); // key → result

  const medium = () => catalog.find((m) => m.id === memory.mediumId) || catalog[0];
  const category = () => medium().categories.find((c) => c.id === memory.categoryId[medium().id]) || medium().categories[0];
  const readySources = () => category().sources.filter((s) => s.ready);
  const shownSources = () => readySources().filter((s) => memory.sourceFilter === 'all' || s.id === memory.sourceFilter);
  const visible = () => interleave(shownSources().map((s) => (runs.get(s.id)?.results || [])
    .filter((r) => !memory.openOnly || r.open === true || s.alwaysShow)));

  function render() {
    const keysOnCanvas = onCanvasKeys();
    grid.innerHTML = '';
    for (const r of visible()) {
      const tile = tileFor(r, { selected: selected.has(r.key), onCanvas: keysOnCanvas.has(r.key) });
      tile.dataset.key = r.key;
      tile.addEventListener('click', () => {
        if (selected.has(r.key)) selected.delete(r.key); else selected.set(r.key, r);
        const hadFocus = document.activeElement === tile;
        render();
        // The grid is rebuilt — keep the keyboard on the same tile.
        if (hadFocus) [...grid.children].find((t) => t.dataset.key === r.key)?.focus();
      });
      grid.appendChild(tile);
    }
    // Status: searching, problems by source, what "Open only" hid.
    const active = shownSources().map((s) => ({ s, run: runs.get(s.id) })).filter((x) => x.run);
    const loading = active.some((x) => x.run.loading);
    const problems = active.filter((x) => x.run.error).map((x) => `${x.s.name}: ${x.run.error}`);
    const messages = active.map((x) => x.run.message).filter(Boolean);
    const all = active.flatMap((x) => x.run.results);
    const hidden = all.length - visible().length;
    if (!category().sources.length) status.textContent = 'Every source here is switched off — turn some on in Settings → Sources';
    else if (!memory.query && !category().sources.some((s) => s.id === 'essays')) status.textContent = '';
    else if (loading && !visible().length) status.textContent = 'Searching…';
    else {
      status.textContent = [
        !visible().length && !loading ? (hidden ? `No openly licensed results — ${hidden} hidden by "Open licences only"` : 'No results') : (hidden ? `${hidden} hidden by "Open licences only"` : ''),
        ...messages, ...problems,
        active.some((x) => x.run.hasMore) ? 'Scroll for more' : '',
      ].filter(Boolean).join(' · ');
    }
    selectedLabel.textContent = selected.size ? `${selected.size} selected` : '';
    addButton.textContent = selected.size ? `Add ${selected.size} to canvas` : 'Add to canvas';
    addButton.disabled = selected.size === 0;
  }

  // One source's next page (or first, if fresh).
  async function loadSource(source, id) {
    const run = runs.get(source.id);
    run.loading = true;
    const response = await window.habitat.browseSearch({ sourceId: source.id, query: memory.query, page: run.page, cursor: run.cursor });
    if (id !== requestId) return; // a newer search started meanwhile
    run.loading = false;
    if (response.status !== 'ok') {
      run.error = response.message || 'Unavailable right now';
      run.hasMore = false;
    } else {
      run.results.push(...response.results.map((r) => ({ ...r, sourceName: source.name })));
      run.hasMore = response.hasMore;
      run.cursor = response.cursor || null;
      run.message = response.message || '';
      run.page += 1;
    }
    render();
  }

  function search() {
    const id = ++requestId;
    runs = new Map();
    selected.clear();
    // Essays can be listed with no search (their latest); the rest need words.
    const canBrowseEmpty = (s) => s.id === 'essays';
    for (const s of readySources()) {
      if (!memory.query && !canBrowseEmpty(s)) continue;
      runs.set(s.id, { results: [], page: 0, cursor: null, hasMore: false, loading: false, error: '', message: '' });
      loadSource(s, id);
    }
    render();
  }

  function loadMore() {
    for (const s of shownSources()) {
      const run = runs.get(s.id);
      if (run && run.hasMore && !run.loading) loadSource(s, requestId);
    }
  }

  // --- The medium switch (built once, so its selection slides), then the
  // category and source chips (rebuilt for each medium / category) ---
  function buildMediumSwitch() {
    mediumRow.replaceChildren(createSegmented(
      catalog.map((m) => ({ id: m.id, label: m.label })),
      memory.mediumId,
      (id) => { memory.mediumId = id; memory.sourceFilter = 'all'; fillChips(); search(); },
    ));
  }

  function fillChips() {
    categoryRow.innerHTML = '';
    for (const c of medium().categories) {
      categoryRow.appendChild(createChip(c.label, {
        pressed: c.id === category().id,
        onClick: () => { memory.categoryId[medium().id] = c.id; memory.sourceFilter = 'all'; fillChips(); search(); },
      }));
    }
    sourceRow.innerHTML = '';
    const sources = category().sources;
    if (sources.length > 1) {
      const chip = (id, label, { ready = true, title = '' } = {}) => {
        sourceRow.appendChild(createChip(label, {
          pressed: memory.sourceFilter === id,
          disabled: !ready,
          info: title,
          onClick: () => { memory.sourceFilter = id; fillChips(); render(); },
        }));
      };
      chip('all', 'All');
      sources.forEach((s) => chip(s.id, s.name, { ready: s.ready, title: s.ready ? '' : 'Needs a free key — add it in Settings → Sources' }));
    }
    const missing = sources.filter((s) => !s.ready);
    if (missing.length) {
      const link = el('button', 'text-button browse-sources__keys', `+ ${missing.map((s) => s.name).join(', ')} (free key)`);
      link.type = 'button';
      link.addEventListener('click', () => {
        closeAnchoredPanel();
        import('../organize/settings-panel.js').then(({ buildSettingsPanel, openSettingsAt }) => {
          openSettingsAt?.('sources');
          toggleAnchoredPanel(document.getElementById('btn-logo'), buildSettingsPanel);
        });
      });
      sourceRow.appendChild(link);
    }
    queryInput.placeholder = category().placeholder || 'Search';
  }

  // --- Wiring ---
  let typingTimer = null;
  queryInput.addEventListener('input', () => {
    memory.query = queryInput.value.trim();
    clearTimeout(typingTimer);
    typingTimer = setTimeout(search, SEARCH_DELAY_MS);
  });
  queryInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    clearTimeout(typingTimer);
    search();
  });

  // Infinite scroll: the anchored panel is what scrolls.
  const scroller = document.getElementById('anchored-panel');
  const onScroll = () => {
    if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - LOAD_MORE_MARGIN_PX) loadMore();
  };
  scroller.addEventListener('scroll', onScroll);
  onPanelClose(() => {
    scroller.removeEventListener('scroll', onScroll);
    requestId += 1; // ignore anything still in flight
  });

  addButton.addEventListener('click', async () => {
    const picked = [...selected.values()];
    addButton.disabled = true;
    addButton.textContent = 'Adding…';
    const { items, failed } = await window.habitat.browseResolve(picked.map((r) => r.key));
    closeAnchoredPanel();
    const records = items.length ? await addLinkedToCanvas(items) : [];
    const added = new Set(records.map((r) => r.path));
    const names = [...new Set(picked.map((r) => r.sourceName))];
    showBatchToast({
      files: state.workspace.files.filter((f) => added.has(f.path)),
      title: `${records.length} added from ${names.length === 1 ? names[0] : `${names.length} sources`}`,
      detail: failed ? `${failed} couldn’t be added` : 'Linked — use Save to keep them on disk',
    });
  });

  // --- The catalog (asked for each time the panel opens — key status may change) ---
  window.habitat.browseCatalog().then((list) => {
    catalog = list;
    buildMediumSwitch();
    fillChips();
    if (memory.query || category().sources.some((s) => s.id === 'essays')) search();
    else render();
  });

  requestAnimationFrame(() => queryInput.focus());
  return root;
}
