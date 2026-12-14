// The switches for what Organize does beyond arranging, and what it reads
// first (saved in Settings → AI; see electron/settings.js ORGANIZE_FEATURES).
// Shown twice, from the same list and as the same chips (ui/chip.js):
//   Settings → AI       grouped under "Organize can also" / "Organize reads"
//   the Organize panel  one row, to flip one for the next run
// Both show the hint (what it does, what it costs) as a hover pill.
import { el } from '../ui/util.js';
import { createToggleChip } from '../ui/chip.js';

export const FEATURE_GROUPS = [
  {
    label: 'Organize can also',
    items: [
      { id: 'connections', label: 'Draw connections', hint: 'Arrows only where one file implies or leads to another' },
      { id: 'importance', label: 'Size by importance', hint: 'Central files bigger, marginal ones smaller' },
      { id: 'frames', label: 'Frames + notes', hint: 'Canvas: a named frame and a one-line note per group' },
      { id: 'tags', label: 'Suggest tags', hint: 'Written to the files when you Apply' },
      { id: 'details', label: 'Fill missing details', hint: 'Title, author, date, medium — never overwrites' },
    ],
  },
  {
    label: 'Organize reads',
    items: [
      { id: 'readText', label: 'Text in images + PDFs', hint: 'macOS text recognition, on this computer' },
      { id: 'transcripts', label: 'Audio + video', hint: 'Transcribed on this computer (an 80 MB model, downloaded once)' },
      { id: 'describe', label: 'What images show', hint: 'Claude: small thumbnails sent (billed). Local: needs a vision model' },
    ],
  },
];

function save(features, id, on) {
  features[id] = on;
  return window.habitat.saveAiSettings({ features: { [id]: on } });
}

// A chip per feature, on (dark) or off (grey); hover or focus for the hint.
// grouped: under their group labels (Settings) — else one row (Organize).
export function buildFeatureChips(features, { grouped = false } = {}) {
  const chipFor = (item) => createToggleChip(item.label, {
    on: Boolean(features[item.id]),
    info: item.hint,
    onChange: (on) => save(features, item.id, on),
  });
  if (!grouped) {
    const row = el('div', 'chip-row');
    FEATURE_GROUPS.forEach((group) => row.append(...group.items.map(chipFor)));
    return row;
  }
  const wrap = el('div', 'feature-toggles');
  for (const group of FEATURE_GROUPS) {
    const row = el('div', 'chip-row');
    row.append(...group.items.map(chipFor));
    wrap.append(el('span', 'ui-label', group.label), row);
  }
  return wrap;
}
