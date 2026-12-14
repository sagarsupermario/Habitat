// Browse sources. Each one turns a search into a page of results:
//
//   { id, name, needsKey?, alwaysShow?,
//     search({ query, page, cursor, keys }) → { results, hasMore, total, message? } }
// (Where each appears — medium and category — is set in catalog.js.)
//
// A result:
//   { key,          "<source>:<its own id>" — saved as _sourceKey, so the
//                    same item isn't added twice
//     type,         image | video | audio | markdown | pdf | link
//     title, maker, date, thumb, licence,
//     open,         true (public domain / open licence), false, or null (unknown)
//     item }        the linked item to create: { type, source, url, fileUrl,
//                   text, metadata } — or null if it needs `resolve(result)`
//                   first (e.g. fetching a Gutenberg book's text)
//
// To add a source: write one of these (here, curated.js or scraped.js) and
// place it in a category in catalog.js.
const { getJson, mapLimit, paceHost } = require('./http');
const { personName } = require('./names');

// A source may also have enrich(item) → extra metadata, fetched only when an
// item is added and is missing its description (one request per item).


// Sites that allow (and need) faster spacing: one search fetches each result's
// record separately. The Met allows 80 requests a second.
paceHost('collectionapi.metmuseum.org', 50);
paceHost('id.rijksmuseum.nl', 100);

const { PAGE_SIZE, stripHtml, htmlToText, physicalParts, metadataFor, result, qs } = require('./common');

// ---- The Met -----------------------------------------------------------------------

const met = {
  id: 'met',
  name: 'The Met',
  group: 'Images',
  placeholder: 'Search The Met — e.g. sunflowers, Hokusai, armour',
  async search({ query, page }) {
    const base = 'https://collectionapi.metmuseum.org/public/collection';
    const found = await getJson(`${base}/v1.1/search?${qs({ q: query, hasImages: 'true', offset: page * PAGE_SIZE, limit: PAGE_SIZE })}`);
    const ids = (found.objectIDs || []).slice(0, PAGE_SIZE);
    const objects = await mapLimit(ids, 5, (id) => getJson(`${base}/v1/objects/${id}`));
    const results = objects.filter((o) => o && o.primaryImageSmall).map((o) => result(this, {
      key: `met:${o.objectID}`,
      type: 'image',
      title: o.title,
      maker: o.artistDisplayName,
      makerSort: o.artistAlphaSort, // "Gogh, Vincent van" — settles first/last name
      date: o.objectDate,
      medium: o.medium,
      location: [o.city, o.country, o.culture].filter(Boolean).join(', '),
      dimensions: o.dimensions, // e.g. 17 x 24 in. (43.2 x 61 cm)
      // The Met's API has no written description; this sums up what it does give.
      description: [
        [o.classification || o.objectName, o.department && `from the ${o.department} department`].filter(Boolean).join(' '),
        (o.tags || []).length ? `Subjects: ${o.tags.map((t) => t.term).join(', ')}` : '',
      ].filter(Boolean).join('. ') + ((o.classification || o.tags?.length) ? '.' : ''),
      credit: o.creditLine,
      url: o.objectURL,
      thumb: o.primaryImageSmall,
      fileUrl: o.primaryImage || o.primaryImageSmall,
      licence: o.isPublicDomain ? 'Public domain (The Met Open Access)' : 'Rights reserved — see source',
      open: Boolean(o.isPublicDomain),
    }));
    return { results, total: found.total || 0, hasMore: (page + 1) * PAGE_SIZE < (found.total || 0) };
  },
};

// ---- Art Institute of Chicago ------------------------------------------------------

const AIC_HEADERS = { 'AIC-User-Agent': 'Habitat (personal research app)' };
const aic = {
  id: 'aic',
  name: 'Art Institute of Chicago',
  group: 'Images',
  placeholder: 'Search the Art Institute of Chicago',
  async search({ query, page }) {
    const fields = 'id,title,artist_title,artist_display,date_display,image_id,is_public_domain,medium_display,place_of_origin,dimensions,credit_line,short_description,description';
    const data = await getJson(`https://api.artic.edu/api/v1/artworks/search?${qs({ q: query, page: page + 1, limit: PAGE_SIZE, fields })}`, { headers: AIC_HEADERS });
    const iiif = data.config?.iiif_url || 'https://www.artic.edu/iiif/2';
    const results = (data.data || []).filter((a) => a.image_id).map((a) => result(this, {
      key: `aic:${a.id}`,
      type: 'image',
      title: a.title,
      maker: a.artist_title || a.artist_display,
      date: a.date_display,
      medium: a.medium_display,
      location: a.place_of_origin,
      dimensions: a.dimensions,
      description: a.description || a.short_description, // the full text (HTML paragraphs) first
      credit: a.credit_line,
      url: `https://www.artic.edu/artworks/${a.id}`,
      thumb: `${iiif}/${a.image_id}/full/400,/0/default.jpg`,
      fileUrl: `${iiif}/${a.image_id}/full/1686,/0/default.jpg`,
      licence: a.is_public_domain ? 'Public domain (CC0)' : 'Rights reserved — see source',
      open: Boolean(a.is_public_domain),
    }));
    const total = data.pagination?.total || 0;
    return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
  },
};

