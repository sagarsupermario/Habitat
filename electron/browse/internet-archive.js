// Internet Archive — moving images only, from the two collections that suit
// Documentary & film: the Prelinger Archives (educational, industrial and
// amateur films, public domain) and Feature Films (public-domain features).
// The rest of the Archive (uploaded audio, scanned texts) is too uneven for a
// curated category.
//
// A result's playable file is picked when it's added (one metadata request):
// the Archive's web-ready MP4.
const { getJson, paceHost, SourceUnavailable } = require('./http');
const { PAGE_SIZE, result, qs } = require('./common');

paceHost('archive.org', 300);

const COLLECTIONS = ['prelinger', 'feature_films'];
const COLLECTION_NAMES = { prelinger: 'Prelinger Archives', feature_films: 'Feature Films' };
const first = (v) => (Array.isArray(v) ? v[0] : v) || '';
const isOpen = (licence) => /publicdomain|creativecommons\.org\/(licenses\/by(-sa)?|publicdomain)\//i.test(licence || '');

// A licence URL as words: "Public domain", "CC BY-SA 4.0"…
function licenceName(url) {
  if (!url) return '';
  if (/publicdomain/i.test(url)) return 'Public domain';
  const cc = /creativecommons\.org\/licenses\/([a-z-]+)\/([\d.]+)?/i.exec(url);
  return cc ? `CC ${cc[1].toUpperCase()}${cc[2] ? ` ${cc[2]}` : ''}` : 'See source';
}

// Web-ready video first: h.264 / MPEG4 derivatives, then any .mp4.
const VIDEO_FORMATS = ['h.264', 'h.264 HD', 'MPEG4', '512Kb MPEG4'];
function playableFile(files) {
  for (const format of VIDEO_FORMATS) {
    const match = files.find((f) => f.format === format);
    if (match) return match;
  }
  return files.find((f) => /\.mp4$/i.test(f.name)) || null;
}

const internetArchiveFilm = {
  id: 'ia-film',
  name: 'Internet Archive',
  allowsEmpty: true, // empty: the most watched
  async search({ query, page }) {
    const scope = `mediatype:movies AND collection:(${COLLECTIONS.join(' OR ')})`;
    const params = new URLSearchParams({ q: query ? `(${query}) AND ${scope}` : scope, rows: PAGE_SIZE, page: page + 1, output: 'json' });
    ['identifier', 'title', 'creator', 'date', 'year', 'description', 'licenseurl', 'collection'].forEach((f) => params.append('fl[]', f));
    if (!query) params.append('sort[]', 'downloads desc');
    const data = await getJson(`https://archive.org/advancedsearch.php?${params}`);
    const docs = data.response?.docs || [];
    const results = docs.map((d) => {
      const collection = [].concat(d.collection || []).find((c) => COLLECTIONS.includes(c)) || '';
      const licence = d.licenseurl || '';
      // Prelinger films are public domain even where the record doesn't say so.
      const open = isOpen(licence) || collection === 'prelinger';
      return result(this, {
        key: `ia:${d.identifier}`,
        type: 'video',
        title: first(d.title),
        maker: first(d.creator),
        date: String(d.year || first(d.date)).slice(0, 4),
        description: [].concat(d.description || []).join('\n\n'),
        url: `https://archive.org/details/${d.identifier}`,
        thumb: `https://archive.org/services/img/${d.identifier}`,
        licence: licenceName(licence) || (collection === 'prelinger' ? 'Public domain (Prelinger Archives)' : 'See source'),
        open,
        collection: COLLECTION_NAMES[collection] || 'Internet Archive',
        identifier: d.identifier,
        unresolved: true,
      });
    });
    const total = data.response?.numFound || 0;
    return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
  },
  // On add: the playable MP4 for the film.
  async resolve(r) {
    const meta = await getJson(`https://archive.org/metadata/${encodeURIComponent(r.raw.identifier)}?${qs({})}`);
    const file = playableFile(meta.files || []);
    if (!file) throw new SourceUnavailable('No playable video in this item');
    const fileUrl = `https://archive.org/download/${encodeURIComponent(r.raw.identifier)}/${file.name.split('/').map(encodeURIComponent).join('/')}`;
    const { item } = result(this, { ...r.raw, unresolved: false, fileUrl });
    return item;
  },
};

module.exports = { internetArchiveFilm };
