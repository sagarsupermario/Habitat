// Project Gutenberg — public-domain books, added as a readable note (the
// opening) with a link to the whole book.
//
// Searched offline: Gutenberg asks programs not to use its search pages
// (robots.txt), and publishes its whole catalogue for this instead
// (pg_catalog.csv, ~6 MB). It's downloaded on the first search, saved in app
// data, and refreshed monthly for new books. Texts and covers come from
// /cache/epub, which is open to programs.
const zlib = require('node:zlib');
const { getText, SourceUnavailable, USER_AGENT } = require('./http');
const { PAGE_SIZE, result } = require('./common');
const { offlineDataset } = require('./datasets');

const CATALOG_URL = 'https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz';
const BOOK_EXCERPT_CHARS = 12000; // the opening, as a note; the rest is a link away
const bookUrl = (id) => `https://www.gutenberg.org/ebooks/${id}`;
const coverUrl = (id) => `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.medium.jpg`;
const textUrl = (id) => `https://www.gutenberg.org/cache/epub/${id}/pg${id}.txt`;

// RFC 4180 CSV → rows of fields (quoted fields may hold commas and line breaks).
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// "Morris, William, 1834-1896 [Illustrator]" → { name: 'Morris, William', years: '1834–1896' }
function splitAuthor(author) {
  const clean = author.replace(/\s*\[[^\]]*\]/g, '').trim();
  const years = /,\s*(\d{3,4}\??\s*(BCE)?-\s*(\d{3,4}\??)?)\s*$/.exec(clean);
  return {
    name: years ? clean.slice(0, years.index) : clean,
    years: years ? years[1].replace(/\s*-\s*/, '–') : '',
  };
}

async function buildCatalog() {
  const res = await fetch(CATALOG_URL, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new SourceUnavailable('Couldn’t download Project Gutenberg’s catalogue');
  const csv = zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8');
  const [header, ...rows] = parseCsv(csv);
  const at = Object.fromEntries(header.map((name, i) => [name, i]));
  return rows.filter((r) => r[at.Type] === 'Text' && r[at['Text#']]).map((r) => {
    const authors = (r[at.Authors] || '').split(/;\s*/).filter(Boolean);
    const others = authors.slice(1).map((a) => splitAuthor(a).name).join(' ');
    const shelves = (r[at.Bookshelves] || '').split(/;\s*/).map((s) => s.replace(/^Category:\s*/, '')).filter(Boolean);
    return {
      id: Number(r[at['Text#']]),
      title: r[at.Title].replace(/\s*\n\s*/g, ' — '),
      author: authors[0] || '',
      others, // co-authors, illustrators… — searched, not shown
      subjects: r[at.Subjects] || '',
      shelves: [...new Set(shelves)].join('; '),
      language: r[at.Language] || '',
    };
  });
}

// Search text, built on load rather than saved (it would double the file).
function addSearchText(books) {
  for (const b of books) {
    b.titleText = `${b.title} ${b.author} ${b.others}`.toLowerCase();
    b.text = `${b.titleText} ${b.subjects} ${b.shelves}`.toLowerCase();
  }
  return books;
}

const loadCatalog = offlineDataset({
  file: 'gutenberg-catalog-v2.json',
  oldFiles: ['gutenberg-catalog-v1.json'],
  build: buildCatalog,
  prepare: addSearchText,
  maxAgeDays: 30,
});

const gutenberg = {
  id: 'gutenberg',
  name: 'Project Gutenberg',
  async search({ query, page }) {
    const books = await loadCatalog();
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    // Every word must appear; books whose title or author has them all come
    // first, then English editions.
    const score = (b) => (words.every((w) => b.titleText.includes(w)) ? 2 : 0) + (b.language === 'en' ? 1 : 0);
    const matches = books.filter((b) => words.every((w) => b.text.includes(w)))
      .map((b) => ({ b, s: score(b) }))
      .sort((x, y) => y.s - x.s || x.b.id - y.b.id)
      .map((x) => x.b);
    const results = matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((b) => {
      const { name, years } = splitAuthor(b.author);
      return result(this, {
        key: `gutenberg:${b.id}`,
        type: 'markdown',
        title: b.title,
        maker: name,
        makerSort: name, // "Morris, William"
        date: years,
        description: [b.subjects, b.shelves].filter(Boolean).join('\n\n'),
        url: bookUrl(b.id),
        thumb: coverUrl(b.id),
        licence: 'Public domain in the USA',
        open: true,
        textUrl: textUrl(b.id),
        unresolved: true,
      });
    });
    return { results, total: matches.length, hasMore: (page + 1) * PAGE_SIZE < matches.length };
  },
  // On add: the book's opening as a readable note, with a link to the rest.
  async resolve(r) {
    let text = '';
    try {
      const { text: body } = await getText(r.raw.textUrl);
      const start = body.search(/\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG[^\n]*\n/i);
      const from = start >= 0 ? body.indexOf('\n', start) + 1 : 0;
      text = body.slice(from, from + BOOK_EXCERPT_CHARS).trim().replace(/\r\n/g, '\n');
    } catch {
      // no plain-text edition: the note is just the link
    }
    const { item } = result(this, { ...r.raw, unresolved: false, text: `${text}\n\n…\n\n[Read the whole book](${r.raw.url})` });
    return item;
  },
};

module.exports = { gutenberg, parseCsv, splitAuthor };
