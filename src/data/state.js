// The renderer's single source of truth: whatever the main process last
// returned from scanning the workspace (see electron/workspace.js). Nothing
// else holds file lists — cards, search, links and toasts all read from here.
export const state = {
  workspace: {
    folders: [], // [{ path, name, exists, fileCount, skipped }]
    files: [], // file records, in folder + name order (see electron/files.js buildFileRecord)
  },
  // While an Organize preview is showing: { [filePath]: reason } — shown in
  // card captions and List rows. null otherwise (see organize/preview.js).
  previewReasons: null,
  // Checked filter values, per category — { [categoryKey]: Set<value> }.
  // Session-only (see filters.js).
  filters: {},
  // The Filter panel's date slider: { from, to } in decimal years, or null.
  dateRange: null,
  // How the canvas is arranged, from electron/layout.js (see the shape there).
  layout: {
    positions: {}, // Canvas view: { [filePath]: { x, y } } in world coordinates
    currentView: 'canvas',
    cameras: {}, // { [viewId]: { x, y, zoom } }
    topics: [],
    boards: {},
    list: { initialized: false, groups: [] },
    annotations: { notes: [], arrows: [], strokes: [], frames: [] }, // see annotations/
    comments: {}, // { [filePath]: [{ id, x, y, text }] } — pins on the open file
    sizes: {}, // { [filePath]: { w, h } } — a card's size, set from its corner (world px)
    colors: {}, // { [filePath]: palette name } — a card colour picked from the selection bar
  },
};
