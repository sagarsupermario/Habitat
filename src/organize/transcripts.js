// Transcripts for Organize: before a run, each audio or video file not yet
// transcribed is decoded here — the page can play (so decode) anything it
// shows — to 16 kHz mono samples, which the main process turns into text
// with Whisper (electron/ai/reading.js) and caches. Only the first
// MAX_SECONDS are used.
const SAMPLE_RATE = 16000;
const MAX_SECONDS = 600;

async function decode(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Couldn’t load (${res.status})`);
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE); // decodes straight to 16 kHz
  const buffer = await context.decodeAudioData(await res.arrayBuffer());
  const length = Math.min(buffer.length, SAMPLE_RATE * MAX_SECONDS);
  const mono = new Float32Array(length);
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const channel = buffer.getChannelData(c);
    for (let i = 0; i < length; i += 1) mono[i] += channel[i] / buffer.numberOfChannels;
  }
  return mono;
}

// files: the run's files. onStep(text) reports progress; isCancelled() stops early.
export async function ensureTranscripts(files, { onStep, isCancelled }) {
  const media = files.filter((f) => f.type === 'audio' || f.type === 'video');
  if (!media.length) return;
  const todo = await window.habitat.untranscribed(media.map((f) => f.path));
  for (const [i, { path, src }] of todo.entries()) {
    if (isCancelled()) return;
    onStep(`Transcribing audio and video (${i + 1} of ${todo.length})`);
    try {
      await window.habitat.transcribe(path, await decode(src));
    } catch (error) {
      console.warn('Could not transcribe', path, error); // e.g. a video without sound
      await window.habitat.transcribe(path, new Float32Array(0)); // remembered: nothing to read
    }
  }
}
