// Saving, from the Workspace panel (workspace-panel.js):
//   Save linked items   download linked items into real folders (the Linked
//                       row's download button). Items are grouped by source;
//                       each source remembers its folder; untick anything you
//                       don't want. ← goes back to the Workspace panel.
//   Save canvas…        the whole canvas — folders, every view's arrangement,
//                       linked items — as one .habitat.json file
//   Open canvas…        load one back (after confirming), replacing the current one
//                       (these two: the panel's Canvas section)
// Plus, from a linked item's side panel: Save to… one item, or Remove it.
import { el, createIcon, createIconButton, createPanelButton, createTextButton } from '../ui/util.js';
import { createToggleChip } from '../ui/chip.js';
import { state } from '../data/state.js';
import { openAnchoredPanel, closeAnchoredPanel } from './panel.js';
import { loadWorkspace } from '../data/workspace.js';
import { renameLayoutKeys } from '../data/persist.js';
import { showToast } from '../ui/toast.js';
import { displayTitle } from '../data/metadata.js';
import { matchesFilters, hasActiveFilters } from '../data/filters.js';
import { closeFocus } from '../focus/focus.js';

const linkedFiles = () => state.workspace.files.filter((file) => file.linked);
const folderName = (folder) => folder.split('/').filter(Boolean).pop() || folder;

// ---- Saving and removing linked items ----------------------------------------------

// entries: [{ id, folder }]
async function saveEntries(entries) {
  const { saved, failed } = await window.habitat.saveLinked(entries);
  renameLayoutKeys(new Map(saved.map((s) => [s.id, s.path])));
  await loadWorkspace();
  showToast({
    lines: [
      { text: saved.length ? `${saved.length} file${saved.length === 1 ? '' : 's'} saved` : 'Nothing saved', className: 'toast__title toast__title--action' },
      { text: failed.length ? `${failed.length} couldn’t be saved — ${failed[0].message}` : '', className: 'toast__detail' },
    ],
  });
}

export async function saveOneLinked(file) {
  const folder = await window.habitat.pickFolder(`Save “${displayTitle(file)}” to…`);
  if (!folder) return;
  closeFocus();
  await saveEntries([{ id: file.id, folder }]);
}

export async function removeLinked(files) {
  if (files.length > 1 && !window.confirm(`Remove ${files.length} linked items from the canvas? Nothing on disk is affected.`)) return;
  closeFocus();
  await window.habitat.removeLinked(files.map((f) => f.id));
  await loadWorkspace();
}

// ---- Save linked items… (grouped by source) ----------------------------------------

