// The Workspace panel (folder button, top-left): the list of workspace
// folders with Add folder… / Refresh (the Linked row also saves its items to
// folders), then Canvas (save-menu.js): save it to a file, or open one.
// Removing a folder only takes its cards off the canvas — nothing on disk changes.
import { el, createIconButton, createPanelButton, pluralize, attachInfo } from '../ui/util.js';
import { state } from '../data/state.js';
import { loadWorkspace, announceBatch } from '../data/workspace.js';
import { removeLinked, buildSaveSection, openSaveLinked } from './save-menu.js';

// onSave: for the Linked row — save its items to folders.
function folderRow(folder, onRemove, onSave) {
  const row = el('li', folder.exists ? 'workspace-row' : 'workspace-row is-missing');
  const text = el('div', 'workspace-row__text');
  text.appendChild(el('div', 'workspace-row__name', folder.name));
  text.appendChild(el('div', 'workspace-row__path ui-label', folder.linked ? 'Not saved to disk yet' : folder.path));
  row.appendChild(text);
  row.appendChild(el('span', 'workspace-row__count ui-label',
    folder.exists ? pluralize(folder.fileCount, 'file') : 'Folder not found'));

  if (folder.linked && onSave) {
    const save = createIconButton('workspace-row__remove', 'download', 'Save linked items to folders');
    save.addEventListener('click', onSave);
    row.appendChild(attachInfo(save, 'Save linked items to folders'));
  }
  const remove = createIconButton('workspace-row__remove', 'close', `Remove ${folder.name} from workspace`);
  remove.addEventListener('click', () => onRemove(folder));
  row.appendChild(remove);
  return row;
}

export function buildWorkspacePanel() {
  const root = el('div', 'panel workspace-panel');
  root.appendChild(el('h2', 'panel-heading', 'Workspace'));

  // --- Folder list ---
  const list = el('ul', 'workspace-list');
  const status = el('div', 'panel-status ui-label');
  const setStatus = (message) => { status.textContent = message || ''; };

  function renderList() {
    list.innerHTML = '';
    if (state.workspace.folders.length === 0) {
      list.appendChild(el('li', 'workspace-list__empty ui-label', 'No folders yet'));
      return;
    }
    state.workspace.folders.forEach((folder) => list.appendChild(folderRow(folder, async (target) => {
      // "Linked" isn't a folder on disk: removing it removes the linked items.
      if (target.linked) {
        await removeLinked(state.workspace.files.filter((f) => f.linked));
        renderList();
        return;
      }
      await window.habitat.removeFolder(target.path);
      await loadWorkspace();
      renderList();
    }, () => openSaveLinked(document.getElementById('btn-workspace'), buildWorkspacePanel))));
  }
  renderList();
  root.appendChild(list);

  const actions = el('div', 'panel-actions');
  actions.appendChild(createPanelButton('Add folder…', async () => {
    setStatus('');
    const result = await window.habitat.addFolder();
    if (result.status === 'canceled') return;
    if (result.status === 'duplicate') {
      setStatus('Already in your workspace');
      return;
    }
    await loadWorkspace();
    renderList();
    const folder = state.workspace.folders.find((f) => f.path === result.path);
    announceBatch({
      files: state.workspace.files.filter((file) => file.folder === result.path),
      sourceName: result.name,
      skipped: folder ? folder.skipped : 0,
    });
  }));
  actions.appendChild(createPanelButton('Refresh', async () => {
    setStatus('');
    await loadWorkspace();
    renderList();
  }));
  root.appendChild(actions);
  root.appendChild(status);

  root.appendChild(el('div', 'settings-divider settings-divider--horizontal'));
  root.appendChild(buildSaveSection());

  return root;
}
