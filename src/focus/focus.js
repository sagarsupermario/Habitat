// Focus mode: a clicked card, centered and enlarged over a blurred canvas,
// with an ⓘ File info button top left and the details panel peeking up from
// below. Details are edited in place: double-click a value, then Enter or
// click away saves it to the file's `.habitat.json` sidecar. The file is
// never renamed.
import { el, createIcon, createIconButton, createTextButton, createPanelButton, scaleToFit } from '../ui/util.js';
import { linkPreview } from '../data/links.js';
import { embedUrlFor } from '../cards/embeds.js';
import { saveOneLinked, removeLinked } from '../panels/save-menu.js';
import { customFieldKeys, displayTitle, authorName, splitAuthor, tagsOf, isStandardKey, isHiddenKey, STANDARD_FIELDS } from '../data/metadata.js';
import { createVideoControls, buildAudioBody } from '../cards/media.js';
import { createTipTapEditor, markdownToHtml, editorToMarkdown } from './editor.js';
import { refreshCard } from '../canvas.js';
import { applyCardColor } from '../cards/card-colors.js';
import { commitMetadata } from '../data/history.js';
import { attachComments, detachComments, buildCommentsSection } from './comments.js';
import { openDialog } from '../ui/a11y.js';
import { createTagChip } from '../ui/chip.js';

let activeMarkdownEditor = null;
let flushNoteSave = null; // saves any pending edit to the open note right away
const NOTE_SAVE_DELAY_MS = 600;

// ---- Expanded content ---------------------------------------------------------

// Edits save to the .md file shortly after you stop typing, and again when
// the note closes. Only real edits save — opening a note never rewrites it.
function buildMarkdownEditor(file) {
  const wrapper = el('div', 'focus-markdown');
  const { host, editor } = createTipTapEditor(markdownToHtml(file.markdown), { excludeFileId: file.id });
  wrapper.appendChild(host);
  activeMarkdownEditor = editor;

  let timer = null;
  let dirty = false;
  const save = () => {
    clearTimeout(timer);
    if (!dirty) return;
    dirty = false;
    file.markdown = editorToMarkdown(editor);
    window.habitat.saveNote(file.path, file.markdown).catch((error) => console.error('Could not save note', error));
  };
  editor.on('update', () => {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(save, NOTE_SAVE_DELAY_MS);
  });
  flushNoteSave = () => {
    const changed = dirty;
    save();
    if (changed) refreshCard(file); // the card's excerpt shows the new text
  };
  return wrapper;
}

// A link can't be shown live (most sites refuse to be framed), so: its big
// preview image, title, description, address, and an Open in browser button.
function buildLinkView(file) {
  const view = el('div', 'focus-link');
  const image = el('div', 'focus-link__image');
  const text = el('div', 'focus-link__text');
  const title = el('div', 'focus-link__title', displayTitle(file));
  const description = el('div', 'focus-link__description');
  const address = el('div', 'focus-link__url', file.url || '');
  const open = createPanelButton('Open in browser', () => window.habitat.openExternal(file.url));
  text.append(title, description, address, open);
  view.append(image, text);
  linkPreview(file).then((preview) => {
    title.textContent = file.metadata?.title || preview.title || displayTitle(file);
    description.textContent = file.metadata?.description || preview.description || '';
    if (preview.image) {
      const img = document.createElement('img');
      img.src = preview.image;
      img.alt = '';
      img.addEventListener('error', () => image.remove());
      image.appendChild(img);
    } else {
      image.remove();
    }
  });
  return view;
}

// A YouTube or Vimeo link: the site's own player, 16:9, as large as fits.
function buildVideoEmbed(file, src) {
  const frame = el('iframe', 'focus-embed');
  frame.src = src;
  frame.title = displayTitle(file);
  frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  return frame;
}

