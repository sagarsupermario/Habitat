// Organize: AI status and settings, model downloads, a run (one at a time,
// Stop aborts it), and transcripts for audio and video.
const ai = require('../ai');
const settings = require('../settings');
const { sendTo } = require('./dialogs');

// handle(channel, listener): registers one IPC call (main.js passes the
// guarded one from security.js).
function register(handle) {
  handle('habitat:aiStatus', () => ai.status());
  handle('habitat:saveAiSettings', (_event, changes) => settings.saveAiSettings(changes || {}));

  handle('habitat:pullModel', async (event, name) => {
    try {
      await ai.pullModel(name, (progress) => sendTo(event, 'habitat:pullProgress', progress));
      return { status: 'ok' };
    } catch (error) {
      return { status: 'error', message: error instanceof ai.AiError ? error.message : 'Download failed' };
    }
  });

  let organizeRun = null;

  // → { status: 'ok', plan } | { status: 'error', message } | { status: 'canceled' }
  handle('habitat:organize', async (event, request) => {
    organizeRun?.abort();
    organizeRun = new AbortController();
    const { signal } = organizeRun;
    try {
      const plan = await ai.organize(request || {}, {
        signal,
        onStep: (text) => sendTo(event, 'habitat:organizeStep', text),
      });
      return { status: 'ok', plan };
    } catch (error) {
      if (error.name === 'AbortError') return { status: 'canceled' };
      console.error('organize failed', error);
      return { status: 'error', message: error instanceof ai.AiError ? error.message : 'Something went wrong talking to the model' };
    }
  });

  handle('habitat:cancelOrganize', () => organizeRun?.abort());

  // Transcripts: which files still need one, then one file's 16 kHz samples
  // (decoded by the page) → its transcript. Model download progress arrives as
  // Organize steps.
  handle('habitat:untranscribed', (_event, paths) => ai.untranscribed(Array.isArray(paths) ? paths : []));
  handle('habitat:transcribe', async (event, filePath, pcm) => {
    try {
      return await ai.transcribeFile(filePath, pcm, (text) => sendTo(event, 'habitat:organizeStep', text));
    } catch (error) {
      console.error('transcribe failed', error);
      return '';
    }
  });
}

module.exports = { register };
