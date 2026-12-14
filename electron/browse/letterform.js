// Letterform Archive — lettering, typography and graphic design, from its
// Online Archive's search (the same requests its own pages make).
//
// Added as links to the item on Letterform's site, without the picture:
// its images are © Letterform Archive and served only to its own pages, so
// Habitat doesn't copy them.
const { getJson, paceScraped } = require('./http');
const { PAGE_SIZE, result } = require('./common');

paceScraped('oa.letterformarchive.org');

const SITE = 'https://oa.letterformarchive.org';

// Their search returns every match at once (no paging), so a search's rows
// are kept for its later pages — the last few searches only.
const recent = new Map(); // query → rows
async function allRows(query) {
  if (!recent.has(query)) {
    const where = [`searchText:${query}`, 'queryid:habitat'].join(';'); // "where=" conditions, joined with ";"
    const data = await getJson(`${SITE}/search/items?where=${encodeURIComponent(where)}`);
    recent.set(query, data.rows || []);
    if (recent.size > 8) recent.delete(recent.keys().next().value);
  }
  return recent.get(query);
}

// Their search text is "Title::id::description" — the description part.
const descriptionOf = (row) => String(row.searchtext || '').split('::').slice(2).join(' ').trim();

const letterform = {
  id: 'letterform',
  name: 'Letterform Archive',
  alwaysShow: true, // in copyright, for reference: shown with "Open licences only" too
  async search({ query, page }) {
    const all = await allRows(query);
    const rows = all.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const results = rows.map((row) => result(this, {
      key: `letterform:${row.workid}`,
      type: 'link',
      title: row.title,
      maker: row.all_creators || '',
      date: row.decade_friendly || '',
      description: descriptionOf(row),
      url: `${SITE}/item?workID=${encodeURIComponent(row.workid)}`,
      licence: '© Letterform Archive — for reference',
      open: false,
    }));
    return { results, total: all.length, hasMore: (page + 1) * PAGE_SIZE < all.length };
  },
};

module.exports = { letterform };