function buildExpandedContent(file) {
  if (file.type === 'markdown') return buildMarkdownEditor(file);
  if (file.type === 'link') {
    const embed = embedUrlFor(file.url);
    return embed ? buildVideoEmbed(file, embed) : buildLinkView(file);
  }
  if (file.type === 'pdf') {
    // Chromium's built-in viewer: scrolling, zoom, search, page thumbnails.
    const frame = el('iframe', 'focus-pdf');
    frame.src = file.src;
    frame.title = displayTitle(file);
    return frame;
  }

  const maxDimension = Math.min(window.innerWidth * 0.75, window.innerHeight * 0.75);

  if (file.type === 'image') {
    const img = document.createElement('img');
    img.className = 'focus-image';
    img.alt = file.metadata?.description || displayTitle(file);
    const size = (w, h) => {
      const { width, height } = scaleToFit(w, h, maxDimension);
      img.style.width = `${width}px`;
      img.style.height = `${height}px`;
    };
    if (file.naturalWidth) size(file.naturalWidth, file.naturalHeight);
    img.addEventListener('load', () => size(img.naturalWidth, img.naturalHeight));
    img.src = file.src;
    return img;
  }

  if (file.type === 'video') {
    const card = el('div', 'file-card file-card--media');
    card.style.width = `${maxDimension}px`;
    const video = document.createElement('video');
    video.src = file.src;
    video.playsInline = true;
    const content = el('div', 'file-card__content');
    content.appendChild(video);
    content.appendChild(createVideoControls(video));
    card.appendChild(content);
    video.addEventListener('loadedmetadata', () => {
      const { width, height } = scaleToFit(video.videoWidth, video.videoHeight, maxDimension);
      card.style.width = `${width}px`;
      content.style.height = `${height}px`;
    });
    return card;
  }

  if (file.type === 'audio') {
    // Grows modestly (wider card, taller waveform) via width/height rather
    // than a transform, so the controls stay the same size as video's.
    const card = el('div', 'file-card file-card--audio focus-audio-scale');
    applyCardColor(card, file);
    card.appendChild(buildAudioBody(file, { expanded: true }));
    return card;
  }

  return el('div');
}

// ---- File info (the ⓘ button beside the media) -----------------------------------

// Name, size, dimensions etc., its address (a web address, or where the file
// is on this computer — click to open it), plus Save to… / Remove for linked
// items — in a small popover from a button in the screen's top-left corner.
function buildFileInfo(file) {
  const box = el('div', 'focus-info');
  const button = createIconButton('icon-button focus-info__button', 'info', 'File info');
  const popover = el('div', 'focus-info__popover');
  popover.hidden = true;

  const rows = [['Name', file.filename], ...Object.entries(file.technical)];
  // Each: its label (styled like the details' labels) with the value just under it.
  rows.forEach(([key, value]) => {
    const row = el('div', 'focus-info__field');
    row.appendChild(el('div', 'detail__label', key.charAt(0).toUpperCase() + key.slice(1)));
    row.appendChild(el('div', 'focus-info__value', value));
    popover.appendChild(row);
  });

  // Links and linked items: their web address (opens in the browser).
  // Files on disk: their path (opens in the file's default app).
  const web = file.url || (file.linked ? file.src : '');
  const address = web || file.path;
  if (address) {
    const row = el('div', 'focus-info__field');
    row.appendChild(el('div', 'detail__label', 'Address'));
    const open = el('button', 'focus-info__value focus-info__address-link', address);
    open.type = 'button';
    open.title = web ? 'Open in browser' : 'Open file';
    open.addEventListener('click', () => (web ? window.habitat.openExternal(web) : window.habitat.openFile(file.path)));
    row.appendChild(open);
    popover.appendChild(row);
  }
  // Linked items aren't on disk yet: save this one somewhere, or drop it.
  if (file.linked) {
    const actions = el('div', 'panel-actions focus-info__actions');
    actions.appendChild(createPanelButton('Save to…', () => saveOneLinked(file)));
    actions.appendChild(createTextButton('Remove from canvas', () => removeLinked([file])));
    popover.appendChild(actions);
  }

  const close = (event) => {
    if (event && box.contains(event.target)) return;
    popover.hidden = true;
    button.classList.remove('is-active');
    document.removeEventListener('pointerdown', close, true);
  };
  button.addEventListener('click', () => {
    if (!popover.hidden) { close(); return; }
    popover.hidden = false;
    button.classList.add('is-active');
    document.addEventListener('pointerdown', close, true);
  });
  box.append(button, popover);
  return box;
}

