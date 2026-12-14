// YouTube and Vimeo links play inside Habitat: their card shows a play mark,
// and the open view shows the site's own player (an iframe). Everything else
// stays a plain link. (The main process gives these players a referrer they
// accept — see electron/main.js.)

// → the player address for a link, or null if it isn't a video we can play.
export function embedUrlFor(link) {
  let url;
  try { url = new URL(link); } catch { return null; }
  const host = url.hostname.replace(/^www\.|^m\./, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.slice(1);
  else if (host === 'youtube.com') id = url.searchParams.get('v') || (/^\/(shorts|embed|live)\/([\w-]+)/.exec(url.pathname) || [])[2];
  if (id) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?rel=0&modestbranding=1`;
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const vimeo = (/(\d{6,})/.exec(url.pathname) || [])[1];
    if (vimeo) return `https://player.vimeo.com/video/${vimeo}?dnt=1`;
  }
  return null;
}
