// Filters: which cards are "in". A card that doesn't match is dimmed on the
// canvas (see .is-filtered-out in styles/), never hidden or moved.
//
// Two kinds of filter:
//   - categories (Type, Folder, Author, Medium, Location, custom fields):
//     sets of checked values — OR within a category, AND across categories;
//   - a date range (state.dateRange), matched against each file's date text
//     read as a span of time (see dates.js) — a file is in if its span
//     overlaps the range; files with no readable date are out while it's set.
import { state } from './state.js';
import { FILE_TYPES } from './file-types.js';
import { customFieldKeys, tagsOf } from './metadata.js';
import { parseDateInterval } from '../../shared/dates.mjs';

// Built-in categories, in panel order. `value(file)` returns the file's value
// for that category ('' = none); a category a file can have several values
// in (Tags) has `values(file)` instead. Custom metadata fields are appended after
// these automatically (see categories()). Date isn't here: it's the range slider.
const BUILT_IN = [
  {
    key: 'type',
    label: 'Type',
    value: (file) => file.type,
    valueLabel: (value) => FILE_TYPES[value]?.label || value,
    alwaysShow: true,
  },
  {
    key: 'folder',
    label: 'Folder',
    value: (file) => file.folder,
    valueLabel: (value) => state.workspace.folders.find((f) => f.path === value)?.name || value,
    alwaysShow: true,
  },
  {
    key: 'author',
    label: 'Author',
    value: (file) => [file.metadata.authorFirst, file.metadata.authorLast].filter(Boolean).join(' '),
  },
  { key: 'medium', label: 'Medium', value: (file) => file.metadata.medium || '' },
  { key: 'location', label: 'Location', value: (file) => file.metadata.location || '' },
  { key: 'tags', label: 'Tags', values: (file) => tagsOf(file.metadata) },
];

// → every value a file has in a category ([] = none).
function valuesOf(category, file) {
  if (category.values) return category.values(file);
  const value = category.value(file);
  return value ? [value] : [];
}

// A category is "near-unique" — hidden from the panel unless searched for —
// when it has at least this many values and almost every file has its own
// (e.g. Are.na Source links, titles).
const NEAR_UNIQUE_MIN_VALUES = 8;
const NEAR_UNIQUE_RATIO = 0.8;

const byCountThenText = (a, b) => b.count - a.count
  || String(a.label).localeCompare(String(b.label), undefined, { numeric: true, sensitivity: 'base' });

function customCategory(fieldKey) {
  return { key: `custom:${fieldKey}`, label: fieldKey, value: (file) => file.metadata[fieldKey] || '' };
}

// Every category, built-in first, then each custom field found in any file
// (in the order first seen).
function categories() {
  const customKeys = [];
  for (const file of state.workspace.files) {
    for (const key of customFieldKeys(file.metadata)) if (!customKeys.includes(key)) customKeys.push(key);
  }
  return [...BUILT_IN, ...customKeys.map(customCategory)];
}

function categoryFor(key) {
  return BUILT_IN.find((category) => category.key === key)
    || (key.startsWith('custom:') ? customCategory(key.slice('custom:'.length)) : null);
}

// ---- Dates -------------------------------------------------------------------------

const dateCache = new Map(); // date text → span (parsing is cached; text repeats a lot)

function dateInterval(file) {
  const text = file.metadata?.date;
  if (!text) return null;
  if (!dateCache.has(text)) dateCache.set(text, parseDateInterval(text));
  return dateCache.get(text);
}

function matchesDateRange(file) {
  const range = state.dateRange;
  if (!range) return true;
  const span = dateInterval(file);
  return Boolean(span) && span.start < range.to && span.end > range.from;
}

export function setDateRange(range) {
  state.dateRange = range;
}

// ---- Matching ----------------------------------------------------------------------

