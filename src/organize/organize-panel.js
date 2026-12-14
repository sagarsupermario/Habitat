// The Organize panel (magic wand): describe how to arrange the workspace,
// optionally pick the view, and the AI (local or Claude — electron/ai/)
// proposes an arrangement, shown as a preview (organize/preview.js).
//
// With files selected, it can organize just those: they're re-arranged as
// Canvas topics within the area they already cover, and nothing else moves.
// Chips flip the extras (connections, sizes, frames, tags, details) and what's
// read first (text in images, transcripts, image descriptions) — the same
// switches as Settings → AI.
//
// A run keeps going if the panel is closed; reopening shows its progress.
import { el, createPanelButton, createTextButton, createSegmented } from '../ui/util.js';
import { toggleAnchoredPanel, closeAnchoredPanel, onPanelClose } from '../panels/panel.js';
import { startPreview } from './preview.js';
import { buildSettingsPanel } from './settings-panel.js';
import { buildFeatureChips } from './feature-toggles.js';
import { ensureTranscripts } from './transcripts.js';
import { state } from '../data/state.js';
import { selectedFiles } from '../selection/selection.js';

const ARRANGE_OPTIONS = [
  { id: 'auto', label: 'Auto', info: 'The AI picks the view that suits your request' },
  { id: 'canvas', label: 'Canvas', info: 'Groups as topics, laid out freely' },
  { id: 'quad', label: '2×2', info: 'Two axes, four quadrants' },
  { id: 'line', label: 'Line', info: 'One axis — a timeline or a scale' },
  { id: 'list', label: 'List', info: 'Grouped rows' },
];

// Survives the panel closing and reopening.
const run = { active: false, cancelled: false, steps: [], error: '', prompt: '', arrangeAs: 'auto', scope: 'selected' };

// The files this run covers: the selection (2 or more files), unless "All" is picked.
function runFiles() {
  const chosen = selectedFiles();
  return run.scope === 'selected' && chosen.length >= 2 ? chosen : null;
}
let refresh = null; // redraws the open panel's progress, if one is open

// The shimmer while a run works: on every card, or just the chosen files'
// cards and List rows (.is-organizing-target).
function showShimmer(chosen, on = true) {
  const root = document.documentElement;
  root.classList.toggle('is-organizing', on);
  root.classList.toggle('is-organizing-some', on && Boolean(chosen));
  document.querySelectorAll('.is-organizing-target').forEach((node) => node.classList.remove('is-organizing-target'));
  if (!on || !chosen) return;
  const ids = new Set(chosen.map((f) => f.id));
  for (const node of document.querySelectorAll('.card-layer .file-card-wrapper, .list-layer .list-row')) {
    if (ids.has(node.dataset.fileId)) node.classList.add('is-organizing-target');
  }
}

