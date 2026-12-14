// Bottom-left pop-ups: a white card with a small preview on the left and up
// to three lines of text on the right. Each fades out after TOAST_DURATION_MS,
// but stays while the pointer is over it.
import { el, createIcon } from './util.js';
import { iconForType } from '../data/file-types.js';
import { displayTitle, authorAndDate } from '../data/metadata.js';
import { showCardImage } from '../cards/card-image.js';

const TOAST_DURATION_MS = 4000;

function region() {
  let node = document.getElementById('toast-region');
  if (!node) {
    node = el('div');
    node.id = 'toast-region';
    node.setAttribute('aria-live', 'polite');
    document.body.appendChild(node);
  }
  return node;
}

// A square thumbnail of `file`: the image itself, a video's first frame, or
// an icon tile for audio and notes. Its size comes from the CSS class.
function createPreviewTile(file, className) {
  const tile = el('div', `toast-tile ${className}`);
  if (file.type === 'image') {
    const img = document.createElement('img');
    showCardImage(img, file);
    img.alt = '';
    tile.appendChild(img);
  } else if (file.type === 'video') {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'metadata';
    video.src = `${file.src}#t=0.1`; // seeking a hair in shows the first frame
    tile.appendChild(video);
  } else {
    tile.classList.add('toast-tile--icon');
    tile.appendChild(createIcon(iconForType(file.type)));
  }
  return tile;
}

// lines: [{ text, className }] — each is one row of text on the right.
export function showToast({ preview, lines, onClick }) {
  const toast = el('div', 'toast');
  if (preview) toast.appendChild(preview);
  const text = el('div', 'toast__text');
  lines.filter((line) => line.text).forEach((line) => text.appendChild(el('div', line.className, line.text)));
  toast.appendChild(text);

  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    toast.classList.remove('is-visible');
    toast.addEventListener('transitionend', () => toast.remove(), { once: true });
    setTimeout(() => toast.remove(), 400); // fallback if no transition runs
  };
  const startTimer = () => { timer = setTimeout(dismiss, TOAST_DURATION_MS); };

  toast.addEventListener('mouseenter', () => clearTimeout(timer));
  toast.addEventListener('mouseleave', startTimer);
  toast.addEventListener('click', () => {
    if (onClick) onClick();
    dismiss();
  });

  region().appendChild(toast);
  void toast.offsetHeight; // flush layout so the fade-in actually plays
  requestAnimationFrame(() => toast.classList.add('is-visible'));
  startTimer();
}

// After Add: preview | "File added" / title / "Author · Date".
export function showFileToast(file, onClick) {
  showToast({
    preview: createPreviewTile(file, 'toast-tile--single'),
    lines: [
      { text: 'File added', className: 'toast__eyebrow' },
      { text: displayTitle(file), className: 'toast__title' },
      { text: authorAndDate(file), className: 'toast__detail' },
    ],
    onClick,
  });
}

// After adding a folder / importing a channel: the first two files as small
// stacked cards (the second behind, nudged right and tilted), then text.
export function showBatchToast({ files, title, detail }) {
  let preview = null;
  if (files.length > 0) {
    preview = el('div', 'toast-stack');
    if (files[1]) preview.appendChild(createPreviewTile(files[1], 'toast-tile--mini toast-tile--behind'));
    preview.appendChild(createPreviewTile(files[0], 'toast-tile--mini'));
  }
  showToast({
    preview,
    lines: [
      { text: title, className: 'toast__title' },
      { text: detail, className: 'toast__detail' },
    ],
  });
}
