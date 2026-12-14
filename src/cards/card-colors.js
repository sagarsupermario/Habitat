// Card colours: notes use one as their headline band, audio cards are filled
// with one. The palette lives in styles/ (:root --color-card-*); text on
// top ("ink") is black or white, whichever contrasts more with the colour.
//
// Each file gets a stable pseudo-random colour (seeded by its path, so it
// doesn't reshuffle between launches) — unless one was picked from the
// selection bar's swatches (state.layout.colors).

import { state } from '../data/state.js';

// The palette's names, in slot order (a file's automatic colour is a slot).
export const PALETTE_NAMES = ['purple', 'amber', 'pink', 'yellow', 'lime', 'orange'];
const PALETTE_TOKENS = PALETTE_NAMES.map((name) => `--color-card-${name}`);

// Names from the earlier palette, still in saved layouts and canvases (picked
// card colours, sticky notes, drawings) → the colour now in the same slot.
const RENAMED = { cyan: 'amber', blue: 'yellow', green: 'lime', red: 'orange' };
export const currentColorName = (name) => RENAMED[name] || name;
const current = currentColorName;

function pickToken(file) {
  const picked = current(state.layout.colors?.[file.path]);
  if (picked && PALETTE_TOKENS.includes(`--color-card-${picked}`)) return `--color-card-${picked}`;
  let hash = 0;
  for (let i = 0; i < file.id.length; i++) hash = (hash * 31 + file.id.charCodeAt(i)) >>> 0;
  return PALETTE_TOKENS[hash % PALETTE_TOKENS.length];
}

function readToken(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// WCAG relative luminance of a #RRGGBB colour.
function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function cardColor(file) {
  const token = pickToken(file);
  const background = readToken(token);
  // Fixed inks, not the themed black/white — card colours look the same in
  // light and dark mode, so their text must too.
  const black = readToken('--ink-dark');
  const white = readToken('--ink-light');
  const ink = contrast(background, black) >= contrast(background, white) ? '--ink-dark' : '--ink-light';
  return { background: `var(${token})`, ink: `var(${ink})` };
}

// Sets --card-color / --card-ink on an element; CSS does the rest.
export function applyCardColor(element, file) {
  const { background, ink } = cardColor(file);
  element.style.setProperty('--card-color', background);
  element.style.setProperty('--card-ink', ink);
}

// Annotation colours by name (notes, pen): the six card colours, plus "ink",
// the canvas's own dark grey. → { background, ink } as CSS values.

// The palette name a file's card shows now (picked, or its own).
export function cardColorName(file) {
  return pickToken(file).replace('--color-card-', '');
}

export function paletteColor(saved) {
  const name = current(saved);
  if (!PALETTE_NAMES.includes(name)) return { background: 'var(--color-gray-900)', ink: 'var(--color-white)' };
  const token = `--color-card-${name}`;
  const background = readToken(token);
  const ink = contrast(background, readToken('--ink-dark')) >= contrast(background, readToken('--ink-light')) ? '--ink-dark' : '--ink-light';
  return { background: `var(${token})`, ink: `var(${ink})` };
}
