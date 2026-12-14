// Polite fetching for Browse: every request identifies Habitat, requests to
// one site are spaced out (pace per host), and search results are cached
// for a day so repeating a search doesn't hit the source again.
const USER_AGENT = 'Habitat/1.0 (personal research app; +local desktop app)';
const DEFAULT_INTERVAL_MS = 250; // between requests to the same site
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 30000; // some archives (e.g. Library of Congress) are slow at times

class SourceUnavailable extends Error {}

const nextSlot = new Map(); // host → time its next request may start
// A site that blocks or rate-limits Habitat is left alone for a while.
const BLOCK_PAUSE_MS = 10 * 60 * 1000;
const blockedUntil = new Map(); // host → time
const intervals = new Map(); // host → custom spacing (e.g. Are.na's guest limit)

function paceHost(host, intervalMs) {
  intervals.set(host, intervalMs);
}

async function waitTurn(host) {
  const interval = intervals.get(host) ?? DEFAULT_INTERVAL_MS;
  const now = Date.now();
  const start = Math.max(now, nextSlot.get(host) || 0);
  nextSlot.set(host, start + interval);
  if (start > now) await new Promise((resolve) => setTimeout(resolve, start - now));
}

// passStatuses: statuses handed back to the caller instead of treated as errors.
async function request(url, { headers = {}, accept = 'application/json', method = 'GET', body, passStatuses = [] } = {}) {
  const host = new URL(url).host;
  if ((blockedUntil.get(host) || 0) > Date.now()) throw new SourceUnavailable('Unavailable right now — paused after the site asked Habitat to slow down');
  await waitTurn(host);
  let res;
  try {
    res = await fetch(url, {
      method,
      body,
      headers: { 'User-Agent': USER_AGENT, Accept: accept, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new SourceUnavailable('Unavailable right now — check your connection');
  }
  if (passStatuses.includes(res.status)) return res;
  if (res.status === 429 || res.status === 403) {
    blockedUntil.set(host, Date.now() + BLOCK_PAUSE_MS); // back off this site
    throw new SourceUnavailable(res.status === 429 ? 'The source is busy — try again later' : 'Unavailable right now (blocked)');
  }
  if (!res.ok) throw new SourceUnavailable(`Unavailable right now (${res.status})`);
  return res;
}

async function getJson(url, options) {
  const res = await request(url, options);
  try {
    return await res.json();
  } catch {
    throw new SourceUnavailable('The source sent something unreadable');
  }
}

async function getText(url, options) {
  const res = await request(url, { accept: 'text/html,*/*', ...options });
  return { text: await res.text(), url: res.url };
}

// → { status, data }
async function postJson(url, payload, options) {
  const res = await request(url, { ...options, method: 'POST', body: JSON.stringify(payload) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// Scraped sites (no official API) get at most one request a second.
const SCRAPED_INTERVAL_MS = 1000;
const paceScraped = (...hosts) => hosts.forEach((host) => paceHost(host, SCRAPED_INTERVAL_MS));

// Runs `task` over items, a few at a time (for per-result detail requests).
async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i], i).catch(() => null);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// ---- Results cache -----------------------------------------------------------------

const cache = new Map(); // key → { time, value }

async function cached(key, produce) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.time < CACHE_TTL_MS) return hit.value;
  const value = await produce();
  cache.set(key, { time: Date.now(), value });
  return value;
}

module.exports = { getJson, getText, postJson, mapLimit, cached, paceHost, paceScraped, SourceUnavailable, USER_AGENT };
