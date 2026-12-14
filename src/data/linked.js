// Adding linked items (records that aren't files on disk yet — see
// electron/linked.js) to the canvas, where you're currently looking. Used by
// pasting a URL onto the canvas, and by Browse.
import { state } from './state.js';
import { placeNearView } from '../canvas.js';
import { loadWorkspace } from './workspace.js';
import { showToast } from '../ui/toast.js';
import { previewToMetadata, domainOf } from './links.js';
import { recordAdded, pasteFiles } from '../selection/file-actions.js';

// items: [{ type, source, url, fileUrl, text, metadata }] → their records
export async function addLinkedToCanvas(items) {
  const records = await window.habitat.addLinked(items);
  placeNearView(records.map((r) => r.path));
  await loadWorkspace();
  recordAdded(records.map((r) => r.path)); // ⌘Z removes them again
  return records;
}

function isWebUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

// A link item's metadata from its page preview: the page's title and
// description, and its site as the author.
function linkMetadata(preview) {
  return {
    title: preview.title || '',
    description: preview.description || '',
    authorLast: preview.site || domainOf(preview.url || ''),
    ...previewToMetadata(preview),
  };
}

// ⌘V while on the canvas (not typing, nothing open): a web address becomes
// a linked link item where you're looking; anything else (copied files, an
// image) goes to pasteFiles.
document.addEventListener('paste', async (event) => {
  const target = event.target;
  if (target.closest?.('input, textarea, [contenteditable="true"]')) return;
  if (!document.getElementById('focus-overlay').hidden || !document.getElementById('anchored-panel').hidden) return;
  event.preventDefault();
  const text = (event.clipboardData?.getData('text/plain') || '').trim();
  if (!isWebUrl(text)) { pasteFiles(); return; }
  const preview = await window.habitat.linkPreview(text);
  const [record] = await addLinkedToCanvas([{ type: 'link', source: 'Pasted links', url: text, metadata: linkMetadata(preview || { url: text }) }]);
  const file = state.workspace.files.find((f) => f.path === record?.path);
  showToast({
    lines: [
      { text: 'Link added', className: 'toast__eyebrow' },
      { text: file?.metadata.title || text, className: 'toast__title' },
      { text: domainOf(text), className: 'toast__detail' },
    ],
  });
});
