// Draws a PDF's first page as an image (pdf.js), once — the result is cached
// in app data by the main process (electron/thumbs.js) and comes back on the
// file record as `thumb` next time. One PDF is drawn at a time, so a canvas
// full of them doesn't stall.
// The "legacy" build: the standard one needs JavaScript features newer than
// this Electron's Chromium (e.g. Uint8Array.toHex).
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';

// Copied next to the bundle by build.js.
GlobalWorkerOptions.workerSrc = 'dist/pdf.worker.min.mjs';

const THUMB_WIDTH = 800; // px — twice the card's 400px, for sharp displays

let queue = Promise.resolve();

// Where a PDF's bytes come from: its path on disk, or a linked item's URL.
function pdfSource(file) {
  return file.linked ? file.src : file.path;
}

async function draw(file) {
  const bytes = await window.habitat.pdfBytes(pdfSource(file));
  if (!bytes) return null;
  const task = getDocument({ data: bytes, isEvalSupported: false });
  const pdf = await task.promise;
  try {
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: THUMB_WIDTH / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const info = { pages: pdf.numPages, width: canvas.width, height: canvas.height };
    return window.habitat.saveThumb(pdfSource(file), canvas.toDataURL('image/png'), info);
  } finally {
    task.destroy();
  }
}

// → { thumb, pages, width, height } or null. Updates the file record too.
export function firstPage(file) {
  const run = queue.then(() => draw(file)).catch((error) => {
    console.warn('Couldn’t draw PDF first page:', error?.message || error);
    return null;
  });
  queue = run;
  return run.then((result) => {
    if (result) {
      file.thumb = result.thumb;
      file.technical.pages = String(result.pages);
    }
    return result;
  });
}
