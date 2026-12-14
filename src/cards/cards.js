// Canvas cards, one builder per file type. To support a new type, add it to
// shared/file-types.json and add a builder to CARD_BUILDERS below.
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { el, scaleToFit, createIcon } from '../ui/util.js';
import { displayTitle, authorAndDate } from '../data/metadata.js';
import { createVideoControls, buildAudioBody } from './media.js';
import { applyCardColor } from './card-colors.js';
import { state } from '../data/state.js';
import { firstPage } from './pdf.js';
import { linkPreview, domainOf } from '../data/links.js';
import { embedUrlFor } from './embeds.js';
import { showCardImage } from './card-image.js';

export const CARD_MAX_DIMENSION = 400;

// Title / author / date caption shown under a card on hover.
function createCardCaption(file) {
  const caption = el('div', 'file-card__caption');
  caption.appendChild(el('div', 'file-card__caption-title', displayTitle(file)));
  const details = authorAndDate(file);
  if (details) caption.appendChild(el('div', 'file-card__caption-meta', details));
  // During an Organize preview: why the AI put it here.
  const reason = state.previewReasons?.get(file.path);
  if (reason) caption.appendChild(el('div', 'file-card__caption-reason', reason));
  return caption;
}

// The element placed on the canvas. Dragging and click-to-open are wired up
// by canvas.js, which owns positioning.
function wrapCard(file, innerCard) {
  // The type class lets styles target one kind of card (e.g. the image halo).
  const wrapper = el('div', `file-card-wrapper file-card-wrapper--${file.type}`);
  wrapper.dataset.fileId = file.id; // lets Search and pop-ups find this card
  wrapper.appendChild(innerCard);
  wrapper.appendChild(createCardCaption(file));
  // Linked items (not saved to disk yet) carry a small link badge.
  if (file.linked) {
    wrapper.classList.add('is-linked');
    innerCard.appendChild(el('div', 'linked-badge')).appendChild(createIcon('link'));
  }
  return wrapper;
}

// A linked item whose remote image/video can't be reached (e.g. offline):
// its title on a quiet placeholder instead of a broken image.
function showUnavailable(card, file) {
  card.classList.add('is-unavailable');
  card.querySelector('.file-card__content')?.replaceChildren(
    el('div', 'unavailable__title', displayTitle(file)),
    el('div', 'unavailable__note', 'Not available offline'),
  );
}

// A card resized from its corner (state.layout.sizes, see canvas.js) — or null.
function customSize(file) {
  return state.layout.sizes?.[file.path] || null;
}

// Media cards keep their aspect ratio: a resized one keeps its chosen width.
function sizeCard(card, width, height, file) {
  const custom = file && customSize(file);
  const size = custom ? { width: custom.w, height: Math.round((custom.w * height) / width) } : scaleToFit(width, height, CARD_MAX_DIMENSION);
  card.style.width = `${size.width}px`;
  card.style.height = `${size.height}px`;
}

// Images are sized once they load (their dimensions aren't in the file
// record); the natural size is kept on the record for the focused view.
// The card shows a copy sized for the canvas (card-image.js); the size
// recorded is the original's.
function createImageCard(file) {
  const card = el('div', 'file-card file-card--media file-card--image');
  sizeCard(card, file.naturalWidth || 4, file.naturalHeight || 3, file);

  const content = el('div', 'file-card__content');
  const img = document.createElement('img');
  img.alt = displayTitle(file);
  let original = null; // { width, height } of the full image, when known
  img.addEventListener('load', () => {
    const width = original?.width || img.naturalWidth;
    const height = original?.height || img.naturalHeight;
    file.naturalWidth = width;
    file.naturalHeight = height;
    file.technical.dimensions = `${width} × ${height}`;
    sizeCard(card, width, height, file);
  });
  if (file.linked) img.addEventListener('error', () => showUnavailable(card, file));
  showCardImage(img, file).then((result) => { if (result.width) original = result; });
  content.appendChild(img);
  card.appendChild(content);
  return wrapCard(file, card);
}

function createVideoCard(file) {
  const card = el('div', 'file-card file-card--media');
  sizeCard(card, 16, 9, file); // placeholder, corrected once metadata loads

  const content = el('div', 'file-card__content');
  const video = document.createElement('video');
  video.src = file.src;
  video.preload = 'metadata';
  video.playsInline = true;
  content.appendChild(video);
  content.appendChild(createVideoControls(video, { compact: true }));
  card.appendChild(content);

  video.addEventListener('loadedmetadata', () => {
    file.technical.dimensions = `${video.videoWidth} × ${video.videoHeight}`;
    sizeCard(card, video.videoWidth, video.videoHeight, file);
  });
  return wrapCard(file, card);
}

// The whole card is filled with the file's colour (see card-colors.js).
function createAudioCard(file) {
  const card = el('div', 'file-card file-card--audio');
  applyCardColor(card, file);
  card.appendChild(buildAudioBody(file));
  return wrapCard(file, card);
}

