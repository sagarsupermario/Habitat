// What's inside media, for Organize — each read once and cached (in app
// data, keyed by the file and its size), so later runs are instant:
//   readText(file)          text in an image or PDF: macOS Vision OCR, or a
//                           PDF's own text layer (macos-ocr.jxa)
//   transcribe(key, pcm)    speech in audio / video: Whisper, run here with
//                           transformers.js (the model, ~80 MB, downloads once
//                           into app data). The page decodes the audio — it can
//                           play anything — and sends 16 kHz samples (see
//                           src/organize/transcripts.js).
//   describeWithClaude()    what's in each image: small thumbnails to Claude
//                           (Haiku, billed), a few per request
// Local image descriptions (Ollama) stay in features.js.
const { app, nativeImage } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { readThumb } = require('../thumbs');
const { ask } = require('./claude');

const TEXT_LIMIT = 4000; // characters kept per file
const OCR_TIMEOUT_MS = 30000;
const WHISPER_MODEL = 'onnx-community/whisper-base';
const DESCRIBE_MODEL = 'claude-haiku-5-5';
const DESCRIBE_BATCH = 8;
const THUMB_WIDTH = 384; // px — enough to see what's there, cheap to send

// ---- Cache -------------------------------------------------------------------------------

let cache = null;
const cachePath = () => path.join(app.getPath('userData'), 'reading-cache.json');
const hash = (text) => crypto.createHash('sha1').update(text).digest('hex');
const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();

async function loadCache() {
  if (cache) return cache;
  try {
    cache = JSON.parse(await fs.readFile(cachePath(), 'utf8'));
  } catch {
    cache = {};
  }
  for (const kind of ['texts', 'transcripts', 'descriptions']) cache[kind] ||= {};
  return cache;
}

let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(cachePath(), JSON.stringify(cache)).catch(() => {}), 500);
}

// The same file, unchanged → the same key.
const keyFor = (file) => hash(`${file.path}|${file.technical?.size || ''}|${file.src || ''}`);

// Cached results only (for building the catalog). kind: texts | transcripts | descriptions
async function cached(kind, file) {
  return (await loadCache())[kind][keyFor(file)] || '';
}

// ---- Text in images and PDFs ------------------------------------------------------------

function ocrFile(filePath) {
  const script = path.join(__dirname, 'macos-ocr.jxa');
  return new Promise((resolve) => {
    execFile('osascript', ['-l', 'JavaScript', script, filePath], { timeout: OCR_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? '' : String(stdout).trim());
    });
  });
}

// A linked item (or a PDF's page image) as a temporary file to read.
async function withTempFile(bytes, extension, use) {
  const temp = path.join(os.tmpdir(), `habitat-read-${crypto.randomUUID()}${extension}`);
  await fs.writeFile(temp, bytes);
  try {
    return await use(temp);
  } finally {
    fs.rm(temp, { force: true }).catch(() => {});
  }
}

async function download(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Habitat/1.0 (personal research app)' } });
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

async function readTextNow(file) {
  if (file.type === 'image') {
    if (!file.linked) return ocrFile(file.path);
    const bytes = await download(file.src).catch(() => null);
    return bytes ? withTempFile(bytes, path.extname(new URL(file.src).pathname) || '.jpg', ocrFile) : '';
  }
  if (file.type === 'pdf') {
    let text = '';
    if (!file.linked) text = await ocrFile(file.path);
    else {
      const bytes = await download(file.src).catch(() => null);
      if (bytes) text = await withTempFile(bytes, '.pdf', ocrFile);
    }
    if (text !== 'pdf-no-text') return text;
    // A scanned PDF: read its first page's image instead.
    const thumb = !file.linked && await readThumb(file.path);
    const data = thumb?.thumb?.split(',')[1];
    return data ? withTempFile(Buffer.from(data, 'base64'), '.png', ocrFile) : '';
  }
  return '';
}

// files → reads what isn't cached yet. onStep reports progress.
async function readTexts(files, { onStep, signal }) {
  await loadCache();
  const todo = files.filter((f) => (f.type === 'image' || f.type === 'pdf') && !(keyFor(f) in cache.texts));
  for (const [i, file] of todo.entries()) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    onStep(`Reading text in images and PDFs (${i + 1} of ${todo.length})`);
    const text = clean(await readTextNow(file).catch(() => ''));
    cache.texts[keyFor(file)] = text.slice(0, TEXT_LIMIT); // '' is cached too: "nothing to read"
    saveSoon();
  }
}

