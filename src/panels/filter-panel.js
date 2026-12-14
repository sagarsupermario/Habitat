// The Filter panel (top-right button), one column, top to bottom:
//   Find        narrows every section to values containing the text
//   Active      what's on, as chips — click one to remove it
//   Date        a range slider over every file's date (any precision — see
//               dates.js) with a histogram of how many files fall where
//   Categories  Type, Folder, Author, Medium, Location, custom fields, as
//               chips with live counts. Small categories show their top few
//               values ("+N more" expands); big ones become a searchable
//               picker. Fields where nearly every file has its own value
//               (e.g. Are.na Source links) only appear when searched for.
// Changes apply to the canvas immediately.
import { el, createTextButton } from '../ui/util.js';
import { createChip } from '../ui/chip.js';
import {
  facets, dateSummary, isChecked, toggleFilter, clearFilters, setDateRange,
  hasActiveFilters, activeFilterList, updateFilterButton,
} from '../data/filters.js';
import { formatDecimalYear } from '../../shared/dates.mjs';
import { state } from '../data/state.js';
import { applyFilters } from '../canvas.js';

const TOP_VALUES = 5; // chips shown per category before "+N more"
const PICKER_THRESHOLD = 12; // categories with more values than this get a picker
const PICKER_SUGGESTIONS = 8;
const HISTOGRAM_BINS = 40;

// Remembered while the app is open.
let query = '';
const expanded = new Set();

function applyEverywhere() {
  applyFilters();
  updateFilterButton();
}

const matchesQuery = (label) => String(label).toLowerCase().includes(query.toLowerCase());

// ---- Chips -------------------------------------------------------------------------

function valueChip(facetKey, { value, label, count }, onChange) {
  const chip = createChip(label, {
    pressed: isChecked(facetKey, value),
    count,
    onClick: () => {
      toggleFilter(facetKey, value);
      onChange();
    },
  });
  chip.title = label; // long values are cut short
  return chip;
}

function removableChip(label, onRemove) {
  const chip = createChip(label, { pressed: true, removable: true, onClick: onRemove });
  chip.setAttribute('aria-label', `Remove filter ${label}`);
  return chip;
}

// ---- Date slider -------------------------------------------------------------------

// "1960 – 1975", or "Mar 1962 – Aug 1962" for ranges under two years.
function dateLabel(range) {
  const step = range.to - range.from >= 2 ? 1 : 1 / 12;
  const from = formatDecimalYear(range.from, step);
  const to = formatDecimalYear(range.to - 1e-6, step);
  return from === to ? from : `${from} – ${to}`;
}