// ---- Cleveland Museum of Art -------------------------------------------------------

const cleveland = {
  id: 'cleveland',
  name: 'Cleveland Museum of Art',
  group: 'Images',
  placeholder: 'Search the Cleveland Museum of Art',
  async search({ query, page }) {
    const data = await getJson(`https://openaccess-api.clevelandart.org/api/artworks/?${qs({ q: query, has_image: 1, limit: PAGE_SIZE, skip: page * PAGE_SIZE })}`);
    const results = (data.data || []).filter((a) => a.images?.web?.url).map((a) => result(this, {
      key: `cleveland:${a.id}`,
      type: 'image',
      title: a.title,
      maker: a.creators?.[0]?.description,
      date: a.creation_date,
      medium: a.technique,
      location: (a.culture || [])[0],
      dimensions: a.measurements, // e.g. Overall: 27 x 19.3 cm (10 5/8 x 7 5/8 in.)
      description: a.description,
      credit: a.creditline,
      url: a.url,
      thumb: a.images.web.url,
      fileUrl: a.images.print?.url || a.images.web.url,
      licence: a.share_license_status === 'CC0' ? 'CC0' : 'Rights reserved — see source',
      open: a.share_license_status === 'CC0',
    }));
    const total = data.info?.total || 0;
    return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
  },
};

// ---- Rijksmuseum (Linked Art: one request per object for its title + image) ---------

// Linked Art statements are tagged with Getty AAT terms for their kind and
// language. Prefer English, fall back to Dutch.
const AAT = {
  description: 'http://vocab.getty.edu/aat/300435452',
  materials: 'http://vocab.getty.edu/aat/300435429',
  dimensions: 'http://vocab.getty.edu/aat/300435430',
  name: 'http://vocab.getty.edu/aat/300435417',
  english: 'http://vocab.getty.edu/aat/300388277',
};
// The maker, from the production record: the person who "carried out" it
// (English name), else an English production statement such as
// "photographer: Jean Pierre Emanuel Lampué (mentioned on object)". Parts
// describing what a work was made *after* (e.g. the painting a photo
// reproduces) aren't the maker, and anonymous makers are left blank.
function rijksMaker(object) {
  const parts = object.produced_by?.part || [object.produced_by || {}];
  const english = (refs) => refs.filter((r) => r.content && (r.language || []).some((l) => l.id === AAT.english)).map((r) => r.content);
  const isAnonymous = (name) => /^(anonymous|anoniem|unknown|onbekend)\b/i.test(String(name).trim());
  for (const part of parts) {
    const statements = english(part.referred_to_by || []);
    if (statements.some((t) => /^after\b/i.test(t))) continue; // the source of a reproduction
    for (const agent of part.carried_out_by || []) {
      const names = [].concat(agent.notation || []); // a list, or a single entry
      const name = (names.find((n) => n['@language'] === 'en') || names[0])?.['@value'] || agent._label;
      if (name && !isAnonymous(name)) return name;
    }
    for (const text of statements) {
      const name = text.includes(':') ? text.split(':').slice(1).join(':').split(',')[0] : text;
      if (name.trim() && !isAnonymous(name)) return name.trim();
    }
  }
  return '';
}

function statement(object, kind) {
  const matches = (object.referred_to_by || []).filter((s) => (s.classified_as || []).some((c) => c.id === kind) && s.content);
  const english = matches.find((s) => (s.language || []).some((l) => l.id === AAT.english));
  return (english || matches[0])?.content || '';
}

