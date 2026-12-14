// Media controls shared by video and audio: play/pause, an "elapsed / total"
// time readout and an optional playback bar. (No volume control — the
// computer's own volume applies.)
import { el, createIconButton, attachScrubbing, formatTime, generateWaveform } from '../ui/util.js';

// Video's controls float over the bottom of the picture on a transparent
// background. compact (the small canvas card): just play/pause and the time;
// the focused view adds the playback bar.
export function createVideoControls(video, { compact = false } = {}) {
  const controls = createMediaControls(video, {
    withScrubber: !compact,
    showTotalTime: true,
  });
  controls.classList.add('media-controls--overlay');
  return controls;
}

// showTotalTime: shows "elapsed / total" (0:01 / 0:25) in a lighter tone
// instead of a remaining-time countdown (audio and video both use it).
function createMediaControls(mediaEl, { withScrubber, showTotalTime = false }) {
  const row = el('div', 'media-controls');

  const playButton = createIconButton('media-control-button media-play-button', 'play_arrow', 'Play');
  row.appendChild(playButton);

  const time = el('span', showTotalTime ? 'media-time media-time--light' : 'media-time', showTotalTime ? '0:00 / 0:00' : '0:00');
  row.appendChild(time);

  if (withScrubber) {
    const scrubber = el('div', 'media-scrubber');
    const fill = el('div', 'media-scrubber__fill');
    const thumb = el('div', 'media-scrubber__thumb');
    scrubber.appendChild(fill);
    scrubber.appendChild(thumb);
    row.appendChild(scrubber);

    attachScrubbing(scrubber, (ratio) => {
      if (Number.isFinite(mediaEl.duration)) mediaEl.currentTime = ratio * mediaEl.duration;
    });
    mediaEl.addEventListener('timeupdate', () => {
      if (Number.isFinite(mediaEl.duration)) {
        const percent = (mediaEl.currentTime / mediaEl.duration) * 100;
        fill.style.width = `${percent}%`;
        thumb.style.left = `${percent}%`;
      }
    });
  }

  playButton.addEventListener('click', (event) => {
    event.stopPropagation();
    if (mediaEl.paused) mediaEl.play(); else mediaEl.pause();
  });
  mediaEl.addEventListener('play', () => { playButton.querySelector('.material-symbols-rounded').textContent = 'pause'; });
  mediaEl.addEventListener('pause', () => { playButton.querySelector('.material-symbols-rounded').textContent = 'play_arrow'; });
  const updateTime = () => {
    time.textContent = showTotalTime
      ? `${formatTime(mediaEl.currentTime)} / ${formatTime(mediaEl.duration)}`
      : formatTime(mediaEl.duration - mediaEl.currentTime || 0);
  };
  mediaEl.addEventListener('timeupdate', updateTime);
  if (showTotalTime) {
    // Total length isn't known until metadata loads — show it as soon as it is,
    // rather than waiting for playback to start.
    mediaEl.addEventListener('loadedmetadata', updateTime);
    mediaEl.addEventListener('durationchange', updateTime);
  }

  return row;
}

const MAX_WAVEFORM_BARS = 400;

// ---- The real waveform -----------------------------------------------------------------
// Each audio file is decoded once (at a low sample rate — only its loudness
// over time matters) into PEAK_COUNT peaks, 0–1. Cached in memory and in
// localStorage by path + size, so it's only ever worked out once per file.
// Decoding runs one file at a time. If it can't be read (e.g. a remote file
// that refuses), the card keeps a stand-in shape.
const PEAK_COUNT = 800;
const PEAK_SAMPLE_RATE = 8000;
const peakCache = new Map();
let decodeQueue = Promise.resolve();

const peakKey = (file) => `habitat.peaks.${file.path}|${file.technical?.size || ''}`;

