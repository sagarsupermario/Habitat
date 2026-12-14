// Links: reading and writing link files (.webloc, .url) and fetching a
// page's preview — its image, title, description and site name, from the
// tags pages publish for link previews (Open Graph / Twitter / <title>).
// Previews are fetched once per URL and cached in app data.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

const USER_AGENT = 'Mozilla/5.0 (Macintosh) Habitat/1.0 (personal research app)';
const FETCH_TIMEOUT_MS = 10000;
const MAX_HTML_BYTES = 2 * 1024 * 1024; // previews live in <head>; don't read whole huge pages

// ---- Link files --------------------------------------------------------------------

function escapeXml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The macOS bookmark format — double-click in Finder opens it in the browser.
function weblocContent(url) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>URL</key>
  <string>${escapeXml(url)}</string>
</dict>
</plist>
`;
}

// .webloc (XML or binary plist) or .url ("URL=…") → the URL, or null.
async function readLinkFile(filePath) {
  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch {
    return null;
  }
  const text = buffer.toString('latin1');
  const fromUrlFile = /^URL=(.+)$/m.exec(text);
  if (fromUrlFile) return fromUrlFile[1].trim();
  const fromXml = /<key>URL<\/key>\s*<string>([^<]+)<\/string>/.exec(text);
  if (fromXml) return fromXml[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  const anywhere = /https?:\/\/[^\x00-\x20"<>]+/.exec(text); // binary plists keep the URL as plain bytes
  return anywhere ? anywhere[0] : null;
}

function isWebUrl(text) {
  try {
    const url = new URL(String(text).trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

// ---- Previews ----------------------------------------------------------------------

function cachePath() {
  return path.join(app.getPath('userData'), 'link-previews.json');
}

let cache = null;

async function loadCache() {
  if (cache) return cache;
  try {
    cache = JSON.parse(await fs.readFile(cachePath(), 'utf8'));
  } catch {
    cache = {};
  }
  return cache;
}

async function saveCache() {
  await fs.mkdir(path.dirname(cachePath()), { recursive: true });
  await fs.writeFile(cachePath(), JSON.stringify(cache), 'utf8');
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}

// <meta property|name="key" content="…"> in either attribute order.
function metaTag(html, keys) {
  for (const key of keys) {
    const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const a = new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html);
    const b = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${k}["']`, 'i').exec(html);
    const value = (a || b)?.[1];
    if (value) return decodeEntities(value);
  }
  return '';
}

async function readHead(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let html = '';
  while (html.length < MAX_HTML_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    html += decoder.decode(value, { stream: true });
    if (/<\/head>/i.test(html)) break;
  }
  reader.cancel().catch(() => {});
  return html;
}

// → { url, title, description, image, site } (fields may be ''). Never throws:
// an unreachable page still yields its URL and domain.
async function fetchPreview(rawUrl, { refresh = false } = {}) {
  const url = String(rawUrl).trim();
  const store = await loadCache();
  if (!refresh && store[url]) return store[url];

  const domain = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  let preview = { url, title: '', description: '', image: '', site: domain };
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const type = res.headers.get('content-type') || '';
    if (res.ok && type.includes('html')) {
      const html = await readHead(res);
      const image = metaTag(html, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']);
      preview = {
        url,
        title: metaTag(html, ['og:title', 'twitter:title']) || decodeEntities((/<title[^>]*>([^<]*)<\/title>/i.exec(html) || [])[1]),
        description: metaTag(html, ['og:description', 'twitter:description', 'description']),
        image: image ? new URL(image, res.url).href : '',
        site: metaTag(html, ['og:site_name', 'application-name']) || domain,
      };
    }
  } catch {
    // offline, blocked or slow — keep the bare preview
  }
  store[url] = preview;
  await saveCache().catch(() => {});
  return preview;
}

module.exports = { weblocContent, readLinkFile, isWebUrl, fetchPreview };
