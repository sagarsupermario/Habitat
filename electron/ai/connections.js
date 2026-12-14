// Arrows drawn on the canvas, as hints for Organize: one line per arrow
// between catalog ids ("f3 → f7 (inspired by)"), appended to the catalog.
// An end can be a sticky note, quoted by its text. Arrows to files that
// aren't in the catalog are skipped.
const NOTE_CHARS = 60;

function connectionsText(features, annotations) {
  const arrows = annotations?.arrows || [];
  if (!arrows.length) return '';
  const idOf = new Map(features.map((f) => [f.file.id, f.id]));
  const notes = new Map((annotations.notes || []).map((n) => [n.id, String(n.text || '').replace(/\s+/g, ' ').slice(0, NOTE_CHARS)]));
  const name = (end) => idOf.get(end) || (notes.get(end) ? `note "${notes.get(end)}"` : null);
  const lines = arrows
    .filter((a) => idOf.has(a.from) || idOf.has(a.to)) // at least one file
    .map((a) => {
      const from = name(a.from);
      const to = name(a.to);
      return from && to ? `${from} → ${to}${a.label ? ` (${a.label})` : ''}` : null;
    })
    .filter(Boolean);
  if (!lines.length) return '';
  return `\n\nConnections the user drew (keep connected files near each other; a label says how they relate):\n${lines.join('\n')}`;
}

module.exports = { connectionsText };
