// The faint symbol drawn inside the minimap for the current view, on top of
// the position dot. Drawn in the minimap's own 64 × 48 space (its CSS size),
// in currentColor — see --minimap-glyph in styles/.
//
// Canvas shows one dot per topic node, where it sits in the world (none if
// there are no topics). List draws its real outline: a column per group, a
// line per row. The charts show a fixed symbol.

// A line from (x1, y1) to (x2, y2) with an arrowhead at both ends.
function doubleArrow(x1, y1, x2, y2) {
  const head = 4;
  const horizontal = y1 === y2;
  const heads = horizontal
    ? `M${x1 + head} ${y1 - head} L${x1} ${y1} L${x1 + head} ${y1 + head} M${x2 - head} ${y2 - head} L${x2} ${y2} L${x2 - head} ${y2 + head}`
    : `M${x1 - head} ${y1 + head} L${x1} ${y1} L${x1 + head} ${y1 + head} M${x2 - head} ${y2 - head} L${x2} ${y2} L${x2 + head} ${y2 - head}`;
  return `<path d="M${x1} ${y1} L${x2} ${y2} ${heads}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`;
}

const dot = (x, y, r = 2.5) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor"/>`;
const line = (x1, y, x2) => `<path d="M${x1} ${y} L${x2} ${y}" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>`;

const MAP = { width: 64, height: 48, inset: 6 }; // matches the position dot's inset (canvas.js)

function topicDots(topics, world) {
  const place = (value, size, length) => MAP.inset + (value / size) * (length - MAP.inset * 2);
  return topics.map((t) => dot(place(t.x, world.width, MAP.width), place(t.y, world.height, MAP.height), 2)).join('');
}

const GLYPHS = {
  quad: doubleArrow(10, 24, 54, 24) + doubleArrow(32, 7, 32, 41),
  line: doubleArrow(10, 24, 54, 24),
  list: [14, 24, 34].map((y) => dot(18, y, 2) + line(24, y, 46)).join(''), // until the list has groups
};

// List's outline: columns side by side; in each, its heading (a short, dark
// stroke), then a fainter line per row, then any sub-groups indented beside a
// tree line. Spacing shrinks to fit, so a long list looks long — down to
// lines that run together into a solid bar.
//   columns: [{ rows, collapsed, subgroups: [{ rows, collapsed }] }]
function listOutline(columns) {
  const area = { x: MAP.inset + 2, y: MAP.inset, w: MAP.width - (MAP.inset + 2) * 2, h: MAP.height - MAP.inset * 2 };
  const gap = columns.length > 1 ? Math.min(5, 14 / (columns.length - 1)) : 0;
  const colW = (area.w - gap * (columns.length - 1)) / columns.length;
  const indent = Math.min(3, colW * 0.25);
  // Each column as a list of items, top to bottom.
  const itemsOf = (col) => {
    const own = col.collapsed ? [] : Array.from({ length: col.rows }, () => ({ kind: 'row', level: 0 }));
    const subs = col.collapsed ? [] : col.subgroups.flatMap((sub) => [
      { kind: 'head', level: 1 },
      ...(sub.collapsed ? [] : Array.from({ length: sub.rows }, () => ({ kind: 'row', level: 1 }))),
    ]);
    return [{ kind: 'head', level: 0 }, ...own, ...subs];
  };
  const lists = columns.map(itemsOf);
  const step = Math.min(4, area.h / Math.max(...lists.map((l) => l.length)));
  const stroke = Math.max(0.5, Math.min(1.5, step * 0.6)).toFixed(2);
  const r = (n) => n.toFixed(2);
  return lists.map((items, c) => {
    const left = area.x + c * (colW + gap);
    const parts = [];
    let treeStart = null;
    items.forEach((item, i) => {
      const y = area.y + step * (i + 0.5);
      const x1 = left + item.level * indent;
      const x2 = item.kind === 'head' ? x1 + (colW - item.level * indent) * 0.55 : left + colW;
      const opacity = item.kind === 'head' ? 1 : 0.55;
      parts.push(`<path d="M${r(x1)} ${r(y)} L${r(x2)} ${r(y)}" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" opacity="${opacity}"/>`);
      if (item.level === 1 && treeStart === null) treeStart = y;
    });
    // The tree line beside sub-groups.
    if (treeStart !== null) {
      const end = area.y + step * (items.length - 0.5);
      parts.push(`<path d="M${r(left + indent * 0.3)} ${r(treeStart)} L${r(left + indent * 0.3)} ${r(end)}" stroke="currentColor" stroke-width="0.75" opacity="0.55"/>`);
    }
    return parts.join('');
  }).join('');
}

// topics/world are only used for Canvas; outline only for List.
export function minimapGlyph(viewId, { topics = [], world, outline } = {}) {
  let content = GLYPHS[viewId] || '';
  if (viewId === 'canvas') content = topicDots(topics, world);
  if (viewId === 'list' && outline?.length) content = listOutline(outline);
  return `<svg viewBox="0 0 64 48" aria-hidden="true">${content}</svg>`;
}
