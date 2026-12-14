// The anchored panel shared by Add, Workspace, Organize…: a dropdown just
// below the button that opened it (or just above, for a button in the lower
// half of the window, like Organize), over a blurred backdrop. There's no close button —
// clicking anywhere outside it (or pressing Escape) closes it, and clicking
// its button again toggles it shut.
//
// For the keyboard it's a modal dialog (a11y.js): focus moves in, Tab stays
// inside, and closing hands focus back to the button that opened it.
import { openDialog } from '../ui/a11y.js';

let activeTrigger = null;
let closeDialog = null;
let cleanups = [];

// Lets a panel's content tidy up after itself (destroy an editor,
// unsubscribe from progress events) whenever the panel closes.
export function onPanelClose(callback) {
  cleanups.push(callback);
}

export function toggleAnchoredPanel(triggerButton, contentBuilder) {
  if (activeTrigger === triggerButton) closeAnchoredPanel();
  else openAnchoredPanel(triggerButton, contentBuilder);
}

function panelEl() {
  return document.getElementById('anchored-panel');
}

function backdropEl() {
  return document.getElementById('panel-backdrop');
}

function position(triggerButton) {
  const panel = panelEl();
  const rect = triggerButton.getBoundingClientRect();
  const gap = 12; // matches --space-2
  const left = Math.max(gap, Math.min(
    rect.left + rect.width / 2 - panel.offsetWidth / 2,
    window.innerWidth - panel.offsetWidth - gap,
  ));
  panel.style.left = `${left}px`;
  const above = rect.top > window.innerHeight / 2;
  panel.classList.toggle('is-above', above);
  if (above) {
    panel.style.top = '';
    panel.style.bottom = `${window.innerHeight - rect.top + gap}px`;
    panel.style.maxHeight = `${rect.top - gap * 2}px`;
  } else {
    panel.style.bottom = '';
    panel.style.top = `${rect.bottom + gap}px`;
    panel.style.maxHeight = `${window.innerHeight - rect.bottom - gap * 2}px`;
  }
}

export function openAnchoredPanel(triggerButton, contentBuilder) {
  closeAnchoredPanel();

  const panel = panelEl();
  const backdrop = backdropEl();
  panel.innerHTML = '';
  panel.appendChild(contentBuilder(closeAnchoredPanel));
  backdrop.hidden = false;
  panel.hidden = false;
  position(triggerButton); // measured after the content is in — width depends on it
  // Named by its heading, if it has one.
  const heading = panel.querySelector('.panel-heading');
  if (heading) heading.id = 'anchored-panel-title';
  closeDialog = openDialog(panel, { label: heading ? heading.id : triggerButton.getAttribute('aria-label'), returnFocus: triggerButton });
  triggerButton.setAttribute('aria-haspopup', 'dialog');
  triggerButton.setAttribute('aria-expanded', 'true');

  // Force layout before adding .is-open, or the opening transition never plays.
  void panel.offsetHeight;
  requestAnimationFrame(() => {
    panel.classList.add('is-open');
    backdrop.classList.add('is-open');
  });

  activeTrigger = triggerButton;
  backdrop.addEventListener('click', closeAnchoredPanel);
  document.addEventListener('keydown', onKeydown);
}

function onKeydown(event) {
  if (event.key === 'Escape') closeAnchoredPanel();
}

export function closeAnchoredPanel() {
  if (!activeTrigger) return;

  const panel = panelEl();
  const backdrop = backdropEl();
  panel.classList.remove('is-open');
  backdrop.classList.remove('is-open');
  backdrop.removeEventListener('click', closeAnchoredPanel);
  document.removeEventListener('keydown', onKeydown);
  activeTrigger.setAttribute('aria-expanded', 'false');
  activeTrigger = null;
  closeDialog?.();
  closeDialog = null;

  let finished = false;
  const finish = () => {
    if (finished || activeTrigger) return; // another panel opened meanwhile
    finished = true;
    panel.hidden = true;
    backdrop.hidden = true;
    panel.innerHTML = '';
  };
  panel.addEventListener('transitionend', finish, { once: true });
  setTimeout(finish, 260);

  const pending = cleanups;
  cleanups = [];
  pending.forEach((cleanup) => cleanup());
}
