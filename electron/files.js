// Everything that touches files on disk: recognising supported types,
// reading/writing `<file>.habitat.json` sidecars, naming new files, and
// scanning workspace folders into the file records the renderer displays.
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const FILE_TYPES = require('../shared/file-types.json');
const { readLinkFile } = require('./links');
const { readThumb } = require('./thumbs');

const SIDECAR_SUFFIX = '.habitat.json';

// Returns 'image' | 'video' | 'audio' | 'markdown', or null when unsupported.
// Driven entirely by shared/file-types.json — adding PDF later is an entry
// there plus a card builder in the renderer.
function typeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  for (const [type, def] of Object.entries(FILE_TYPES)) {
    if (def.extensions.includes(ext)) return type;
  }
  return null;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function isDirectory(p) {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

// ---- Metadata ---------------------------------------------------------------

// Metadata values are plain text. Anything else found in a hand-written file
// (numbers, lists, objects) is kept as readable text rather than dropped.
function normalizeMetadata(raw) {
  const out = {};
  for (const [key, value] of Object.entries(raw || {})) {
    if (value === null || value === undefined) continue;
    out[key] = typeof value === 'string' ? value
      : typeof value === 'object' ? JSON.stringify(value)
      : String(value);
  }
  return out;
}

// Drops blank values so files only store what was actually filled in.
function compactMetadata(metadata) {
  const out = {};
  for (const [key, value] of Object.entries(metadata || {})) {
    if (typeof value === 'string' && value.trim() !== '') out[key] = value;
  }
  return out;
}

async function readSidecar(filePath) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath + SIDECAR_SUFFIX, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return normalizeMetadata(parsed);
  } catch {
    // missing or invalid sidecar — treated as "no metadata"
  }
  return null;
}

async function writeSidecar(filePath, metadata) {
  const json = JSON.stringify(compactMetadata(metadata), null, 2);
  await fs.writeFile(filePath + SIDECAR_SUFFIX, `${json}\n`, 'utf8');
}

// Markdown written outside Habitat may carry its metadata as frontmatter.
// That's only a fallback (a sidecar always wins), and the note's file is never
// rewritten — the body returned here just has the frontmatter stripped for display.
function splitFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { metadata: null, body: text };
  const metadata = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^([^:#][^:]*):\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === 'string') value = parsed;
    } catch {
      value = value.replace(/^['"]|['"]$/g, '');
    }
    metadata[m[1].trim()] = value;
  }
  return { metadata, body: text.slice(match[0].length) };
}

// Replaces a note's text but keeps any frontmatter at its top exactly as it
// was (it may belong to another app). The body comes from Habitat's editor.
async function writeNoteBody(filePath, body) {
  let existing = '';
  try {
    existing = await fs.readFile(filePath, 'utf8');
  } catch {
    // new or unreadable — write just the body
  }
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(existing);
  const text = body.endsWith('\n') ? body : `${body}\n`;
  await fs.writeFile(filePath, (match ? match[0] : '') + text, 'utf8');
}

// ---- Naming new files ---------------------------------------------------------

function slugifyComponent(value) {
  return String(value || '')
    .normalize('NFKD') // "Sherrón" → "Sherro" + accent mark, which the next line drops
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// lastname_firstname_title, falling back to untitled_<original-name> for
// whatever parts are missing — never a blank or all-underscore name.
function buildBaseFilename(metadata, fallbackOriginalName) {
  const parts = [metadata.authorLast, metadata.authorFirst, metadata.title]
    .map(slugifyComponent)
    .filter((part, i, all) => part && all.indexOf(part) === i); // no repeats (e.g. a site named like its page)
  if (parts.length === 0) return `untitled_${slugifyComponent(fallbackOriginalName) || 'file'}`;
  return parts.join('_');
}

// Appends _2, _3, ... if the name is already taken — never overwrites.
async function resolveAvailableName(destDir, baseName, extension) {
  let candidate = `${baseName}${extension}`;
  for (let n = 2; await exists(path.join(destDir, candidate)); n += 1) {
    candidate = `${baseName}_${n}${extension}`;
  }
  return candidate;
}

// ---- Scanning ---------------------------------------------------------------

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// The shape the renderer works with for every card, whatever its source.
// `root` is the workspace folder the file belongs to (or its own folder, for
// a file saved outside the workspace).
async function buildFileRecord(absPath, root) {
  const stat = await fs.stat(absPath);
  const sidecar = await readSidecar(absPath);
  const record = {
    id: absPath,
    path: absPath,
    type: typeForPath(absPath),
    filename: path.basename(absPath),
    folder: root,
    relPath: path.relative(root, absPath),
    src: pathToFileURL(absPath).href,
    technical: {
      format: path.extname(absPath).slice(1).toUpperCase(),
      size: formatSize(stat.size),
    },
    metadata: sidecar || {},
  };

  if (record.type === 'markdown') {
    const { metadata: frontmatter, body } = splitFrontmatter(await fs.readFile(absPath, 'utf8'));
    record.markdown = body;
    if (!sidecar && frontmatter) record.metadata = normalizeMetadata(frontmatter);
  }
  if (record.type === 'link') {
    // The page it points to; its preview (image, title…) is fetched by the
    // renderer on demand (links.js) unless the sidecar already has one.
    record.url = await readLinkFile(absPath);
  }
  if (record.type === 'pdf') {
    // First-page image, if it's been drawn before (thumbs.js).
    const cached = await readThumb(absPath);
    if (cached) {
      record.thumb = cached.thumb;
      record.technical.pages = String(cached.pages);
    }
  }
  return record;
}

// Every supported file under `root`, subfolders included. Hidden files and
// folders (".git", ".DS_Store", ...) are ignored, and sidecars never become
// cards. `skipped` counts visible files Habitat can't show.
async function scanFolder(root) {
  const files = [];
  let skipped = 0;

  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile() || entry.name.endsWith(SIDECAR_SUFFIX)) continue;
      if (!typeForPath(full)) {
        skipped += 1;
        continue;
      }
      try {
        files.push(await buildFileRecord(full, root));
      } catch {
        skipped += 1;
      }
    }
  }

  await walk(root);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }));
  return { files, skipped };
}

module.exports = {
  FILE_TYPES,
  SIDECAR_SUFFIX,
  typeForPath,
  isInside,
  isDirectory,
  normalizeMetadata,
  readSidecar,
  writeSidecar,
  writeNoteBody,
  buildBaseFilename,
  resolveAvailableName,
  buildFileRecord,
  scanFolder,
};
