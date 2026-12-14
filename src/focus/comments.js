// Pinned comments on an open file's media (images, video, PDFs, links). The
// comment button (top left, beside ⓘ) arms placing: click a spot on the media
// to drop a numbered pin and type its comment — Enter saves, Shift-Enter adds
// a line, Escape cancels. Click a pin to read, edit or delete it. The details
// card lists them all under Comments; cards on the canvas show a small count.
//
// Stored in the layout by file path (state.layout.comments), as positions
// 0–1 across the media, so they stay put at any size. Changes are undoable.
import { el, createIcon, createIconButton } from '../ui/util.js';
import { state } from '../data/state.js';
import { saveLayoutParts } from '../data/persist.js';
import { refreshCard } from '../canvas.js';

const PINNABLE = new Set(['image', 'video', 'pdf', 'link']);

let open = null; // { file, layer, button, list, observer } while a file is open

const commentsOf = (file) => state.layout.comments?.[file.path] || [];
const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function store(file, list) {
  state.layout.comments ||= {};
  if (list.length) state.layout.comments[file.path] = list;
  else delete state.layout.comments[file.path];
  saveLayoutParts({ comments: state.layout.comments });
  refreshCard(file); // its count badge
  refreshOpen();
}

// ---- Card badge ---------------------------------------------------------------------

export function addCommentBadge(card, file) {
  const count = commentsOf(file).length;
  if (!count) return;
  const badge = el('div', 'comment-badge');
  badge.append(createIcon('chat_bubble'), el('span', null, String(count)));
  badge.title = `${count} comment${count === 1 ? '' : 's'}`;
  card.appendChild(badge);
}

// ---- Pins over the open media ------------------------------------------------------------

function closePopover() {
  open?.layer.querySelector('.pin-popover')?.remove();
  open?.layer.querySelectorAll('.pin.is-active').forEach((p) => p.classList.remove('is-active'));
}

// The comment's text, or an editor for it (`editing`). A new, empty comment
// that's cancelled disappears.
function showPopover(comment, { editing = false, isNew = false } = {}) {
  closePopover();
  const { file, layer } = open;
  const pin = layer.querySelector(`[data-comment-id="${comment.id}"]`);
  pin?.classList.add('is-active');
  const popover = el('div', 'pin-popover');
  popover.style.left = `${comment.x * 100}%`;
  popover.style.top = `${comment.y * 100}%`;
  // Flip to the pin's left when it's in the right half.
  popover.classList.toggle('is-left', comment.x > 0.5);
  popover.addEventListener('click', (event) => event.stopPropagation());

  const finish = () => {
    closePopover();
    if (isNew) store(file, commentsOf(file).filter((c) => c.id !== comment.id)); // nothing typed
  };
  if (editing) {
    const input = el('textarea', 'pin-popover__input');
    input.value = comment.text;
    input.placeholder = 'Comment';
    input.rows = 3;
    input.addEventListener('keydown', (event) => {
      event.stopPropagation(); // Escape closes this, not the open file
      if (event.key === 'Escape') { event.preventDefault(); finish(); }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) { finish(); return; }
        const list = commentsOf(file).map((c) => (c.id === comment.id ? { ...c, text } : c));
        closePopover();
        store(file, list);
      }
    });
    popover.appendChild(input);
    requestAnimationFrame(() => input.focus());
  } else {
    popover.appendChild(el('div', 'pin-popover__text', comment.text));
    const actions = el('div', 'pin-popover__actions');
    const editButton = el('button', 'text-button', 'Edit');
    editButton.type = 'button';
    editButton.addEventListener('click', () => showPopover(comment, { editing: true }));
    const deleteButton = el('button', 'text-button', 'Delete');
    deleteButton.type = 'button';
    deleteButton.addEventListener('click', () => { closePopover(); store(file, commentsOf(file).filter((c) => c.id !== comment.id)); });
    actions.append(editButton, deleteButton);
    popover.appendChild(actions);
  }
  layer.appendChild(popover);
}

function drawPins() {
  const { file, layer } = open;
  layer.querySelectorAll('.pin').forEach((p) => p.remove());
  commentsOf(file).forEach((comment, index) => {
    const pin = el('button', 'pin', String(index + 1));
    pin.type = 'button';
    pin.dataset.commentId = comment.id;
    pin.style.left = `${comment.x * 100}%`;
    pin.style.top = `${comment.y * 100}%`;
    pin.setAttribute('aria-label', `Comment ${index + 1}`);
    pin.addEventListener('click', (event) => {
      event.stopPropagation();
      if (pin.classList.contains('is-active')) closePopover();
      else showPopover(comment);
    });
    layer.appendChild(pin);
  });
}

