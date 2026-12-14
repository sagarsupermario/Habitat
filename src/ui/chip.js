// Chips: the one small rounded control for choosing, switching and tagging
// (see .chip in styles/09-panels.css). Three kinds, each its own function:
//   createChip        a choice — a category, a source, a filter value
//                     (pressed = chosen; optional count, icon, ×)
//   createToggleChip  on / off — flips itself and reports the new state
//   createTagChip     a tag, with × to remove it
// Off is soft grey, on is dark, disabled is faded — the same everywhere.
import { el, createIcon, createIconButton, attachInfo } from './util.js';

// options: { pressed, count, icon, removable, disabled, info, onClick }
export function createChip(label, { pressed, count, icon, removable = false, disabled = false, info, onClick } = {}) {
  const chip = el('button', 'chip');
  chip.type = 'button';
  if (pressed !== undefined) chip.setAttribute('aria-pressed', String(Boolean(pressed)));
  chip.disabled = disabled;
  if (icon) chip.appendChild(createIcon(icon, 'chip__icon'));
  chip.appendChild(el('span', 'chip__label', label));
  if (count !== undefined) chip.appendChild(el('span', 'chip__count', String(count)));
  if (removable) chip.appendChild(createIcon('close', 'chip__icon'));
  if (onClick) chip.addEventListener('click', onClick);
  return attachInfo(chip, info);
}

// An on/off switch: onChange(on) after each flip.
export function createToggleChip(label, { on = false, info, onChange } = {}) {
  const chip = createChip(label, { pressed: on, info });
  chip.addEventListener('click', () => {
    const next = chip.getAttribute('aria-pressed') !== 'true';
    chip.setAttribute('aria-pressed', String(next));
    onChange?.(next);
  });
  return chip;
}

// A tag: its name, an optional quiet detail ("2 of 5"), and × to remove it.
export function createTagChip(label, { detail, removeLabel = `Remove ${label}`, onRemove } = {}) {
  const chip = el('span', 'chip chip--tag');
  chip.appendChild(el('span', 'chip__label', label));
  if (detail) chip.appendChild(el('span', 'chip__count', detail));
  if (onRemove) {
    const remove = createIconButton('remove-button', 'close', removeLabel);
    remove.addEventListener('click', onRemove);
    chip.appendChild(remove);
  }
  return chip;
}
