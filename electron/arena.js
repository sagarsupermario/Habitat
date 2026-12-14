// Imports a public Are.na channel into a local folder, through Are.na's v3
// API (v2 is deprecated). Images become image files, Text blocks markdown
// notes, Link blocks .webloc link files (with Are.na's preview image) and PDF
// Attachments PDFs — each with a `.habitat.json` sidecar. Embeds, nested
// channels and other attachments are skipped and counted.
const path = require('node:path');
const fs = require('node:fs/promises');
const files = require('./files');
const links = require('./links');
const { personName } = require('./browse/names');

const API = 'https://api.are.na/v3';
// Guests get 30 API requests/minute. Spacing calls 2.1s apart stays under it.
// (Downloading the files themselves goes to Are.na's CDN, not the API.)
const MIN_API_INTERVAL_MS = 2100;
// Are.na's CDN answers some user agents (e.g. curl) with an HTML page.
const DOWNLOAD_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Habitat)' };
const IMAGE_EXTENSIONS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif' };
// Hidden from the side panel (keys starting with "_" are internal); lets a
// re-import recognise blocks it already downloaded.
const BLOCK_ID_KEY = '_arenaBlockId';

class ArenaError extends Error {}

// https://www.are.na/<user>/<channel-slug> → "<channel-slug>"
function channelSlugFromUrl(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    return null;
  }
  if (!/(^|\.)are\.na$/.test(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 2 || parts[0] === 'block') return null;
  return parts[parts.length - 1];
}

function createApiClient() {
  let lastCall = 0;
  return async function apiGet(url, retried = false) {
    const wait = lastCall + MIN_API_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCall = Date.now();

    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.status === 429 && !retried) {
      await new Promise((resolve) => setTimeout(resolve, 60_000)); // limit is per minute
      return apiGet(url, true);
    }
    if ([401, 403, 404].includes(res.status)) throw new ArenaError('Channel not found or private');
    if (!res.ok) throw new ArenaError(`Are.na returned an error (${res.status})`);
    return res.json();
  };
}

// ---- Metadata -----------------------------------------------------------------

// A Habitat JSON block can sit in a block's description as a fenced code
// block; any prose around it is returned separately.
const JSON_FENCE = /```[ \t]*(?:json|habitat)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/i;

function habitatJsonFromDescription(markdown) {
  const text = markdown || '';
  const match = JSON_FENCE.exec(text);
  if (match) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const prose = (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim();
        return { json: parsed, prose };
      }
    } catch {
      // not valid JSON — treat the whole description as prose
    }
  }
  return { json: null, prose: text.trim() };
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

// Habitat JSON values win. Without JSON, Are.na's own data fills the fields;
// with JSON, Are.na's data only fills what the JSON leaves out — except the
// description, where leftover prose is used only if the JSON has none.
function blockMetadata(block) {
  const { json, prose } = habitatJsonFromDescription(block.description?.markdown);
  const fromArena = {
    ...personName(block.user?.name), // capitalised, last word as last name
    title: block.title || '',
    date: formatDate(block.created_at),
  };

  const metadata = json
    ? { ...fromArena, ...files.normalizeMetadata(json) }
    : { ...fromArena, description: (block.description?.plain || '').trim() };
  if (json && !metadata.description && prose) metadata.description = prose;

  if (!metadata.Source) metadata.Source = `https://www.are.na/block/${block.id}`;
  metadata[BLOCK_ID_KEY] = String(block.id);
  return metadata;
}

// ---- Import -------------------------------------------------------------------

// Block id → local file path, for blocks already downloaded into destDir.
async function existingBlocks(destDir) {
  const found = new Map();
  let names = [];
  try {
    names = await fs.readdir(destDir);
  } catch {
    return found;
  }
  for (const name of names) {
    if (!name.endsWith(files.SIDECAR_SUFFIX)) continue;
    const filePath = path.join(destDir, name.slice(0, -files.SIDECAR_SUFFIX.length));
    const metadata = await files.readSidecar(filePath);
    if (metadata?.[BLOCK_ID_KEY]) found.set(metadata[BLOCK_ID_KEY], filePath);
  }
  return found;
}

async function downloadImage(block) {
  const url = block.image?.src;
  if (!url) return null;
  const res = await fetch(url, { headers: DOWNLOAD_HEADERS });
  if (!res.ok) return null;
  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim();
  const extension = IMAGE_EXTENSIONS[contentType];
  if (!extension) return null; // e.g. WebP — not a type Habitat shows yet
  return { extension, data: Buffer.from(await res.arrayBuffer()) };
}

// 'added' | 'updated' | 'skipped'
async function importBlock(block, destDir, existing, addedPaths) {
  const isPdf = block.type === 'Attachment' && /pdf/i.test(block.attachment?.content_type || block.attachment?.url || '');
  if (!['Image', 'Text', 'Link'].includes(block.type) && !isPdf) return 'skipped';
  if (block.type === 'Link' && !block.source?.url) return 'skipped';
  const metadata = blockMetadata(block);
  if (block.type === 'Link' && block.image?.src) metadata._previewImage = block.image.src; // the card shows it straight away

  const existingPath = existing.get(String(block.id));
  if (existingPath) {
    await files.writeSidecar(existingPath, metadata); // refresh metadata, keep the file
    return 'updated';
  }

  let extension;
  let data;
  if (block.type === 'Image') {
    const image = await downloadImage(block);
    if (!image) return 'skipped';
    ({ extension, data } = image);
  } else if (block.type === 'Link') {
    extension = '.webloc';
    data = links.weblocContent(block.source.url);
  } else if (isPdf) {
    const res = await fetch(block.attachment.url, { headers: DOWNLOAD_HEADERS });
    if (!res.ok) return 'skipped';
    extension = '.pdf';
    data = Buffer.from(await res.arrayBuffer());
  } else {
    extension = '.md';
    data = block.content?.markdown || block.content?.plain || '';
  }

  const baseName = files.buildBaseFilename(metadata, block.title || `arena-${block.id}`);
  const fileName = await files.resolveAvailableName(destDir, baseName, extension);
  const filePath = path.join(destDir, fileName);
  await fs.writeFile(filePath, data);
  await files.writeSidecar(filePath, metadata);
  existing.set(String(block.id), filePath);
  addedPaths.push(filePath);
  return 'added';
}

// onProgress({ done, total }) fires after every block.
async function importChannel({ url, destDir, onProgress }) {
  const slug = channelSlugFromUrl(url);
  if (!slug) throw new ArenaError('That doesn’t look like an Are.na channel link');

  const apiGet = createApiClient();
  const channel = await apiGet(`${API}/channels/${encodeURIComponent(slug)}`);
  const title = channel?.title || channel?.data?.title || slug;

  const existing = await existingBlocks(destDir);
  const addedPaths = [];
  let updated = 0;
  let skipped = 0;
  let done = 0;
  let total = 0;

  for (let page = 1; ; page += 1) {
    const res = await apiGet(`${API}/channels/${encodeURIComponent(slug)}/contents?per=100&page=${page}&sort=position_asc`);
    total = res.meta?.total_count ?? total;
    for (const block of res.data || []) {
      let outcome = 'skipped';
      try {
        outcome = await importBlock(block, destDir, existing, addedPaths);
      } catch {
        outcome = 'skipped';
      }
      if (outcome === 'updated') updated += 1;
      if (outcome === 'skipped') skipped += 1;
      done += 1;
      onProgress({ done, total: Math.max(total, done) });
    }
    if (!res.meta?.has_more_pages) break;
  }

  return { title, addedPaths, updated, skipped };
}

module.exports = { importChannel, ArenaError };