// Keeps the pin layer exactly over the media (it changes size as it loads).
function fitLayer() {
  if (!open) return;
  const { layer, media } = open;
  layer.style.left = `${media.offsetLeft}px`;
  layer.style.top = `${media.offsetTop}px`;
  layer.style.width = `${media.offsetWidth}px`;
  layer.style.height = `${media.offsetHeight}px`;
}

function setPlacing(on) {
  open.layer.classList.toggle('is-placing', on);
  open.button.classList.toggle('is-active', on);
}

function onPlaceClick(event) {
  if (!open.layer.classList.contains('is-placing')) return;
  event.stopPropagation();
  setPlacing(false);
  const rect = open.layer.getBoundingClientRect();
  const comment = {
    id: newId(),
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    text: '',
  };
  // Drawn (not saved) until it has text.
  state.layout.comments ||= {};
  state.layout.comments[open.file.path] = [...commentsOf(open.file), comment];
  drawPins();
  showPopover(comment, { editing: true, isNew: true });
}

// Escape while placing stops placing, before the open file sees it.
function onKey(event) {
  if (event.key === 'Escape' && open?.layer.classList.contains('is-placing')) {
    event.stopPropagation();
    setPlacing(false);
  }
}

// From openFocus: pins over `media` (the stage's content) and the button.
export function attachComments(file, stage, overlay) {
  detachComments();
  if (!PINNABLE.has(file.type)) return;
  const media = stage.firstElementChild;
  const layer = el('div', 'pin-layer');
  stage.appendChild(layer);

  const box = el('div', 'focus-comment');
  const button = createIconButton('icon-button focus-comment__button', 'add_comment', 'Add a comment');
  button.title = 'Add a comment — then click on the media';
  box.appendChild(button);
  overlay.appendChild(box);

  const observer = new ResizeObserver(fitLayer);
  observer.observe(media);
  open = { file, layer, media, button, box, observer, list: null };
  button.addEventListener('click', () => setPlacing(!layer.classList.contains('is-placing')));
  layer.addEventListener('click', onPlaceClick);
  window.addEventListener('keydown', onKey, true);
  fitLayer();
  drawPins();
}

export function detachComments() {
  if (!open) return;
  // A pin dropped but never written isn't kept.
  const kept = commentsOf(open.file).filter((c) => c.text);
  if (kept.length !== commentsOf(open.file).length) {
    if (kept.length) state.layout.comments[open.file.path] = kept;
    else delete state.layout.comments[open.file.path];
  }
  open.observer.disconnect();
  open.box.remove();
  open.layer.remove();
  window.removeEventListener('keydown', onKey, true);
  open = null;
}

// ---- Details card: the list ------------------------------------------------------

// "Comments": each numbered like its pin; hover shows which pin, × deletes.
export function buildCommentsSection(file) {
  const section = el('div', 'detail detail--comments');
  section.appendChild(el('div', 'detail__label', 'Comments'));
  const list = el('ol', 'comment-list');
  section.appendChild(list);
  if (open?.file === file) open.list = list;
  fillList(file, list);
  return PINNABLE.has(file.type) ? section : null;
}

function fillList(file, list) {
  list.innerHTML = '';
  const comments = commentsOf(file);
  if (!comments.length) {
    list.appendChild(el('li', 'comment-list__empty', 'None yet — use the comment button at the top left, then click on the media'));
    return;
  }
  comments.forEach((comment, index) => {
    const item = el('li', 'comment-list__item');
    item.append(el('span', 'comment-list__number', String(index + 1)), el('span', 'comment-list__text', comment.text));
    const remove = createIconButton('remove-button', 'close', `Delete comment ${index + 1}`);
    remove.addEventListener('click', () => store(file, commentsOf(file).filter((c) => c.id !== comment.id)));
    item.appendChild(remove);
    const pin = () => open?.layer.querySelector(`[data-comment-id="${comment.id}"]`);
    item.addEventListener('mouseenter', () => pin()?.classList.add('is-hinted'));
    item.addEventListener('mouseleave', () => pin()?.classList.remove('is-hinted'));
    list.appendChild(item);
  });
}

// After a change (or an undo): redraw the open file's pins and list.
export function refreshOpen() {
  if (!open) return;
  drawPins();
  if (open.list) fillList(open.file, open.list);
}