function storedPeaks(file) {
  try {
    const saved = localStorage.getItem(peakKey(file));
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

async function decodePeaks(file) {
  const res = await fetch(file.src);
  if (!res.ok) throw new Error(`Couldn’t load (${res.status})`);
  const buffer = await new OfflineAudioContext(1, 1, PEAK_SAMPLE_RATE).decodeAudioData(await res.arrayBuffer());
  const data = buffer.getChannelData(0);
  const size = Math.max(1, Math.floor(data.length / PEAK_COUNT));
  const peaks = [];
  for (let i = 0; i < PEAK_COUNT; i += 1) {
    let peak = 0;
    for (let j = i * size; j < Math.min(data.length, (i + 1) * size); j += 1) peak = Math.max(peak, Math.abs(data[j]));
    peaks.push(peak);
  }
  const loudest = Math.max(...peaks) || 1;
  return peaks.map((p) => Math.round((p / loudest) * 1000) / 1000);
}

// → Promise of the file's peaks (or null when it can't be read).
function waveformPeaks(file) {
  if (peakCache.has(file.path)) return peakCache.get(file.path);
  const saved = storedPeaks(file);
  const result = saved ? Promise.resolve(saved) : (decodeQueue = decodeQueue.then(() => decodePeaks(file)).then((peaks) => {
    try { localStorage.setItem(peakKey(file), JSON.stringify(peaks)); } catch { /* storage full or off: memory only */ }
    return peaks;
  }).catch(() => null));
  peakCache.set(file.path, result);
  return result;
}

// The peaks squeezed (or stretched) to `count` bars: each bar shows the
// loudest moment in its stretch. Never quite flat, so silence still reads as bars.
const MIN_BAR_HEIGHT = 0.08;
function barHeights(peaks, count) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const from = Math.floor((i * peaks.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / count));
    let peak = 0;
    for (let j = from; j < to; j += 1) peak = Math.max(peak, peaks[j]);
    out.push(MIN_BAR_HEIGHT + peak * (1 - MIN_BAR_HEIGHT));
  }
  return out;
}

// Shared between the collapsed card and the focused view: waveform + controls.
// Expanded (focused) makes the waveform taller and draggable to seek.
export function buildAudioBody(file, { expanded } = {}) {
  const audio = document.createElement('audio');
  audio.src = file.src;
  audio.preload = 'metadata';
  // Duration only exists once the browser has read the file — recorded on the
  // record so the side panel's File info can show it.
  audio.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(audio.duration)) file.technical.duration = formatTime(audio.duration);
  });

  const fragment = document.createDocumentFragment();

  // The file's real waveform, fitted to the card: bars keep one width and gap
  // (styles/), as many as the width holds, and the whole recording is
  // squeezed into them — re-fitted whenever the card is resized. Until the
  // file has been read, a stand-in shape is shown.
  const waveform = el('div', expanded ? 'audio-waveform audio-waveform--expanded' : 'audio-waveform');
  let peaks = generateWaveform(file.id, MAX_WAVEFORM_BARS); // stand-in
  let barEls = [];
  const fitBars = (force = false) => {
    const style = getComputedStyle(waveform);
    const room = waveform.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const barWidth = parseFloat(style.getPropertyValue('--waveform-bar-width')) || 4;
    const gap = parseFloat(style.columnGap) || 0;
    const count = Math.max(1, Math.min(MAX_WAVEFORM_BARS, Math.floor((room + gap) / (barWidth + gap))));
    if (count === barEls.length && !force) return;
    while (barEls.length > count) barEls.pop().remove();
    while (barEls.length < count) {
      const bar = el('div', 'audio-waveform__bar');
      waveform.appendChild(bar);
      barEls.push(bar);
    }
    barHeights(peaks, count).forEach((height, i) => { barEls[i].style.height = `${height * 100}%`; });
    showPlayed();
  };
  new ResizeObserver(() => fitBars()).observe(waveform);
  waveformPeaks(file).then((real) => {
    if (!real) return;
    peaks = real;
    fitBars(true);
  });
  // Seeking by dragging along the waveform only in the focused view — on the
  // canvas, dragging an audio card moves the card.
  if (expanded) {
    attachScrubbing(waveform, (ratio) => {
      if (Number.isFinite(audio.duration)) audio.currentTime = ratio * audio.duration;
    });
  }
  function showPlayed() {
    if (!Number.isFinite(audio.duration)) return;
    const playedCount = Math.round((audio.currentTime / audio.duration) * barEls.length);
    barEls.forEach((bar, i) => bar.classList.toggle('audio-waveform__bar--played', i < playedCount));
  }
  audio.addEventListener('timeupdate', showPlayed);

  fragment.appendChild(waveform);
  fragment.appendChild(createMediaControls(audio, { withScrubber: false, showTotalTime: true }));
  return fragment;
}
