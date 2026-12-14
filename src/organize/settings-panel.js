// Settings (the light blue logo button): a sidebar of categories, a divider line,
// then the chosen category's settings.
//   Appearance  Light / Dark / System (src/ui/theme.js)
//   Sources     which Browse sources it searches, a box per Browse category
//               (grouped by medium), with a key box beside the sources that
//               need a free key (Smithsonian, Biodiversity Heritage Library) —
//               saved encrypted, never shown again
//   AI          for Organize: Local (Ollama on this computer) or Claude.
//               Local: which model Ollama runs, the Ollama key for web
//               search. Claude: which model, the API key. Both: web search
//               on/off. Keys are sent to the main process once and never
//               shown again (electron/settings.js keeps them encrypted).
//               Then, for both: what Organize also does and reads
//               (feature-toggles.js — the same switches as the Organize panel's chips).
// Descriptions are hover pills (attachInfo), so each control is one line.
import { el, createPanelButton, createTextButton, createSegmented, attachInfo, createIconButton } from '../ui/util.js';
import { getAppearance, setAppearance } from '../ui/theme.js';
import { buildFeatureChips } from './feature-toggles.js';
import { createToggleChip } from '../ui/chip.js';

function formatSize(bytes) {
  return bytes ? `${(bytes / 1e9).toFixed(1)} GB` : '';
}

const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 — best judgement' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 — faster, cheaper' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 — fastest, cheapest' },
];

// A lone chip on its own row, so it keeps its own width.
const chipRow = (...chips) => {
  const row = el('div', 'chip-row');
  row.append(...chips);
  return row;
};

// Web search on/off (both providers).
function webSearchToggle(info, label, hint) {
  return chipRow(createToggleChip(label, {
    on: info.settings.webSearch,
    info: hint,
    onChange: (on) => window.habitat.saveAiSettings({ webSearch: on }),
  }));
}

// A password field that saves a key on Enter or leaving it, plus "Remove".
function keyField(section, { label, info, saved, placeholder, setting, rebuild }) {
  const row = el('label', 'field-group');
  row.appendChild(attachInfo(el('span', 'ui-label', label), info));
  const input = el('input', 'field-input');
  input.type = 'password';
  input.placeholder = saved ? 'Saved — paste a new one to replace it' : placeholder;
  const save = async () => {
    if (!input.value.trim()) return;
    await window.habitat.saveAiSettings({ [setting]: input.value });
    rebuild();
  };
  input.addEventListener('change', save);
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') save(); });
  row.appendChild(input);
  section.appendChild(row);
  if (saved) {
    section.appendChild(createTextButton('Remove saved key', async () => {
      await window.habitat.saveAiSettings({ [setting]: '' });
      rebuild();
    }));
  }
}

// The Local / Claude switch is built once (so its selection slides); what's
// under it is rebuilt when the provider or a setting changes.
function buildAiSection(section) {
  section.innerHTML = '';
  const provider = el('div', 'field-group');
  provider.appendChild(el('span', 'ui-label', 'Organize with'));
  const body = el('div', 'settings-section');
  section.append(provider, body);
  window.habitat.aiStatus().then((info) => {
    provider.appendChild(createSegmented(
      [
        { id: 'local', label: 'Local', info: 'Runs on this computer with Ollama — free, nothing leaves your Mac' },
        { id: 'claude', label: 'Claude', info: 'Sends file details and note text to Anthropic — billed to your API account' },
      ],
      info.settings.provider,
      async (id) => {
        await window.habitat.saveAiSettings({ provider: id });
        fillAiBody(body);
      },
    ));
    fillAiBody(body, info);
  });
}

// The chosen provider's settings, then what Organize also does and reads.
async function fillAiBody(body, info) {
  const status = info || await window.habitat.aiStatus();
  body.innerHTML = '';
  const rebuild = () => fillAiBody(body);
  if (status.settings.provider === 'claude') buildClaudeSettings(body, status, rebuild);
  else buildLocalSettings(body, status, rebuild);
  body.appendChild(el('div', 'settings-divider settings-divider--horizontal'));
  body.appendChild(buildFeatureChips(status.settings.features || {}, { grouped: true }));
}

function buildClaudeSettings(section, info, rebuild) {
  const modelRow = el('label', 'field-group');
  modelRow.appendChild(el('span', 'ui-label', 'Model'));
  const select = el('select', 'field-input');
  CLAUDE_MODELS.forEach((m) => {
    const option = el('option', null, m.label);
    option.value = m.id;
    select.appendChild(option);
  });
  select.value = info.settings.claudeModel;
  select.addEventListener('change', () => window.habitat.saveAiSettings({ claudeModel: select.value }));
  modelRow.appendChild(select);
  section.appendChild(modelRow);

  keyField(section, {
    label: 'Claude API key',
    info: 'From console.anthropic.com — saved encrypted, never shown again',
    saved: info.settings.hasClaudeKey,
    placeholder: 'Paste your key',
    setting: 'claudeKey',
    rebuild,
  });
  section.appendChild(webSearchToggle(info, 'Search the web', 'Organize can look things up while it works. Billed per search.'));
}