// onBack: what ← does (back to the panel this was opened from).
function buildSaveLinkedPanel(onBack) {
  const root = el('div', 'panel save-linked-panel');
  const header = el('div', 'panel-header');
  if (onBack) {
    const back = createIconButton('panel-back', 'arrow_back', 'Back');
    back.addEventListener('click', onBack);
    header.appendChild(back);
  }
  header.appendChild(el('h2', 'panel-heading', 'Save linked items'));
  root.appendChild(header);
  const body = el('div', 'save-linked__groups');
  const footer = el('div', 'panel-footer');
  const saveButton = createPanelButton('Save');
  footer.appendChild(saveButton);

  let onlyMatching = false;
  const folders = {}; // source → folder
  const unticked = new Set(); // ids left out

  if (hasActiveFilters()) {
    const toggle = el('div', 'chip-row');
    toggle.appendChild(createToggleChip('Only items matching the filters', {
      onChange: (on) => { onlyMatching = on; render(); },
    }));
    root.appendChild(toggle);
  }
  root.append(body, footer);

  const chosen = () => linkedFiles().filter((f) => !unticked.has(f.id) && (!onlyMatching || matchesFilters(f)));

  function render() {
    body.innerHTML = '';
    const bySource = new Map();
    for (const file of linkedFiles()) {
      if (onlyMatching && !matchesFilters(file)) continue;
      if (!bySource.has(file.source)) bySource.set(file.source, []);
      bySource.get(file.source).push(file);
    }
    for (const [source, files] of bySource) {
      const group = el('div', 'check-group');
      const header = el('div', 'check-group__header');
      header.appendChild(el('span', 'check-group__title', `${source} · ${files.length}`));
      header.appendChild(createTextButton(folders[source] ? `Save to: ${folderName(folders[source])}` : 'Choose folder…', async () => {
        const folder = await window.habitat.pickFolder(`Save ${source} items to…`);
        if (folder) { folders[source] = folder; render(); }
      }));
      group.appendChild(header);
      for (const file of files) {
        const row = el('label', 'check-group__check');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = !unticked.has(file.id);
        box.addEventListener('change', () => { if (box.checked) unticked.delete(file.id); else unticked.add(file.id); render(); });
        row.append(box, createIcon(file.type === 'link' ? 'link' : file.type === 'pdf' ? 'picture_as_pdf' : 'draft', 'save-linked__icon'), el('span', 'check-group__name', displayTitle(file)));
        group.appendChild(row);
      }
      body.appendChild(group);
    }
    if (!bySource.size) body.appendChild(el('div', 'ui-label', 'No linked items to save'));
    const items = chosen();
    const missingFolder = items.some((f) => !folders[f.source]);
    saveButton.textContent = `Save ${items.length} item${items.length === 1 ? '' : 's'}`;
    saveButton.disabled = items.length === 0 || missingFolder;
    saveButton.title = missingFolder ? 'Choose a folder for each source first' : '';
  }

  saveButton.addEventListener('click', async () => {
    const entries = chosen().map((f) => ({ id: f.id, folder: folders[f.source] }));
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
    closeAnchoredPanel();
    await saveEntries(entries);
  });

  // Each source starts in the folder it was last saved to.
  window.habitat.linkedFolders().then((remembered) => {
    Object.assign(folders, remembered, { ...folders });
    render();
  });
  render();
  return root;
}

// ---- The Save section (in the Workspace panel) ---------------------------------

function menuRow(icon, label, onPick, { disabled = false } = {}) {
  const row = el('button', 'view-menu__row'); // same row style as the view menu
  row.type = 'button';
  row.disabled = disabled;
  row.append(createIcon(icon, 'view-menu__icon'), el('span', 'view-menu__label', label));
  row.addEventListener('click', onPick);
  return row;
}

// Save linked items, in place of the panel hanging from `anchor`; ← rebuilds
// `back` (the panel it came from) there again.
export function openSaveLinked(anchor, back) {
  openAnchoredPanel(anchor, () => buildSaveLinkedPanel(back ? () => openAnchoredPanel(anchor, back) : null));
}

// The Canvas section: save the whole canvas to a file, or open one.
export function buildSaveSection() {
  const root = el('div', 'save-section');
  root.appendChild(el('span', 'ui-label save-section__label', 'Canvas'));

  root.appendChild(menuRow('save', 'Save canvas…', async () => {
    closeAnchoredPanel();
    const { positions, currentView, cameras, topics, boards, list, annotations, comments, sizes, colors } = state.layout;
    const result = await window.habitat.saveCanvas({ positions, currentView, cameras, topics, boards, list, annotations, comments, sizes, colors });
    if (result.status === 'ok') {
      showToast({ lines: [{ text: 'Canvas saved', className: 'toast__title toast__title--action' }, { text: folderName(result.path), className: 'toast__detail' }] });
    }
  }));

  root.appendChild(menuRow('folder_open', 'Open canvas…', async () => {
    closeAnchoredPanel();
    if (!window.confirm('Replace the current canvas? Its folders, arrangement and linked items will be swapped for the saved one. Files on disk aren’t touched.')) return;
    const result = await window.habitat.openCanvas();
    if (result.status === 'ok') window.location.reload();
    else if (result.status === 'error') showToast({ lines: [{ text: 'Couldn’t open canvas', className: 'toast__title toast__title--action' }, { text: result.message, className: 'toast__detail' }] });
  }));
  return root;
}
