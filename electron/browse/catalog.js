// What Browse offers, curated: four media, each with a few categories, each
// searching a handful of good sources at once (the renderer runs them side by
// side and mixes the results, each labelled with where it came from).
//
// Sources that need a key (Smithsonian, Biodiversity Heritage Library) only
// run once it's saved in Settings → Sources.
const legacy = require('./sources');
const scraped = require('./scraped');
const c = require('./curated');
const { gutenberg } = require('./gutenberg');
const { letterform } = require('./letterform');
const { internetArchiveFilm } = require('./internet-archive');

const S = Object.fromEntries(legacy.SOURCES.map((s) => [s.id, s]));

const MEDIA = [
  {
    id: 'images',
    label: 'Images',
    categories: [
      { id: 'graphic', label: 'Graphic design', placeholder: 'Posters, type, identity — e.g. Swiss poster, Bauhaus, Vignelli', sources: [letterform, scraped.pgda, scraped.fontsinuse] },
      { id: 'illustration', label: 'Illustration', placeholder: 'e.g. botanical, Beardsley, woodcut', sources: [scraped.pdia, S.wellcome, c.bhl] },
      { id: 'photography', label: 'Photography', placeholder: 'Landscape, portrait, street — e.g. desert, portrait woman, New York', sources: [c.openverse('photography'), S['loc-images'], c.commonsFeatured('pictures')] },
      { id: 'product', label: 'Product design', placeholder: 'e.g. chair, lamp, radio, ceramics', sources: [c.vam('product'), c.nma] },
      { id: 'architecture', label: 'Architecture', placeholder: 'e.g. church, bridge, modernist house', sources: [S['loc-habs']] },
      { id: 'art', label: 'Art', placeholder: 'e.g. Hokusai, mask, still life, Rothko', sources: [S.met, S.aic, S.cleveland, S.rijks, scraped.getty, scraped.moma, c.mia, c.smithsonian('art'), scraped.wikiart] },
      { id: 'arena', label: 'Are.na', placeholder: 'Paste an Are.na channel link', sources: [S.arena] },
    ],
  },
  {
    id: 'video',
    label: 'Video',
    categories: [
      { id: 'links', label: 'YouTube & Vimeo', placeholder: 'Paste a YouTube or Vimeo link', sources: [c.videoLink] },
      { id: 'archive', label: 'Documentary & film', placeholder: 'e.g. dance, harbour, craft, 1920s', sources: [internetArchiveFilm] },
    ],
  },
  {
    id: 'audio',
    label: 'Audio',
    categories: [
      { id: 'interviews', label: 'Interviews', placeholder: 'e.g. artist, architect, poet', sources: [c.europeana('audio', { extra: 'interview' })] },
      { id: 'soundscape', label: 'Soundscapes', placeholder: 'e.g. rain, forest, city at night, harbour', sources: [c.openverse('soundscape')] },
      { id: 'podcasts', label: 'Podcasts', placeholder: 'e.g. design, architecture, typography', sources: [c.podcasts] },
    ],
  },
  {
    id: 'text',
    label: 'Text',
    categories: [
      { id: 'essays', label: 'Essays', placeholder: 'Filter the latest Aeon and Psyche essays — or leave empty', sources: [c.magazines] },
      { id: 'books', label: 'Books', placeholder: 'e.g. Ruskin, William Morris, The Craftsman', sources: [gutenberg] },
      { id: 'poetry', label: 'Poetry', placeholder: 'e.g. Dickinson, rain, “The Raven”', sources: [S.poetrydb, c.poets] },
    ],
  },
];

// Each source sits in one category only — the one its collection suits best
// (V&A: product design; Smithsonian: art; Wikimedia Commons: photography;
// Europeana: interviews). A name in two categories is flagged here.
const SOURCES = MEDIA.flatMap((m) => m.categories.flatMap((cat) => cat.sources)).filter(Boolean);
const seen = new Map();
for (const m of MEDIA) for (const cat of m.categories) for (const source of cat.sources) {
  if (seen.has(source.name)) console.warn(`Browse catalog: ${source.name} is in both ${seen.get(source.name)} and ${cat.label}`);
  seen.set(source.name, cat.label);
}

module.exports = { MEDIA, SOURCES };
