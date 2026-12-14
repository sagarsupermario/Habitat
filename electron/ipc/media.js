// Images sized for the canvas (card-images.js): a workspace image, or a
// linked item's web image — nothing else.
const files = require('../files');
const workspace = require('../workspace');
const links = require('../links');
const { cardImage } = require('../card-images');

// handle(channel, listener): registers one IPC call (main.js passes the
// guarded one from security.js).
function register(handle) {
  // → { src, width, height } | null (then the card shows the original)
  handle('habitat:cardImage', async (_event, source) => {
    if (typeof source !== 'string') return null;
    if (links.isWebUrl(source)) return cardImage(source);
    if (files.typeForPath(source) !== 'image' || !(await workspace.containingFolder(source))) return null;
    return cardImage(source);
  });
}

module.exports = { register };
