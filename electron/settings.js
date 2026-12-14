// App settings, stored as JSON in Electron's per-user app-data folder:
//   folders     the workspace folder list
//   ai          Organize (magic wand) settings: { provider, model, embedModel,
//               visionModel, describeImages, webSearch, keyEncrypted,
//               claudeModel, claudeKeyEncrypted, features }
//   appearance  'light' | 'dark' | 'system'
//   sourceKeys  encrypted keys for Browse sources (Smithsonian, BHL)
// Unknown keys are kept as-is, so each feature only touches its own part.
const { app, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

// provider: 'local' (Ollama, on this computer) or 'claude' (Anthropic's API)
// model: the local model that plans and judges · embedModel: reads meaning
// visionModel + describeImages: optional local image descriptions
// claudeModel: which Claude model, when provider is 'claude'
const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
// What Organize may do beyond arranging (each on/off in Settings → AI and
// in the Organize panel):
//   connections  draw arrows for implications the arrangement doesn't show
//   importance   resize cards by how much they matter to the request
//   frames       a named frame + a summary note for each group (Canvas)
//   tags         suggest tags (written on Apply)
//   details      fill in missing title / author / date / medium (written on Apply)
// …and what it reads first:
//   readText     text in images and PDFs (macOS Vision, on this computer)
//   transcripts  audio and video speech (Whisper, on this computer)
//   describe     what's in each image (Ollama vision model, or Claude — billed)
const ORGANIZE_FEATURES = {
  connections: true,
  importance: false,
  frames: false,
  tags: false,
  details: false,
  readText: true,
  transcripts: false,
  describe: false,
};
const AI_DEFAULTS = {
  provider: 'local',
  model: 'qwen3:14b',
  embedModel: 'nomic-embed-text',
  visionModel: '',
  describeImages: false,
  webSearch: true,
  claudeModel: CLAUDE_MODELS[0],
};
const APPEARANCES = ['light', 'dark', 'system'];

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

async function readSettings() {
  let parsed = {};
  try {
    parsed = JSON.parse(await fs.readFile(settingsPath(), 'utf8'));
  } catch {
    // first launch, or an unreadable file — start empty
  }
  return {
    ...parsed,
    folders: Array.isArray(parsed.folders) ? parsed.folders : [],
    ai: { ...AI_DEFAULTS, ...(parsed.ai || {}), features: { ...ORGANIZE_FEATURES, ...(parsed.ai?.features || {}) } },
    appearance: APPEARANCES.includes(parsed.appearance) ? parsed.appearance : 'light',
  };
}

async function writeSettings(settings) {
  await fs.mkdir(path.dirname(settingsPath()), { recursive: true });
  await fs.writeFile(settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
}

// Every change to settings goes through here, one after another: each reads
// the file, changes it and writes it back, so two at once (ticking two
// sources quickly) would otherwise lose the first. change(settings) edits
// in place; its return value is passed back.
let pendingUpdate = Promise.resolve();
function updateSettings(change) {
  const run = pendingUpdate.then(async () => {
    const settings = await readSettings();
    const result = await change(settings);
    await writeSettings(settings);
    return result;
  });
  pendingUpdate = run.catch(() => {});
  return run;
}

// ---- AI settings -------------------------------------------------------------------
// The Ollama and Claude keys are encrypted with the OS keychain (safeStorage)
// and never handed to the renderer — it only learns whether each is saved.

async function readAiSettings() {
  const { ai } = await readSettings();
  return {
    provider: ai.provider, model: ai.model, embedModel: ai.embedModel, visionModel: ai.visionModel,
    describeImages: ai.describeImages, webSearch: ai.webSearch, hasKey: Boolean(ai.keyEncrypted),
    claudeModel: ai.claudeModel, hasClaudeKey: Boolean(ai.claudeKeyEncrypted),
    features: ai.features,
  };
}

function encrypt(text) {
  const buffer = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, 'utf8');
  return buffer.toString('base64');
}

function decrypt(stored) {
  if (!stored) return null;
  try {
    const buffer = Buffer.from(stored, 'base64');
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buffer) : buffer.toString('utf8');
  } catch {
    return null;
  }
}

