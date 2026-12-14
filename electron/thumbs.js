// Cached PDF first-page images. The renderer draws a PDF's first page once
// (with pdf.js) and hands the PNG here; it's kept in app data, keyed by the
// file's path, size and modified time — so an edited PDF is redrawn.
//   thumbs/<key>.png    the image
//   thumbs/<key>.json   { pages, width, height }
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

function thumbsDir() {
  return path.join(app.getPath('userData'), 'thumbs');
}

// Local files key on path + size + mtime; remote ones (linked PDFs) on URL.
async function keyFor(source) {
  let id = source;
  if (!/^https?:/.test(source)) {
    const stat = await fs.stat(source);
    id = `${source}|${stat.size}|${stat.mtimeMs}`;
  }
  return crypto.createHash('sha1').update(id).digest('hex');
}

// → { thumb: file URL, pages, width, height } or null when not drawn yet.
async function readThumb(source) {
  try {
    const key = await keyFor(source);
    const info = JSON.parse(await fs.readFile(path.join(thumbsDir(), `${key}.json`), 'utf8'));
    return { thumb: pathToFileURL(path.join(thumbsDir(), `${key}.png`)).href, ...info };
  } catch {
    return null;
  }
}

async function saveThumb(source, dataUrl, info) {
  const match = /^data:image\/png;base64,(.+)$/.exec(String(dataUrl));
  if (!match) return null;
  const key = await keyFor(source);
  await fs.mkdir(thumbsDir(), { recursive: true });
  await fs.writeFile(path.join(thumbsDir(), `${key}.png`), Buffer.from(match[1], 'base64'));
  const clean = { pages: Number(info?.pages) || 0, width: Number(info?.width) || 0, height: Number(info?.height) || 0 };
  await fs.writeFile(path.join(thumbsDir(), `${key}.json`), JSON.stringify(clean));
  return readThumb(source);
}

module.exports = { readThumb, saveThumb };