// Only the start of a note is rendered — the card shows ~9 lines anyway.
const NOTE_PREVIEW_SOURCE_LIMIT = 2000;

// The note's opening rendered as formatted markdown (headings, bold, lists,
// quotes, checklists). Sanitized, since notes can come from outside (e.g.
// Are.na) and raw HTML in markdown could otherwise run code. A leading
// heading that just repeats the card's title is dropped. Links are made
// inert in CSS so a click opens the note rather than navigating away.
function renderNotePreview(file) {
  const excerpt = el('div', 'markdown-content markdown-card__excerpt');
  const source = (file.markdown || '').slice(0, NOTE_PREVIEW_SOURCE_LIMIT);
  excerpt.innerHTML = DOMPurify.sanitize(marked.parse(source));

  const first = excerpt.firstElementChild;
  if (first && /^H[1-6]$/.test(first.tagName) && first.textContent.trim() === displayTitle(file).trim()) {
    first.remove();
  }
  return excerpt;
}

// A coloured headline band (see card-colors.js), then the note's opening on
// white, fading out at the bottom.
function createMarkdownCard(file) {
  const card = el('div', 'file-card file-card--markdown');
  applyCardColor(card, file);
  const body = el('div', 'file-card__content');
  body.appendChild(el('div', 'markdown-card__title', displayTitle(file)));
  body.appendChild(renderNotePreview(file));
  card.appendChild(body);
  return wrapCard(file, card);
}

// A PDF shows its first page (drawn once, then cached — see pdf.js) with a
// page-count pill; until it's drawn, or if it can't be, a PDF icon and title.
function createPdfCard(file) {
  const card = el('div', 'file-card file-card--media file-card--pdf');
  sizeCard(card, 3, 4, file); // portrait page placeholder
  const content = el('div', 'file-card__content');
  const placeholder = el('div', 'pdf-card__placeholder');
  placeholder.append(createIcon('picture_as_pdf'), el('div', 'pdf-card__title', displayTitle(file)));
  content.appendChild(placeholder);
  card.appendChild(content);
  const pill = el('div', 'pdf-card__pages');
  card.appendChild(pill);

  const showPage = (thumb) => {
    const img = document.createElement('img');
    img.alt = displayTitle(file);
    img.draggable = false;
    img.addEventListener('load', () => sizeCard(card, img.naturalWidth, img.naturalHeight, file));
    img.src = thumb;
    content.replaceChildren(img);
    if (file.technical.pages) pill.textContent = `${file.technical.pages} pp`;
  };
  if (file.thumb) showPage(file.thumb);
  else firstPage(file).then((result) => { if (result) showPage(result.thumb); });
  return wrapCard(file, card);
}

// A link shows the page's preview image, then a band with its title and site.
// Without a preview image it's a coloured headline band, like a note.
function createLinkCard(file) {
  const card = el('div', 'file-card file-card--link');
  applyCardColor(card, file);
  const content = el('div', 'file-card__content');
  card.appendChild(content);

  const fill = (preview) => {
    content.innerHTML = '';
    // Its own title if it has one, else the page's, else the filename.
    const title = file.metadata?.title || preview.title || displayTitle(file);
    content.classList.toggle('link-card--no-image', !preview.image);
    // A YouTube / Vimeo link: a play mark over its still (it plays when opened).
    const video = Boolean(embedUrlFor(file.url));
    content.classList.toggle('link-card--video', video);
    if (preview.image) {
      const img = document.createElement('img');
      img.className = 'link-card__image';
      img.alt = '';
      img.draggable = false;
      img.addEventListener('error', () => { img.remove(); content.classList.add('link-card--no-image'); });
      img.src = preview.image;
      content.appendChild(img);
      if (video) content.appendChild(el('div', 'link-card__play')).appendChild(createIcon('play_arrow'));
    }
    const band = el('div', 'link-card__band');
    band.appendChild(el('div', 'link-card__title', title));
    band.appendChild(el('div', 'link-card__site', preview.site || domainOf(file.url)));
    content.appendChild(band);
  };
  fill({ image: '', title: '', site: domainOf(file.url) });
  linkPreview(file).then(fill);
  return wrapCard(file, card);
}

const CARD_BUILDERS = {
  image: createImageCard,
  video: createVideoCard,
  audio: createAudioCard,
  markdown: createMarkdownCard,
  pdf: createPdfCard,
  link: createLinkCard,
};

// Notes, links and audio resize freely: their box takes the saved width and
// height, and the content reflows inside (text stays the same size).
const FREE_SIZE_TYPES = new Set(['audio', 'markdown', 'link']);
export const keepsAspect = (file) => !FREE_SIZE_TYPES.has(file.type);

export function buildCard(file) {
  const builder = CARD_BUILDERS[file.type];
  if (!builder) return null;
  const wrapper = builder(file);
  const custom = customSize(file);
  if (custom && !keepsAspect(file)) {
    const card = wrapper.querySelector('.file-card');
    card.style.width = `${custom.w}px`;
    card.style.height = `${custom.h}px`;
    card.classList.add('is-sized');
  }
  return wrapper;
}
