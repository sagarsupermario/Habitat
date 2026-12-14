// Organize with Claude: the same result as the local pipeline (organize.js),
// in as few requests and tokens as possible — Claude can hold the whole
// workspace at once, so it needs no similarity hints or embeddings, and
// nothing runs through Ollama.
//
//   1. Read      a catalog line per file (features.js, no local models)
//   2. Research  optional: a small, fast model, given just titles, makers and
//                years, runs at most two web searches and writes brief notes
//                (search results are large, so this is kept cheap)
//   3. Plan      reasoning first, then the view (if left to the AI), the
//                topics/groups or axes, a summary and any filters — and, for
//                a workspace of up to SINGLE_CALL_FILES files, every file's
//                place too, in the same request
//   4. Place     (larger workspaces) the rest in batches. Anything missed is
//                asked about once more; what's still missing goes to "Other"
//                (or the middle of the chart).
//
// Keeping it lean:
//   - the catalog is sent once, in a cached system prompt, and every request
//     uses the same two tools, so later requests read it from the cache
//     (tools come before the system prompt in the cache, so changing them
//     would throw it away);
//   - placement requests name files by id ("f121–f240") instead of sending
//     their details again;
//   - each placement is a few short fields: file id, group *number* (not its
//     name, repeated for every file), or x/y, and a reason of a few words.
//
// Extras, each only when switched on (Settings → AI → features) and only
// asked for then: connections (arrows for implications the arrangement
// doesn't show), importance (s: L / S per file → card size), tags (t) and
// missing details (d) per file. Group summaries ("about") become notes when
// frames are on. Image descriptions (reading.js) are made first, if on.
const { AiError } = require('./ollama');
const { ask, callTool } = require('./claude');
const { buildFeatures } = require('./features');
const { connectionsText } = require('./connections');
const { describeWithClaude } = require('./reading');
const { VIEW_NAMES, FILTERS_SCHEMA, systemMessage, shortReason } = require('./organize');

const SINGLE_CALL_FILES = 150; // plan and place in one request up to this many files
const BATCH_SIZE = 40; // per placing request — small enough that an answer is rarely cut off
const LINE_LIMIT = 280; // characters of description or note text per catalog line
const OUTPUT_TOKENS_PER_FILE = 60; // a placement is ~20–40 tokens (two numbers on a 2×2, a reason); room to spare
const RESEARCH_MODEL = 'claude-haiku-5-5';
const RESEARCH_SEARCHES = 2;
const OTHER_GROUP = 'Other';

const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();

// ---- The run's two tools (fixed, so the cached catalog stays cached) -----------------

const AXIS = (low, high) => ({
  type: 'object',
  properties: {
    [low]: { type: 'string', description: 'End label, 1–4 words.' },
    [high]: { type: 'string', description: 'End label, 1–4 words.' },
    measures: { type: 'string', description: 'What changes along the axis, a few words.' },
  },
  required: [low, high, 'measures'],
});

// One placement: f + g (canvas/list) or f + x (+ y for quad), and r.
const PLACEMENTS = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      f: { type: 'string', description: 'File id, e.g. f12.' },
      g: { type: 'integer', description: 'Canvas/list: the group’s number (1 = first group).' },
      x: { type: 'number', description: 'Quad/line: -1 (left end) … 1 (right end).' },
      y: { type: 'number', description: 'Quad: -1 (bottom) … 1 (top).' },
      r: { type: 'string', description: 'Why, in 2–6 words about this file, e.g. "Van Gogh sunflower still life".' },
      s: { type: 'string', enum: ['L', 'S'], description: 'Only when asked: L = central to the request, S = marginal. Omit for most files.' },
      t: { type: 'string', description: 'Only when asked: 1–3 short lower-case tags, comma-separated.' },
      d: {
        type: 'object',
        description: 'Only when asked: details missing from the catalog that you are confident of.',
        properties: { title: { type: 'string' }, author: { type: 'string' }, date: { type: 'string' }, medium: { type: 'string' } },
      },
    },
    required: ['f', 'r'],
  },
};

