// Search: an inline-expanding bar (not a dropdown/panel). Collapsed, it's a
// plain 32x32 icon button matching the rest of the toolbar; clicking grows it
// into a white search field. Results appear in a small rounded window 12px
// below it — each like a small List view row: a preview tile, the title (with
// the matched part darkened) and author · date. Matches titles, filenames
// and authors.
import { el, createIcon } from './util.js';
import { state } from '../data/state.js';
import { zoomToCard } from '../canvas.js';
import { displayTitle, authorAndDate, authorName } from '../data/metadata.js';
import { buildPreview } from '../views/list-view.js';

// Text with the first match of `query` darkened.
function highlighted(text, query) {
  const span = el('span');
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (!query || at < 0) {
    span.textContent = text;
    return span;
  }
  span.append(text.slice(0, at), el('span', 'search-results__match', text.slice(at, at + query.length)), text.slice(at + query.length));
  return span;
}

export function setupSearchBar(container) {
  const bar = el('div', 'search-bar');
  bar.appendChild(createIcon('search', 'search-bar__icon'));
  const input = el('input', 'search-bar__input');
  input.type = 'text';
  input.placeholder = 'Search files…';
  bar.appendChild(input);
  container.appendChild(bar);

  const results = el('div', 'search-results');
  results.hidden = true;
  document.body.appendChild(results);

  function collapse() {
    bar.classList.remove('is-expanded');
    input.value = '';
    results.hidden = true;
    results.innerHTML = '';
    document.removeEventListener('mousedown', onOutsideClick);
    document.removeEventListener('keydown', onKeydown);
  }

  function onOutsideClick(event) {
    if (!bar.contains(event.target) && !results.contains(event.target)) collapse();
  }
  function onKeydown(event) {
    if (event.key === 'Escape') collapse();
  }

  function expand() {
    bar.classList.add('is-expanded');
    input.focus();
    document.addEventListener('mousedown', onOutsideClick);
    document.addEventListener('keydown', onKeydown);
  }

  bar.addEventListener('click', () => {
    if (!bar.classList.contains('is-expanded')) expand();
  });

  // Right-aligned with the bar (which sits at the window's right edge), so a
  // window wider than the bar grows leftward.
  function positionResults() {
    const rect = bar.getBoundingClientRect();
    results.style.top = `${rect.bottom + 12}px`;
    results.style.right = `${window.innerWidth - rect.right}px`;
  }

  function renderResults(query) {
    results.innerHTML = '';
    const lower = query.toLowerCase();
    const matches = query
      ? state.workspace.files.filter((file) => [displayTitle(file), file.filename, authorName(file.metadata)]
        .some((text) => text.toLowerCase().includes(lower)))
      : [];
    if (matches.length === 0) {
      results.hidden = true;
      return;
    }

    positionResults();
    results.hidden = false;
    matches.forEach((file) => {
      const row = el('button', 'search-results__row');
      row.type = 'button';
      row.appendChild(buildPreview(file));
      const text = el('span', 'search-results__text');
      const title = el('span', 'search-results__title');
      title.appendChild(highlighted(displayTitle(file), query));
      text.appendChild(title);
      const meta = authorAndDate(file);
      if (meta) {
        const line = el('span', 'search-results__meta');
        line.appendChild(highlighted(meta, query));
        text.appendChild(line);
      }
      row.appendChild(text);
      row.addEventListener('click', () => {
        zoomToCard(file.id);
        collapse();
      });
      results.appendChild(row);
    });
  }

  input.addEventListener('input', () => renderResults(input.value.trim()));
}
