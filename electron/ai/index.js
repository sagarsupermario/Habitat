// Organize's entry points for the main process. Two pipelines, chosen in
// Settings → AI: local models through Ollama (organize.js) or Claude
// (organize-claude.js); both return the same plan for the preview.
const { loadWorkspace } = require('../workspace');
const { getLayout } = require('../layout');
const { readSettings, readOllamaKey, readClaudeKey } = require('../settings');
const { AiError, listModels, pullModel } = require('./ollama');
const { organize: runOrganize } = require('./organize');
const { organizeWithClaude } = require('./organize-claude');
const { readTexts, hasTranscript, transcribe } = require('./reading');

// Installed models and what each can do, plus Organize's settings.
async function status() {
  const settings = (await readSettings()).ai;
  const base = {
    provider: settings.provider,
    claudeModel: settings.claudeModel,
    hasClaudeKey: Boolean(settings.claudeKeyEncrypted),
    model: settings.model,
    embedModel: settings.embedModel,
    visionModel: settings.visionModel,
    describeImages: settings.describeImages,
    webSearch: settings.webSearch,
    hasKey: Boolean(settings.keyEncrypted),
    features: settings.features,
  };
  try {
    return { running: true, models: await listModels(), settings: base };
  } catch {
    return { running: false, models: [], settings: base };
  }
}

// The files a run covers: all of them, or just the selected ones (fileIds).
function scope(files, fileIds) {
  if (!Array.isArray(fileIds) || !fileIds.length) return files;
  const wanted = new Set(fileIds);
  return files.filter((f) => wanted.has(f.id));
}

// What to read and add, from Settings → AI → features.
function options(settings) {
  const f = settings.features || {};
  return {
    read: { text: f.readText, transcripts: f.transcripts, descriptions: f.describe && settings.provider === 'claude' },
    extras: { connections: f.connections, importance: f.importance, frames: f.frames, tags: f.tags, details: f.details },
  };
}

// onStep(text) reports progress. → plan
async function organize({ prompt, arrangeAs, fileIds }, { onStep, signal }) {
  const settings = (await readSettings()).ai;
  const { read, extras } = options(settings);
  const load = async () => {
    const [workspace, { annotations }] = await Promise.all([loadWorkspace(), getLayout()]);
    const files = scope(workspace.files, fileIds);
    if (read.text) await readTexts(files, { onStep, signal });
    return { files, annotations, partial: files.length < workspace.files.length };
  };

  if (settings.provider === 'claude') {
    const claudeKey = await readClaudeKey();
    if (!claudeKey) throw new AiError('Add your Claude API key in Settings → AI');
    const { files, annotations, partial } = await load();
    return organizeWithClaude({ files, annotations, partial, read, extras, prompt, arrangeAs, settings, claudeKey, onStep, signal });
  }
  const models = await listModels().catch(() => { throw new AiError('Ollama isn’t running — open the Ollama app (ollama.com)'); });
  const installed = new Set(models.map((m) => m.name));
  if (!installed.has(settings.model)) throw new AiError(`The model ${settings.model} isn’t downloaded — see Settings`);
  if (!installed.has(settings.embedModel) && !installed.has(`${settings.embedModel}:latest`)) {
    throw new AiError(`Organize needs ${settings.embedModel} for reading meaning — download it in Settings`);
  }
  const { files, annotations, partial } = await load();
  const researchKey = settings.webSearch ? await readOllamaKey() : null;
  // Local image descriptions: the vision model, when "describe" is on.
  const local = { ...settings, describeImages: Boolean(settings.features?.describe && settings.visionModel) };
  return runOrganize({ files, annotations, partial, read, extras, prompt, arrangeAs, settings: local, researchKey, onStep, signal });
}

// ---- Transcripts (the page decodes the audio; see src/organize/transcripts.js) ----------

// paths → the audio / video files among them still to transcribe.
async function untranscribed(paths) {
  const wanted = new Set(paths);
  const files = (await loadWorkspace()).files.filter((f) => wanted.has(f.path) && (f.type === 'audio' || f.type === 'video'));
  const out = [];
  for (const f of files) if (!(await hasTranscript(f))) out.push({ path: f.path, src: f.src });
  return out;
}

async function transcribeFile(filePath, pcm, onProgress) {
  const file = (await loadWorkspace()).files.find((f) => f.path === filePath);
  if (!file || !(pcm instanceof Float32Array)) return '';
  return transcribe(file, pcm, onProgress);
}

module.exports = { status, pullModel, organize, untranscribed, transcribeFile, AiError };
