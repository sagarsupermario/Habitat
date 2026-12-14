// Browse sources without an official public API. Each reads what the site's
// own pages read, politely: at most one request a second per site, an
// identifying user agent, results cached for a day (http.js), a pause if a
// site pushes back — and nothing is crawled beyond what you search or add.
// If a site changes, its source shows "Unavailable right now"; the rest of
// Browse is unaffected.
//
//   pdia     Public Domain Image Archive — via the search its own site uses
//   pgda     People's Graphic Design Archive — its search and item pages
//   getty    Getty Museum — its collection site's search + IIIF manifests
//   moma     MoMA — its open dataset (GitHub), downloaded once, searched offline
//   wikiart  WikiArt — its JSON search; mostly copyrighted, so "Show all" only
//   fontsinuse  Fonts In Use — a pasted typeface/tag/designer page's gallery
const { getJson, getText, postJson, mapLimit, paceHost, paceScraped, SourceUnavailable } = require('./http');
const { PAGE_SIZE, stripHtml, htmlToText, dimensionsText, result } = require('./common');
const { personName } = require('./names');
const { offlineDataset } = require('./datasets');

paceScraped(
  'pdimagearchive.org', 'tc1386gc0f.execute-api.eu-west-1.amazonaws.com',
  'peoplesgdarchive.org', 'www.getty.edu', 'www.wikiart.org',
);
paceHost('media.getty.edu', 200); // Getty's IIIF image server (open data) — one manifest per result
paceHost('data.getty.edu', 200); // Getty's Linked Art records (open data) — one per added item
paceScraped('publicdomainreview.org'); // PDIA's collection texts, in full
paceHost('fontsinuse.com', 10000); // its robots.txt asks for a 10-second crawl delay
paceScraped('assets.fontsinuse.com');

const decode = (text) => stripHtml(String(text || '').replace(/&#039;/g, "'").replace(/&rsquo;/g, '’').replace(/&lsquo;/g, '‘'));

// ---- Public Domain Image Archive ---------------------------------------------------

const PDIA_PROXY = 'https://tc1386gc0f.execute-api.eu-west-1.amazonaws.com/default/search-proxy';
let pdiaToken = null; // { token, expiresAt } — the site hands these out for 30 minutes

async function pdiaGetToken(refresh = false) {
  if (!refresh && pdiaToken && Date.now() < pdiaToken.expiresAt - 60000) return pdiaToken.token;
  pdiaToken = await getJson('https://pdimagearchive.org/api/search-token.json');
  return pdiaToken.token;
}

const pdia = {
  id: 'pdia',
  name: 'Public Domain Image Archive',
  group: 'Images',
  placeholder: 'Search the Public Domain Image Archive',
  async search({ query, page }) {
    const body = (token) => ({ indexName: 'prod_all-images', query, page, hitsPerPage: PAGE_SIZE, token });
    let response = await postJson(PDIA_PROXY, body(await pdiaGetToken()), { passStatuses: [403] });
    if (response.status === 403) response = await postJson(PDIA_PROXY, body(await pdiaGetToken(true)), { passStatuses: [403] }); // token expired
    if (response.status !== 200) throw new SourceUnavailable('Unavailable right now');
    const found = response.data.results?.[0] || response.data;
    const results = (found.hits || []).map((h) => result(this, {
      key: `pdia:${h.objectID}`,
      type: 'image',
      title: h.uncleanTitle || h.title,
      maker: h.artist,
      date: h.displayYear,
      description: h.encompassingWork ? `From ${h.encompassingWork}.` : '',
      url: `https://pdimagearchive.org/images/${h.objectID}/`,
      thumb: h.thumbnail,
      fileUrl: String(h.thumbnail || '').split('?')[0], // without the size settings: the full image
      licence: 'Public domain (Public Domain Image Archive)',
      open: true,
      extra: { Tags: h.tags || '', Themes: h.themes || '' },
    }));
    return { results, total: found.nbHits || 0, hasMore: page + 1 < (found.nbPages || 0) };
  },
  // On add: the image page's text about its collection and its source library.
  // The page only shows an excerpt ending in "…"; the full text is on The
  // Public Domain Review's page for that collection, which it links to.
  async enrich(item) {
    const { text: html } = await getText(item.url);
    const box = (/class="image-description"[^>]*>([\s\S]*?)<\/div>/.exec(html) || [])[1] || '';
    let about = htmlToText((/<p[^>]*>([\s\S]*?)<\/p>/.exec(box) || [])[1]);
    const pdrLink = (/href="(https:\/\/publicdomainreview\.org\/collection\/[^"]+)"/.exec(box) || [])[1];
    if (pdrLink && /…$/.test(about)) {
      const { text: pdr } = await getText(pdrLink).catch(() => ({ text: '' }));
      const page = htmlToText(pdr.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ''));
      const start = page.indexOf(about.slice(0, 60));
      if (start >= 0) {
        const end = page.indexOf('Enjoyed this piece?', start);
        about = page.slice(start, end > start ? end : undefined).trim();
      }
    }
    const source = (/>Source<\/[^>]+>\s*<[^>]+>\s*(?:<a[^>]*>)?([^<]+)/.exec(html) || [])[1];
    return {
      description: [item.metadata.description, about].filter(Boolean).join('\n\n'),
      Credit: source ? `Source: ${decode(source)}` : '',
    };
  },
};

