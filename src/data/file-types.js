// The same registry the main process uses (shared/file-types.json), so a new
// type (e.g. PDF) is added in one place: an entry there, plus a card builder
// in cards.js.
import FILE_TYPES from '../../shared/file-types.json';

export { FILE_TYPES };

export function typeForPath(filePath) {
  const ext = `.${filePath.split('.').pop().toLowerCase()}`;
  const match = Object.entries(FILE_TYPES).find(([, def]) => def.extensions.includes(ext));
  return match ? match[0] : null;
}

export function iconForType(type) {
  return FILE_TYPES[type]?.icon || 'draft';
}

export function labelForType(type) {
  return FILE_TYPES[type]?.label || 'Unsupported file type';
}
