// Light / dark / system for the native parts of the window (dialogs, scroll
// bars, the colour behind the page before it paints).
const { nativeTheme } = require('electron');

// Canvas colour per theme (--color-canvas-bg), so the window never flashes
// the wrong colour before the page paints.
const CANVAS_BG = { light: '#F2F2F2', dark: '#161616' };

// 'system' follows macOS. → whether the window is now dark
function applyAppearance(appearance, win) {
  nativeTheme.themeSource = appearance;
  const dark = appearance === 'dark' || (appearance === 'system' && nativeTheme.shouldUseDarkColors);
  win?.setBackgroundColor(dark ? CANVAS_BG.dark : CANVAS_BG.light);
  return dark;
}

module.exports = { applyAppearance, CANVAS_BG };