const rijks = {
  id: 'rijks',
  name: 'Rijksmuseum',
  group: 'Images',
  placeholder: 'Search the Rijksmuseum (titles, often in Dutch)',
  async search({ query, page, cursor }) {
    const url = cursor || `https://data.rijksmuseum.nl/search/collection?${qs({ title: query, imageAvailable: 'true' })}`;
    const data = await getJson(url, { accept: 'application/ld+json' });
    const ids = (data.orderedItems || []).map((i) => i.id).slice(0, PAGE_SIZE);
    const objects = await mapLimit(ids, 4, (id) => getJson(id, { accept: 'application/ld+json' }));
    // One malformed record is skipped rather than failing the whole page.
    const results = objects.filter(Boolean).map((o) => { try {
      const names = (o.identified_by || []).filter((n) => n.type === 'Name').map((n) => n.content);
      const image = (JSON.stringify(o).match(/https:\/\/iiif\.micr\.io\/[^"]+?\/full\/max\/0\/default\.jpg/) || [])[0];
      const maker = rijksMaker(o);
      const date = o.produced_by?.timespan?.identified_by?.[0]?.content;
      if (!image) return null;
      return result(this, {
        key: `rijks:${o.id.split('/').pop()}`,
        type: 'image',
        title: names[1] || names[0],
        maker,
        date,
        medium: statement(o, AAT.materials),
        dimensions: statement(o, AAT.dimensions), // e.g. height 154 mm x width 265 mm
        description: statement(o, AAT.description),
        url: `https://www.rijksmuseum.nl/en/collection/object?id=${o.id.split('/').pop()}`,
        thumb: image.replace('/full/max/', '/full/400,/'),
        fileUrl: image.replace('/full/max/', '/full/2000,/'),
        licence: 'Public domain (Rijksmuseum)',
        open: true,
      });
    } catch { return null; } }).filter(Boolean);
    return { results, total: null, hasMore: Boolean(data.next?.id), cursor: data.next?.id };
  },
};

// ---- Wellcome Collection -----------------------------------------------------------

const WELLCOME_SKIP_NOTES = new Set([
  'reference', 'location-of-original', 'location-of-duplicates', 'ownership-note', 'acquisition-note',
  'binding-detail', 'copyright-note', 'funding-info', 'language-note', 'terms-of-use', 'arrangement-note',
]);
const OPEN_LICENCES = new Set(['pdm', 'cc-0', 'cc-by', 'cc-by-sa', 'cc-by-nc', 'cc-by-nc-sa', 'cc-by-nd', 'cc-by-nc-nd', 'ogl', 'opl']);
const wellcome = {
  id: 'wellcome',
  name: 'Wellcome Collection',
  group: 'Images',
  placeholder: 'Search the Wellcome Collection — medicine, the body, ephemera',
  async search({ query, page }) {
    const data = await getJson(`https://api.wellcomecollection.org/catalogue/v2/images?${qs({ query, pageSize: PAGE_SIZE, page: page + 1, include: 'source.contributors' })}`);
    const results = (data.results || []).map((img) => {
      const location = img.locations?.[0] || img.thumbnail;
      const base = String(location?.url || '').replace(/\/info\.json$/, '');
      const licence = location?.license;
      return result(this, {
        key: `wellcome:${img.id}`,
        type: 'image',
        title: img.source?.title,
        maker: img.source?.contributors?.[0]?.agent?.label,
        url: `https://wellcomecollection.org/works/${img.source?.id}`,
        credit: location?.credit,
        thumb: `${base}/full/400,/0/default.jpg`,
        fileUrl: `${base}/full/2000,/0/default.jpg`,
        licence: licence?.label || '',
        open: licence ? OPEN_LICENCES.has(licence.id) : null,
      });
    });
    return { results, total: data.totalResults || 0, hasMore: page + 1 < (data.totalPages || 0) };
  },
  // On add: the work's own record — its description (or notes), physical
  // description (e.g. 1 print : etching ; image 8.3 x 5.1 cm), date, place and lettering.
  async enrich(item) {
    const workId = item.url.split('/').pop();
    const work = await getJson(`https://api.wellcomecollection.org/catalogue/v2/works/${encodeURIComponent(workId)}?include=notes,contributors,subjects,genres,production`);
    // Notes that describe the work — not reference numbers, ownership or bindings.
    const notes = (work.notes || [])
      .filter((n) => !WELLCOME_SKIP_NOTES.has(n.noteType?.id))
      .flatMap((n) => n.contents || []);
    // No written description? Sum up what the record does give (as for The Met).
    const hasDetail = (work.production || []).some((p) => p.label) || (work.subjects || []).length;
    const summary = !hasDetail ? '' : [ // a genre alone ("Book.") isn't worth saying
      (work.genres || []).map((g) => g.label)[0],
      (work.production || []).map((p) => p.label).filter(Boolean)[0],
      (work.subjects || []).length ? `Subjects: ${work.subjects.map((x) => x.label).slice(0, 6).join(', ')}` : '',
    ].filter(Boolean).join('. ');
    const physical = physicalParts(work.physicalDescription);
    const production = (work.production || [])[0] || {};
    return {
      description: htmlToText(work.description || notes.join('\n\n') || (summary ? `${summary}.` : '')),
      medium: physical.medium,
      dimensions: physical.dimensions,
      date: (production.dates || [])[0]?.label || '',
      location: (production.places || []).map((p) => p.label).join(', '),
      Lettering: /[a-z]{3}/i.test(work.lettering || '') ? stripHtml(work.lettering) : '', // words on the print, not a stray number
      ...(!item.metadata.authorLast && work.contributors?.[0]?.agent?.label ? personName(work.contributors[0].agent.label) : {}),
    };
  },
};

// ---- Library of Congress (photos, prints, posters; the Historic American Buildings Survey) --

function firstPerson(contributors) {
  const list = (Array.isArray(contributors) ? contributors : [contributors]).filter(Boolean);
  return list.find((c) => personName(c).authorFirst) || list[0] || '';
}

const locOpen = (r) => !r.rights_advisory || /no known restrictions/i.test(String(r.rights_advisory));

// The Library often puts a physical description ("1 slide : color.") where
// a description would go; that's medium and dimensions, not a description.
const LOC_PHYSICAL = /^\s*\d+\s+(online resource|[a-z ,-]*?(print|slide|negative|photograph|transparenc|drawing|poster|postcard|map|sheet|item|object|sound|disc|cassette|reel|tape|volume|page|leaf|leaves|broadside|panel|album))\b/i;
// Catalogue housekeeping in an item's notes, not about the work itself.
const LOC_BOILERPLATE = /^(title devised|title from|transfer from|general information about|additional information about|gift of|purchase|forms part of|[\d\s.:-]+$|digital id|lot \d|reproduction number|caption card|source of title|this record|related names|copyright)/i;
function locSearch(id, name, group, path, type, placeholder) {
  return {
    id,
    name,
    group,
    placeholder,
    async search({ query, page }) {
      const extra = type === 'image' ? { fa: 'online-format:image' } : {};
      // `at` trims the response to just the results and paging.
      const data = await getJson(`https://www.loc.gov/${path}/?${qs({ q: query, fo: 'json', c: PAGE_SIZE, sp: page + 1, at: 'results,pagination', ...extra })}`);
      const results = (data.results || []).map((r) => {
        const images = (r.image_url || []).map((u) => u.split('#')[0]);
        const audio = (r.resources || []).map((res) => res.audio).find(Boolean);
        if (type === 'image' && !images.length) return null;
        if (type === 'audio' && !audio) return null;
        const text = Array.isArray(r.description) ? r.description.join('\n\n') : r.description;
        const physical = LOC_PHYSICAL.test(text || '') ? physicalParts(text) : null;
        return result(this, {
          key: `${id}:${r.id}`,
          type,
          title: r.title,
          // Contributors mix people with collections/projects — prefer a person.
          maker: firstPerson(r.contributor),
          date: r.date,
          medium: physical?.medium,
          dimensions: physical?.dimensions,
          description: physical ? '' : text,
          url: r.url,
          thumb: images[0] || '',
          fileUrl: type === 'audio' ? audio : (images[Math.min(4, images.length - 1)] || images[0]),
          licence: r.rights_advisory ? stripHtml(String(r.rights_advisory)) : 'No known restrictions (Library of Congress)',
          open: locOpen(r),
        });
      }).filter(Boolean);
      const total = data.pagination?.total || 0;
      return { results, total, hasMore: Boolean(data.pagination?.next) };
    },
    // On add: the item record's summary (or its notes, minus catalogue
    // housekeeping), and its physical description → medium and dimensions.
    async enrich(item) {
      const data = await getJson(`${item.url}${item.url.includes('?') ? '&' : '?'}fo=json&at=item`);
      const it = data.item || {};
      const notes = (it.notes || []).map(stripHtml).filter((n) => n && !LOC_BOILERPLATE.test(n));
      const descriptions = (it.description || []).filter((d) => !LOC_PHYSICAL.test(d));
      const physical = physicalParts((it.medium || [])[0] || (it.description || []).find((d) => LOC_PHYSICAL.test(d)));
      return {
        description: htmlToText([].concat(it.summary || []).join('\n\n') || notes.join('\n\n') || descriptions.join('\n\n')),
        medium: physical.medium,
        dimensions: physical.dimensions,
      };
    },
  };
}

// ---- PoetryDB (public-domain poems, whole text) ------------------------------------

const poetrydb = {
  id: 'poetrydb',
  name: 'PoetryDB',
  group: 'Text',
  placeholder: 'Search poems by title or poet — e.g. Dickinson, “The Raven”',
  async search({ query, page }) {
    // Title matches and poet matches, merged. PoetryDB returns all at once.
    const enc = encodeURIComponent(query);
    const [byTitle, byAuthor] = await Promise.all([
      getJson(`https://poetrydb.org/title/${enc}`).catch(() => []),
      getJson(`https://poetrydb.org/author/${enc}`).catch(() => []),
    ]);
    const all = [...(Array.isArray(byTitle) ? byTitle : []), ...(Array.isArray(byAuthor) ? byAuthor : [])];
    const seen = new Set();
    const poems = all.filter((p) => p.title && !seen.has(`${p.author}|${p.title}`) && seen.add(`${p.author}|${p.title}`));
    const slice = poems.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const results = slice.map((p) => result(this, {
      key: `poetrydb:${p.author}|${p.title}`,
      type: 'markdown',
      title: p.title,
      maker: p.author,
      url: `https://poetrydb.org/title/${encodeURIComponent(p.title)}`,
      text: (p.lines || []).join('  \n'),
      licence: 'Public domain',
      open: true,
    }));
    return { results, total: poems.length, hasMore: (page + 1) * PAGE_SIZE < poems.length };
  },
};

// ---- Are.na (a pasted channel's blocks; Are.na search needs a login) ---------------

paceHost('api.are.na', 2100); // guests get 30 requests a minute
function arenaSlug(input) {
  const text = String(input).trim();
  try {
    const parts = new URL(text).pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || null;
  } catch {
    return /^[a-z0-9-]+$/i.test(text) ? text : null;
  }
}

const arena = {
  id: 'arena',
  name: 'Are.na',
  group: 'Images',
  placeholder: 'Paste an Are.na channel link',
  alwaysShow: true, // contributed content: shown even with "Open licences only"
  async search({ query, page }) {
    const slug = arenaSlug(query);
    if (!slug) return { results: [], total: 0, hasMore: false, message: 'Paste a channel link, e.g. https://www.are.na/user/channel-name' };
    const data = await getJson(`https://api.are.na/v3/channels/${encodeURIComponent(slug)}/contents?per=${PAGE_SIZE}&page=${page + 1}&sort=position_asc`);
    const results = (data.data || []).map((b) => {
      const name = b.user?.name;
      const base = {
        key: `arena:${b.id}`,
        title: b.title || b.source?.title,
        maker: name,
        date: b.created_at ? new Date(b.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '',
        description: b.description?.plain,
        url: `https://www.are.na/block/${b.id}`,
        licence: 'Contributed to Are.na — see source',
        open: null,
      };
      if (b.type === 'Image') return result(this, { ...base, type: 'image', thumb: b.image?.src, fileUrl: b.image?.src });
      if (b.type === 'Text') return result(this, { ...base, type: 'markdown', text: b.content?.markdown || b.content?.plain || '' });
      if (b.type === 'Link' && b.source?.url) {
        return result(this, { ...base, type: 'link', url: b.source.url, thumb: b.image?.src, description: base.description, _preview: b.image?.src });
      }
      if (b.type === 'Attachment' && /pdf/i.test(b.attachment?.content_type || b.attachment?.url || '')) {
        return result(this, { ...base, type: 'pdf', thumb: b.image?.src, fileUrl: b.attachment.url });
      }
      return null; // embeds, nested channels, other attachments
    }).filter(Boolean);
    // Links keep Are.na's preview image so their card shows it straight away.
    results.forEach((r) => { if (r.type === 'link' && r.thumb && r.item) r.item.metadata._previewImage = r.thumb; });
    return { results, total: data.meta?.total_count || null, hasMore: Boolean(data.meta?.has_more_pages) };
  },
};

// The sources defined here (curated.js and scraped.js hold the rest; catalog.js
// arranges them all into Browse's media and categories).
const SOURCES = [
  met, aic, cleveland, rijks, wellcome, arena, poetrydb,
  locSearch('loc-images', 'Library of Congress', 'Images', 'photos', 'image', 'Search Library of Congress photos, prints and posters'),
  locSearch('loc-habs', 'Historic American Buildings Survey', 'Images', 'collections/historic-american-buildings-landscapes-and-engineering-records', 'image', 'Search measured drawings and photographs of American buildings'),
];

module.exports = { SOURCES, PAGE_SIZE };