// ---- Details (the panel below the media) -------------------------------------------

async function saveMetadata(file) {
  try {
    await window.habitat.updateMetadata(file.path, file.metadata);
    commitMetadata([file]);
    refreshCard(file);
  } catch (error) {
    console.error('Could not save metadata', error);
  }
}

const EMPTY_VALUE = '—';

// One detail: a small label over its value. Double-click the value to edit it
// in place; Enter or clicking away commits, Escape cancels.
//   get()       → the text shown ('' = empty)
//   set(text)   stores an edit (text is trimmed; '' clears it)
//   placeholder shown, greyed, when there's no value (e.g. an image's pixel size)
function buildDetail(labelText, { get, set, placeholder = '', multiline = false, className = '' }) {
  const group = el('div', `detail ${className}`.trim());
  group.appendChild(el('div', 'detail__label', labelText));

  const text = el('div', multiline ? 'detail__value detail__value--multiline' : 'detail__value');
  const showValue = () => {
    const value = get();
    text.textContent = value || placeholder || EMPTY_VALUE;
    text.classList.toggle('is-empty', !value);
  };
  showValue();

  let cancelled = false;
  text.addEventListener('dblclick', () => {
    cancelled = false;
    text.textContent = get();
    text.contentEditable = 'true';
    text.focus();
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  text.addEventListener('keydown', (event) => {
    // Enter commits; Shift+Enter is a new line in the description.
    if (event.key === 'Enter' && !(multiline && event.shiftKey)) { event.preventDefault(); text.blur(); }
    if (event.key === 'Escape') {
      event.stopPropagation(); // don't also close the focus view
      cancelled = true;
      text.blur();
    }
  });
  text.addEventListener('blur', () => {
    if (text.contentEditable !== 'true') return;
    text.contentEditable = 'false';
    const value = (multiline ? text.innerText : text.textContent).trim();
    if (!cancelled && value !== get()) set(value);
    showValue();
  });

  group.appendChild(text);
  return group;
}

function metadataDetail(file, key, label, options = {}) {
  return buildDetail(label, {
    ...options,
    get: () => file.metadata[key] || '',
    set: (value) => {
      if (value) file.metadata[key] = value;
      else delete file.metadata[key];
      saveMetadata(file);
    },
  });
}

// Tags: its own labelled section, after the fields — chips (× removes one),
// then "+ Add tag", which becomes a small input. Enter adds the tag (commas add
// several), Escape or clicking away closes it.
function buildTags(file) {
  const section = el('div', 'detail detail--tags');
  section.appendChild(el('div', 'detail__label', 'Tags'));
  const wrap = el('div', 'chip-row detail-tags');
  section.appendChild(wrap);
  const render = () => {
    wrap.innerHTML = '';
    const tags = tagsOf(file.metadata);
    const store = (list) => {
      if (list.length) file.metadata.tags = list.join(', ');
      else delete file.metadata.tags;
      saveMetadata(file);
      render();
    };
    for (const tag of tags) {
      wrap.appendChild(createTagChip(tag, { onRemove: () => store(tags.filter((t) => t !== tag)) }));
    }
    const add = createTextButton('+ Add tag', () => {
      // Typed into a pill that looks like the tag it will become, growing with the text.
      const input = el('input', 'chip detail-tags__input');
      input.placeholder = 'Tag';
      input.spellcheck = false;
      const fit = () => { input.size = Math.max(4, input.value.length + 1); };
      fit();
      input.addEventListener('input', fit);
      add.replaceWith(input);
      input.focus();
      let done = false;
      const finish = (save) => {
        if (done) return;
        done = true;
        const typed = input.value.split(',').map((t) => t.trim()).filter(Boolean);
        if (save && typed.length) store(tagsOf({ tags: [...tags, ...typed].join(',') }));
        else render();
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        if (event.key === 'Escape') { event.stopPropagation(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
    });
    wrap.appendChild(add);
  };
  render();
  return section;
}

// "+ Add field", under the tags: a field name and a value, typed into two
// small inputs (Enter moves on, then saves; Escape cancels). It joins the
// file's custom fields above the tags. A name of a standard field (or one
// starting "_", kept for Habitat's own data) isn't taken.
const RESERVED_NAMES = new Set([
  ...STANDARD_FIELDS.flatMap((f) => [f.key, f.label]), 'author', 'dimensions', 'tags',
].map((name) => name.toLowerCase()));

function buildAddField(file, onAdded) {
  const section = el('div', 'detail detail--add-field');
  const showButton = () => section.replaceChildren(createTextButton('+ Add field', startTyping));
  function startTyping() {
    const name = el('input', 'chip detail-tags__input');
    name.placeholder = 'Field';
    const value = el('input', 'chip detail-tags__input');
    value.placeholder = 'Value';
    for (const input of [name, value]) {
      input.spellcheck = false;
      const fit = () => { input.size = Math.max(6, input.value.length + 1); };
      fit();
      input.addEventListener('input', () => { fit(); name.classList.remove('is-invalid'); });
    }
    const row = el('div', 'chip-row');
    row.append(name, value);
    section.replaceChildren(row);
    name.focus();

    let done = false;
    const save = () => {
      const key = name.value.trim();
      const text = value.value.trim();
      if (!key && !text) { done = true; showButton(); return; }
      if (!key || isHiddenKey(key) || isStandardKey(key) || RESERVED_NAMES.has(key.toLowerCase())) {
        name.classList.add('is-invalid');
        name.title = key ? `“${key}” is a built-in field — choose another name` : 'Name the field';
        name.focus();
        return;
      }
      done = true;
      if (text) {
        file.metadata[key] = text;
        saveMetadata(file);
      }
      onAdded();
    };
    const cancel = () => { done = true; showButton(); };
    name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); value.focus(); }
      if (event.key === 'Escape') { event.stopPropagation(); cancel(); }
    });
    value.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); save(); }
      if (event.key === 'Escape') { event.stopPropagation(); cancel(); }
    });
    // Clicking away from both: keep it if it's complete, else let it go.
    row.addEventListener('focusout', (event) => {
      if (done || row.contains(event.relatedTarget)) return;
      if (name.value.trim() && value.value.trim()) save();
      else cancel();
    });
  }
  showButton();
  return section;
}