const TOOLS = [
  {
    name: 'plan',
    description: 'The plan for arranging the workspace (and, when asked, where every file goes).',
    input_schema: {
      type: 'object',
      properties: {
        reasoning: { type: 'string', description: 'Think first: 3–5 short bullet points on what the files are and which ideas organise them best.' },
        view: { type: 'string', enum: Object.keys(VIEW_NAMES) },
        summary: { type: 'string', description: 'Two sentences for the user: how the files are arranged, and why.' },
        groups: {
          type: 'array',
          description: 'Canvas (topics) or list (groups): 3–9 top-level entries; list sub-groups only where they genuinely help. Numbered from 1 in this order.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '1–4 words.' },
              about: { type: 'string', description: 'What belongs here, under 12 words.' },
              parent: { type: 'integer', description: 'List only: the parent group’s number, for a sub-group.' },
            },
            required: ['name', 'about'],
          },
        },
        horizontal: AXIS('left', 'right'),
        vertical: { ...AXIS('bottom', 'top'), description: 'Quad only.' },
        filters: FILTERS_SCHEMA,
        connections: {
          type: 'array',
          description: 'Only when asked: arrows from one file to another.',
          items: {
            type: 'object',
            properties: { a: { type: 'string', description: 'From file id.' }, b: { type: 'string', description: 'To file id.' }, label: { type: 'string', description: '1–4 words, e.g. "answers", "led to".' } },
            required: ['a', 'b', 'label'],
          },
        },
        placements: { ...PLACEMENTS, description: 'Only when asked: every file’s place.' },
      },
      required: ['reasoning', 'view', 'summary', 'filters'],
    },
  },
  {
    name: 'place',
    description: 'Where each listed file goes.',
    input_schema: { type: 'object', properties: { placements: PLACEMENTS }, required: ['placements'] },
  },
];

// ---- 3. Plan (and, for small workspaces, place) ---------------------------------------

const VIEW_ASK = {
  canvas: 'Arrange as canvas: 3–9 topics to cluster the files under.',
  list: 'Arrange as list: an outline of 3–9 groups (sub-groups only where they genuinely help).',
  quad: 'Arrange as quad: two axes, each with two opposite end labels.',
  line: 'Arrange as line: one axis with two opposite end labels.',
};
const AUTO_ASK = 'Choose the view that fits best — canvas (topics), list (an outline of groups), quad (two axes) or line (one axis) — and plan it.';

function placeAsk(view) {
  if (view === 'canvas' || view === 'list') return 'g = the group’s number; prefer the most specific group.';
  if (view === 'quad') return 'x and y from -1 to 1. Judge each file against the whole workspace and use the full range — avoid stacking files on one point.';
  if (view === 'line') return 'x from -1 to 1. Judge each file against the whole workspace and use the full range — avoid stacking files on one point.';
  return 'For canvas/list, g = the group’s number; for quad/line, x (and y for quad) from -1 to 1, using the full range.';
}

// What to ask for beyond the arrangement, for the switched-on extras.
// perFile: the per-placement extras; otherwise the plan's connections.
function extrasAsk(extras, { perFile = true } = {}) {
  const asks = [];
  if (extras.connections && !perFile) {
    asks.push('"connections": only where one file implies, answers, leads to or depends on another in a way the arrangement itself won’t show — never just "same group" or neighbours on an axis — or where the request asks for links. Never two for the same pair, nor both directions. Usually 0–6; empty if none are needed.');
  }
  if (perFile && extras.importance) asks.push('In each placement, s = "L" for the few files most central to the request, "S" for marginal ones; omit s for most files.');
  if (perFile && extras.tags) asks.push('In each placement, t = 1–3 short lower-case tags that would help find the file later; reuse the same tags across files.');
  if (perFile && extras.details) asks.push('In each placement, d = only details the catalog line is missing (title, author, date, medium) that you are confident of; omit d otherwise.');
  return asks.join('\n');
}

// "f1–f150" for a run of consecutive ids, else a plain list.
function idList(features) {
  const numbers = features.map((f) => Number(f.id.slice(1)));
  const consecutive = numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
  return consecutive && numbers.length > 2 ? `f${numbers[0]}–f${numbers.at(-1)}` : features.map((f) => f.id).join(', ');
}

