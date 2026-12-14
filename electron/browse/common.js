// Helpers shared by every Browse source (sources.js, scraped.js): mapping a
// record onto Habitat's fields and building a result.
const { personName, displayName } = require('./names');

const PAGE_SIZE = 20;

// Named entities the sources actually use (plus any numeric one).
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', times: '×', deg: '°', frac12: '½', frac14: '¼', frac34: '¾',
  copy: '©', reg: '®', eacute: 'é', Eacute: 'É', egrave: 'è', agrave: 'à', aacute: 'á', ccedil: 'ç',
  ouml: 'ö', uuml: 'ü', auml: 'ä', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', szlig: 'ß',
};
const decodeEntities = (text) => String(text || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
  .replace(/&([a-z]+\d*);/gi, (match, name) => ENTITIES[name] ?? match);

// One line of plain text from HTML (titles, names, short fields).
const stripHtml = (text) => decodeEntities(String(text || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Plain text from HTML that keeps its paragraphs and line breaks — for
// descriptions, which are kept whole (no length limit).
const htmlToText = (html) => decodeEntities(String(html || '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div|blockquote|li|h[1-6])>/gi, '\n\n')
  .replace(/<[^>]*>/g, ''))
  .split('\n').map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim()).join('\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

// Physical size, tidied: "8.8  6.2 cm" (a lost "×") → "8.8 × 6.2 cm"; several
// measurements (sheet, image, frame…) joined with "; ".
const dimensionsText = (value) => [].concat(value || [])
  .map((v) => stripHtml(String(v).replace(/(\d)[ \t]{2,}(?=\d)/g, '$1 × '))).filter(Boolean).join('; ');

// A library catalogue's physical description, e.g. "1 photographic print :
// gelatin silver ; 8 x 10 in." → { medium: 'Photographic print: gelatin
// silver', dimensions: '8 x 10 in.' }. Either may be ''.
const MEASURE = /\d[\d.,/ ]*\s*(cm|mm|in\b|in\.|inches|ft\b|ft\.|feet|m\b|diam)/i;
function physicalParts(text) {
  const clean = stripHtml(text).replace(/\.$/, '');
  if (!clean) return { medium: '', dimensions: '' };
  const [extent, ...rest] = clean.split(/\s+:\s+/);
  const segments = rest.join(' : ').split(/\s*;\s*/).filter(Boolean);
  const dimensions = segments.filter((s) => MEASURE.test(s));
  const details = segments.filter((s) => !MEASURE.test(s)).join(', ');
  const noun = extent.replace(/^\d+\s+/, '').replace(/\s*\(.*\)$/, '');
  const medium = /online resource/i.test(noun) ? details
    : [noun.charAt(0).toUpperCase() + noun.slice(1), details].filter(Boolean).join(': ');
  return { medium, dimensions: dimensions.join('; ') + (dimensions.length && /in$/.test(dimensions.at(-1)) ? '.' : '') };
}

// Habitat's fields for a record: the standard seven and dimensions, then
// Source, Rights, Credit, Collection, and the hidden _sourceKey.
function metadataFor(r) {
  const m = {
    ...personName(r.maker, { sortForm: r.makerSort }),
    title: stripHtml(r.title),
    date: stripHtml(r.date),
    medium: stripHtml(r.medium),
    location: stripHtml(r.location),
    dimensions: dimensionsText(r.dimensions),
    description: htmlToText(r.description),
    Source: r.url || '',
    Rights: r.licence || '',
    Credit: stripHtml(r.credit),
    Collection: r.collection,
    ...(r.extra || {}), // source-specific custom fields, e.g. Tags
    _sourceKey: r.key,
  };
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v));
}

// Builds a result and its linked item in one go.
function result(source, r) {
  return {
    key: r.key,
    type: r.type,
    title: stripHtml(r.title) || 'Untitled',
    maker: displayName(r.maker, { sortForm: r.makerSort }),
    date: stripHtml(r.date),
    thumb: r.thumb || '',
    licence: r.licence || '',
    open: r.open ?? null,
    // Text results show their opening lines in the grid instead of a picture.
    // (Line breaks kept — poems read as poems.)
    excerpt: r.type === 'markdown'
      ? String(r.text || r.description || '').replace(/<[^>]*>/g, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, 220)
      : '',
    item: r.unresolved ? null : {
      type: r.type,
      source: source.name,
      url: r.url || '',
      fileUrl: r.fileUrl || '',
      text: r.text || '',
      metadata: metadataFor({ ...r, collection: source.name }),
    },
    // kept for resolve()
    raw: r.unresolved ? r : undefined,
  };
}

const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')).toString();


module.exports = { PAGE_SIZE, stripHtml, htmlToText, decodeEntities, dimensionsText, physicalParts, metadataFor, result, qs };
