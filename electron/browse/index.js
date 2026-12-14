// Browse: search a source, then turn chosen results into linked items.
// Results are remembered by key (main process only) so the renderer just
// sends back the keys of what it picked. What's on offer — media, categories,
// their sources — comes from catalog.js; the renderer searches a category's
// sources side by side.
const { MEDIA, SOURCES } = require('./catalog');
const { cached, SourceUnavailable } = require('./http');
const { readSourceKeys, readDisabledSources, updateSettings, sourceKeyStatus } = require('../settings');

// Switched off in Settings → Sources: this source in this category, or (an
// older setting) the source everywhere.
const isOff = (off, categoryId, name) => off.has(`${categoryId}:${name}`) || off.has(name);

const resultsByKey = new Map();

// → [{ id, label, categories: [{ id, label, placeholder, sources: [{ id, name, alwaysShow, needsKey, ready }] }] }]
// ready: false when the source needs a key that isn't saved yet. Sources
// switched off in Settings → Sources aren't listed.
async function listCatalog() {
  const keys = await readSourceKeys();
  const off = await readDisabledSources();
  return MEDIA.map((m) => ({
    id: m.id,
    label: m.label,
    categories: m.categories.map((cat) => ({
      id: cat.id,
      label: cat.label,
      placeholder: cat.placeholder,
      sources: cat.sources.filter((s) => !isOff(off, cat.id, s.name)).map((s) => ({
        id: s.id, name: s.name, alwaysShow: Boolean(s.alwaysShow), needsKey: s.needsKey || null, ready: !s.needsKey || Boolean(keys[s.needsKey]),
      })),
    })),
  }));
}

// → { status: 'ok', results, total, hasMore, cursor, message } | { status: 'error', message }
async function search({ sourceId, query, page = 0, cursor = null }) {
  const source = SOURCES.find((s) => s.id === sourceId);
  if (!source) return { status: 'error', message: 'Unknown source' };
  const text = String(query || '').trim();
  if (!text && !source.allowsEmpty) return { status: 'ok', results: [], total: 0, hasMore: false };
  try {
    const keys = source.needsKey ? await readSourceKeys() : {};
    if (source.needsKey && !keys[source.needsKey]) return { status: 'error', message: 'Needs a key — Settings → Sources' };
    const found = await cached(`${sourceId}|${text}|${page}|${cursor || ''}`, () => source.search({ query: text, page, cursor, keys }));
    found.results.forEach((r) => resultsByKey.set(r.key, { ...r, sourceId }));
    // The renderer doesn't need the raw record or the item until it's added.
    const results = found.results.map(({ raw, item, ...rest }) => rest);
    return { status: 'ok', ...found, results };
  } catch (error) {
    return { status: 'error', message: error instanceof SourceUnavailable ? error.message : 'Unavailable right now' };
  }
}

// Folds a full record's details into an item's metadata:
//   description   the longer one wins (search results are often shortened)
//   replace       { key: value } — corrections that overwrite (e.g. a real
//                 place instead of a culture)
//   anything else fills a field only if it's empty
function mergeDetails(metadata, details) {
  const { replace = {}, ...fill } = details || {};
  for (const [key, value] of Object.entries(fill)) {
    if (!value) continue;
    if (key === 'description') {
      const current = metadata.description || '';
      if (value.length > current.length || /(…|\.\.\.)$/.test(current)) metadata.description = value;
    } else if (!metadata[key]) {
      metadata[key] = value;
    }
  }
  for (const [key, value] of Object.entries(replace)) if (value) metadata[key] = value;
}

// keys → { items: [linked item], failed: number }
async function resolve(keys) {
  const items = [];
  let failed = 0;
  for (const key of keys || []) {
    const r = resultsByKey.get(key);
    if (!r) { failed += 1; continue; }
    try {
      const source = SOURCES.find((s) => s.id === r.sourceId);
      const item = structuredClone(r.item || await source.resolve(r));
      // The item's full record, if the source has one: the complete
      // description, dimensions and other details search results leave out.
      // Never blocks the add.
      if (source.enrich) mergeDetails(item.metadata, await source.enrich(item).catch(() => ({})));
      items.push(item);
    } catch {
      failed += 1;
    }
  }
  return { items, failed };
}

// Settings → Sources: every category's sources, on or off, with which need a
// key and whether it's saved.
// → [{ id, label, categories: [{ id, label, sources: [{ name, on, needsKey, keySaved }] }] }]
async function listSourceSwitches() {
  const off = await readDisabledSources();
  const keys = await sourceKeyStatus();
  return MEDIA.map((m) => ({
    id: m.id,
    label: m.label,
    categories: m.categories.map((cat) => ({
      id: cat.id,
      label: cat.label,
      sources: [...new Map(cat.sources.map((s) => [s.name, s])).values()].map((s) => ({
        name: s.name, on: !isOff(off, cat.id, s.name), needsKey: s.needsKey || null, keySaved: Boolean(s.needsKey && keys[s.needsKey]),
      })),
    })),
  }));
}

// One source on or off in one category. An older all-categories entry for
// it is first split into per-category ones, so only this category changes.
function setSourceEnabled(categoryId, name, on) {
  return updateSettings((settings) => {
    const off = new Set(settings.disabledSources || []);
    if (off.has(name)) {
      off.delete(name);
      for (const m of MEDIA) for (const cat of m.categories) {
        if (cat.sources.some((s) => s.name === name)) off.add(`${cat.id}:${name}`);
      }
    }
    if (on) off.delete(`${categoryId}:${name}`);
    else off.add(`${categoryId}:${name}`);
    settings.disabledSources = [...off];
  });
}

module.exports = { listCatalog, listSourceSwitches, setSourceEnabled, search, resolve };
