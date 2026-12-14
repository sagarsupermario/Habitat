// What Organize knows about each file, prepared once and cached:
//   - a compact catalog line for the model (id, type, title, author, year, …)
//   - a year read from free-form date text (shared/dates.mjs, like the filter slider)
//   - a 2–3 sentence summary of long notes (instead of sending the whole text)
//   - a short description of images, if "Describe images" is on (vision model)
//   - an embedding — numbers capturing the file's meaning — for grouping and placement
//   - what's inside media, when those settings are on (reading.js): text read
//     from images and PDFs, audio/video transcripts, Claude's image descriptions
// Summaries, descriptions and embeddings are cached in app data, keyed by a
// hash of what they were made from, so unchanged files are never redone.
// With Claude (no local model), notes are excerpted instead of summarised,
// lines may be longer, and there are no embeddings.
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { chat, embed } = require('./ollama');
const reading = require('./reading');

const READ_LINE_CHARS = 160; // of read text / transcript per catalog line

const NOTE_SUMMARY_THRESHOLD = 600; // shorter notes are used as they are
const NOTE_TEXT_FOR_SUMMARY = 4000;
const LINE_DESCRIPTION_LIMIT = 160;

// ---- Cache ---------------------------------------------------------------------------

let cache = null;
let dirty = false;

function cachePath() {
  let dir;
  try {
    dir = require('electron').app.getPath('userData');
  } catch {
    dir = require('node:os').tmpdir();
  }
  return path.join(dir, 'organize-cache.json');
}

async function loadCache() {
  if (cache) return cache;
  try {
    cache = JSON.parse(await fs.readFile(cachePath(), 'utf8'));
  } catch {
    cache = {};
  }
  cache.summaries ||= {};
  cache.captions ||= {};
  cache.embeddings ||= {};
  return cache;
}

async function saveCache() {
  if (!dirty) return;
  dirty = false;
  await fs.writeFile(cachePath(), JSON.stringify(cache)).catch(() => {});
}

const hash = (text) => crypto.createHash('sha1').update(text).digest('hex');
const clean = (text) => String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// ---- Pieces ----------------------------------------------------------------------------

let datesModule = null;
async function yearOf(dateText) {
  if (!dateText) return '';
  datesModule ||= await import('../../shared/dates.mjs');
  const span = datesModule.parseDateInterval(dateText);
  if (!span) return '';
  const length = span.end - span.start;
  if (length > 1.5) return `${Math.floor(span.start)}–${Math.ceil(span.end) - 1}`; // a range or decade, as years
  return String(Math.floor(span.start));
}

async function noteSummary(file, model, signal) {
  const text = clean(file.markdown);
  if (text.length <= NOTE_SUMMARY_THRESHOLD) return text;
  const key = hash(`${model}|${text.slice(0, NOTE_TEXT_FOR_SUMMARY)}`);
  if (!cache.summaries[key]) {
    const reply = await chat({
      model,
      messages: [{ role: 'user', content: `Summarise this note in 2–3 sentences: what it is about, its tone, and any people, places or dates it mentions.\n\n${text.slice(0, NOTE_TEXT_FOR_SUMMARY)}` }],
      numCtx: 4096,
    }, signal);
    cache.summaries[key] = clean(reply.message?.content).slice(0, 600);
    dirty = true;
  }
  return cache.summaries[key];
}

async function imageBytes(file) {
  if (file.linked) {
    const res = await fetch(file.src, { headers: { 'User-Agent': 'Habitat/1.0 (personal research app)' } });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  }
  return fs.readFile(file.path);
}

async function imageCaption(file, visionModel, signal) {
  const key = hash(`${visionModel}|${file.path}|${file.technical?.size || ''}`);
  if (!cache.captions[key]) {
    const bytes = await imageBytes(file).catch(() => null);
    if (!bytes) return '';
    const reply = await chat({
      model: visionModel,
      messages: [{ role: 'user', content: 'Describe this image in two sentences: its subject, style, colours and era if evident. No preamble.', images: [bytes.toString('base64')] }],
      numCtx: 4096,
    }, signal);
    cache.captions[key] = clean(reply.message?.content).slice(0, 500);
    dirty = true;
  }
  return cache.captions[key];
}

// ---- Features ----------------------------------------------------------------------------

