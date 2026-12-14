// Browse sources added for the curated catalog (catalog.js) — open APIs
// unless noted, each scoped to what a category needs:
//
//   vam(scope)           V&A — posters, illustration, photographs, design
//                        objects, architectural drawings (by V&A category)
//   smithsonian(scope)   Smithsonian Open Access — portraits and photographs,
//                        Cooper Hewitt design, American / African / Asian /
//                        modern art (free api.data.gov key, Settings → Sources)
//   bhl                  Biodiversity Heritage Library — natural-history plates (free key)
//   openverse(scope)     Openverse — CC photographs; Freesound field recordings
//   nma                  National Museum of Australia
//   mia                  Minneapolis Institute of Art
//   commonsFeatured(kind)  Wikimedia Commons, featured pictures / videos only
//   europeana(type)      Europeana — playable video and sound from Europe's archives
//   podcasts             Apple Podcasts — episodes, with their audio
//   magazines            Aeon + Psyche essays (their latest, filtered by your search)
//   poets                Poets.org — poems
//   videoLink            a pasted YouTube or Vimeo link (plays inside Habitat)
const { getJson, getText, mapLimit, paceHost, paceScraped, SourceUnavailable } = require('./http');
const { PAGE_SIZE, stripHtml, htmlToText, result, qs } = require('./common');

paceHost('api.vam.ac.uk', 100);
paceHost('api.openverse.org', 1000); // anonymous: about one request a second
paceHost('api.si.edu', 200);
paceScraped('poets.org', 'aeon.co', 'psyche.co');

const first = (v) => (Array.isArray(v) ? v[0] : v) || '';
const openLicence = (url) => /publicdomain|creativecommons\.org\/licenses\/by(-sa)?\/|\/zero\//i.test(String(url || ''));

// ---- V&A ------------------------------------------------------------------------------

// V&A categories per scope (several may be given).
const VAM_CATEGORIES = {
  graphic: ['THES252963', 'THES49001'], // Posters, Advertising
  illustration: ['THES48938', 'THES48966'], // Illustration, Drawings
  photography: ['THES48910'], // Photographs
  product: ['THES48948', 'THES48982', 'THES48946', 'THES48968'], // Furniture, Ceramics, Glass, Designs
  architecture: ['THES274432', 'THES48993'], // Architectural drawings, Architecture
};

function vam(scope) {
  return {
    id: `vam-${scope}`,
    name: 'V&A',
    async search({ query, page }) {
      const params = new URLSearchParams({ q: query, images_exist: 1, page: page + 1, page_size: PAGE_SIZE });
      VAM_CATEGORIES[scope].forEach((c) => params.append('id_category', c));
      const data = await getJson(`https://api.vam.ac.uk/v2/objects/search?${params}`);
      const results = (data.records || []).filter((r) => r._images?._iiif_image_base_url).map((r) => {
        const iiif = r._images._iiif_image_base_url;
        return result(this, {
          key: `vam:${r.systemNumber}`,
          type: 'image',
          title: r._primaryTitle || r.objectType,
          maker: r._primaryMaker?.name,
          makerSort: r._primaryMaker?.name, // V&A gives "Surname, First"
          date: r._primaryDate,
          medium: r.objectType,
          location: r._primaryPlace,
          url: `https://collections.vam.ac.uk/item/${r.systemNumber}/`,
          thumb: `${iiif}full/!400,400/0/default.jpg`,
          fileUrl: `${iiif}full/!1600,1600/0/default.jpg`,
          licence: 'V&A — free for personal and non-commercial use',
          open: true,
          systemNumber: r.systemNumber,
        });
      });
      const total = data.info?.record_count || 0;
      return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
    },
    // On add: the object's own record — its full description and size.
    async enrich(item) {
      const id = item.metadata._sourceKey.split(':')[1];
      const r = (await getJson(`https://api.vam.ac.uk/v2/object/${id}`)).record || {};
      return {
        description: htmlToText([r.summaryDescription, r.physicalDescription].filter(Boolean).join('\n\n')),
        medium: r.materialsAndTechniques,
        dimensions: (r.dimensions || []).map((d) => `${d.dimension} ${d.value} ${d.unit}`).join('; '),
      };
    },
  };
}