async function readOllamaKey() {
  return decrypt((await readSettings()).ai.keyEncrypted);
}

async function readClaudeKey() {
  return decrypt((await readSettings()).ai.claudeKeyEncrypted);
}

// changes: any of { provider, model, embedModel, visionModel, describeImages,
// webSearch, key, claudeModel, claudeKey } — a key of '' removes that saved key.
async function saveAiSettings(changes) {
  await updateSettings((settings) => {
    if (changes.provider === 'local' || changes.provider === 'claude') settings.ai.provider = changes.provider;
    if (CLAUDE_MODELS.includes(changes.claudeModel)) settings.ai.claudeModel = changes.claudeModel;
    if (typeof changes.claudeKey === 'string') {
      const key = changes.claudeKey.trim();
      if (key) settings.ai.claudeKeyEncrypted = encrypt(key);
      else delete settings.ai.claudeKeyEncrypted;
    }
    if (typeof changes.model === 'string' && changes.model) settings.ai.model = changes.model;
    if (typeof changes.embedModel === 'string' && changes.embedModel) settings.ai.embedModel = changes.embedModel;
    if (typeof changes.visionModel === 'string') settings.ai.visionModel = changes.visionModel;
    if (typeof changes.describeImages === 'boolean') settings.ai.describeImages = changes.describeImages;
    if (typeof changes.webSearch === 'boolean') settings.ai.webSearch = changes.webSearch;
    // features: { name: boolean } — only known names.
    for (const [name, on] of Object.entries(changes.features || {})) {
      if (name in ORGANIZE_FEATURES && typeof on === 'boolean') settings.ai.features[name] = on;
    }
    if (typeof changes.key === 'string') {
      const key = changes.key.trim();
      if (key) settings.ai.keyEncrypted = encrypt(key);
      else delete settings.ai.keyEncrypted;
    }
  });
  return readAiSettings();
}

// ---- Browse source keys --------------------------------------------------------------
// Free keys some Browse sources need (Smithsonian: api.data.gov; Biodiversity
// Heritage Library). Encrypted like the AI keys; the renderer only learns
// which are saved.
const SOURCE_KEYS = ['smithsonian', 'bhl'];

async function readSourceKeys() {
  const { sourceKeys = {} } = await readSettings();
  return Object.fromEntries(SOURCE_KEYS.map((name) => [name, decrypt(sourceKeys[name])]).filter(([, v]) => v));
}

async function sourceKeyStatus() {
  const { sourceKeys = {} } = await readSettings();
  return Object.fromEntries(SOURCE_KEYS.map((name) => [name, Boolean(sourceKeys[name])]));
}

// value '' removes the key.
async function saveSourceKey(name, value) {
  if (!SOURCE_KEYS.includes(name)) return sourceKeyStatus();
  await updateSettings((settings) => {
    settings.sourceKeys ||= {};
    const key = String(value || '').trim();
    if (key) settings.sourceKeys[name] = encrypt(key);
    else delete settings.sourceKeys[name];
  });
  return sourceKeyStatus();
}

// ---- Browse sources switched off ------------------------------------------------------
// Entries are "category:Source name" (that source, in that Browse category),
// or a bare "Source name" from before — off in every category. Which is
// which, and changing them, is browse/index.js's job (it knows the catalog).

async function readDisabledSources() {
  const { disabledSources = [] } = await readSettings();
  return new Set(disabledSources);
}

// ---- Appearance --------------------------------------------------------------------

async function saveAppearance(appearance) {
  if (!APPEARANCES.includes(appearance)) return;
  await updateSettings((settings) => { settings.appearance = appearance; });
}

module.exports = {
  readSettings, writeSettings, updateSettings, readAiSettings, readOllamaKey, readClaudeKey, saveAiSettings, saveAppearance,
  readSourceKeys, sourceKeyStatus, saveSourceKey, readDisabledSources, CLAUDE_MODELS, ORGANIZE_FEATURES,
};