// `except` leaves one category (or 'date') out — used for live counts, so a
// category's own checked values don't hide its other options.
export function matchesFilters(file, { except = null } = {}) {
  const categoriesMatch = Object.entries(state.filters).every(([key, values]) => {
    if (key === except) return true;
    const category = categoryFor(key);
    return !category || valuesOf(category, file).some((value) => values.has(value));
  });
  return categoriesMatch && (except === 'date' || matchesDateRange(file));
}

// What the panel lists: every category with values, each value's label and
// its live count — how many files would match if it were checked, given all
// the *other* filters.
//   [{ key, label, nearUnique, values: [{ value, label, count }] }]
export function facets() {
  return categories()
    .map((category) => {
      const counts = new Map();
      let filesWithValue = 0;
      for (const file of state.workspace.files) {
        const values = valuesOf(category, file);
        if (values.length === 0) continue;
        filesWithValue += 1;
        const live = matchesFilters(file, { except: category.key });
        for (const value of values) {
          if (!counts.has(value)) counts.set(value, 0);
          if (live) counts.set(value, counts.get(value) + 1);
        }
      }
      const values = [...counts.keys()].map((value) => ({
        value,
        label: category.valueLabel ? category.valueLabel(value) : value,
        count: counts.get(value),
      })).sort(byCountThenText);
      const nearUnique = !category.alwaysShow
        && values.length >= NEAR_UNIQUE_MIN_VALUES
        && values.length / filesWithValue >= NEAR_UNIQUE_RATIO;
      return { key: category.key, label: category.label, nearUnique, values };
    })
    .filter((facet) => facet.values.length > 0);
}

// For the date slider: the full span of dated files (stable as filters
// change), plus the spans of files matching every *other* filter, for the histogram.
export function dateSummary() {
  let min = Infinity;
  let max = -Infinity;
  for (const file of state.workspace.files) {
    const span = dateInterval(file);
    if (span) { min = Math.min(min, span.start); max = Math.max(max, span.end); }
  }
  const live = state.workspace.files.filter((file) => matchesFilters(file, { except: 'date' }));
  return {
    min,
    max,
    spans: live.map(dateInterval).filter(Boolean),
    undated: live.filter((file) => !dateInterval(file)).length,
  };
}

// ---- Changing filters --------------------------------------------------------------

export function isChecked(key, value) {
  return Boolean(state.filters[key]?.has(value));
}

export function toggleFilter(key, value) {
  const set = state.filters[key] || new Set();
  if (set.has(value)) set.delete(value); else set.add(value);
  if (set.size > 0) state.filters[key] = set; else delete state.filters[key];
}

export function clearFilters() {
  state.filters = {};
  state.dateRange = null;
}

export function hasActiveFilters() {
  return Object.keys(state.filters).length > 0 || state.dateRange !== null;
}

// Everything that's on, for the active-filters strip:
//   [{ key, value, label }] plus { key: 'date' } when a range is set.
export function activeFilterList() {
  const labels = new Map(facets().flatMap((facet) => facet.values.map((v) => [`${facet.key}\u0000${v.value}`, v.label])));
  const list = Object.entries(state.filters).flatMap(([key, values]) => [...values].map((value) => ({
    key, value, label: labels.get(`${key}\u0000${value}`) || value,
  })));
  if (state.dateRange) list.unshift({ key: 'date' });
  return list;
}

// After the workspace is re-read: forget checked values no file has any
// more, so a removed folder can't leave every card dimmed.
export function pruneFilters() {
  const present = new Map(facets().map((facet) => [facet.key, new Set(facet.values.map((v) => v.value))]));
  for (const [key, values] of Object.entries(state.filters)) {
    for (const value of values) if (!present.get(key)?.has(value)) values.delete(value);
    if (values.size === 0) delete state.filters[key];
  }
}

// The small dot on the Filter button while any filter is on.
export function updateFilterButton() {
  document.getElementById('btn-filter')?.classList.toggle('has-active-filters', hasActiveFilters());
}