// ---- People's Graphic Design Archive ----------------------------------------------

// The text inside the first element with this class, in an HTML snippet.
function textOf(html, className) {
  // Up to the next tag — so a nested item-count badge isn't included.
  const match = new RegExp(`class="[^"]*\\b${className}\\b[^"]*"[^>]*>([^<]*)`).exec(html);
  return match ? decode(match[1]) : '';
}

// An item page's sidebar sections, e.g. { Date: ['1969'], Media: ['paper'],
// Techniques: ['printing'], Credits: ['Globe Poster and Press'], Tags: […] }
// (each value's item-count badge left out).
function pgdaSections(html) {
  const sections = {};
  const pattern = /class="pg-itemMetadata__label">([^<]+)<\/h4>([\s\S]*?)(?=class="pg-itemMetadata__label"|class="pg-item__zone2"|$)/g;
  for (const [, label, rest] of html.matchAll(pattern)) {
    const body = rest.split('</ul>')[0] // a list ends its section (Tags is followed by "Source:")
      .replace(/<span\s+class="pg-itemCount[^>]*>[\s\S]*?<\/span>/g, ''); // the count badges
    const values = [...body.matchAll(/>([^<]+)(?=<)/g)].map((m) => decode(m[1])).filter(Boolean);
    sections[decode(label)] = [...new Set(values)];
  }
  return sections;
}

// An item page's credits, each person once with all their roles:
// [{ name: 'Molly Neuman', roles: ['Designer', 'Author'] }]
function pgdaCredits(html) {
  const start = html.indexOf('>Credits</h4>');
  if (start < 0) return [];
  const list = html.slice(start, html.indexOf('</ul>', start));
  const people = new Map();
  for (const [item] of list.matchAll(/<li[\s\S]*?<\/li>/g)) {
    const name = decode((/<a[^>]*>([^<]+)/.exec(item) || [])[1]);
    const role = decode((/class="pg-item__role">([^<]+)/.exec(item) || [])[1]);
    if (!name) continue;
    if (!people.has(name)) people.set(name, []);
    if (role && !people.get(name).includes(role)) people.get(name).push(role);
  }
  return [...people].map(([name, roles]) => ({ name, roles }));
}

const pgda = {
  id: 'pgda',
  name: 'People’s Graphic Design Archive',
  group: 'Images',
  placeholder: 'Search the People’s Graphic Design Archive — posters, zines, signage',
  alwaysShow: true, // contributed content: shown even with "Open licences only", marked "see source"
  async search({ query, page }) {
    const { text: html } = await getText(`https://peoplesgdarchive.org/search?q=${encodeURIComponent(query)}&page=${page + 1}`);
    const cards = html.split('<a class="pg-galleryItem"').slice(1);
    const results = cards.map((card) => {
      const id = (/href="\/item\/(\d+)/.exec(card) || [])[1];
      const thumb = (/<img[^>]+src="([^"]+)"/.exec(card) || [])[1];
      if (!id || !thumb) return null;
      const href = (/href="([^"]+)"/.exec(card) || [])[1];
      return result(this, {
        key: `pgda:${id}`,
        type: 'image',
        title: textOf(card, 'pg-galleryItem__title'),
        maker: textOf(card, 'pg-galleryItem__type'),
        // "Poster", "Zine"… is the kind of work; the medium (paper, printing) comes from its page.
        extra: { Format: textOf(card, 'pg-galleryItem__format') },
        url: `https://peoplesgdarchive.org${href}`,
        thumb,
        fileUrl: thumb.replace('/1/', '/@2x/'), // the larger (2×) version
        licence: 'Contributed to PGDA — see source',
        open: null,
      });
    }).filter(Boolean);
    return { results, total: null, hasMore: html.includes(`page=${page + 2}`) };
  },
  // On add: the item page's full description (its preview text is cut off
  // with "…"), date, credits, media and techniques, dimensions, tags and source.
  async enrich(item) {
    const { text: html } = await getText(item.url);
    const s = pgdaSections(html);
    const credits = pgdaCredits(html);
    const description = htmlToText((/class="pg-item__text[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html) || [])[1]);
    const source = (/Source:\s*(?:<[^>]+>\s*)*([^<]+)/.exec(html) || [])[1];
    return {
      description,
      date: (s.Date || [])[0],
      medium: [...(s.Media || []), ...(s.Techniques || [])].join(', '),
      dimensions: dimensionsText(s.Dimensions || s.Size),
      ...(item.metadata.authorLast ? {} : personName(credits[0]?.name)),
      Credits: credits.map((c) => (c.roles.length ? `${c.name} (${c.roles.join(', ')})` : c.name)).join(', '),
      Tags: (s.Tags || []).join(', '),
      Credit: source ? `Source: ${decode(source)}` : '',
    };
  },
};

// ---- Getty Museum ------------------------------------------------------------------

// The pieces of a Getty IIIF manifest Habitat uses.
async function gettyManifest(url) {
  const m = await getJson(url);
  const service = m.thumbnail?.[0]?.service?.[0]?.id;
  const meta = Object.fromEntries((m.metadata || []).map((x) => [(x.label?.en || [''])[0], (x.value?.en || [''])[0]]));
  // IIIF Image API 3 refuses a size larger than the original (a 400 error),
  // so small images are asked for whole ('max') and big ones fitted to 2000.
  const canvas = m.items?.[0] || {};
  const small = canvas.width && canvas.height && Math.max(canvas.width, canvas.height) <= 2000;
  return {
    thumb: m.thumbnail?.[0]?.id || (service ? `${service}/full/!400,400/0/default.jpg` : ''),
    fileUrl: service ? `${service}/full/${small ? 'max' : '!2000,2000'}/0/default.jpg` : '',
    description: htmlToText((m.summary?.en || [])[0]),
    medium: decode(meta.Material),
    dimensions: dimensionsText((m.metadata || []).find((x) => (x.label?.en || [])[0] === 'Dimensions')?.value?.en),
    rights: decode(meta['Rights Statement'] || (m.requiredStatement?.value?.en || [])[0]),
  };
}

const getty = {
  id: 'getty',
  name: 'Getty Museum',
  group: 'Images',
  placeholder: 'Search the Getty Museum collection',
  async search({ query, page }) {
    const size = 25; // the site's own page size
    const data = await getJson(`https://www.getty.edu/art/collection/api/search?q=${encodeURIComponent(query)}&from=${page * size}`);
    const items = (data.data || []).filter((it) => it.manifest?.url);
    const manifests = await mapLimit(items, 3, (it) => gettyManifest(it.manifest.url));
    const results = items.map((it, i) => {
      const m = manifests[i];
      if (!m?.thumb) return null;
      const producer = it.producers?.[0];
      const open = /cc0|public domain/i.test(m.rights) || /CC0/.test(JSON.stringify(it.manifest.attribution || ''));
      return result(this, {
        key: `getty:${it.id}`,
        type: 'image',
        title: it.primary_name,
        maker: producer?.primary_name,
        makerSort: (producer?.all_names || []).find((n) => /^[^,]+, [^,]+$/.test(n)), // "Gogh, Vincent van"
        date: it.date_created,
        medium: m.medium,
        location: (it.culture || []).join(', '),
        dimensions: m.dimensions,
        description: m.description,
        url: `https://www.getty.edu/art/collection${it.slug_with_path || `/${it.id}`}`,
        thumb: m.thumb,
        fileUrl: m.fileUrl,
        licence: open ? 'CC0 (Getty Open Content)' : (m.rights || 'Rights reserved — see source'),
        open,
      });
    }).filter(Boolean);
    return { results, total: data.total || 0, hasMore: (data.end || 0) < (data.total || 0) };
  },
  // On add: the object's Linked Art record (Getty's open data) — its full
  // description, dimensions, materials and where it was made.
  async enrich(item) {
    const id = item.metadata._sourceKey.replace(/^getty:/, ''); // "object/<uuid>"
    const record = await getJson(`https://data.getty.edu/museum/collection/${id}`, { accept: 'application/ld+json' });
    const statements = (aat) => (record.referred_to_by || [])
      .filter((s) => (s.classified_as || []).some((c) => c.id === `http://vocab.getty.edu/aat/${aat}`))
      .map((s) => s.content).filter(Boolean);
    const place = statements('300435448')[0]; // creation place, e.g. Saint-Rémy, France
    return {
      description: statements('300080091').map(htmlToText).join('\n\n'),
      dimensions: dimensionsText(statements('300435430')), // e.g. Unframed: 74.3 × 94.3 cm (…)
      medium: stripHtml(statements('300435429')[0]),
      replace: { location: stripHtml(place) },
    };
  },
};

// ---- MoMA (its open dataset, downloaded once and searched offline) -----------------

const MOMA_DATASET = 'https://media.githubusercontent.com/media/MuseumofModernArt/collection/main/Artworks.json';
// The full dataset is ~73 MB; it's reduced to the fields Habitat searches and
// shows, saved in app data (datasets.js), and only re-downloaded if that file
// is deleted — or its version (the file name) changes.
async function buildMomaIndex() {
  const res = await fetch(MOMA_DATASET, { headers: { 'User-Agent': 'Habitat/1.0 (personal research app)' } });
  if (!res.ok) throw new SourceUnavailable('Couldn’t download MoMA’s collection data');
  const works = await res.json();
  return works.map((w) => {
    const artist = (w.Artist || [])[0] || '';
    const entry = {
      id: w.ObjectID, title: w.Title || '', artist, bio: (w.ArtistBio || [])[0] || '', date: w.Date || '',
      medium: w.Medium || '', dimensions: w.Dimensions || '',
      classification: w.Classification || '', department: w.Department || '',
      credit: w.CreditLine || '', url: w.URL || '', image: w.ImageURL || '',
    };
    entry.text = `${entry.title} ${(w.Artist || []).join(' ')} ${entry.medium} ${entry.classification} ${entry.date}`.toLowerCase();
    return entry;
  });
}

// [{ id, title, artist, bio, date, medium, dimensions, classification, department, credit, url, image, text }]
const loadMoma = offlineDataset({ file: 'moma-index-v2.json', oldFiles: ['moma-index.json'], build: buildMomaIndex });

const moma = {
  id: 'moma',
  name: 'MoMA',
  group: 'Images',
  placeholder: 'Search MoMA’s collection (first search downloads its data once, ~73 MB)',
  alwaysShow: true, // mostly in copyright: shown, with copyright noted
  async search({ query, page }) {
    const index = await loadMoma();
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    // Every word must appear; works with an image first.
    const matches = index.filter((w) => words.every((word) => w.text.includes(word)))
      .sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image)));
    const slice = matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const results = slice.map((w) => result(this, {
      key: `moma:${w.id}`,
      type: w.image ? 'image' : 'link',
      title: w.title,
      maker: w.artist,
      date: w.date,
      medium: w.medium,
      dimensions: w.dimensions,
      description: [w.classification, w.department && `${w.department} department`].filter(Boolean).join(', '),
      credit: w.credit,
      url: w.url,
      thumb: w.image,
      fileUrl: w.image,
      licence: '© see source — MoMA collection',
      open: false,
    }));
    return { results, total: matches.length, hasMore: (page + 1) * PAGE_SIZE < matches.length };
  },
};

