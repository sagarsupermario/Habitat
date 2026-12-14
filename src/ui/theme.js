// Light / dark appearance. The preference ('light' | 'dark' | 'system') is
// saved in app settings; the main process passes it to the page as
// ?appearance=…, read here before the first paint. 'system' follows macOS
// and keeps following it while the app is open.
//
// All the CSS needs is <html data-theme="light|dark"> — see the dark theme
// block at the top of styles/.
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
let preference = new URLSearchParams(window.location.search).get('appearance') || 'light';

function apply() {
  const dark = preference === 'dark' || (preference === 'system' && systemDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

systemDark.addEventListener('change', () => {
  if (preference === 'system') apply();
});

export function getAppearance() {
  return preference;
}

export function setAppearance(next) {
  preference = next;
  apply();
  window.habitat.setAppearance(next);
}

apply();