function buildDateSection(onChange) {
  const summary = dateSummary();
  if (!Number.isFinite(summary.min)) return null; // no readable dates anywhere

  const min = Math.floor(summary.min);
  const max = Math.max(Math.ceil(summary.max), min + 1);
  // Whole years for long spans; months when everything sits within a few decades.
  const step = max - min > 30 ? 1 : 1 / 12;
  const snap = (v) => Math.min(max, Math.max(min, min + Math.round((v - min) / step) * step));
  let range = state.dateRange ? { ...state.dateRange } : { from: min, to: max };

  const section = el('div', 'filter-section');
  const titleRow = el('div', 'filter-section__title-row');
  titleRow.appendChild(el('span', 'ui-label filter-section__title', 'Date'));
  const rangeLabel = el('span', 'ui-label filter-section__value');
  titleRow.appendChild(rangeLabel);
  section.appendChild(titleRow);

  // Histogram: each file spreads one unit of weight across the span of time
  // it covers, so a "20th century" doesn't swamp precisely dated files.
  const binWidth = (max - min) / HISTOGRAM_BINS;
  const bins = new Array(HISTOGRAM_BINS).fill(0);
  for (const s of summary.spans) {
    const length = Math.max(s.end - s.start, 1e-6);
    for (let i = 0; i < HISTOGRAM_BINS; i += 1) {
      const lo = min + i * binWidth;
      const overlap = Math.min(s.end, lo + binWidth) - Math.max(s.start, lo);
      if (overlap > 0) bins[i] += overlap / length;
    }
  }
  const tallest = Math.max(...bins, 1e-6);
  const histogram = el('div', 'date-histogram');
  const bars = bins.map((weight) => {
    const bar = el('div', 'date-histogram__bar');
    bar.style.height = `${weight > 0 ? Math.max(8, (weight / tallest) * 100) : 0}%`;
    histogram.appendChild(bar);
    return bar;
  });
  section.appendChild(histogram);

  const slider = el('div', 'date-slider');
  const track = el('div', 'date-slider__track');
  const fill = el('div', 'date-slider__fill');
  const fromThumb = el('div', 'date-slider__thumb');
  const toThumb = el('div', 'date-slider__thumb');
  slider.append(track, fill, fromThumb, toThumb);
  section.appendChild(slider);

  const ends = el('div', 'date-slider__ends ui-label');
  ends.append(el('span', null, formatDecimalYear(min, step)), el('span', null, formatDecimalYear(max - 1e-6, step)));
  section.appendChild(ends);

  const note = el('div', 'ui-label filter-section__note');
  section.appendChild(note);

  const ratio = (v) => (v - min) / (max - min);
  const isAnyTime = () => range.from <= min && range.to >= max;
  function paint() {
    fromThumb.style.left = `${ratio(range.from) * 100}%`;
    toThumb.style.left = `${ratio(range.to) * 100}%`;
    fill.style.left = `${ratio(range.from) * 100}%`;
    fill.style.width = `${(ratio(range.to) - ratio(range.from)) * 100}%`;
    rangeLabel.textContent = isAnyTime() ? 'Any time' : dateLabel(range);
    bars.forEach((bar, i) => {
      const lo = min + i * binWidth;
      bar.classList.toggle('is-in', lo + binWidth > range.from && lo < range.to);
    });
    note.textContent = !isAnyTime() && summary.undated > 0
      ? `${summary.undated} file${summary.undated === 1 ? '' : 's'} without a readable date hidden` : '';
  }

  // Dragging a thumb (or pressing the track, which moves the nearer thumb)
  // filters live; the rest of the panel refreshes when you let go.
  slider.addEventListener('pointerdown', (event) => {
    const rect = track.getBoundingClientRect();
    const valueAt = (x) => snap(min + ((x - rect.left) / rect.width) * (max - min));
    const start = valueAt(event.clientX);
    const moving = Math.abs(start - range.from) <= Math.abs(start - range.to) ? 'from' : 'to';
    const move = (e) => {
      const v = valueAt(e.clientX);
      if (moving === 'from') range.from = Math.min(v, range.to - step);
      else range.to = Math.max(v, range.from + step);
      setDateRange(isAnyTime() ? null : { ...range });
      paint();
      applyEverywhere();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onChange();
    };
    move(event);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  paint();
  return section;
}

// ---- Category sections -------------------------------------------------------------

// Big categories: checked values as chips, plus a field that suggests matches.
function buildPicker(facet, onChange) {
  const wrap = el('div', 'filter-picker');
  const checked = facet.values.filter((v) => isChecked(facet.key, v.value));
  if (checked.length) {
    const chips = el('div', 'chip-row filter-chips');
    checked.forEach((v) => chips.appendChild(valueChip(facet.key, v, onChange)));
    wrap.appendChild(chips);
  }
  const input = el('input', 'field-input filter-picker__input');
  input.type = 'text';
  input.placeholder = `Find ${facet.label.toLowerCase()}… (${facet.values.length})`;
  const suggestions = el('div', 'chip-row filter-chips filter-picker__suggestions');
  const suggest = () => {
    suggestions.innerHTML = '';
    const text = input.value.trim().toLowerCase();
    if (!text) return;
    facet.values
      .filter((v) => v.count > 0 && !isChecked(facet.key, v.value) && v.label.toLowerCase().includes(text))
      .slice(0, PICKER_SUGGESTIONS)
      .forEach((v) => suggestions.appendChild(valueChip(facet.key, v, onChange)));
  };
  input.addEventListener('input', suggest);
  wrap.append(input, suggestions);
  return wrap;
}

function buildCategorySection(facet, onChange) {
  const anyChecked = facet.values.some((v) => isChecked(facet.key, v.value));
  let values = facet.values.filter((v) => v.count > 0 || isChecked(facet.key, v.value));
  if (query) values = values.filter((v) => matchesQuery(v.label));
  else if (facet.nearUnique && !anyChecked) return null; // only reachable by searching
  if (values.length === 0) return null;

  const section = el('div', 'filter-section');
  section.appendChild(el('div', 'ui-label filter-section__title', facet.label));

  if (!query && facet.values.length > PICKER_THRESHOLD) {
    section.appendChild(buildPicker(facet, onChange));
    return section;
  }

  // Top values (by live count), plus anything checked, until expanded.
  const showAll = query || expanded.has(facet.key);
  const shown = showAll ? values : values.filter((v, i) => i < TOP_VALUES || isChecked(facet.key, v.value));
  const chips = el('div', 'chip-row filter-chips');
  shown.forEach((v) => chips.appendChild(valueChip(facet.key, v, onChange)));
  const hidden = values.length - shown.length;
  if (!query && (hidden > 0 || expanded.has(facet.key))) {
    chips.appendChild(createTextButton(hidden > 0 ? `+${hidden} more` : 'Show fewer', () => {
      if (expanded.has(facet.key)) expanded.delete(facet.key); else expanded.add(facet.key);
      onChange();
    }));
  }
  section.appendChild(chips);
  return section;
}

// ---- The panel ---------------------------------------------------------------------

export function buildFilterPanel() {
  const root = el('div', 'panel filter-panel');

  const header = el('div', 'filter-panel__header');
  header.appendChild(el('h2', 'panel-heading', 'Filter'));
  const clearButton = createTextButton('Clear all', () => {
    clearFilters();
    onChange();
  });
  header.appendChild(clearButton);
  root.appendChild(header);

  const find = el('input', 'field-input filter-panel__find');
  find.type = 'text';
  find.placeholder = 'Find a value…';
  find.value = query;
  find.addEventListener('input', () => {
    query = find.value.trim();
    render();
  });
  root.appendChild(find);

  const active = el('div', 'chip-row filter-chips filter-active');
  const body = el('div', 'filter-panel__body');
  root.append(active, body);

  function render() {
    clearButton.hidden = !hasActiveFilters();

    active.innerHTML = '';
    for (const item of activeFilterList()) {
      if (item.key === 'date') {
        active.appendChild(removableChip(dateLabel(state.dateRange), () => { setDateRange(null); onChange(); }));
      } else {
        active.appendChild(removableChip(item.label, () => { toggleFilter(item.key, item.value); onChange(); }));
      }
    }

    body.innerHTML = '';
    if (!query) {
      const date = buildDateSection(onChange);
      if (date) body.appendChild(date);
    }
    for (const facet of facets()) {
      const section = buildCategorySection(facet, onChange);
      if (section) body.appendChild(section);
    }
    if (!body.children.length) {
      body.appendChild(el('div', 'ui-label filter-panel__empty', query ? `Nothing matches “${query}”` : 'Nothing to filter yet'));
    }
  }

  function onChange() {
    applyEverywhere();
    render();
  }

  render();
  requestAnimationFrame(() => find.focus());
  return root;
}