// ---- WikiArt -----------------------------------------------------------------------

// WikiArt lists some artists family name first ("Mondrian Piet") but its
// URLs read naturally ("piet-mondrian"): when the name's first word is the
// URL's last, that word is the family name — given as a "Last, First" sort form.
function wikiartSortForm(name, artistUrl) {
  const plain = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const words = String(name || '').trim().split(/\s+/);
  const slug = plain(artistUrl).split('-');
  if (words.length < 2 || plain(words[0]) !== slug[slug.length - 1] || plain(words[0]) === slug[0]) return undefined;
  return `${words[0]}, ${words.slice(1).join(' ')}`;
}

const wikiart = {
  id: 'wikiart',
  name: 'WikiArt',
  group: 'Images',
  placeholder: 'Search WikiArt (most works are in copyright — shown with "Open licences only" off)',
  async search({ query, cursor }) {
    const params = new URLSearchParams({ term: query });
    if (cursor) params.set('paginationToken', decodeURIComponent(cursor));
    const data = await getJson(`https://www.wikiart.org/en/api/2/PaintingSearch?${params}`);
    const results = (data.data || []).filter((p) => p.image).map((p) => result(this, {
      key: `wikiart:${p.id}`,
      type: 'image',
      title: p.title,
      maker: p.artistName,
      makerSort: wikiartSortForm(p.artistName, p.artistUrl),
      date: p.completitionYear ? String(p.completitionYear) : '',
      url: p.url ? `https://www.wikiart.org/en/${p.artistUrl}/${p.url}` : `https://www.wikiart.org/en/${p.artistUrl}`,
      thumb: p.image,
      fileUrl: p.image,
      licence: 'Copyright varies — see WikiArt',
      open: false, // WikiArt doesn't state licences: "Show all" only
    }));
    // Its hasMore flag is unreliable; a next-page token (with results) is what counts.
    return { results, total: null, hasMore: Boolean(data.paginationToken) && results.length > 0, cursor: data.paginationToken };
  },
  // On add: the painting's details — size (cm), media, gallery, style, genre, description.
  async enrich(item) {
    const id = item.metadata._sourceKey.replace(/^wikiart:/, '');
    const p = await getJson(`https://www.wikiart.org/en/api/2/Painting?id=${encodeURIComponent(id)}`);
    const size = p.sizeX && p.sizeY ? `${p.sizeX} × ${p.sizeY} cm` : (p.diameter ? `${p.diameter} cm diameter` : '');
    return {
      description: htmlToText(p.description),
      medium: (p.media || []).join(', '),
      dimensions: size,
      location: (p.galleries || [])[0] || p.location || '',
      Style: (p.styles || []).join(', '),
      Genre: (p.genres || []).join(', '),
    };
  },
};

