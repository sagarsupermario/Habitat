// The Add panel: write a new note or bring in a media file, fill in its
// metadata, then pick where to save it. One column, top to bottom:
//   heading → Note/File switch → editor or drop zone → metadata grid →
//   "+ Add field" → Add button.
import { el, createPanelButton, createTextButton, createSegmented } from '../ui/util.js';
import { STANDARD_FIELDS, todayLabel, isStandardKey, isHiddenKey } from '../data/metadata.js';
import { typeForPath, labelForType } from '../data/file-types.js';
import { createTipTapEditor, editorToMarkdown } from '../focus/editor.js';
import { onPanelClose } from './panel.js';
import { state } from '../data/state.js';
import { loadWorkspace } from '../data/workspace.js';
import { showFileToast } from '../ui/toast.js';
import { openFocus } from '../focus/focus.js';
import { previewToMetadata } from '../data/links.js';

// Smart-default values (today's date, a picked file's name) show lighter,
// like placeholder text, until the user edits them.
function markPrefilled(input) {
  input.classList.add('is-prefilled');
  input.addEventListener('input', () => input.classList.remove('is-prefilled'), { once: true });
}

function buildField(labelText, { multiline } = {}) {
  const group = el('label', multiline ? 'field-group field-group--wide' : 'field-group');
  group.appendChild(el('span', 'ui-label', labelText));
  const input = el(multiline ? 'textarea' : 'input', multiline ? 'field-textarea' : 'field-input');
  if (!multiline) input.type = 'text';
  group.appendChild(input);
  return { group, input };
}

// A "Field name / Value" pair, added by "+ Add field". Blank names are ignored.
function buildCustomFieldRow() {
  const row = el('div', 'add-field__row field-group--wide');
  const nameInput = el('input', 'field-input');
  nameInput.placeholder = 'Field name';
  const valueInput = el('input', 'field-input');
  valueInput.placeholder = 'Value';
  row.appendChild(nameInput);
  row.appendChild(valueInput);
  return { row, nameInput, valueInput };
}