// ---- Smithsonian ------------------------------------------------------------------------

// Lucene filters per scope (unit codes are the Smithsonian's museums).
const SI_SCOPES = {
  photography: 'unit_code:NPG AND object_type:Photographs', // National Portrait Gallery photographs
  product: 'unit_code:CHNDM', // Cooper Hewitt, Smithsonian Design Museum
  art: '(unit_code:SAAM OR unit_code:NMAfA OR unit_code:FSG OR unit_code:HMSG)', // American, African, Asian, modern
};

function smithsonian(scope) {
  return {
    id: `si-${scope}`,
    name: 'Smithsonian',
    needsKey: 'smithsonian',
    async search({ query, page, keys }) {
      const q = `${query} AND online_media_type:Images AND ${SI_SCOPES[scope]}`;
      const data = await getJson(`https://api.si.edu/openaccess/api/v1.0/search?${qs({ q, start: page * PAGE_SIZE, rows: PAGE_SIZE, api_key: keys.smithsonian })}`);
      const rows = data.response?.rows || [];
      const results = rows.map((row) => {
        const c = row.content || {};
        const media = c.descriptiveNonRepeating?.online_media?.media?.find((m) => m.type === 'Images');
        if (!media?.content) return null;
        const free = c.freetext || {};
        const text = (k) => (free[k] || []).map((x) => x.content).join('; ');
        return result(this, {
          key: `si:${row.id}`,
          type: 'image',
          title: row.title,
          maker: (free.name || [])[0]?.content,
          date: text('date'),
          medium: text('physicalDescription'),
          location: text('place'),
          description: (free.notes || []).filter((n) => /description|summary|label/i.test(n.label)).map((n) => n.content).join('\n\n'),
          credit: text('creditLine'),
          url: c.descriptiveNonRepeating?.record_link || '',
          thumb: `${media.content}&max=400`,
          fileUrl: `${media.content}&max=2000`,
          licence: media.usage?.access === 'CC0' ? 'CC0 (Smithsonian Open Access)' : 'Rights reserved — see source',
          open: media.usage?.access === 'CC0',
          collection: c.descriptiveNonRepeating?.data_source,
        });
      }).filter(Boolean);
      const total = data.response?.rowCount || 0;
      return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
    },
  };
}

// ---- Biodiversity Heritage Library (plates from natural-history books) -------------------

const bhl = {
  id: 'bhl',
  name: 'Biodiversity Heritage Library',
  needsKey: 'bhl',
  // Each found book's illustrated pages (plates) become results.
  async search({ query, page, keys }) {
    const api = (params) => getJson(`https://www.biodiversitylibrary.org/api3?${qs({ ...params, apikey: keys.bhl, format: 'json' })}`);
    const found = await api({ op: 'PublicationSearch', searchterm: query, searchtype: 'F', page: page + 1 });
    const books = (found.Result || []).filter((b) => b.ItemID || b.Items?.length).slice(0, 5);
    const plates = await mapLimit(books, 2, async (b) => {
      const itemId = b.ItemID || b.Items[0].ItemID;
      const item = (await api({ op: 'GetItemMetadata', id: itemId, pages: 't' })).Result?.[0] || {};
      return (item.Pages || [])
        .filter((p) => (p.PageTypes || []).some((t) => /illustration|plate/i.test(t.PageTypeName)))
        .slice(0, 4)
        .map((p) => ({ b, item, p }));
    });
    const results = plates.flat().map(({ b, item, p }) => result(this, {
      key: `bhl:${p.PageID}`,
      type: 'image',
      title: `${stripHtml(b.Title)}${p.PageNumbers?.[0]?.Number ? ` — plate, p. ${p.PageNumbers[0].Number}` : ' — plate'}`,
      maker: b.Authors?.[0]?.Name,
      makerSort: b.Authors?.[0]?.Name,
      date: b.PublicationDate || item.Year,
      url: p.PageUrl || `https://www.biodiversitylibrary.org/page/${p.PageID}`,
      thumb: p.ThumbnailUrl || `https://www.biodiversitylibrary.org/pagethumb/${p.PageID}`,
      fileUrl: p.FullSizeImageUrl || `https://www.biodiversitylibrary.org/pageimage/${p.PageID}`,
      licence: item.CopyrightStatus || 'Public domain (Biodiversity Heritage Library)',
      open: !/in copyright/i.test(item.CopyrightStatus || ''),
    }));
    return { results, total: null, hasMore: (found.Result || []).length > 0 };
  },
};