// ---- Fonts In Use ------------------------------------------------------------------

// Its robots.txt disallows /search, so instead of searching, this reads the
// gallery on a pasted listing page (a typeface, tag, format or designer).
const FIU_EXAMPLE = 'Paste a Fonts In Use typeface, tag or designer link, e.g. https://fontsinuse.com/typefaces/40262/acumin';

function fiuPage(input) {
  try {
    const url = new URL(String(input).trim());
    if (!/^(www\.)?fontsinuse\.com$/.test(url.hostname)) return { message: FIU_EXAMPLE };
    if (url.pathname.startsWith('/search')) return { message: 'Fonts In Use asks apps not to use its search — paste a typeface, tag or designer page instead' };
    if (url.pathname.startsWith('/uses/')) return { message: 'That’s a single use — paste a typeface, tag or designer page to see its uses' };
    url.hostname = 'fontsinuse.com';
    url.hash = '';
    url.searchParams.delete('page');
    return { url };
  } catch {
    return { message: FIU_EXAMPLE };
  }
}

// Values listed in one sidebar section of a use page ("formats" → Web, Social Media).
function fiuSection(html, name) {
  const start = html.indexOf(`fiu-metaList__section--${name}"`);
  if (start < 0) return [];
  const next = html.indexOf('fiu-metaList__section ', start);
  const section = html.slice(start, next < 0 ? undefined : next);
  // Typefaces are shown as rendered samples: their names are the image alt text.
  const pattern = name === 'type-entities' ? /class="fiu-render"[^>]*|alt="([^"]+)"/g : /fiu-entityUseLink__label">([^<]+)/g;
  return [...new Set([...section.matchAll(pattern)].map((m) => m[1]).filter(Boolean).map(decode))];
}