function buildLocalSettings(section, info, rebuild) {
  const status = el('div', 'ui-label settings-status');
  section.appendChild(status);
  if (!info.running) {
    status.textContent = 'Ollama isn’t running';
    section.appendChild(attachInfo(createTextButton('Check again', () => rebuild()), 'Open the Ollama app first — download it at ollama.com'));
    return;
  }
  status.textContent = `Connected to Ollama · ${info.models.length} model${info.models.length === 1 ? '' : 's'} installed`;

  // Model
  const modelRow = el('label', 'field-group');
  modelRow.appendChild(el('span', 'ui-label', 'Model'));
  const select = el('select', 'field-input');
  const installed = new Set(info.models.map((m) => m.name));
  const isInstalled = (name) => installed.has(name) || installed.has(`${name}:latest`);
  for (const m of info.models.filter((x) => !x.embedding)) { // embedding models can't plan
    const option = el('option', null, `${m.name}  ${formatSize(m.size)}${m.tools ? '' : ' — no tool use'}`);
    option.value = m.name;
    select.appendChild(option);
  }
  if (!installed.has(info.settings.model)) {
    const option = el('option', null, `${info.settings.model} — not downloaded`);
    option.value = info.settings.model;
    select.appendChild(option);
  }
  select.value = info.settings.model;
  select.addEventListener('change', async () => {
    await window.habitat.saveAiSettings({ model: select.value });
    rebuild();
  });
  modelRow.appendChild(select);
  section.appendChild(modelRow);

  const chosen = info.models.find((m) => m.name === info.settings.model);
  if (chosen && !chosen.tools) {
    section.appendChild(el('div', 'ui-label settings-warning', 'No tool use — web search won’t work'));
  }
  // A Download button (with progress) for a model that isn't installed.
  const downloadButton = (name) => {
    const progress = el('div', 'ui-label settings-status');
    const download = createPanelButton(`Download ${name}`, async () => {
      download.disabled = true;
      const unsubscribe = window.habitat.onPullProgress((p) => {
        progress.textContent = p.total ? `Downloading ${Math.round((p.completed / p.total) * 100)}%` : p.status;
      });
      const result = await window.habitat.pullModel(name);
      unsubscribe();
      if (result.status === 'ok') rebuild();
      else { progress.textContent = result.message; download.disabled = false; }
    });
    section.append(download, progress);
  };
  if (!chosen) downloadButton(info.settings.model);

  // Embedding model — reads each file's meaning, for grouping and placement.
  // Only mentioned when it's missing.
  if (!isInstalled(info.settings.embedModel)) {
    section.appendChild(attachInfo(el('div', 'ui-label settings-status', `Needs ${info.settings.embedModel} (~270 MB)`),
      'Reads each file’s meaning, for grouping and placement'));
    downloadButton(info.settings.embedModel);
  }

  // Image descriptions (optional): a vision model describes each image once.
  const visionModels = info.models.filter((m) => m.vision);
  // The same switch as "What images show" below (features.describe).
  const describe = createToggleChip('Describe images', {
    on: Boolean(info.settings.features?.describe),
    info: visionModels.length
      ? 'A vision model describes each image — slower the first time, cached after'
      : 'Needs a vision model, e.g. qwen2.5vl:7b',
    onChange: async (on) => {
      const visionModel = info.settings.visionModel || visionModels[0]?.name || '';
      await window.habitat.saveAiSettings({ features: { describe: on }, visionModel });
      rebuild();
    },
  });
  describe.disabled = visionModels.length === 0;
  section.appendChild(chipRow(describe));
  if (!visionModels.length) {
    downloadButton('qwen2.5vl:7b');
  } else if (info.settings.features?.describe) {
    const visionSelect = el('select', 'field-input');
    visionModels.forEach((m) => {
      const option = el('option', null, `${m.name}  ${formatSize(m.size)}`);
      option.value = m.name;
      visionSelect.appendChild(option);
    });
    visionSelect.value = info.settings.visionModel || visionModels[0].name;
    visionSelect.addEventListener('change', () => window.habitat.saveAiSettings({ visionModel: visionSelect.value }));
    section.appendChild(visionSelect);
  }

  // Ollama key (web search), and web search on/off
  keyField(section, {
    label: 'Ollama key',
    info: 'For web search. From ollama.com/settings/keys — saved encrypted, never shown again',
    saved: info.settings.hasKey,
    placeholder: 'Paste your key',
    setting: 'key',
    rebuild,
  });
  section.appendChild(webSearchToggle(info, 'Search the web', 'Organize can look things up while it works. Needs the Ollama key.'));
}

