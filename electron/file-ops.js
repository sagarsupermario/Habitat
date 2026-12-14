// Changes to files on disk that the renderer's undo history (src/data/history.js)
// can take back:
//   trash(paths)        local files → the macOS Trash; linked items are removed
//   restore(token)      undo a trash: puts every file (and linked item) back
//   move(paths, dir)    local files → another folder ("Move to…")
//   moveBack(token) / moveAgain(token)   undo / redo a move
//   copyToClipboard(paths)               ⌘C: the files, or the links, for other apps
//   pasteFromClipboard()                 ⌘V: copied files or an image → the workspace
//
// Undo needs the files back, but the Trash can't be read without Full Disk
// Access. So before trashing, each file is cloned into a staging folder in app
// data (instant on APFS, and it takes no space until one side changes), and
// restoring moves the clone back. Staging is emptied on every launch: undo
// history doesn't outlive the session.
//
// Tokens returned to the renderer are ids into records kept here, so undo
// never trusts a path coming back from the page.
const { app, shell, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const crypto = require('node:crypto');
const files = require('./files');
const workspace = require('./workspace');
const linked = require('./linked');

const { SIDECAR_SUFFIX } = files;
const records = new Map(); // token → what a trash or move did

function stagingRoot() {
  return path.join(app.getPath('userData'), 'undo-trash');
}

// Called once at launch.
async function clearStaging() {
  await fs.rm(stagingRoot(), { recursive: true, force: true });
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

// A local file Habitat shows, inside a workspace folder.
async function isWorkspaceFile(p) {
  return typeof p === 'string' && Boolean(files.typeForPath(p)) && Boolean(await workspace.containingFolder(p));
}

// rename, falling back to copy + delete across disks.
async function moveOnDisk(from, to) {
  try {
    await fs.rename(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.copyFile(from, to);
    await fs.unlink(from);
  }
}

// A free path for `wanted`: itself, or name_2.ext, name_3.ext … next to it.
async function freePath(wanted) {
  if (!(await exists(wanted))) return wanted;
  const ext = path.extname(wanted);
  return path.join(path.dirname(wanted), await files.resolveAvailableName(path.dirname(wanted), path.basename(wanted, ext), ext));
}

// ---- Trash -------------------------------------------------------------------------

// paths: file paths and linked ids → { token, trashed: [path], failed: [{ path, message }] }
async function trash(paths) {
  const token = crypto.randomUUID();
  const dir = path.join(stagingRoot(), token);
  const record = { kind: 'trash', files: [], linkedItems: [] };
  const trashed = [];
  const failed = [];

  const linkedIds = paths.filter(linked.isLinkedId);
  if (linkedIds.length) {
    const wanted = new Set(linkedIds);
    record.linkedItems = (await linked.listItems()).filter((item) => wanted.has(item.id));
    await linked.removeItems(linkedIds);
    trashed.push(...record.linkedItems.map((item) => item.id));
  }

  for (const [index, original] of paths.filter((p) => !linked.isLinkedId(p)).entries()) {
    try {
      if (!(await isWorkspaceFile(original))) throw new Error('Not in your workspace');
      const slot = path.join(dir, String(index));
      await fs.mkdir(slot, { recursive: true });
      const staged = path.join(slot, path.basename(original));
      await fs.copyFile(original, staged, constants.COPYFILE_FICLONE);
      const sidecar = original + SIDECAR_SUFFIX;
      const hasSidecar = await exists(sidecar);
      if (hasSidecar) await fs.copyFile(sidecar, staged + SIDECAR_SUFFIX, constants.COPYFILE_FICLONE);

      await shell.trashItem(original);
      if (hasSidecar) await shell.trashItem(sidecar).catch(() => {});
      record.files.push({ original, staged, hasSidecar });
      trashed.push(original);
    } catch (error) {
      failed.push({ path: original, message: error.message });
    }
  }
  records.set(token, record);
  return { token, trashed, failed };
}

// → { restored: [path] } — a file whose old name was taken meanwhile comes
// back as name_2.ext beside it.
async function restore(token) {
  const record = records.get(token);
  if (record?.kind !== 'trash') return { restored: [] };
  records.delete(token);
  const restored = [];
  for (const { original, staged, hasSidecar } of record.files) {
    try {
      await fs.mkdir(path.dirname(original), { recursive: true });
      const target = await freePath(original);
      await moveOnDisk(staged, target);
      if (hasSidecar) await moveOnDisk(staged + SIDECAR_SUFFIX, target + SIDECAR_SUFFIX).catch(() => {});
      restored.push({ from: original, to: target });
    } catch {
      // the staged copy is gone — nothing to bring back
    }
  }
  if (record.linkedItems.length) {
    await linked.restoreItems(record.linkedItems);
    restored.push(...record.linkedItems.map((item) => ({ from: item.id, to: item.id })));
  }
  return { restored };
}

// ---- Move to… ----------------------------------------------------------------------

async function relocate(pairs) {
  const done = [];
  for (const { from, to } of pairs) {
    try {
      const target = await freePath(to);
      await moveOnDisk(from, target);
      if (await exists(from + SIDECAR_SUFFIX)) await moveOnDisk(from + SIDECAR_SUFFIX, target + SIDECAR_SUFFIX);
      done.push({ from, to: target });
    } catch {
      // left where it was
    }
  }
  return done;
}

// Local files only (linked items aren't files) → { token, moved: [{ from, to }], skipped }
async function move(paths, destDir) {
  if (!destDir || !(await files.isDirectory(destDir))) return { token: null, moved: [], skipped: paths.length };
  const pairs = [];
  for (const from of paths) {
    if (linked.isLinkedId(from) || !(await isWorkspaceFile(from))) continue;
    if (path.dirname(from) === destDir) continue; // already there
    pairs.push({ from, to: path.join(destDir, path.basename(from)) });
  }
  const moved = await relocate(pairs);
  const token = crypto.randomUUID();
  records.set(token, { kind: 'move', moved });
  return { token, moved, skipped: paths.length - moved.length };
}

// Undo: each file back where it was. Redo: out again.
// Both → the renames just made, [{ from, to }], so the layout can follow.
async function moveBack(token) {
  const record = records.get(token);
  if (record?.kind !== 'move') return [];
  const back = await relocate(record.moved.map(({ from, to }) => ({ from: to, to: from })));
  record.moved = back.map(({ from, to }) => ({ from: to, to: from }));
  return back;
}

async function moveAgain(token) {
  const record = records.get(token);
  if (record?.kind !== 'move') return [];
  record.moved = await relocate(record.moved);
  return record.moved;
}

// ---- Clipboard -----------------------------------------------------------------------

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The pasteboard type Finder, Mail, Slack and Figma all read file lists from.
function filenamesPlist(paths) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + `<plist version="1.0"><array>${paths.map((p) => `<string>${escapeXml(p)}</string>`).join('')}</array></plist>`;
}

// ⌘C. Local files go on the clipboard as files; with no local files, linked
// items go on as their web addresses (one per line).
// → { kind: 'files' | 'links' | 'none', count }
async function copyToClipboard(paths) {
  const local = [];
  for (const p of paths) if (!linked.isLinkedId(p) && (await isWorkspaceFile(p))) local.push(p);
  if (local.length) {
    clipboard.writeBuffer('NSFilenamesPboardType', Buffer.from(filenamesPlist(local), 'utf8'));
    return { kind: 'files', count: local.length };
  }
  const wanted = new Set(paths.filter(linked.isLinkedId));
  const urls = (await linked.listItems()).filter((item) => wanted.has(item.id)).map((item) => item.fileUrl || item.url).filter(Boolean);
  if (urls.length) {
    clipboard.writeText(urls.join('\n'));
    return { kind: 'links', count: urls.length };
  }
  return { kind: 'none', count: 0 };
}

// Paths of files copied in Finder (or another app), if that's what's on the clipboard.
function clipboardFilePaths() {
  const plist = clipboard.read('NSFilenamesPboardType');
  if (plist) {
    const paths = [...plist.matchAll(/<string>([^<]*)<\/string>/g)]
      .map((m) => m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    if (paths.length) return paths;
  }
  const fileUrl = clipboard.read('public.file-url');
  if (fileUrl) {
    try {
      return [decodeURIComponent(new URL(fileUrl).pathname)];
    } catch {
      // not a file address
    }
  }
  return [];
}

// Local time, e.g. 2026-12-01_17-26-37.
const stamp = () => {
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
};

// ⌘V. Copied files are copied into the first workspace folder (files already
// in the workspace are left alone); otherwise an image on the clipboard — a
// screenshot, an image copied from a web page — is saved there as a PNG.
// → { status: 'ok', added: [path], existing: [path], skipped }
//   | { status: 'empty' } | { status: 'no-folder' }
async function pasteFromClipboard() {
  const sources = clipboardFilePaths();
  const image = sources.length ? null : clipboard.readImage();
  if (!sources.length && (!image || image.isEmpty())) return { status: 'empty' };

  const destDir = await workspace.firstExistingFolder();
  if (!destDir) return { status: 'no-folder' };

  const added = [];
  const existing = [];
  let skipped = 0;
  if (image) {
    const target = path.join(destDir, await files.resolveAvailableName(destDir, `pasted_image_${stamp()}`, '.png'));
    await fs.writeFile(target, image.toPNG());
    added.push(target);
  }
  for (const source of sources) {
    if (!files.typeForPath(source) || !(await exists(source))) { skipped += 1; continue; }
    if (await workspace.containingFolder(source)) { existing.push(source); continue; }
    const ext = path.extname(source);
    const target = path.join(destDir, await files.resolveAvailableName(destDir, path.basename(source, ext), ext));
    await fs.copyFile(source, target, constants.COPYFILE_FICLONE);
    if (await exists(source + SIDECAR_SUFFIX)) await fs.copyFile(source + SIDECAR_SUFFIX, target + SIDECAR_SUFFIX);
    added.push(target);
  }
  return { status: 'ok', added, existing, skipped };
}

module.exports = { clearStaging, trash, restore, move, moveBack, moveAgain, copyToClipboard, pasteFromClipboard };