const fontsinuse = {
  id: 'fontsinuse',
  name: 'Fonts In Use',
  group: 'Images',
  placeholder: FIU_EXAMPLE,
  alwaysShow: true, // documented design work, in copyright: shown, with copyright noted
  async search({ query, page }) {
    const { url, message } = fiuPage(query);
    if (!url) return { results: [], total: 0, hasMore: false, message };
    if (page > 0) url.searchParams.set('page', String(page + 1));
    const { text: html } = await getText(url.toString());
    const seen = new Set();
    const results = html.split('class="fiu-galleryItem"').slice(1).map((card) => {
      const id = (/data-id="(\d+)"/.exec(card) || [])[1];
      const href = (/href="(\/uses\/\d+\/[^"]+)"/.exec(card) || [])[1];
      const thumb = (/<img[^>]+src="([^"]+)"/.exec(card) || [])[1];
      if (!id || !href || !thumb || seen.has(id)) return null;
      seen.add(id);
      const designers = [...((/fiu-galleryItem__designers">([\s\S]*?)<\/ul>/.exec(card) || [])[1] || '').matchAll(/<li>([^<]+)/g)].map((m) => decode(m[1]));
      return result(this, {
        key: `fontsinuse:${id}`,
        type: 'image',
        title: textOf(card, 'fiu-galleryItem__headline'),
        maker: designers[0],
        date: textOf(card, 'fiu-galleryItem__date'),
        url: `https://fontsinuse.com${href}`,
        thumb,
        fileUrl: thumb.replace(/\/thumb\/([^/]+)\//, '/upto-700xauto/$1/@2x/'), // the use page's large (2×) image
        licence: '© see source — documented on Fonts In Use',
        open: false,
        extra: { Designers: designers.join(', ') },
      });
    }).filter(Boolean);
    // Its pager links are base64-encoded in data-js-link attributes.
    const pagerLinks = [...html.matchAll(/data-js-link="([^"]+)"/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'));
    const hasMore = pagerLinks.some((link) => new RegExp(`[?&]page=${page + 2}\\b`).test(link));
    return { results, total: null, hasMore };
  },
  // On add: the use page's description and the typefaces, formats, topics and tags it's filed under.
  async enrich(item) {
    const { text: html } = await getText(item.url);
    // The write-up, whole: every text block between the images (its preview text is cut off).
    const blocks = [...html.matchAll(/class="fiu-showUse__text">([\s\S]*?)<\/div>/g)].map((m) => htmlToText(m[1]));
    return {
      description: blocks.filter(Boolean).join('\n\n') || decode((/og:description" content="([^"]*)"/.exec(html) || [])[1]),
      Typefaces: fiuSection(html, 'type-entities').join(', '),
      Formats: fiuSection(html, 'formats').join(', '),
      Topics: fiuSection(html, 'topics').join(', '),
      Tags: fiuSection(html, 'tags').join(', '),
    };
  },
};

module.exports = { pdia, pgda, getty, moma, wikiart, fontsinuse };