async function startRun() {
  const chosen = runFiles();
  const files = chosen || state.workspace.files;
  run.active = true;
  run.cancelled = false;
  showShimmer(chosen); // on the cards being organized (styles/)
  run.steps = [];
  run.error = '';
  refresh?.();
  // Progress of the same step ("Reading text (3 of 9)", "Downloading … (40%)")
  // updates its line instead of adding another.
  const stem = (text) => text.replace(/\s*\(.*$/, '');
  const step = (text) => {
    if (run.steps.length && stem(run.steps.at(-1)) === stem(text)) run.steps[run.steps.length - 1] = text;
    else run.steps.push(text);
    refresh?.();
  };
  const unsubscribe = window.habitat.onOrganizeStep((text) => step(text));
  try {
    const { settings } = await window.habitat.aiStatus();
    if (settings.features?.transcripts) {
      await ensureTranscripts(files, { onStep: step, isCancelled: () => run.cancelled });
      if (run.cancelled) return;
    }
    const result = await window.habitat.organize({
      prompt: run.prompt,
      // A selection is arranged as Canvas topics, in its own area.
      arrangeAs: chosen ? 'canvas' : run.arrangeAs,
      fileIds: chosen ? chosen.map((f) => f.id) : null,
    });
    if (result.status === 'ok') {
      closeAnchoredPanel(); // if it's still open
      startPreview(result.plan, { paths: chosen ? chosen.map((f) => f.path) : null });
    } else if (result.status === 'error') {
      run.error = result.message;
    }
  } finally {
    unsubscribe();
    run.active = false;
    showShimmer(null, false);
    refresh?.();
  }
}

export function buildOrganizePanel() {
  const root = el('div', 'panel organize-panel');
  root.appendChild(el('h2', 'panel-heading', 'Organize'));

  const prompt = el('textarea', 'field-textarea organize-panel__prompt');
  prompt.placeholder = 'How should these be arranged? e.g. “Group by era”';
  prompt.value = run.prompt;
  prompt.addEventListener('input', () => { run.prompt = prompt.value; });
  prompt.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.metaKey && !run.active) startRun();
  });
  root.appendChild(prompt);

  // With 2+ files selected: just those, or everything.
  const selectedCount = selectedFiles().length;
  const arrangeRow = el('div', 'organize-panel__arrange');
  const showArrange = () => {
    arrangeRow.hidden = selectedCount >= 2 && run.scope === 'selected';
  };
  if (selectedCount >= 2) {
    const scopeRow = el('div', 'organize-panel__arrange');
    scopeRow.appendChild(el('span', 'ui-label', 'Files'));
    scopeRow.appendChild(createSegmented(
      [
        { id: 'selected', label: `Selected (${selectedCount})`, info: 'Arranged as topics within the area they already cover — nothing else moves' },
        { id: 'all', label: 'All', info: 'Every file in the workspace' },
      ],
      run.scope,
      (id) => { run.scope = id; showArrange(); },
    ));
    root.appendChild(scopeRow);
  }
  arrangeRow.appendChild(el('span', 'ui-label', 'Arrange as'));
  arrangeRow.appendChild(createSegmented(ARRANGE_OPTIONS, run.arrangeAs, (id) => { run.arrangeAs = id; }));
  root.appendChild(arrangeRow);
  showArrange();

  // The extras and readers, for this and later runs.
  const chips = el('div');
  root.appendChild(chips);
  window.habitat.aiStatus().then(({ settings }) => chips.replaceWith(buildFeatureChips(settings.features || {})));

  const steps = el('div', 'organize-steps');
  const error = el('div', 'panel-status ui-label organize-panel__error');
  root.appendChild(steps);
  root.appendChild(error);

  const footer = el('div', 'organize-panel__footer');
  const settingsLink = createTextButton('Model settings…', () => {
    toggleAnchoredPanel(document.getElementById('btn-logo'), buildSettingsPanel);
  });
  // Which AI will run, and whether it can search (Claude's search needs no extra key).
  window.habitat.aiStatus().then(({ settings }) => {
    const claude = settings.provider === 'claude';
    const name = claude
      ? settings.claudeModel.replace(/^claude-(\w+)-(\d+)-(\d+)$/, (_, tier, major, minor) => `Claude ${tier[0].toUpperCase()}${tier.slice(1)} ${major}.${minor}`)
      : settings.model;
    const searching = settings.webSearch && (claude || settings.hasKey);
    settingsLink.textContent = `${name} · Web search ${searching ? 'on' : 'off'}`;
  });
  const actions = el('div', 'panel-actions');
  const stopButton = createTextButton('Stop', () => { run.cancelled = true; window.habitat.cancelOrganize(); });
  const goButton = createPanelButton('Organize', () => { if (!run.active) startRun(); });
  actions.append(stopButton, goButton);
  footer.append(settingsLink, actions);
  root.appendChild(footer);

  refresh = () => {
    steps.innerHTML = '';
    run.steps.forEach((text, i) => {
      const line = el('div', 'organize-steps__line ui-label', text);
      line.classList.toggle('is-current', run.active && i === run.steps.length - 1);
      steps.appendChild(line);
    });
    error.textContent = run.error;
    stopButton.hidden = !run.active;
    goButton.disabled = run.active;
    goButton.textContent = run.active ? 'Working…' : 'Organize';
  };
  refresh();
  onPanelClose(() => { refresh = null; });
  requestAnimationFrame(() => prompt.focus());
  return root;
}
