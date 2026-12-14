// What a file's metadata looks like to the UI. Every file's metadata lives in
// its `<file>.habitat.json` sidecar as flat `"key": "text"` pairs:
//   - the seven STANDARD_FIELDS below (the Add panel's form);
//   - `dimensions` (physical size, typed in) and `tags` ("a, b, c") — known
//     keys with their own places in the opened file's details;
//   - any other ("custom") keys, shown after them in the order they appear in
//     the file, saved exactly as typed;
//   - keys starting with "_" are internal (e.g. _arenaBlockId) and never shown.

export const STANDARD_FIELDS = [
  { key: 'authorFirst', label: 'Author — First name' },
  { key: 'authorLast', label: 'Author — Last name' },
  { key: 'title', label: 'Title' },
  { key: 'date', label: 'Date' },
  { key: 'medium', label: 'Medium' },
  { key: 'location', label: 'Location' },
  { key: 'description', label: 'Description', multiline: true },
];

const STANDARD_KEYS = new Set([...STANDARD_FIELDS.map((field) => field.key), 'dimensions', 'tags']);

export function isStandardKey(key) {
  return STANDARD_KEYS.has(key);
}

export function isHiddenKey(key) {
  return key.startsWith('_');
}

export function customFieldKeys(metadata) {
  return Object.keys(metadata || {}).filter((key) => !isStandardKey(key) && !isHiddenKey(key));
}

// "Jane Doe" — first and last name together.
export function authorName(metadata) {
  return [metadata?.authorFirst, metadata?.authorLast].filter(Boolean).join(' ');
}

// One typed author → first/last name, the way library catalogues read it:
// "Last, First" as written; otherwise the last word is the last name.
export function splitAuthor(text) {
  const name = String(text || '').replace(/\s+/g, ' ').trim();
  if (!name) return { authorFirst: '', authorLast: '' };
  const comma = name.indexOf(',');
  if (comma > 0) return { authorFirst: name.slice(comma + 1).trim(), authorLast: name.slice(0, comma).trim() };
  const space = name.lastIndexOf(' ');
  if (space < 0) return { authorFirst: '', authorLast: name };
  return { authorFirst: name.slice(0, space), authorLast: name.slice(space + 1) };
}

// Tags are stored as one comma-separated value; → ['a', 'b'] (no blanks or repeats).
export function tagsOf(metadata) {
  const seen = new Set();
  return String(metadata?.tags || '').split(',').map((t) => t.trim())
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
}

// Files without a title fall back to their filename (minus extension).
export function displayTitle(file) {
  return file.metadata?.title || file.filename.replace(/\.[^.]+$/, '');
}

// "Jane Doe · 1962" — any missing piece is left out.
export function authorAndDate(file) {
  const m = file.metadata || {};
  return [authorName(m), m.date].filter(Boolean).join(' · ');
}

export function todayLabel() {
  return new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}
