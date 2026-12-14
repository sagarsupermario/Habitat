// Loading the workspace into state + canvas, and the "N files added" pop-up
// shown after adding a folder or importing an Are.na channel.
import { state } from './state.js';
import { renderCanvas } from '../canvas.js';
import { showBatchToast } from '../ui/toast.js';
import { pluralize } from '../ui/util.js';
import { pruneFilters, updateFilterButton } from './filters.js';
import { resetLayoutBaseline, resetMetadataBaseline } from './history.js';
import { pruneSelection } from '../selection/selection.js';

// Re-reads every workspace folder from disk (on launch, after add/remove,
// and from the Refresh button) and redraws the canvas.
export async function loadWorkspace() {
  const [workspace, layout] = await Promise.all([window.habitat.getWorkspace(), window.habitat.getLayout()]);
  state.workspace = workspace;
  state.layout = layout;
  resetLayoutBaseline();
  resetMetadataBaseline();
  pruneSelection();
  pruneFilters();
  updateFilterButton();
  renderCanvas();
  return state.workspace;
}

// `files` must already be in grid order — the preview shows the first two.
// `skipped` adds e.g. "6 skipped" next to the folder/channel name when > 0.
// `count`/`verb` cover a re-import that only refreshed metadata ("8 files updated").
export function announceBatch({ files, sourceName, skipped = 0, count = files.length, verb = 'added' }) {
  if (count === 0) {
    showBatchToast({ files: [], title: `No supported files found in ${sourceName}` });
    return;
  }
  const detail = [sourceName, skipped > 0 ? `${skipped} skipped` : ''].filter(Boolean).join(' · ');
  showBatchToast({ files, title: `${pluralize(count, 'file')} ${verb}`, detail });
}