// ---- Openverse (CC photography; Freesound field recordings) ------------------------------

const OPENVERSE = {
  photography: { path: 'images', params: { category: 'photograph' }, type: 'image' },
  soundscape: { path: 'audio', params: { source: 'freesound' }, type: 'audio' },
};

function openverse(scope) {
  const { path, params, type } = OPENVERSE[scope];
  return {
    id: `openverse-${scope}`,
    name: scope === 'soundscape' ? 'Freesound (via Openverse)' : 'Openverse',
    async search({ query, page }) {
      const data = await getJson(`https://api.openverse.org/v1/${path}/?${qs({ q: query, page: page + 1, page_size: PAGE_SIZE, ...params })}`);
      const results = (data.results || []).map((r) => result(this, {
        key: `openverse:${r.id}`,
        type,
        title: r.title,
        maker: r.creator,
        url: r.foreign_landing_url,
        thumb: r.thumbnail || '',
        fileUrl: r.url,
        licence: `${String(r.license || '').toUpperCase()} ${r.license_version || ''}`.trim(),
        // "Open" here means free to reuse with credit: CC0, BY, BY-SA (not NC / ND).
        open: /^(cc0|pdm|by|by-sa)$/i.test(r.license || ''),
        collection: r.source,
      }));
      return { results, total: data.result_count || 0, hasMore: page + 1 < (data.page_count || 0) };
    },
  };
}

// ---- National Museum of Australia -------------------------------------------------------------

// Searches its pictures (the object records carry none); each links to its object.
const nma = {
  id: 'nma',
  name: 'National Museum of Australia',
  async search({ query, page }) {
    const data = await getJson(`https://data.nma.gov.au/media?${qs({ text: query, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`);
    const results = (data.data || []).map((m) => {
      const version = (name) => (m.hasVersion || []).find((v) => v.version === name)?.identifier;
      const objectId = m.isVersionOf?.[0]?.id;
      const thumb = version('preview image') || version('thumbnail image');
      if (!thumb || !objectId) return null;
      return result(this, {
        key: `nma:${objectId}`,
        type: 'image',
        title: m.title,
        url: `https://collectionsearch.nma.gov.au/object/${objectId}`,
        thumb,
        fileUrl: version('large image') || thumb,
        licence: 'National Museum of Australia — see source',
        open: null,
      });
    }).filter(Boolean);
    const total = data.meta?.results || 0;
    return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
  },
  // On add: the object's record — what it is, made of, and its size.
  async enrich(item) {
    const id = item.metadata._sourceKey.split(':')[1];
    const o = (await getJson(`https://data.nma.gov.au/object/${id}`)).data?.[0] || {};
    const e = o.extent || {};
    return {
      description: [o.physicalDescription, o.significanceStatement].filter(Boolean).join('\n\n'),
      medium: (o.medium || []).map((x) => x.title).join(', '),
      location: o.spatial?.[0]?.title,
      dimensions: ['height', 'width', 'depth'].filter((k) => e[k]).map((k) => `${k[0].toUpperCase()} ${e[k]}`).join(' × ') + (e.unitText ? ` ${e.unitText}` : ''),
    };
  },
};

// ---- Minneapolis Institute of Art --------------------------------------------------------------

