// The buttons around the canvas edges — config-driven, so adding a button is
// one entry in CONTROL_BUTTONS (plus its `onClick`, once it does something).
//   top-left column: logo + Workspace + Browse on the first row, the rest beneath
//   top-center: Add
//   top-right: Search, then Filter
//   bottom-left: Organize (views are switched from the minimap, bottom right)
import { el, createIcon } from './util.js';
import { toggleAnchoredPanel } from '../panels/panel.js';
import { buildAddPanel } from '../panels/add-panel.js';
import { buildWorkspacePanel } from '../panels/workspace-panel.js';
import { setupSearchBar } from './search.js';
import { buildFilterPanel } from '../panels/filter-panel.js';
import { buildOrganizePanel } from '../organize/organize-panel.js';
import { buildSettingsPanel } from '../organize/settings-panel.js';
import { buildBrowsePanel } from '../panels/browse-panel.js';

const CONTROL_BUTTONS = [
  // `topRow` buttons share the first row (logo, then Workspace, then Browse).
  {
    id: 'logo',
    isLogo: true,
    label: 'Settings',
    topRow: true,
    onClick: (button) => toggleAnchoredPanel(button, buildSettingsPanel),
  },
  {
    id: 'workspace',
    icon: 'folder_open',
    label: 'Workspace',
    topRow: true,
    onClick: (button) => toggleAnchoredPanel(button, buildWorkspacePanel),
  },
  {
    id: 'browse',
    icon: 'travel_explore',
    label: 'Browse collections',
    topRow: true,
    onClick: (button) => toggleAnchoredPanel(button, buildBrowsePanel),
  },
  {
    id: 'organize',
    icon: 'wand_stars',
    label: 'Organize',
    bottomLeft: true,
    onClick: (button) => toggleAnchoredPanel(button, buildOrganizePanel),
  },
];

function createControlButton(config) {
  const button = el('button', 'icon-button');
  button.type = 'button';
  button.id = `btn-${config.id}`;
  button.setAttribute('aria-label', config.label);

  if (config.isLogo) {
    button.classList.add('icon-button--logo');
  } else {
    button.appendChild(createIcon(config.icon));
  }
  if (config.onClick) button.addEventListener('click', () => config.onClick(button));
  return button;
}

export function renderControls() {
  const container = document.getElementById('controls');
  const topRow = el('div', 'controls-row');
  container.appendChild(topRow);
  const bottomLeft = document.getElementById('bottom-left-controls');
  CONTROL_BUTTONS.forEach((config) => {
    const place = config.topRow ? topRow : (config.bottomLeft ? bottomLeft : container);
    place.appendChild(createControlButton(config));
  });
}

export function renderTopRowButtons() {
  document.getElementById('top-center-controls').appendChild(createControlButton({
    id: 'add-file',
    icon: 'add',
    label: 'Add file',
    onClick: (button) => toggleAnchoredPanel(button, buildAddPanel),
  }));

  const topRight = document.getElementById('top-right-controls');
  setupSearchBar(topRight);
  // Far right, with Search to its left — so Search can grow leftward when
  // expanded without pushing Filter around.
  topRight.appendChild(createControlButton({
    id: 'filter',
    icon: 'filter_list',
    label: 'Filter',
    onClick: (button) => toggleAnchoredPanel(button, buildFilterPanel),
  }));
}
