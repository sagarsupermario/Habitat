// Keyboard and screen-reader plumbing shared by the panels, the open file
// view and the controls:
//   openDialog()      marks a container as a modal dialog, moves focus into it,
//                     keeps Tab inside it, and hands focus back on close
//   rovingRadios()    arrow keys between a group's options (segmented switches)
//   nearestInDirection / takeRovingStop / ensureRovingStop
//                     a field of items (cards, List rows) as one Tab stop,
//                     with arrow keys moving by screen position
//   FOCUSABLE         what counts as reachable with Tab

// Whether the last thing the person did was a key press (not a click or
// tap) — for showing things only to keyboard users, like the info pills.
let keyboardLast = false;
document.addEventListener('keydown', (event) => { if (!event.metaKey) keyboardLast = true; }, true);
document.addEventListener('pointerdown', () => { keyboardLast = false; }, true);
export const usingKeyboard = () => keyboardLast;

export const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]', 'iframe', '[tabindex]:not([tabindex="-1"])',
].join(', ');

function focusables(container) {
  return [...container.querySelectorAll(FOCUSABLE)].filter((node) => node.getClientRects().length > 0 && !node.closest('[hidden], [inert]'));
}

// container: the dialog element. label: its accessible name — an element id
// (aria-labelledby) or plain text (aria-label). Focus goes to the first
// control unless the content already focused something itself (e.g. the
// Organize prompt). Returns close(): call it when the dialog goes away.
export function openDialog(container, { label, returnFocus = document.activeElement } = {}) {
  container.setAttribute('role', 'dialog');
  container.setAttribute('aria-modal', 'true');
  container.removeAttribute('aria-labelledby');
  container.removeAttribute('aria-label');
  if (label && document.getElementById(label)) container.setAttribute('aria-labelledby', label);
  else if (label) container.setAttribute('aria-label', label);

  // After the content's own requestAnimationFrame focus calls — and tried
  // each frame for a moment, since a dialog that's still fading or sliding in
  // can refuse focus.
  let tries = 0;
  const moveFocusIn = () => {
    if (container.contains(document.activeElement) || !container.isConnected || tries++ > 30) return;
    if (tries > 1) {
      // The ring only for keyboard users — opened with a click, focus moves
      // in quietly.
      const options = { preventScroll: true, focusVisible: usingKeyboard() };
      const first = focusables(container)[0];
      if (first) first.focus(options);
      else {
        container.tabIndex = -1;
        container.focus(options);
      }
    }
    requestAnimationFrame(moveFocusIn);
  };
  requestAnimationFrame(moveFocusIn);

  const onKeydown = (event) => {
    if (event.key !== 'Tab') return;
    const items = focusables(container);
    if (!items.length) return;
    const first = items[0];
    const last = items.at(-1);
    const inside = container.contains(document.activeElement);
    if (event.shiftKey && (document.activeElement === first || !inside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
      event.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', onKeydown, true);

  return function close() {
    document.removeEventListener('keydown', onKeydown, true);
    const focusWasInside = container.contains(document.activeElement) || document.activeElement === document.body;
    if (focusWasInside && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  };
}

// A row of options where one is chosen (role="radiogroup"): only the chosen
// option is a Tab stop; ← → (and ↑ ↓) move the choice, Home / End jump.
// choose(index) is called for a move, and should update aria-checked.
export function rovingRadios(group, options, choose) {
  group.setAttribute('role', 'radiogroup');
  options.forEach((option) => option.setAttribute('role', 'radio'));
  group.addEventListener('keydown', (event) => {
    const current = options.indexOf(document.activeElement);
    if (current < 0) return;
    const last = options.length - 1;
    const next = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowDown: current === last ? 0 : current + 1,
      ArrowLeft: current === 0 ? last : current - 1,
      ArrowUp: current === 0 ? last : current - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(next);
    options[next].focus();
  });
}

// ---- A field of items as one Tab stop (cards on the canvas, List rows) ----

const ARROWS = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
export const isArrowKey = (key) => key in ARROWS;

// The item nearest to `from` in an arrow key's direction, by screen position:
// distance along the direction, with sideways drift costing double, so ↓
// prefers the card straight below over one far off to the side. → an item or null
export function nearestInDirection(from, items, key) {
  const [dx, dy] = ARROWS[key];
  const centre = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const origin = centre(from.getBoundingClientRect());
  let best = null;
  let bestScore = Infinity;
  for (const item of items) {
    if (item === from) continue;
    const c = centre(item.getBoundingClientRect());
    const along = (c.x - origin.x) * dx + (c.y - origin.y) * dy;
    if (along <= 1) continue; // not in that direction
    const across = Math.abs((c.x - origin.x) * dy) + Math.abs((c.y - origin.y) * dx);
    const score = along + across * 2;
    if (score < bestScore) { bestScore = score; best = item; }
  }
  return best;
}

// Makes `item` the field's only Tab stop (the rest stay reachable by arrows).
export function takeRovingStop(item, items) {
  for (const other of items) other.tabIndex = other === item ? 0 : -1;
}

// Keeps exactly one Tab stop in a field: the current one if it's still
// there, else the first item.
export function ensureRovingStop(items) {
  if (!items.length) return;
  const current = items.find((item) => item.tabIndex === 0) || items[0];
  takeRovingStop(current, items);
}

// Marks which option is chosen: aria-checked, and only it is a Tab stop.
export function markChecked(options, index) {
  options.forEach((option, i) => {
    option.setAttribute('aria-checked', String(i === index));
    option.tabIndex = i === index ? 0 : -1;
  });
}
