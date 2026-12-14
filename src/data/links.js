// Link previews in the renderer: a link's image, title, description and site.
// Saved previews live in the item's metadata as hidden keys (_previewImage,
// _previewTitle, _previewDescription, _previewSite); otherwise the main
// process fetches the page once and caches it (electron/links.js).
const pending = new Map(); // url → promise, so one page isn't fetched twice at once

export function domainOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function savedPreview(file) {
  const m = file.metadata || {};
  if (!m._previewImage && !m._previewTitle) return null;
  return { image: m._previewImage || '', title: m._previewTitle || '', description: m._previewDescription || '', site: m._previewSite || '' };
}

// → { image, title, description, site } (never throws)
export async function linkPreview(file) {
  const saved = savedPreview(file) || file.preview;
  if (saved) return saved;
  if (!file.url) return { image: '', title: '', description: '', site: '' };
  if (!pending.has(file.url)) pending.set(file.url, window.habitat.linkPreview(file.url).catch(() => null));
  const preview = (await pending.get(file.url)) || { image: '', title: '', description: '', site: domainOf(file.url) };
  file.preview = preview;
  return preview;
}

// Hidden metadata keys that keep a preview with the file (sidecar / linked item).
export function previewToMetadata(preview) {
  return {
    _previewImage: preview.image || '',
    _previewTitle: preview.title || '',
    _previewDescription: preview.description || '',
    _previewSite: preview.site || '',
  };
}