// ---- 4. Place -------------------------------------------------------------------------

function batches(list) {
  const out = [];
  for (let i = 0; i < list.length; i += BATCH_SIZE) out.push(list.slice(i, i + BATCH_SIZE));
  return out;
}

// What the plan settled on, restated for placement requests (they don't see the plan).
function planText(view, plan) {
  if (view === 'canvas' || view === 'list') {
    return `Groups:\n${plan.groups.map((g, i) => `${i + 1}. ${g.name}${g.parent ? ` (inside ${g.parent})` : ''}: ${g.about}`).join('\n')}`;
  }
  const { horizontal: h, vertical: v } = plan.axes;
  return `Horizontal (${h.measures}): -1 "${h.left}" … 1 "${h.right}".${v ? `\nVertical (${v.measures}): -1 "${v.bottom}" … 1 "${v.top}".` : ''}`;
}

// ---- Extras → the result ----------------------------------------------------------------

// The switched-on extras, by file path, for the preview:
//   connections [{ from, to, label }]   sizes { path: 'L' | 'S' }
//   tags { path: [tag] }                details { path: { title, author, date, medium } }
//   groupNotes { name: about }          frames (boolean)
function collectExtras({ extras, plan, perFile, byId, groups, view }) {
  const out = { frames: Boolean(extras.frames) && view === 'canvas' };
  const pathOf = (id) => byId.get(id)?.file.path;
  if (extras.connections) {
    const seen = new Set();
    out.connections = (plan.connections || []).filter((c) => {
      const pair = [c.a, c.b].sort().join('|');
      if (!pathOf(c.a) || !pathOf(c.b) || c.a === c.b || seen.has(pair)) return false;
      seen.add(pair);
      return true;
    }).map((c) => ({ from: pathOf(c.a), to: pathOf(c.b), label: clean(c.label).slice(0, 40) }));
  }
  if (extras.importance) {
    out.sizes = {};
    for (const [id, x] of perFile) if (x.s === 'L' || x.s === 'S') out.sizes[pathOf(id)] = x.s;
  }
  if (extras.tags) {
    out.tags = {};
    for (const [id, x] of perFile) {
      const tags = String(x.t || '').split(',').map((t) => clean(t).toLowerCase()).filter(Boolean).slice(0, 3);
      if (tags.length) out.tags[pathOf(id)] = tags;
    }
  }
  if (extras.details) {
    out.details = {};
    for (const [id, x] of perFile) {
      const d = Object.fromEntries(['title', 'author', 'date', 'medium'].map((k) => [k, clean(x.d?.[k])]).filter(([, v]) => v));
      if (Object.keys(d).length) out.details[pathOf(id)] = d;
    }
  }
  if (out.frames) out.groupNotes = Object.fromEntries(groups.filter((g) => g.about).map((g) => [g.name, g.about]));
  return out;
}

// ---- Organize -------------------------------------------------------------------------