export function buildAddPanel(close) {
  const root = el('div', 'panel add-panel');
  root.appendChild(el('h2', 'panel-heading', 'Add file'));

  let mode = 'note';
  let composeEditor = null;
  let pendingMedia = null; // { sourcePath, type } once a file is picked
  let pendingLink = null; // { url, preview } once a link's preview is in

  const destroyEditor = () => {
    if (composeEditor) composeEditor.destroy();
    composeEditor = null;
  };
  onPanelClose(destroyEditor);

  root.appendChild(createSegmented([{ id: 'note', label: 'Note' }, { id: 'file', label: 'File' }, { id: 'link', label: 'Link' }], 'note', (id) => {
    mode = id;
    destroyEditor();
    if (id === 'note') renderNoteMode();
    else if (id === 'link') renderLinkMode();
    else renderDropzone();
  }));

  const contentSlot = el('div', 'add-panel__content');
  root.appendChild(contentSlot);

  // --- Metadata: 2-column grid, Description full width, then custom fields ---
  const grid = el('div', 'add-panel__fields');
  const inputs = {};
  STANDARD_FIELDS.forEach(({ key, label, multiline }) => {
    const { group, input } = buildField(label, { multiline });
    inputs[key] = input;
    grid.appendChild(group);
  });
  inputs.date.value = todayLabel();
  markPrefilled(inputs.date);
  root.appendChild(grid);

  const customRows = [];
  root.appendChild(createTextButton('+ Add field', () => {
    const custom = buildCustomFieldRow();
    customRows.push(custom);
    grid.appendChild(custom.row);
    custom.nameInput.focus();
  }));

  // --- Note mode: an empty editor ---
  function renderNoteMode() {
    contentSlot.innerHTML = '';
    const editorWrap = el('div', 'add-panel__editor');
    const { host, editor } = createTipTapEditor('');
    editorWrap.appendChild(host);
    contentSlot.appendChild(editorWrap);
    composeEditor = editor;
  }

  // --- File mode: drop zone, then the picked file's name ---
  function handlePickedPath(sourcePath, knownType) {
    pendingMedia = { sourcePath, type: knownType || typeForPath(sourcePath) };
    renderFilePreview();
  }

  function renderDropzone() {
    pendingMedia = null;
    contentSlot.innerHTML = '';
    const dropzone = el('div', 'add-panel__dropzone');
    dropzone.appendChild(el('span', 'ui-label', 'Drag a file here'));
    dropzone.appendChild(createPanelButton('Choose file…', async () => {
      const result = await window.habitat.pickMediaFile();
      if (result) handlePickedPath(result.sourcePath, result.type);
    }));

    dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragover');
      const file = event.dataTransfer.files[0];
      if (file) handlePickedPath(window.habitat.getPathForFile(file));
    });
    contentSlot.appendChild(dropzone);
  }

  function renderFilePreview() {
    contentSlot.innerHTML = '';
    const preview = el('div', 'add-panel__dropzone add-panel__preview');
    const fileName = pendingMedia.sourcePath.split('/').pop();
    preview.appendChild(el('div', 'add-panel__preview-name', fileName));
    preview.appendChild(el('span', 'ui-label', labelForType(pendingMedia.type)));
    preview.appendChild(createTextButton('Choose a different file', renderDropzone));
    contentSlot.appendChild(preview);

    // Smart default: the picked file's name pre-fills an empty Title.
    if (!inputs.title.value) {
      inputs.title.value = fileName.replace(/\.[^.]+$/, '');
      markPrefilled(inputs.title);
    }
  }

  // --- Link mode: paste an address; its page preview fills in the fields ---
  function prefill(input, value) {
    if (!value || input.value) return;
    input.value = value;
    markPrefilled(input);
  }

  function renderLinkMode() {
    pendingLink = null;
    contentSlot.innerHTML = '';
    const box = el('div', 'add-panel__dropzone add-panel__link');
    const urlInput = el('input', 'field-input');
    urlInput.type = 'url';
    urlInput.placeholder = 'Paste a web address';
    const status = el('div', 'ui-label add-panel__link-status');
    const preview = el('div', 'add-panel__link-preview');
    box.append(urlInput, status, preview);
    contentSlot.appendChild(box);
    requestAnimationFrame(() => urlInput.focus());

    let timer = null;
    const lookUp = async () => {
      const url = urlInput.value.trim();
      pendingLink = null;
      preview.innerHTML = '';
      if (!/^https?:\/\/\S+\.\S+/.test(url)) { status.textContent = url ? 'Enter a full address, starting with https://' : ''; return; }
      status.textContent = 'Fetching preview…';
      const result = await window.habitat.linkPreview(url);
      if (urlInput.value.trim() !== url) return; // typed on since
      pendingLink = { url, preview: result || { url } };
      status.textContent = result?.site || '';
      if (result?.image) {
        const img = document.createElement('img');
        img.src = result.image;
        img.alt = '';
        img.addEventListener('error', () => img.remove());
        preview.appendChild(img);
      }
      prefill(inputs.title, result?.title);
      prefill(inputs.description, result?.description);
      prefill(inputs.authorLast, result?.site);
    };
    urlInput.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(lookUp, 500); });
    urlInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { clearTimeout(timer); lookUp(); } });
  }

  function collectMetadata() {
    const metadata = {};
    STANDARD_FIELDS.forEach(({ key }) => { metadata[key] = inputs[key].value.trim(); });
    customRows.forEach(({ nameInput, valueInput }) => {
      const name = nameInput.value.trim();
      const value = valueInput.value.trim();
      if (name && value && !isStandardKey(name) && !isHiddenKey(name)) metadata[name] = value;
    });
    return metadata;
  }

  // --- Submit ---
  const footer = el('div', 'panel-footer');
  const submitButton = createPanelButton('Add');
  footer.appendChild(submitButton);
  root.appendChild(footer);

  submitButton.addEventListener('click', async () => {
    const isNote = mode === 'note';
    if (mode === 'file' && (!pendingMedia || !pendingMedia.type)) return; // nothing addable yet
    if (mode === 'link' && !pendingLink) return;

    const metadata = collectMetadata();
    let payload;
    if (isNote) payload = { type: 'markdown', metadata, markdown: editorToMarkdown(composeEditor) };
    else if (mode === 'link') payload = { type: 'link', url: pendingLink.url, metadata: { ...metadata, ...previewToMetadata(pendingLink.preview) } };
    else payload = { type: pendingMedia.type, metadata, sourcePath: pendingMedia.sourcePath };

    submitButton.disabled = true;
    submitButton.textContent = 'Saving…';
    try {
      const result = await window.habitat.addFile(payload);
      if (result.canceled) return; // backed out of the folder dialog — keep the panel open
      close();
      if (result.inWorkspace) {
        // Re-reading puts the new file in its place in the grid.
        await loadWorkspace();
        const added = state.workspace.files.find((file) => file.path === result.path) || result.file;
        showFileToast(added, () => openFocus(added));
      } else {
        // Saved outside the workspace: not shown on the canvas; the pop-up
        // reveals it in Finder instead.
        showFileToast(result.file, () => window.habitat.revealInFinder(result.path));
      }
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Add';
    }
  });

  renderNoteMode(); // Note is the default
  return root;
}