// Left half: title, author, medium, location, dimensions (then any custom
// fields), each separated by a line, with tags underneath and "+ Add field"
// last. Right half: the
// description. No section titles — the labels say enough.
function buildSidePanel(file) {
  const panel = document.getElementById('side-panel');
  panel.innerHTML = '';

  // Its down arrow is exactly what's visible when the panel is resting at its
  // peek position (see --side-panel-peek).
  const handle = el('div', 'side-panel__handle');
  handle.appendChild(createIcon('keyboard_arrow_down'));
  panel.appendChild(handle);

  const body = el('div', 'side-panel__body');
  const details = el('div', 'side-panel__details');
  details.appendChild(metadataDetail(file, 'title', 'Title', { placeholder: displayTitle(file) }));
  details.appendChild(buildDetail('Author', {
    get: () => authorName(file.metadata),
    set: (value) => {
      const { authorFirst, authorLast } = splitAuthor(value);
      file.metadata.authorFirst = authorFirst;
      file.metadata.authorLast = authorLast;
      saveMetadata(file);
    },
  }));
  details.appendChild(metadataDetail(file, 'medium', 'Medium'));
  details.appendChild(metadataDetail(file, 'location', 'Location'));
  // Physical size if typed in; otherwise the pixel size, greyed.
  details.appendChild(metadataDetail(file, 'dimensions', 'Dimensions', { placeholder: file.technical?.dimensions || '' }));
  customFieldKeys(file.metadata).forEach((key) => details.appendChild(metadataDetail(file, key, key)));
  details.appendChild(buildTags(file));
  details.appendChild(buildAddField(file, () => buildSidePanel(file)));
  const comments = buildCommentsSection(file);
  if (comments) details.appendChild(comments);

  const description = metadataDetail(file, 'description', 'Description', { multiline: true, className: 'detail--description' });
  body.append(details, description);
  panel.appendChild(body);
}