const mia = {
  id: 'mia',
  name: 'Minneapolis Institute of Art',
  async search({ query, page }) {
    const data = await getJson(`https://search.artsmia.org/${encodeURIComponent(query)}?${qs({ size: PAGE_SIZE, from: page * PAGE_SIZE })}`);
    const hits = data.hits?.hits || [];
    const results = hits.map((h) => h._source).filter((o) => o.image === 'valid' && String(o.public_access) === '1').map((o) => result(this, {
      key: `mia:${o.id}`,
      type: 'image',
      title: o.title,
      maker: o.artist,
      date: o.dated,
      medium: o.medium,
      location: [o.culture, o.country].filter(Boolean).join(', '),
      dimensions: o.dimension,
      description: o.text || o.description,
      credit: o.creditline,
      url: `https://collections.artsmia.org/art/${o.id}`,
      thumb: `https://api.artsmia.org/images/${o.id}/400/medium.jpg`,
      fileUrl: `https://api.artsmia.org/images/${o.id}/large.jpg`,
      licence: o.rights_type || 'See source',
      open: /public domain/i.test(o.rights_type || ''),
    }));
    const total = data.hits?.total?.value || 0;
    return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
  },
};

// ---- Wikimedia Commons — featured content only ------------------------------------------------

const COMMONS_FEATURED = {
  pictures: { filter: 'incategory:"Featured pictures on Wikimedia Commons"', type: 'image' },
  videos: { filter: 'deepcat:"Featured videos"', type: 'video' },
};

function commonsFeatured(kind) {
  const { filter, type } = COMMONS_FEATURED[kind];
  return {
    id: `commons-${kind}`,
    name: 'Wikimedia Commons — featured',
    async search({ query, page }) {
      const data = await getJson(`https://commons.wikimedia.org/w/api.php?${qs({
        action: 'query', format: 'json', generator: 'search', gsrsearch: `${query} ${filter}`, gsrnamespace: 6,
        gsrlimit: PAGE_SIZE, gsroffset: page * PAGE_SIZE, prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: 400,
      })}`);
      const hidden = /<(div|span)[^>]*display:\s*none[^>]*>[\s\S]*?<\/\1>/gi;
      const pages = Object.values(data.query?.pages || {}).sort((a, b) => a.index - b.index);
      const results = pages.map((p) => {
        const info = p.imageinfo?.[0];
        if (!info) return null;
        const raw = (k) => String(info.extmetadata?.[k]?.value || '').replace(hidden, '');
        const meta = (k) => stripHtml(raw(k));
        return result(this, {
          key: `commons:${p.pageid}`,
          type,
          title: meta('ObjectName') || p.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
          maker: meta('Artist'),
          date: meta('DateTimeOriginal'),
          description: raw('ImageDescription'),
          credit: meta('Credit'),
          url: info.descriptionurl,
          thumb: type === 'audio' ? '' : info.thumburl,
          fileUrl: info.url,
          licence: meta('LicenseShortName'),
          open: !/fair use|non-free/i.test(meta('LicenseShortName')),
        });
      }).filter(Boolean);
      return { results, total: data.query?.searchinfo?.totalhits ?? null, hasMore: Boolean(data.continue) };
    },
  };
}

// ---- Europeana (playable video and sound) ----------------------------------------------------

// Europeana's public demo key; a personal one can replace it later.
const EUROPEANA_KEY = 'api2demo';

