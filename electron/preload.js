const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Minimal, explicit bridge — the renderer never gets raw Node/IPC access,
// only these named calls. Each one matches an ipcMain.handle in main.js.
contextBridge.exposeInMainWorld('habitat', {
  // Workspace
  getWorkspace: () => ipcRenderer.invoke('habitat:getWorkspace'),
  addFolder: () => ipcRenderer.invoke('habitat:addFolder'),
  removeFolder: (folderPath) => ipcRenderer.invoke('habitat:removeFolder', folderPath),

  // Canvas layout
  getLayout: () => ipcRenderer.invoke('habitat:getLayout'),
  savePositions: (positions) => ipcRenderer.invoke('habitat:savePositions', positions),
  // Saves whole top-level parts: currentView, cameras, topics, boards, list.
  saveLayoutParts: (parts) => ipcRenderer.invoke('habitat:saveLayoutParts', parts),

  // Files
  updateMetadata: (filePath, metadata) => ipcRenderer.invoke('habitat:updateMetadata', filePath, metadata),
  saveNote: (filePath, markdown) => ipcRenderer.invoke('habitat:saveNote', filePath, markdown),
  openExternal: (url) => ipcRenderer.invoke('habitat:openExternal', url),
  openFile: (filePath) => ipcRenderer.invoke('habitat:openFile', filePath),

  // Trash / Move to… / clipboard. Each trash or move returns a token that
  // undoes it (restoreTrashed, moveBack) — see electron/file-ops.js.
  trashFiles: (paths) => ipcRenderer.invoke('habitat:trashFiles', paths),
  restoreTrashed: (token) => ipcRenderer.invoke('habitat:restoreTrashed', token),
  moveFiles: (paths) => ipcRenderer.invoke('habitat:moveFiles', paths),
  moveBack: (token) => ipcRenderer.invoke('habitat:moveBack', token),
  moveAgain: (token) => ipcRenderer.invoke('habitat:moveAgain', token),
  copyFiles: (paths) => ipcRenderer.invoke('habitat:copyFiles', paths),
  pasteFiles: () => ipcRenderer.invoke('habitat:pasteFiles'),
  paste: () => ipcRenderer.invoke('habitat:paste'),

  // Links, PDFs, linked items
  linkPreview: (url, options) => ipcRenderer.invoke('habitat:linkPreview', url, options),
  pdfBytes: (source) => ipcRenderer.invoke('habitat:pdfBytes', source),
  // An image sized for a card (made once, cached) → { src, width, height } | null.
  cardImage: (source) => ipcRenderer.invoke('habitat:cardImage', source),
  saveThumb: (source, dataUrl, info) => ipcRenderer.invoke('habitat:saveThumb', source, dataUrl, info),
  addLinked: (items) => ipcRenderer.invoke('habitat:addLinked', items),
  removeLinked: (ids) => ipcRenderer.invoke('habitat:removeLinked', ids),
  linkedFolders: () => ipcRenderer.invoke('habitat:linkedFolders'),
  pickFolder: (title) => ipcRenderer.invoke('habitat:pickFolder', title),
  saveLinked: (entries) => ipcRenderer.invoke('habitat:saveLinked', entries),

  // Browse
  browseCatalog: () => ipcRenderer.invoke('habitat:browseCatalog'),
  // Keys for Browse sources go in once and never come back out — status says which are saved.
  sourceKeyStatus: () => ipcRenderer.invoke('habitat:sourceKeyStatus'),
  saveSourceKey: (name, value) => ipcRenderer.invoke('habitat:saveSourceKey', name, value),
  // Sources switched on/off per category (Settings → Sources); off ones leave Browse.
  sourceSwitches: () => ipcRenderer.invoke('habitat:sourceSwitches'),
  setSourceEnabled: (categoryId, name, on) => ipcRenderer.invoke('habitat:setSourceEnabled', categoryId, name, on),
  browseSearch: (params) => ipcRenderer.invoke('habitat:browseSearch', params),
  browseResolve: (keys) => ipcRenderer.invoke('habitat:browseResolve', keys),

  // Canvas files
  saveCanvas: (renderedLayout) => ipcRenderer.invoke('habitat:saveCanvas', renderedLayout),
  openCanvas: () => ipcRenderer.invoke('habitat:openCanvas'),

  revealInFinder: (filePath) => ipcRenderer.invoke('habitat:revealInFinder', filePath),
  addFile: (payload) => ipcRenderer.invoke('habitat:addFile', payload),
  pickMediaFile: () => ipcRenderer.invoke('habitat:pickMediaFile'),
  // Dropped File objects no longer carry a usable .path directly (recent
  // Electron versions deprecated that in favor of this) — webUtils needs
  // direct `electron` access, so it's bridged here instead.
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // Appearance: 'light' | 'dark' | 'system'
  setAppearance: (appearance) => ipcRenderer.invoke('habitat:setAppearance', appearance),

  // Organize (local AI or Claude). Keys go in via saveAiSettings({ key }) or
  // saveAiSettings({ claudeKey }) and never come back out — status only says
  // whether each is saved.
  aiStatus: () => ipcRenderer.invoke('habitat:aiStatus'),
  saveAiSettings: (changes) => ipcRenderer.invoke('habitat:saveAiSettings', changes),
  pullModel: (name) => ipcRenderer.invoke('habitat:pullModel', name),
  onPullProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('habitat:pullProgress', listener);
    return () => ipcRenderer.removeListener('habitat:pullProgress', listener);
  },
  organize: (request) => ipcRenderer.invoke('habitat:organize', request),
  cancelOrganize: () => ipcRenderer.invoke('habitat:cancelOrganize'),
  // Transcripts for Organize: the page decodes audio, the main process runs Whisper.
  untranscribed: (paths) => ipcRenderer.invoke('habitat:untranscribed', paths),
  transcribe: (filePath, pcm) => ipcRenderer.invoke('habitat:transcribe', filePath, pcm),
  // Returns an unsubscribe function.
  onOrganizeStep: (callback) => {
    const listener = (_event, text) => callback(text);
    ipcRenderer.on('habitat:organizeStep', listener);
    return () => ipcRenderer.removeListener('habitat:organizeStep', listener);
  },

  // Are.na
  importArena: (url) => ipcRenderer.invoke('habitat:importArena', url),
  // Returns an unsubscribe function.
  onArenaProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('habitat:arenaProgress', listener);
    return () => ipcRenderer.removeListener('habitat:arenaProgress', listener);
  },
});
