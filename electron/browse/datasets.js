// Big open datasets a source searches offline (MoMA's collection, Project
// Gutenberg's catalogue): downloaded once, reduced to what Browse needs by the
// source's own build(), saved in app data, and loaded from there afterwards.
//
//   const load = offlineDataset({ file, build, maxAgeDays, oldFiles })
//   const entries = await load()
//
// file       the saved index's name — give it a version ("-v2") so a change
//            to what's kept downloads it again
// build()    downloads and returns the entries (an array)
// maxAgeDays rebuilt when older (catalogues that grow); default: never
// oldFiles   earlier versions' names, removed once the new one is saved
// prepare(entries)  run on the entries once loaded (saved or new) — for
//            what's quick to rebuild and not worth saving, like search text
const fs = require('node:fs/promises');
const path = require('node:path');

function appDataPath(file) {
  let dir;
  try {
    dir = require('electron').app.getPath('userData');
  } catch {
    dir = require('node:os').tmpdir(); // outside Electron (tests)
  }
  return path.join(dir, file);
}

function offlineDataset({ file, build, maxAgeDays = Infinity, oldFiles = [], prepare = (entries) => entries }) {
  let entries = null;
  let building = null; // one download at a time, however many searches ask
  const target = appDataPath(file);

  async function readSaved() {
    try {
      const { mtimeMs } = await fs.stat(target);
      if (Date.now() - mtimeMs > maxAgeDays * 864e5) return null;
      return JSON.parse(await fs.readFile(target, 'utf8'));
    } catch {
      return null; // not downloaded yet
    }
  }

  return async function load() {
    if (entries) return entries;
    const saved = await readSaved();
    if (saved) {
      entries = prepare(saved);
      return entries;
    }
    building ??= (async () => {
      const built = await build();
      await fs.writeFile(target, JSON.stringify(built)).catch(() => {});
      for (const old of oldFiles) await fs.unlink(appDataPath(old)).catch(() => {});
      return built;
    })().finally(() => { building = null; });
    entries = prepare(await building);
    return entries;
  };
}

module.exports = { offlineDataset };