function europeana(type, { extra = '' } = {}) {
  const kind = type === 'video' ? 'VIDEO' : 'SOUND';
  return {
    id: `europeana-${type}${extra ? `-${extra.split(' ')[0]}` : ''}`,
    name: 'Europeana',
    async search({ query, page }) {
      const data = await getJson(`https://api.europeana.eu/record/v2/search.json?${qs({
        wskey: EUROPEANA_KEY, query: [query, extra].filter(Boolean).join(' '), qf: `TYPE:${kind}`, media: 'true',
        rows: PAGE_SIZE, start: page * PAGE_SIZE + 1, profile: 'rich',
      })}`);
      const results = (data.items || []).map((r) => {
        const file = first(r.edmIsShownBy);
        // Only things that play here: a direct media file, or a YouTube link
        // (which plays embedded) — not a broadcaster's web page.
        const youtube = /^https?:\/\/(www\.)?(youtube\.com\/watch|youtu\.be\/)/i.test(file);
        if (!youtube && !/\.(mp4|webm|ogv|mp3|ogg|oga|wav|m4a)(\?|$)|\/binary\//i.test(file)) return null;
        const titles = [].concat(r.title || []);
        const english = r.dcTitleLangAware?.en?.[0] || titles.find((t) => /^[\x20-\x7e’‘“”–—]+$/.test(t)) || titles[0];
        const descriptions = r.dcDescriptionLangAware?.en || [].concat(r.dcDescription || []);
        return result(this, {
          key: `europeana:${r.id}`,
          type: youtube ? 'link' : type,
          title: english,
          maker: first(r.dcCreator),
          date: first(r.year),
          description: descriptions.filter((d) => !/^https?:\/\//.test(d)).join('\n\n'),
          url: youtube ? file : first(r.edmIsShownAt) || r.guid,
          thumb: first(r.edmPreview),
          fileUrl: youtube ? '' : file,
          licence: first(r.rights),
          open: openLicence(first(r.rights)),
          collection: first(r.dataProvider),
        });
      }).filter(Boolean);
      // A YouTube link's card shows Europeana's still straight away.
      results.forEach((x) => { if (x.type === 'link' && x.thumb && x.item) x.item.metadata._previewImage = x.thumb; });
      const total = data.totalResults || 0;
      return { results, total, hasMore: (page + 1) * PAGE_SIZE < total };
    },
  };
}

// ---- Apple Podcasts (episodes) ---------------------------------------------------------------

const podcasts = {
  id: 'podcasts',
  name: 'Apple Podcasts',
  alwaysShow: true, // for reading / listening, not reuse — shown even with "Open licences only"
  async search({ query, page }) {
    // The search returns up to 200 at once; pages are slices of it.
    const data = await getJson(`https://itunes.apple.com/search?${qs({ term: query, media: 'podcast', entity: 'podcastEpisode', limit: 200 })}`);
    const all = (data.results || []).filter((e) => e.episodeUrl);
    const slice = all.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const results = slice.map((e) => result(this, {
      key: `podcast:${e.trackId}`,
      type: 'audio',
      title: e.trackName,
      maker: e.collectionName, // the show
      date: e.releaseDate ? new Date(e.releaseDate).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '',
      description: e.description,
      url: e.trackViewUrl,
      thumb: e.artworkUrl600 || e.artworkUrl160,
      fileUrl: e.episodeUrl,
      licence: 'Published by the show — for listening',
      open: null,
      collection: e.collectionName,
    }));
    return { results, total: all.length, hasMore: (page + 1) * PAGE_SIZE < all.length };
  },
};

// ---- Aeon + Psyche (essays) -------------------------------------------------------------------

function rssItems(xml) {
  const tag = (item, name) => (new RegExp(`<${name}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`).exec(item) || [])[1] || '';
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => ({
    title: stripHtml(tag(item, 'title')),
    link: stripHtml(tag(item, 'link')),
    creator: stripHtml(tag(item, 'dc:creator')),
    date: stripHtml(tag(item, 'pubDate')),
    html: tag(item, 'description'),
  }));
}

const magazines = {
  id: 'essays',
  name: 'Aeon + Psyche',
  alwaysShow: true, // for reading / listening, not reuse — shown even with "Open licences only"
  allowsEmpty: true, // lists the latest essays with no search
  // Their feeds hold the latest essays; your search filters them (empty → all).
  async search({ query, page }) {
    if (page > 0) return { results: [], total: null, hasMore: false };
    const feeds = await Promise.all(['https://aeon.co/feed.rss', 'https://psyche.co/feed'].map((u) => getText(u).then((r) => r.text).catch(() => '')));
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const items = feeds.flatMap((xml) => rssItems(xml)).filter((i) => {
      const text = `${i.title} ${i.creator} ${stripHtml(i.html)}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    const results = items.map((i) => result(this, {
      key: `essay:${i.link}`,
      type: 'link',
      title: i.title,
      maker: i.creator,
      date: i.date ? new Date(i.date).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '',
      description: stripHtml(i.html.replace(/<p><em>- by[\s\S]*$/, '')),
      url: i.link,
      thumb: (/<img[^>]+src="([^"]+)"/.exec(i.html) || [])[1] || '',
      licence: 'Free to read online',
      open: null,
      collection: /psyche/.test(i.link) ? 'Psyche' : 'Aeon',
    }));
    results.forEach((r) => { if (r.thumb && r.item) r.item.metadata._previewImage = r.thumb; });
    return {
      results,
      total: results.length,
      hasMore: false,
      message: results.length ? '' : 'Only Aeon and Psyche’s latest essays are searchable — try a broader word, or leave it empty',
    };
  },
};

// ---- Poets.org ---------------------------------------------------------------------------------

const poets = {
  id: 'poets',
  name: 'Poets.org',
  alwaysShow: true, // for reading / listening, not reuse — shown even with "Open licences only"
  async search({ query, page }) {
    const { text } = await getText(`https://poets.org/search?${qs({ combine: query, page })}`);
    const links = [...new Set([...text.matchAll(/href="(\/poem\/[^"#?]+)"/g)].map((m) => m[1]))].slice(0, 10);
    const poems = await mapLimit(links, 1, async (href) => {
      const { text: page2 } = await getText(`https://poets.org${href}`);
      const title = stripHtml((/data-poem-title="([^"]*)"/.exec(page2) || /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(page2) || [])[1]);
      const poet = stripHtml((/<a[^>]+data-byline-author-name[^>]*>([\s\S]*?)<\/a>/.exec(page2) || [])[1]);
      const body = (/<div class="field field--body">([\s\S]*?)<\/div>/.exec(page2) || [])[1] || '';
      return { href, title, poet, text: htmlToText(body).replace(/\n/g, '  \n') };
    });
    const results = poems.filter((p) => p.title && p.text).map((p) => result(this, {
      key: `poets:${p.href}`,
      type: 'markdown',
      title: p.title,
      maker: p.poet,
      url: `https://poets.org${p.href}`,
      text: p.text,
      licence: 'Shared by the Academy of American Poets — rights with the poet',
      open: null,
    }));
    return { results, total: null, hasMore: links.length === 10 };
  },
};

// ---- A pasted YouTube or Vimeo link ----------------------------------------------------------------

const EMBEDS = [
  { host: /(^|\.)youtube\.com$|(^|\.)youtu\.be$/, oembed: (u) => `https://www.youtube.com/oembed?${qs({ url: u, format: 'json' })}`, name: 'YouTube' },
  { host: /(^|\.)vimeo\.com$/, oembed: (u) => `https://vimeo.com/api/oembed.json?${qs({ url: u })}`, name: 'Vimeo' },
];

const videoLink = {
  id: 'videolink',
  name: 'YouTube / Vimeo',
  alwaysShow: true, // for reading / listening, not reuse — shown even with "Open licences only"
  async search({ query, page }) {
    if (page > 0) return { results: [], total: 1, hasMore: false };
    let url;
    try { url = new URL(query.trim()); } catch { url = null; }
    const embed = url && EMBEDS.find((e) => e.host.test(url.hostname));
    if (!embed) return { results: [], total: 0, hasMore: false, message: 'Paste a YouTube or Vimeo link — it will play inside Habitat' };
    const info = await getJson(embed.oembed(url.href)).catch(() => { throw new SourceUnavailable('Couldn’t read that video — is it public?'); });
    const r = result(this, {
      key: `video:${url.href}`,
      type: 'link',
      title: info.title,
      maker: info.author_name,
      url: url.href,
      thumb: info.thumbnail_url,
      licence: `${embed.name} — plays here, stays on ${embed.name}`,
      open: null,
      collection: embed.name,
    });
    if (r.item) r.item.metadata._previewImage = info.thumbnail_url;
    return { results: [r], total: 1, hasMore: false };
  },
};

module.exports = {
  vam, smithsonian, bhl, openverse, nma, mia, commonsFeatured, europeana, podcasts, magazines, poets, videoLink,
};