// ---- Open / close -----------------------------------------------------------------

let closeDialog = null;

export function openFocus(file) {
  const overlay = document.getElementById('focus-overlay');
  const stage = document.getElementById('focus-stage');
  stage.innerHTML = '';
  stage.appendChild(buildExpandedContent(file));
  // The File info button: the screen's top-left corner, where the toolbar is
  // (outside the scrolling page, so it stays put).
  overlay.querySelector('.focus-info')?.remove();
  overlay.appendChild(buildFileInfo(file));
  attachComments(file, stage, overlay); // pins on the media + the comment button

  buildSidePanel(file);
  document.getElementById('focus-scroll').scrollTop = 0; // always start at the resting peek

  overlay.hidden = false;
  // A modal dialog for the keyboard, named by the file; Escape or closing
  // returns focus to the card that opened it.
  closeDialog = openDialog(overlay, { label: displayTitle(file) });
  // Force a layout flush before adding the class the transitions key off of,
  // or "unhide" and "animate open" collapse into one frame and nothing animates.
  void overlay.offsetHeight;
  requestAnimationFrame(() => overlay.classList.add('is-open'));

  // #focus-scroll covers the whole screen; a click anywhere that isn't the
  // media or the details card closes the view (see onFocusScrollClick).
  document.getElementById('focus-scroll').addEventListener('click', onFocusScrollClick);
  document.addEventListener('keydown', onFocusKeydown);
}

function onFocusKeydown(event) {
  if (event.key === 'Escape') closeFocus();
}

// Empty space anywhere — around the media as well as beside the card — closes.
// Checked along the click's path as it was dispatched: a button that swaps
// itself out when clicked (+ Add tag, a tag's ×) is detached by now, so its
// own .closest() would miss the card and wrongly close the view.
function onFocusScrollClick(event) {
  const inside = event.composedPath().some((node) => node instanceof Element && node.matches('#focus-stage > *, #side-panel'));
  if (!inside) closeFocus();
}

export function closeFocus() {
  const overlay = document.getElementById('focus-overlay');
  overlay.classList.remove('is-open'); // plays the reverse (closing) transition
  document.getElementById('focus-scroll').removeEventListener('click', onFocusScrollClick);

  // Commit a value that's mid-edit before the panel is torn down.
  if (document.activeElement && overlay.contains(document.activeElement)) document.activeElement.blur();

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    overlay.hidden = true;
    document.getElementById('focus-stage').innerHTML = '';
    document.getElementById('side-panel').innerHTML = '';
    overlay.querySelector('.focus-info')?.remove();
    detachComments();
  };
  overlay.addEventListener('transitionend', finish, { once: true });
  setTimeout(finish, 260); // fallback in case nothing ends up transitioning

  document.removeEventListener('keydown', onFocusKeydown);
  closeDialog?.();
  closeDialog = null;
  if (flushNoteSave) {
    flushNoteSave();
    flushNoteSave = null;
  }
  if (activeMarkdownEditor) {
    activeMarkdownEditor.destroy();
    activeMarkdownEditor = null;
  }
}
