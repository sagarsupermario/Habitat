# Habitat

A macOS canvas for your media. Point it at folders of images, video, audio,
notes, PDFs and links, and lay them out on an infinite canvas. You can also
see them as a 2×2, a line or a list. Draw, add notes and arrows, comment, and
let Organize (local Ollama or Claude) arrange them for you. Browse pulls in
material from museum, library and archive collections.

Your files stay where they are. Habitat keeps a file's details in a sidecar
next to it (`<file>.habitat.json`) and keeps the canvas layout in its app
data.

## Getting started

You need **macOS** and **Node 20 or newer** (text recognition uses macOS Vision).

```sh
git clone https://github.com/sagarsupermario/Habitat.git
cd Habitat
npm install
npm start          # build, then open the app
```

Then click the folder button at the top left and add a folder of files.

While working on the code, `npm run dev` rebuilds on every change with the app open.

## Keys (optional)

Habitat works without any keys. These turn on extra features; add them in
the app's Settings. They're stored encrypted in the macOS Keychain, never in
this folder.

| Feature | What it needs |
| --- | --- |
| Organize with a local model | [Ollama](https://ollama.com) running on this Mac |
| Organize with Claude | A Claude API key from [platform.claude.com](https://platform.claude.com/settings/keys) |
| Organize can search the web | An Ollama key |
| Browse the Smithsonian | A free key from [api.data.gov/signup](https://api.data.gov/signup) |
| Browse the Biodiversity Heritage Library | A free key from [biodiversitylibrary.org/getapikey](https://www.biodiversitylibrary.org/getapikey) |

The other Browse collections need no key.

## Layout

```
index.html           the page; build.js bundles src/ and styles/ into dist/
assets/, build/      the logo and app icon
electron/            main process: all disk and network access
  main.js            app + window
  security.js        sandbox, navigation/permission guards, IPC sender check
  ipc/               the page's calls, one module per area
  ai/                Organize: Ollama, Claude, reading text, transcripts
  browse/            online collections
src/                 the page (bundled by build.js into dist/bundle.js)
  main.js            start-up
  canvas.js          camera, cards on the canvas, dragging, resizing
  views/             Canvas, 2×2, Line, List
  cards/             what each kind of card shows
  focus/             an opened file: viewer, note editor, comments
  panels/            Add, Browse, Workspace, Filter, Save, view menu
  selection/         selection, lasso, selection bar, Trash / Move
  annotations/       notes, arrows, drawings, frames
  organize/          the Organize panel, preview, settings
  data/              state, layout persistence, undo history, metadata
  ui/                toolbar, search, toasts, theme, shared helpers, a11y
styles/              CSS in cascade order (bundled into dist/styles.css)
shared/              file types, used by both sides
```

## Security

- **Sandboxed page:** the page runs with `sandbox`, `contextIsolation` and no
  Node integration. It reaches the main process only through the named calls
  in `electron/preload.js`.
- **IPC sender check:** every call is refused unless it comes from Habitat's
  own top-level page, so an embedded player or PDF frame can't make it.
- **Navigation and permissions:**
  - The window can't navigate away or open new windows; web links open in
    your browser.
  - Permissions are limited to fullscreen and clipboard writes.
- **Content-Security-Policy:** set in `index.html`, it allows scripts only
  from Habitat itself.
- **API keys:** keys for Claude, Ollama and Browse sources are encrypted with
  macOS Keychain (`safeStorage`) and never sent back to the page.

## Accessibility

- **Keyboard:**
  - Tab reaches every control. The canvas cards, or List rows, count as one
    Tab stop; the arrow keys move between them by position.
  - On a card, Enter opens it, and Space or Shift+Enter selects it.
- **Dialogs:** panels and the open-file view behave as modal dialogs. Focus
  moves in, Tab stays inside, and Esc returns focus to whatever opened them.
- **Hints:** hover hints also appear on keyboard focus and are read by
  screen readers.
- **Motion:** turning on Reduce Motion in macOS makes every animation
  instant.
