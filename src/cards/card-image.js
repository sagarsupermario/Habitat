// The image a card (or any small preview — List rows, pop-ups) shows: a copy
// sized for the canvas, made once by the main process (electron/
// card-images.js), instead of the full file. Decoding a hundred 2000 px
// images for 400 px cards is what made zooming stutter. The opened view
// still shows the full file.
const requests = new Map(); // file id → Promise<{ src, width, height }>

// → { src, width, height }: the copy (or the original, when there's no
// copy), with the original's pixel size when known.
export function cardImageFor(file) {
  if (!requests.has(file.id)) {
    const source = file.linked ? file.src : file.path;
    requests.set(file.id, window.habitat.cardImage(source)
      .then((result) => result || { src: file.src })
      .catch(() => ({ src: file.src })));
  }
  return requests.get(file.id);
}

// Points `img` at the card-sized copy, decoded off the main thread.
export function showCardImage(img, file) {
  img.decoding = 'async';
  return cardImageFor(file).then((result) => {
    img.src = result.src;
    return result;
  });
}