// files → [{ id: 'f1', file, line, embedText, year, vector }]
// model / embedModel: '' to skip summaries / embeddings (vector is then undefined).
// lineLimit: characters of description (or note text) in each catalog line.
// read: { text, transcripts, descriptions } — include what reading.js has cached.
async function buildFeatures(files, { model, embedModel, visionModel, describeImages, onStep, signal, lineLimit = LINE_DESCRIPTION_LIMIT, read = {} }) {
  await loadCache();
  const features = [];
  const notes = model ? files.filter((f) => f.type === 'markdown' && clean(f.markdown).length > NOTE_SUMMARY_THRESHOLD) : [];
  const images = describeImages && visionModel ? files.filter((f) => f.type === 'image') : [];
  let summarised = 0;
  let described = 0;

  for (const [i, file] of files.entries()) {
    const m = file.metadata || {};
    const author = [m.authorFirst, m.authorLast].filter(Boolean).join(' ');
    const year = await yearOf(m.date);
    let content = '';
    if (file.type === 'markdown') {
      if (notes.includes(file)) {
        onStep(`Summarising notes (${++summarised} of ${notes.length})`);
        content = await noteSummary(file, model, signal).catch(() => clean(file.markdown).slice(0, 400));
      } else {
        content = clean(file.markdown).slice(0, Math.max(lineLimit, NOTE_SUMMARY_THRESHOLD));
      }
    } else if (images.includes(file)) {
      onStep(`Describing images (${++described} of ${images.length})`);
      content = await imageCaption(file, visionModel, signal).catch(() => '');
    } else if (read.descriptions && file.type === 'image') {
      content = await reading.cached('descriptions', file);
    }
    // Words in the image / PDF, and what's said in audio / video.
    const words = (text) => (text.split(' ').length >= 3 ? text : '');
    const readText = read.text && (file.type === 'image' || file.type === 'pdf') ? words(clean(await reading.cached('texts', file))) : '';
    const said = read.transcripts && (file.type === 'audio' || file.type === 'video') ? clean(await reading.cached('transcripts', file)) : '';
    const custom = Object.entries(m)
      .filter(([k]) => !['authorFirst', 'authorLast', 'title', 'date', 'medium', 'location', 'description'].includes(k) && !k.startsWith('_'))
      .filter(([k]) => !/^(source|rights|credit|collection)$/i.test(k)) // provenance, not meaning
      .map(([k, v]) => `${k}: ${clean(v).slice(0, 80)}`);
    const description = clean(m.description);
    const title = clean(m.title) || file.filename.replace(/\.[^.]+$/, '');

    const id = `f${i + 1}`;
    const line = [
      id, file.type, `"${title}"`, author || '—', year || clean(m.date) || '—',
      clean(m.medium), clean(m.location),
      (description || content).slice(0, lineLimit),
      description && content ? content.slice(0, 120) : '',
      readText && `reads: "${readText.slice(0, READ_LINE_CHARS)}"`,
      said && `says: "${said.slice(0, READ_LINE_CHARS)}"`,
      ...custom.slice(0, 3),
    ].filter(Boolean).join(' | ');
    const embedText = [title, file.type, author && `by ${author}`, year, m.medium, m.location, description, content, readText, said, ...custom]
      .filter(Boolean).map(clean).join('. ').slice(0, 2000);
    features.push({ id, file, line, embedText, year });
  }

  if (!embedModel) {
    await saveCache();
    return features;
  }
  // Embeddings — only for files whose text changed since last time.
  const missing = features.filter((f) => !cache.embeddings[hash(`${embedModel}|${f.embedText}`)]);
  if (missing.length) {
    onStep(`Reading meaning (${missing.length} file${missing.length === 1 ? '' : 's'})`);
    const vectors = await embed(embedModel, missing.map((f) => `search_document: ${f.embedText}`), signal);
    missing.forEach((f, i) => { cache.embeddings[hash(`${embedModel}|${f.embedText}`)] = vectors[i]; });
    dirty = true;
  }
  features.forEach((f) => { f.vector = cache.embeddings[hash(`${embedModel}|${f.embedText}`)]; });
  await saveCache();
  return features;
}

// Embeds short labels (group descriptions, axis ends) — not cached; they're new each run.
async function embedLabels(embedModel, texts, signal) {
  return embed(embedModel, texts.map((t) => `search_query: ${t}`), signal);
}

module.exports = { buildFeatures, embedLabels };
