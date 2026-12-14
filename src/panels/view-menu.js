// The view menu: opens just above the minimap when it's clicked. Lists the
// views (icon, name, ⌘ shortcut, a check on the current one) and, in 2×2 or
// Line, "Reset positions". Closes on a pick, an outside click, or Escape.
import { el, createIcon } from '../ui/util.js';
import { VIEWS, activeView, switchView } from '../views/index.js';

let menu = null;

function close() {
  if (!menu) return;
  menu.remove();
  menu = null;
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onKeydown);
}

function onOutside(event) {
  if (menu && !menu.contains(event.target) && !event.target.closest('#minimap')) close();
}

function onKeydown(event) {
  if (event.key === 'Escape') close();
}

function menuRow({ icon, label, hint, checked, onPick, className = '' }) {
  const row = el('button', `view-menu__row ${className}`.trim());
  row.type = 'button';
  row.appendChild(createIcon(icon || '', 'view-menu__icon'));
  row.appendChild(el('span', 'view-menu__label', label));
  if (hint) row.appendChild(el('span', 'view-menu__hint ui-label', hint));
  row.appendChild(createIcon(checked ? 'check' : '', 'view-menu__check'));
  row.addEventListener('click', () => {
    close();
    onPick();
  });
  return row;
}

export function toggleViewMenu() {
  if (menu) { close(); return; }
  menu = el('div', 'view-menu');
  const current = activeView();
  for (const view of VIEWS) {
    menu.appendChild(menuRow({
      icon: view.icon,
      label: view.label,
      hint: `⌘${view.shortcut}`,
      checked: view.id === current.id,
      onPick: () => switchView(view.id),
    }));
  }
  if (current.resetPositions) {
    menu.appendChild(el('div', 'view-menu__divider'));
    menu.appendChild(menuRow({
      label: 'Reset positions',
      className: 'view-menu__row--secondary',
      onPick: () => current.resetPositions(),
    }));
  }
  document.body.appendChild(menu);
  requestAnimationFrame(() => menu?.classList.add('is-open'));
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKeydown);
}