// Same inputs and result as organize.js's organize(), with Claude doing the thinking.
async function organizeWithClaude({ files, annotations, partial = false, read = {}, extras = {}, prompt, arrangeAs, settings, claudeKey, onStep, signal, onUsage: report }) {
  if (files.length === 0) throw new AiError('Add a folder with some files first');
  const model = settings.claudeModel;
  // Token use across the run, shown in the last step.
  const used = { input: 0, cached: 0, cacheWrite: 0, output: 0, requests: 0 };
  const onUsage = (u) => {
    for (const k of ['input', 'cached', 'cacheWrite', 'output']) used[k] += u[k];
    used.requests += 1;
    report?.(u);
  };
  const request = `${clean(prompt) || 'Organise these files in the most useful way.'}${partial ? ' (These are a selection of the user’s files.)' : ''}`;
  const call = (options) => callTool({ key: claudeKey, model, system, tools: TOOLS, onUsage, ...options }, signal);

  if (read.descriptions) {
    await describeWithClaude(files.map((file, i) => ({ id: `f${i + 1}`, file })), { key: claudeKey, onStep, onUsage, signal })
      .catch((error) => { if (error.name === 'AbortError') throw error; onStep('Couldn’t look at the images — continuing without'); });
  }
  onStep(`Reading ${files.length} files`);
  const features = await buildFeatures(files, { model: '', embedModel: '', onStep, signal, lineLimit: LINE_LIMIT, read });
  const system = systemMessage(features.map((f) => f.line).join('\n') + connectionsText(features, annotations)).content;
  const byId = new Map(features.map((f) => [f.id, f]));

  let researchNotes = '';
  if (settings.webSearch) {
    onStep('Researching on the web');
    // Only titles, makers and years — enough to spot what's unfamiliar,
    // at a fraction of the full catalog's size.
    const shortList = features.map((f) => {
      const m = f.file.metadata || {};
      return [clean(m.title) || f.file.filename, [m.authorFirst, m.authorLast].filter(Boolean).join(' '), f.year].filter(Boolean).join(' — ');
    }).join('\n');
    researchNotes = await ask({
      key: claudeKey,
      model: RESEARCH_MODEL,
      system: `You help organise a creative workspace. Its files (title — maker — year):\n${shortList}`,
      webSearch: RESEARCH_SEARCHES,
      maxTokens: 600,
      onUsage,
      prompt: `Request: ${request}\n\nOnly if the request depends on something you don't know well (an unfamiliar artist, place, movement or term), search for it. Then write up to 5 short bullet points that matter for arranging these files — or just "No research needed."`,
    }, signal).catch((error) => {
      if (error.name === 'AbortError') throw error;
      onStep('Web research didn’t work — continuing without it');
      return '';
    });
    if (/^no research needed/i.test(researchNotes)) researchNotes = '';
  }

  // Plan — and place everything in the same request, if the workspace is small.
  onStep('Planning');
  const single = features.length <= SINGLE_CALL_FILES;
  const view0 = VIEW_NAMES[arrangeAs] ? arrangeAs : null;
  const { input: plan } = await call({
    name: 'plan',
    maxTokens: 2500 + (single ? features.length * OUTPUT_TOKENS_PER_FILE : 0),
    prompt: [
      `Request: ${request}`,
      researchNotes ? `Research notes:\n${researchNotes}` : '',
      view0 ? VIEW_ASK[view0] : AUTO_ASK,
      single
        ? `Then place every file (${idList(features)}) in "placements": ${placeAsk(view0)}`
        : 'Leave "placements" empty — files are placed next.',
      extrasAsk(extras, { perFile: false }),
      single ? extrasAsk(extras) : '',
    ].filter(Boolean).join('\n\n'),
  });

  let view = view0 || (VIEW_NAMES[plan.view] ? plan.view : null);
  if (!view) view = plan.groups?.length ? 'canvas' : 'quad';
  const grouped = view === 'canvas' || view === 'list';
  if (grouped && !plan.groups?.length) throw new AiError('Claude didn’t come up with any groups — try rephrasing the request');
  if (!grouped && !plan.horizontal) throw new AiError('Claude didn’t come up with axes — try rephrasing the request');

  // The plan, tidied: groups by number (1-based), or axes.
  const groups = grouped ? plan.groups.map((g) => ({ name: clean(g.name), about: clean(g.about), parent: '', parentNumber: g.parent })) : [];
  groups.forEach((g) => {
    const parent = groups[g.parentNumber - 1];
    if (view === 'list' && parent && parent !== g) g.parent = parent.name;
  });
  const axes = grouped ? null : {
    horizontal: { left: clean(plan.horizontal?.left) || 'Left', right: clean(plan.horizontal?.right) || 'Right', measures: clean(plan.horizontal?.measures) },
    ...(view === 'quad' ? { vertical: { bottom: clean(plan.vertical?.bottom) || 'Bottom', top: clean(plan.vertical?.top) || 'Top', measures: clean(plan.vertical?.measures) } } : {}),
  };

  // Placements: kept only if they name a real file and a real group / position.
  const placed = new Map();
  const perFile = new Map(); // id → { s, t, d }
  const clamp = (n) => Math.max(-1, Math.min(1, Number(n) || 0));
  const take = (list) => {
    // Now and then the list comes back as JSON text rather than a list.
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
    for (const p of Array.isArray(list) ? list : []) {
      if (!byId.has(p.f) || placed.has(p.f)) continue;
      perFile.set(p.f, { s: p.s, t: p.t, d: p.d });
      if (grouped) {
        const group = groups[p.g - 1];
        if (group) placed.set(p.f, { group: group.name, reason: shortReason(p.r) });
      } else if (Number.isFinite(Number(p.x))) {
        placed.set(p.f, { x: clamp(p.x), y: view === 'quad' ? clamp(p.y) : 0, reason: shortReason(p.r) });
      }
    }
  };
  take(plan.placements);

  // The rest (all of a large workspace, or anything the plan missed), in batches,
  // then one more pass for anything still missing.
  const described = planText(view, { groups, axes });
  // An answer cut off at the token limit can't be read at all, so a batch
  // that comes back cut off is split in two and asked again.
  const placeBatch = async (batch) => {
    const { input, truncated } = await call({
      name: 'place',
      maxTokens: 500 + batch.length * OUTPUT_TOKENS_PER_FILE,
      prompt: [`Request: ${request}\n\n${described}\n\nPlace every one of these files: ${idList(batch)}. ${placeAsk(view)}`, extrasAsk(extras)].filter(Boolean).join('\n'),
    });
    take(input.placements);
    const missed = batch.filter((f) => !placed.has(f.id));
    if (truncated && missed.length > 1) {
      const half = Math.ceil(missed.length / 2);
      await placeBatch(missed.slice(0, half));
      await placeBatch(missed.slice(half));
    }
  };
  for (let pass = 0; pass < 2; pass += 1) {
    const missing = features.filter((f) => !placed.has(f.id));
    if (!missing.length) break;
    const all = batches(missing);
    for (const [b, batch] of all.entries()) {
      onStep(all.length > 1
        ? `Placing files (${Math.min((b + 1) * BATCH_SIZE, missing.length)} of ${missing.length})`
        : `Placing ${missing.length} remaining file${missing.length === 1 ? '' : 's'}`);
      await placeBatch(batch);
    }
  }

  const pathOf = (id) => byId.get(id).file.path;
  const result = { view, summary: clean(plan.summary), filters: (plan.filters || []).filter((f) => f?.category && f?.value) };
  if (grouped) {
    for (const f of features) if (!placed.has(f.id)) placed.set(f.id, { group: OTHER_GROUP, reason: 'Not placed by Claude.' });
    // Keep groups that got files (or hold sub-groups that did), plus "Other" if used.
    const used = new Set([...placed.values()].map((a) => a.group));
    let kept = [...groups];
    if (used.has(OTHER_GROUP) && !kept.some((g) => g.name === OTHER_GROUP)) kept.push({ name: OTHER_GROUP, parent: '' });
    kept = kept.filter((g) => used.has(g.name) || kept.some((child) => child.parent === g.name && used.has(child.name)));
    const list = [...placed].map(([id, a]) => ({ path: pathOf(id), reason: a.reason, [view === 'canvas' ? 'topic' : 'group']: a.group }));
    if (view === 'canvas') Object.assign(result, { topics: kept.map((g) => g.name), assignments: list });
    else Object.assign(result, { groups: kept.map(({ name, parent }) => ({ name, parent: kept.some((g) => g.name === parent) ? parent : '' })), assignments: list });
  } else {
    Object.assign(result, {
      axes: { left: axes.horizontal.left, right: axes.horizontal.right, ...(axes.vertical ? { top: axes.vertical.top, bottom: axes.vertical.bottom } : {}) },
      placements: features.map((f) => ({ path: pathOf(f.id), ...(placed.get(f.id) || { x: 0, y: 0, reason: 'Not placed by Claude.' }) })),
    });
  }
  Object.assign(result, collectExtras({ extras, plan, perFile, byId, groups, view }));
  const k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const tokensRead = used.input + used.cached + used.cacheWrite;
  onStep(`Done · ${used.requests} request${used.requests === 1 ? '' : 's'}, ${k(tokensRead)} tokens read (${k(used.cached)} from cache), ${k(used.output)} written`);
  return result;
}

module.exports = { organizeWithClaude };