// ---- Transcripts --------------------------------------------------------------------------

let asr = null;
async function whisper(onProgress) {
  if (asr) return asr;
  const { pipeline, env } = require('@huggingface/transformers');
  env.cacheDir = path.join(app.getPath('userData'), 'models');
  // The model is several files, downloading at once: progress is reported
  // over all of them, at most once per percent.
  const files = new Map(); // file → { loaded, total }
  let shown = -1;
  asr = await pipeline('automatic-speech-recognition', WHISPER_MODEL, {
    dtype: 'q8',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.total) return;
      files.set(p.file, { loaded: p.loaded, total: p.total });
      const sum = (k) => [...files.values()].reduce((n, f) => n + f[k], 0);
      const percent = Math.floor((sum('loaded') / sum('total')) * 100);
      if (percent !== shown && sum('total') > 1e6) {
        shown = percent;
        onProgress?.(`Downloading the speech model (${percent}%) — once only`);
      }
    },
  });
  return asr;
}

// Has this file been transcribed? (The page asks before decoding audio.)
async function hasTranscript(file) {
  await loadCache();
  return keyFor(file) in cache.transcripts;
}

// pcm: 16 kHz mono samples (Float32Array). → the transcript
// No samples (it has no sound, or couldn't be decoded): remembered as nothing to say.
async function transcribe(file, pcm, onProgress) {
  await loadCache();
  if (!pcm.length) {
    cache.transcripts[keyFor(file)] = '';
    saveSoon();
    return '';
  }
  const run = await whisper(onProgress);
  const out = await run(pcm, { chunk_length_s: 30, stride_length_s: 5 });
  const text = clean(out?.text).slice(0, TEXT_LIMIT);
  cache.transcripts[keyFor(file)] = text;
  saveSoon();
  return text;
}

// ---- Image descriptions with Claude -----------------------------------------------------------

async function thumbnail(file) {
  let image = null;
  if (file.linked) {
    const bytes = await download(file.src).catch(() => null);
    if (bytes) image = nativeImage.createFromBuffer(bytes);
  } else {
    image = nativeImage.createFromPath(file.path);
  }
  if (!image || image.isEmpty()) return null;
  if (image.getSize().width > THUMB_WIDTH) image = image.resize({ width: THUMB_WIDTH, quality: 'good' });
  return image.toJPEG(70).toString('base64');
}

// features: [{ id, file }] (images) → describes what isn't cached, a batch per request.
async function describeWithClaude(features, { key, onStep, onUsage, signal }) {
  await loadCache();
  const todo = features.filter((f) => f.file.type === 'image' && !(keyFor(f.file) in cache.descriptions));
  for (let i = 0; i < todo.length; i += DESCRIBE_BATCH) {
    const batch = todo.slice(i, i + DESCRIBE_BATCH);
    onStep(`Looking at images (${Math.min(i + DESCRIBE_BATCH, todo.length)} of ${todo.length})`);
    const content = [];
    for (const f of batch) {
      const data = await thumbnail(f.file).catch(() => null);
      if (!data) { cache.descriptions[keyFor(f.file)] = ''; continue; }
      content.push({ type: 'text', text: `${f.id}:` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
    }
    if (!content.length) continue;
    content.push({ type: 'text', text: 'For each image above, one line: "<id>: <what it shows — subject, style, colours, era if evident>", under 25 words. No other text.' });
    const reply = await ask({ key, model: DESCRIBE_MODEL, system: 'You describe images briefly and concretely.', prompt: content, maxTokens: 60 * batch.length, onUsage }, signal);
    for (const line of reply.split('\n')) {
      const m = /^\s*(f\d+)\s*:\s*(.+)$/.exec(line);
      const f = m && batch.find((x) => x.id === m[1]);
      if (f) cache.descriptions[keyFor(f.file)] = clean(m[2]).slice(0, 300);
    }
    batch.forEach((f) => { if (!(keyFor(f.file) in cache.descriptions)) cache.descriptions[keyFor(f.file)] = ''; });
    saveSoon();
  }
}

module.exports = { cached, readTexts, hasTranscript, transcribe, describeWithClaude };
