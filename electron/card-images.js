// Card-sized copies of images. A card shows at most 400 px (800 on a Retina
// screen, more when zoomed in), but a linked museum image is often 2000 px
// or more: decoding and rescaling a hundred of those is what made zooming
// stutter. So cards show a copy at most CARD_EDGE px on its longest side,
// made once and kept in app data; the opened view still shows the original.
//   card-images/<key>.jpg|png   keyed like thumbs.js: a local file's path,
//                               size and modified time, or a remote URL
// → { src, width, height }: the copy's file URL (or the original's, when it's
//   already small or can't be resized), and the original's pixel size.
const { app, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const CARD_EDGE = 1024;
const MAX_REMOTE_BYTES = 40 * 1024 * 1024;
const PARALLEL = 4; // copies made at once — a canvas of new images doesn't flood the disk and network

const dir = () => path.join(app.getPath('userData'), 'card-images');
const isRemote = (source) => /^https?:\/\//i.test(source);

async function keyFor(source) {
  let id = source;
  if (!isRemote(source)) {
    const stat = await fs.stat(source);
    id = `${source}|${stat.size}|${stat.mtimeMs}`;
  }
  return crypto.createHash('sha1').update(`${CARD_EDGE}|${id}`).digest('hex');
}

// Original bytes → a nativeImage (null for formats it can't read).
async function load(source) {
  if (isRemote(source)) {
    const res = await fetch(source, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) Habitat/1.0' } });
    if (!res.ok || Number(res.headers.get('content-length') || 0) > MAX_REMOTE_BYTES) return null;
    return nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
  }
  return nativeImage.createFromPath(source);
}

const originalSrc = (source) => (isRemote(source) ? source : pathToFileURL(source).href);

async function make(source) {
  const key = await keyFor(source);
  const png = /\.png(\?|$)/i.test(source);
  const file = path.join(dir(), `${key}.${png ? 'png' : 'jpg'}`);
  const info = path.join(dir(), `${key}.json`);
  try {
    // Made before: the copy and the original's size.
    const size = JSON.parse(await fs.readFile(info, 'utf8'));
    return { src: size.copy ? pathToFileURL(file).href : originalSrc(source), width: size.width, height: size.height };
  } catch {
    // not yet
  }
  const image = await load(source);
  if (!image || image.isEmpty()) return null;
  const { width, height } = image.getSize();
  // Already card-sized (or an animated GIF, which a copy would freeze): the original.
  const copy = Math.max(width, height) > CARD_EDGE && !/\.gif(\?|$)/i.test(source);
  await fs.mkdir(dir(), { recursive: true });
  if (copy) {
    const scale = CARD_EDGE / Math.max(width, height);
    const small = image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
    await fs.writeFile(file, png ? small.toPNG() : small.toJPEG(85));
  }
  await fs.writeFile(info, JSON.stringify({ width, height, copy }));
  return { src: copy ? pathToFileURL(file).href : originalSrc(source), width, height };
}

// At most PARALLEL at a time; the same source asked for twice shares one job.
const pending = new Map();
const queue = [];
let running = 0;
function next() {
  while (running < PARALLEL && queue.length) {
    const { source, resolve } = queue.shift();
    running += 1;
    make(source).catch(() => null).then((result) => {
      running -= 1;
      pending.delete(source);
      resolve(result);
      next();
    });
  }
}

function cardImage(source) {
  if (!pending.has(source)) {
    pending.set(source, new Promise((resolve) => { queue.push({ source, resolve }); next(); }));
  }
  return pending.get(source);
}

module.exports = { cardImage, CARD_EDGE };
