// Renderer entry point (bundled by build.js into dist/bundle.js).
//
// Module map:
//   state.js            the workspace (folders + files) as last read from disk
//   workspace.js        loads the workspace into state and onto the canvas
//   canvas.js           pan/zoom world, draggable cards, minimap
//   views/              Canvas (topics), 2×2 + Line (chart-view), List; index.js switches
//   view-menu.js        the view menu above the minimap
//   organize/           the magic wand (local AI arranging), its preview, and Settings (logo)
//   persist.js          every layout save; held back during an Organize preview
//   theme.js            light / dark / system appearance
//   linked.js           adding linked items (pasted links, Browse)
//   selection.js        which cards are selected; lasso.js draws the lasso
//   selection-bar.js    the bar over a selection (Tag, Move to…, Copy, Delete)
//   file-actions.js     Trash, Move to…, ⌘C / ⌘V, tags on several files
//   history.js          undo / redo (⌘Z, ⇧⌘Z)
//   save-menu.js        the Save button: save linked items, save / open canvas
//   browse-panel.js     Browse (globe): search online collections (electron/browse/)
//   links.js / pdf.js   link previews; PDF first-page images
//   cards.js            one card builder per file type
//   media.js            audio/video controls
//   focus.js            the enlarged view + editable metadata side panel
//   editor.js           TipTap markdown editor + format toolbar
//   panel.js            the anchored dropdown shared by Add and Workspace
//   add-panel.js        the Add panel
//   workspace-panel.js  the Workspace panel (folders + Are.na import)
//   search.js           the search bar
//   filters.js          filter state + matching; filter-panel.js is its dropdown
//   toast.js            bottom-left pop-ups
//   toolbar.js          the buttons around the canvas
//   metadata.js / file-types.js / util.js  shared helpers
import './ui/theme.js'; // first: applies light/dark before anything paints
import { renderControls, renderTopRowButtons } from './ui/toolbar.js';
import { loadWorkspace } from './data/workspace.js';
import { initCanvas } from './canvas.js';
import './data/linked.js'; // ⌘V a web address onto the canvas
import './selection/file-actions.js'; // Delete, ⌘C, ⌘A, Escape on the selection
import './selection/selection-bar.js';

document.addEventListener('DOMContentLoaded', () => {
  initCanvas();
  renderControls();
  renderTopRowButtons();
  loadWorkspace();
});