// Sources that need a free key: where to get it (the key box's hover hint).
const KEY_HINTS = {
  smithsonian: { hint: 'Free key from api.data.gov/signup', placeholder: 'API key' },
  bhl: { hint: 'Free key from biodiversitylibrary.org/getapikey', placeholder: 'API key' },
};

// A key box beside its source: paste and press Enter (or leave the box) to
// save it; once saved it says so, with × to remove it.
function keyBox(source, rebuild) {
  const { hint, placeholder } = KEY_HINTS[source.needsKey] || { hint: 'API key', placeholder: 'API key' };
  const wrap = el('div', 'source-key');
  if (source.keySaved) {
    wrap.appendChild(el('span', 'ui-label', 'Key saved'));
    const remove = createIconButton('workspace-row__remove', 'close', `Remove the ${source.name} key`);
    remove.addEventListener('click', async () => { await window.habitat.saveSourceKey(source.needsKey, ''); rebuild(); });
    wrap.appendChild(remove);
    return wrap;
  }
  const input = el('input', 'field-input source-key__input');
  input.type = 'password';
  input.placeholder = placeholder;
  const save = async () => {
    if (!input.value.trim()) return;
    await window.habitat.saveSourceKey(source.needsKey, input.value);
    rebuild();
  };
  input.addEventListener('change', save);
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') save(); });
  wrap.appendChild(attachInfo(input, `${hint} — saved encrypted, never shown again`));
  return wrap;
}

// Every Browse category in a box (like Save linked items): its sources, each
// ticked when Browse searches it there, with a key box where one's needed.
// Grouped under Images, Video, Audio and Text.
function buildSourcesSection(section) {
  section.innerHTML = '';
  const rebuild = () => buildSourcesSection(section);
  window.habitat.sourceSwitches().then((media) => {
    for (const medium of media) {
      section.appendChild(el('span', 'ui-label source-medium', medium.label));
      const groups = el('div', 'source-groups');
      for (const category of medium.categories) {
        const group = el('div', 'check-group');
        const count = el('span', 'ui-label');
        const recount = () => { count.textContent = `${category.sources.filter((s) => s.on).length} of ${category.sources.length} on`; };
        const header = el('div', 'check-group__header');
        header.append(el('span', 'check-group__title', category.label), count);
        group.appendChild(header);
        for (const source of category.sources) {
          const row = el('div', 'check-group__row');
          const label = el('label', 'check-group__check');
          const box = el('input');
          box.type = 'checkbox';
          box.checked = source.on;
          box.addEventListener('change', () => {
            source.on = box.checked;
            recount();
            window.habitat.setSourceEnabled(category.id, source.name, box.checked);
          });
          label.append(box, el('span', 'check-group__name', source.name));
          row.appendChild(label);
          if (source.needsKey) row.appendChild(keyBox(source, rebuild));
          group.appendChild(row);
        }
        recount();
        groups.appendChild(group);
      }
      section.appendChild(groups);
    }
  });
}

function buildAppearanceSection(section) {
  const theme = el('div', 'field-group');
  theme.appendChild(el('span', 'ui-label', 'Theme'));
  theme.appendChild(createSegmented(
    [{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, { id: 'system', label: 'System' }],
    getAppearance(),
    setAppearance,
  ));
  section.appendChild(theme);
}

const CATEGORIES = [
  { id: 'appearance', label: 'Appearance', build: buildAppearanceSection },
  { id: 'ai', label: 'AI', title: 'AI · Organize', build: buildAiSection },
  { id: 'sources', label: 'Sources', title: 'Sources · Browse', build: buildSourcesSection },
];
let currentCategory = CATEGORIES[0].id; // remembered between openings

// Opens on a given category next time (e.g. Browse's "add a key" link).
export function openSettingsAt(id) {
  if (CATEGORIES.some((c) => c.id === id)) currentCategory = id;
}

export function buildSettingsPanel() {
  const root = el('div', 'panel settings-panel');
  root.appendChild(el('h2', 'panel-heading', 'Settings'));

  const layout = el('div', 'settings-layout');
  const nav = el('nav', 'settings-nav');
  nav.setAttribute('aria-label', 'Settings categories');
  const details = el('div', 'settings-details');
  layout.append(nav, el('div', 'settings-divider'), details);
  root.appendChild(layout);

  function show(id) {
    currentCategory = id;
    const category = CATEGORIES.find((c) => c.id === id);
    nav.querySelectorAll('.settings-nav__item').forEach((item) => {
      const active = item.dataset.id === id;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-current', active ? 'page' : 'false');
    });
    details.innerHTML = '';
    details.appendChild(el('h3', 'settings-details__title', category.title || category.label));
    const body = el('div', 'settings-section');
    details.appendChild(body);
    category.build(body);
  }

  CATEGORIES.forEach((category) => {
    const item = el('button', 'settings-nav__item', category.label);
    item.type = 'button';
    item.dataset.id = category.id;
    item.addEventListener('click', () => show(category.id));
    nav.appendChild(item);
  });
  show(currentCategory);
  return root;
}
