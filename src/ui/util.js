// Small DOM and math helpers shared across the renderer.
import { rovingRadios, markChecked, usingKeyboard } from './a11y.js';

// el('div', 'some-class', 'text') — the one-liner most of the UI is built from.
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export function createIcon(name, extraClass) {
  const icon = el('span', extraClass ? `material-symbols-rounded ${extraClass}` : 'material-symbols-rounded', name);
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

export function createIconButton(className, iconName, label) {
  const button = el('button', className);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.appendChild(createIcon(iconName));
  return button;
}

// A grey, 32px text button — the one button style panels use (see .panel-button).
export function createPanelButton(label, onClick) {
  const button = el('button', 'panel-button', label);
  button.type = 'button';
  if (onClick) button.addEventListener('click', onClick);
  return button;
}

// A borderless grey text link-style button (see .text-button).
export function createTextButton(label, onClick) {
  const button = el('button', 'text-button', label);
  button.type = 'button';
  if (onClick) button.addEventListener('click', onClick);
  return button;
}

// A segmented switch (see .segmented): options [{ id, label }], one selected.
// The white selection is one element that slides between options — its
// width and position come from --segment-count / --segment-index in CSS.
// An option can carry `info`: a hover pill describing it (attachInfo).
export function createSegmented(options, selected, onSelect) {
  const root = el('div', 'segmented');
  root.style.setProperty('--segment-count', options.length);
  root.appendChild(el('div', 'segmented__indicator'));
  const select = (index) => {
    root.style.setProperty('--segment-index', index);
    buttons.forEach((b, i) => b.classList.toggle('is-active', i === index));
    markChecked(buttons, index);
  };
  const choose = (index) => {
    select(index);
    onSelect(options[index].id);
  };
  const buttons = options.map(({ label, info }, index) => {
    const button = el('button', 'segmented__option ui-label', label);
    button.type = 'button';
    attachInfo(button, info);
    button.addEventListener('click', () => choose(index));
    root.appendChild(button);
    return button;
  });
  // A radio group for the keyboard: Tab lands on the chosen option, arrows move.
  rovingRadios(root, buttons, choose);
  select(Math.max(0, options.findIndex((o) => o.id === selected)));
  return root;
}

// A small info pill that appears under `target` after a short hover, with a
// description of what it does (see .info-pill). One pill is shared and moved
// around; it hides on leaving or clicking. Used where settings would
// otherwise carry a line of grey explanation under each control.
let infoPill = null;
let infoTimer = 0;
const INFO_DELAY = 350; // ms of hovering before it shows

function hideInfo() {
  clearTimeout(infoTimer);
  infoPill?.classList.remove('is-visible');
}

export function attachInfo(target, text) {
  if (!text) return target;
  target.setAttribute('aria-description', text);
  target.addEventListener('pointerenter', () => {
    clearTimeout(infoTimer);
    infoTimer = setTimeout(() => {
      if (!target.isConnected) return;
      if (!infoPill) {
        infoPill = el('div', 'info-pill');
        infoPill.setAttribute('aria-hidden', 'true');
        document.body.appendChild(infoPill);
      }
      infoPill.textContent = text;
      // Under the target, left-aligned, kept inside the window (above it if
      // there's no room below).
      const box = target.getBoundingClientRect();
      const gap = 6; // --space-1
      const width = infoPill.offsetWidth;
      const height = infoPill.offsetHeight;
      const left = Math.min(Math.max(gap, box.left), window.innerWidth - width - gap);
      const below = box.bottom + gap + height <= window.innerHeight - gap;
      infoPill.style.left = `${left}px`;
      infoPill.style.top = `${below ? box.bottom + gap : box.top - gap - height}px`;
      infoPill.classList.add('is-visible');
    }, INFO_DELAY);
  });
  target.addEventListener('pointerleave', hideInfo);
  target.addEventListener('pointerdown', hideInfo);
  // The keyboard gets it too: focusing the control (or a checkbox inside a
  // labelled row) with the keyboard shows it, leaving hides it.
  target.addEventListener('focusin', () => {
    if (usingKeyboard()) target.dispatchEvent(new PointerEvent('pointerenter'));
  });
  target.addEventListener('focusout', hideInfo);
  return target;
}

// Swaps an existing button's content for a Material Symbol — for buttons
// built by createDropdown(), which already exist before they need an icon.
export function setButtonIcon(button, iconName) {
  button.textContent = '';
  const icon = createIcon(iconName);
  icon.style.fontSize = '18px';
  button.appendChild(icon);
}

export function scaleToFit(nativeWidth, nativeHeight, maxDimension) {
  const scale = maxDimension / Math.max(nativeWidth, nativeHeight);
  return {
    width: Math.round(nativeWidth * scale),
    height: Math.round(nativeHeight * scale),
  };
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Deterministic pseudo-waveform — a real build should decode actual
// amplitude via the Web Audio API.
export function generateWaveform(seedString, barCount) {
  let seed = 0;
  for (let i = 0; i < seedString.length; i++) seed = (seed * 31 + seedString.charCodeAt(i)) >>> 0;
  const bars = [];
  for (let i = 0; i < barCount; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    bars.push(0.25 + (seed % 1000) / 1000 * 0.75);
  }
  return bars;
}

// Lets the user press-and-drag (or just click) along a track to set a ratio.
export function attachScrubbing(trackEl, onRatio, { axis = 'x' } = {}) {
  function ratioFromEvent(event) {
    const rect = trackEl.getBoundingClientRect();
    // Vertical tracks read bottom-to-top: higher on the
    // track = higher ratio, the opposite of how Y grows downward.
    const ratio = axis === 'y'
      ? (rect.bottom - event.clientY) / rect.height
      : (event.clientX - rect.left) / rect.width;
    return Math.min(1, Math.max(0, ratio));
  }
  trackEl.addEventListener('mousedown', (event) => {
    event.stopPropagation();
    onRatio(ratioFromEvent(event));
    function onMove(e) { onRatio(ratioFromEvent(e)); }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
