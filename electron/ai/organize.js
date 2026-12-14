// Organize: proposes an arrangement of the workspace for a request, in stages
// a local model handles well — the model decides the *ideas* (topics, groups,
// axes) and judges each file; plain maths (embeddings) keeps it consistent,
// fills gaps and never skips a file.
//
//   1. Read      features for every file (features.js): catalog line, year,
//                note summaries, optional image descriptions, embeddings
//   2. Research  optional web research (research.js)
//   3. View      which view fits, if left to the AI
//   4. Plan      the model reasons briefly in prose, then writes the plan as JSON:
//                topics/groups (with what belongs in each) or axes. For
//                topics/groups it's shown the natural clusters found by
//                similarity, so its ideas fit the material.
//   5. Assign    in batches: each file → a group (from its closest few by
//                similarity), or → a bin on each axis ("far left" … "far
//                right"), with a reason. Anything the model misses falls back
//                to the closest match by similarity.
//   6. Review    empty groups dropped; single-file groups folded into their
//                nearest group; placements spread within their bins.
//
// The result has the same shape as before, for the preview (src/organize/preview.js).
const { chat, AiError } = require('./ollama');
const { buildFeatures, embedLabels } = require('./features');
const { connectionsText } = require('./connections');
const { localExtras } = require('./extras-local');
const { research } = require('./research');
const { kmeans, chooseK, similarity, axisScore, spread } = require('./cluster');

const VIEW_NAMES = { canvas: 'Canvas', quad: '2×2', line: 'Line', list: 'List' };
const BATCH_SIZE = 15;
const CANDIDATES = 3; // closest groups offered for each file
// Bins along an axis and where each sits (-1…1). Within a bin, a file's
// similarity score nudges it, so the bin isn't a single stacked point.
const BINS = ['far left', 'left', 'middle', 'right', 'far right'];
const BIN_POSITION = { 'far left': -0.85, left: -0.45, middle: 0, right: 0.45, 'far right': 0.85 };
const BIN_NUDGE = 0.15;
const REASON_MAX_CHARS = 100;
// A file is moved out of the group the model chose when it sits clearly closer
// (by similarity) to another group's members — catches groups that swallow
// loosely related files.
const MISFIT_MARGIN = 0.04;
// On the charts, final positions blend the judged bin with the file's rank
// among all files, so the whole axis is used rather than a few clumps.
const RANK_WEIGHT = 0.6;

const VIEW_GUIDE = `Habitat's views:
- canvas: files clustered under topic labels on a free canvas (themes, clusters, mind maps).
- quad: a 2×2 chart — two axes, each with two opposite end labels.
- line: one axis with two opposite end labels (spectrums, timelines).
- list: an outline of named groups, optionally nested one level (categories and sub-categories).`;

const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();

// Reasons are cut at a word, never mid-word, and lose filler openings.
function shortReason(text) {
  let r = clean(text).replace(/^(the|this) (file|item|work|image|note|recording)( is| features| shows| depicts)?\s*/i, '');
  r = r.charAt(0).toUpperCase() + r.slice(1);
  if (r.length <= 90) return r;
  return `${r.slice(0, 90).replace(/[\s,;:.]+\S*$/, '')}…`;
}

function parseJson(content) {
  try {
    return JSON.parse(content);
  } catch {
    throw new AiError('The model returned an unreadable plan — try again');
  }
}

// Room for the catalog plus the conversation, within what the model can hold.
const contextFor = (text) => Math.min(32768, Math.max(8192, Math.ceil(text.length / 3.2) + 6000));

function systemMessage(catalog) {
  return {
    role: 'system',
    content: `You organise a creative workspace in an app called Habitat. You never change files; you propose how to arrange them.
${VIEW_GUIDE}

The workspace's files, one per line (id | type | title | author | year | medium | location | about):
${catalog}

Rules: refer to files only by their ids. Keep labels short (1–4 words) and distinct. Base judgements on the files' details and any research.`,
  };
}

// ---- 3. Which view -------------------------------------------------------------------

async function chooseView({ model, system, request, numCtx, signal }) {
  const reply = await chat({
    model,
    numCtx,
    messages: [system, { role: 'user', content: `Request: ${request}\n\nWhich view fits this request best?` }],
    format: { type: 'object', properties: { view: { type: 'string', enum: Object.keys(VIEW_NAMES) } }, required: ['view'] },
  }, signal);
  const view = parseJson(reply.message.content).view;
  return VIEW_NAMES[view] ? view : 'canvas';
}

// ---- 4. Plan -------------------------------------------------------------------------

function clusterHints(features) {
  const k = chooseK(features.length);
  if (k <= 1) return '';
  const assignment = kmeans(features.map((f) => f.vector), k);
  const lines = [];
  for (let c = 0; c < k; c += 1) {
    const members = features.filter((_, i) => assignment[i] === c);
    if (!members.length) continue;
    const titles = members.slice(0, 8).map((f) => /"([^"]*)"/.exec(f.line)?.[1] || f.id);
    lines.push(`- ${members.length} files, e.g. ${titles.join('; ')}`);
  }
  return `\nFiles that are similar to each other fall into these natural clusters (a hint, not a rule):\n${lines.join('\n')}\n`;
}

const FILTERS_SCHEMA = {
  type: 'array',
  description: 'Only if the request asks to highlight some files; else empty.',
  items: { type: 'object', properties: { category: { type: 'string', enum: ['type', 'folder', 'author', 'medium', 'location', 'date'] }, value: { type: 'string' } }, required: ['category', 'value'] },
};

const PLAN_SCHEMAS = {
  groups: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'Two or three sentences explaining the arrangement.' },
      groups: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            description: { type: 'string', description: 'One sentence: what belongs here.' },
            parent: { type: 'string', description: 'Parent group name for a sub-group, or empty.' },
          },
          required: ['name', 'description', 'parent'],
        },
      },
      filters: FILTERS_SCHEMA,
    },
    required: ['summary', 'groups', 'filters'],
  },
  axes: (two) => ({
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'Two or three sentences explaining the axes.' },
      horizontal: {
        type: 'object',
        properties: { left: { type: 'string' }, right: { type: 'string' }, measures: { type: 'string', description: 'What runs from left to right.' } },
        required: ['left', 'right', 'measures'],
      },
      ...(two ? {
        vertical: {
          type: 'object',
          properties: { bottom: { type: 'string' }, top: { type: 'string' }, measures: { type: 'string', description: 'What runs from bottom to top.' } },
          required: ['bottom', 'top', 'measures'],
        },
      } : {}),
      filters: FILTERS_SCHEMA,
    },
    required: ['summary', 'horizontal', ...(two ? ['vertical'] : []), 'filters'],
  }),
};

const PLAN_ASK = {
  canvas: 'Decide 3–9 topics to cluster these files under on a canvas. For each, say in one sentence what belongs in it.',
  list: 'Decide the groups for an outline of these files (3–9 top-level groups; sub-groups only where they genuinely help). For each, say in one sentence what belongs in it.',
  quad: 'Decide two axes for a 2×2 chart, each with two opposite end labels, and say what each axis measures.',
  line: 'Decide one axis with two opposite end labels, and say what it measures.',
};

async function makePlan({ model, system, request, researchNotes, view, features, numCtx, onStep, signal }) {
  onStep('Planning');
  const hints = view === 'canvas' || view === 'list' ? clusterHints(features) : '';
  // Reasoning first, unconstrained — local models plan far better that way.
  // (Visible bullet points rather than the model's hidden "thinking" mode,
  // which gave the same plans ~5× slower.)
  const thought = await chat({
    model,
    numCtx,
    messages: [system, {
      role: 'user',
      content: `Request: ${request}\n${researchNotes ? `\nResearch notes:\n${researchNotes}\n` : ''}${hints}\n${PLAN_ASK[view]} First reason briefly in 3–6 bullet points, then state the plan.`,
    }],
  }, signal);
  const planText = clean(thought.message?.content);
  // …then the plan written out as JSON.
  const schema = view === 'canvas' || view === 'list' ? PLAN_SCHEMAS.groups : PLAN_SCHEMAS.axes(view === 'quad');
  const structured = await chat({
    model,
    numCtx: 8192,
    format: schema,
    messages: [{ role: 'user', content: `Request: ${request}\n\nHere is a plan for arranging files:\n${planText}\n\nWrite this plan as JSON.` }],
  }, signal);
  return parseJson(structured.message.content);
}

// ---- 5. Assign -------------------------------------------------------------------------

function batches(list) {
  const out = [];
  for (let i = 0; i < list.length; i += BATCH_SIZE) out.push(list.slice(i, i + BATCH_SIZE));
  return out;
}

async function assignGroups({ model, request, groups, features, embedModel, numCtx, onStep, signal }) {
  const groupVectors = await embedLabels(embedModel, groups.map((g) => `${g.name}: ${g.description}`), signal);
  const ranked = new Map(features.map((f) => [f.id, groups
    .map((g, j) => ({ name: g.name, score: similarity(f.vector, groupVectors[j]) }))
    .sort((a, b) => b.score - a.score)]));
  const groupList = groups.map((g) => `- ${g.name}: ${g.description}`).join('\n');
  const assignments = new Map();

  const all = batches(features);
  for (const [b, batch] of all.entries()) {
    onStep(`Placing files (${Math.min((b + 1) * BATCH_SIZE, features.length)} of ${features.length})`);
    const lines = batch.map((f) => `${f.line}\n   likely: ${ranked.get(f.id).slice(0, CANDIDATES).map((r) => r.name).join(', ')}`).join('\n');
    const reply = await chat({
      model,
      numCtx,
      format: {
        type: 'object',
        properties: {
          // Short keys (f/g/r): the model writes every one of these, and on a
          // local model each token costs time.
          a: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                f: { type: 'string', enum: batch.map((f) => f.id) },
                g: { type: 'string', enum: groups.map((g) => g.name) },
                r: { type: 'string', maxLength: REASON_MAX_CHARS, description: 'A few words about this file specifically, e.g. "Van Gogh still life of sunflowers".' },
              },
              required: ['f', 'g', 'r'],
            },
          },
        },
        required: ['a'],
      },
      messages: [{
        role: 'user',
        content: `Request: ${request}\n\nGroups:\n${groupList}\n\nPut each of these files in one group (the "likely" ones are its closest matches by content, but use judgement). Answer as {"a":[{"f": file id, "g": group, "r": short reason}]}.\n${lines}`,
      }],
    }, signal).catch((error) => { if (error.name === 'AbortError') throw error; return null; });
    const parsed = reply ? (() => { try { return JSON.parse(reply.message.content); } catch { return {}; } })() : {};
    for (const a of parsed.a || []) {
      if (!assignments.has(a.f)) assignments.set(a.f, { group: a.g, reason: shortReason(a.r) });
    }
  }
  // Anything missed: its closest group by content.
  for (const f of features) {
    if (!assignments.has(f.id)) assignments.set(f.id, { group: ranked.get(f.id)[0].name, reason: 'Closest match by content.' });
  }
  return { assignments, ranked };
}

async function assignBins({ model, request, axes, features, embedModel, numCtx, onStep, signal }) {
  const two = Boolean(axes.vertical);
  // Similarity-based scores toward each end (used as a nudge and a fallback).
  const ends = [axes.horizontal.left, axes.horizontal.right, ...(two ? [axes.vertical.bottom, axes.vertical.top] : [])];
  const endVectors = await embedLabels(embedModel, ends.map((e, i) => `${e} (${i < 2 ? axes.horizontal.measures : axes.vertical.measures})`), signal);
  const xScores = spread(features.map((f) => axisScore(f.vector, endVectors[0], endVectors[1])));
  const yScores = two ? spread(features.map((f) => axisScore(f.vector, endVectors[2], endVectors[3]))) : features.map(() => 0);
  const binOf = (score) => BINS[Math.min(4, Math.max(0, Math.round((score + 1) * 2)))];

  // The bins in the axes' own words, e.g. "very calm", "calm", "middle", "loud", "very loud".
  const binNames = (low, high) => [`very ${low}`, low, 'middle', high, `very ${high}`];
  const xBins = binNames(axes.horizontal.left, axes.horizontal.right);
  const yBins = two ? binNames(axes.vertical.bottom, axes.vertical.top) : [];
  const describe = `Horizontal axis (${axes.horizontal.measures}): from "${axes.horizontal.left}" to "${axes.horizontal.right}".`
    + (two ? `\nVertical axis (${axes.vertical.measures}): from "${axes.vertical.bottom}" (bottom) to "${axes.vertical.top}" (top).` : '');
  const results = new Map();

  for (const [b, batch] of batches(features).entries()) {
    onStep(`Placing files (${Math.min((b + 1) * BATCH_SIZE, features.length)} of ${features.length})`);
    const reply = await chat({
      model,
      numCtx,
      format: {
        type: 'object',
        properties: {
          p: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                f: { type: 'string', enum: batch.map((f) => f.id) },
                h: { type: 'string', enum: xBins },
                ...(two ? { v: { type: 'string', enum: yBins } } : {}),
                r: { type: 'string', maxLength: REASON_MAX_CHARS, description: 'A few words about this file specifically, e.g. "Crowded street festival, bright colour".' },
              },
              required: ['f', 'h', ...(two ? ['v'] : []), 'r'],
            },
          },
        },
        required: ['p'],
      },
      messages: [{ role: 'user', content: `Request: ${request}\n\n${describe}\n\nPlace each of these files on the axes. Answer as {"p":[{"f": file id, "h": horizontal position${two ? ', "v": vertical position' : ''}, "r": short reason}]}.\n${batch.map((f) => f.line).join('\n')}` }],
    }, signal).catch((error) => { if (error.name === 'AbortError') throw error; return null; });
    const parsed = reply ? (() => { try { return JSON.parse(reply.message.content); } catch { return {}; } })() : {};
    for (const p of parsed.p || []) {
      const xi = xBins.indexOf(p.h);
      const yi = two ? yBins.indexOf(p.v) : 2;
      if (xi >= 0 && yi >= 0 && !results.has(p.f)) results.set(p.f, { x: BINS[xi], y: BINS[yi], reason: shortReason(p.r) });
    }
  }

  const raw = features.map((f, i) => {
    const judged = results.get(f.id);
    const xBin = judged?.x || binOf(xScores[i]);
    const yBin = judged?.y || binOf(yScores[i]);
    return {
      feature: f,
      x: Math.max(-1, Math.min(1, BIN_POSITION[xBin] + BIN_NUDGE * xScores[i])),
      y: two ? Math.max(-1, Math.min(1, BIN_POSITION[yBin] + BIN_NUDGE * yScores[i])) : 0,
      reason: judged?.reason || 'Placed by how closely it matches each end.',
    };
  });
  const xRank = rankPositions(raw.map((p) => p.x));
  const yRank = two ? rankPositions(raw.map((p) => p.y)) : null;
  return raw.map((p, i) => ({
    ...p,
    x: (1 - RANK_WEIGHT) * p.x + RANK_WEIGHT * xRank[i],
    y: two ? (1 - RANK_WEIGHT) * p.y + RANK_WEIGHT * yRank[i] : 0,
  }));
}

// values → each one's rank among them, as -0.9…0.9 (ties share a rank).
function rankPositions(values) {
  if (values.length < 2) return values.map(() => 0);
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => {
    const first = sorted.indexOf(v);
    const last = sorted.lastIndexOf(v);
    return -0.9 + 1.8 * ((first + last) / 2) / (values.length - 1);
  });
}

// ---- 6. Review -------------------------------------------------------------------------

// Drops empty groups; folds single-file groups into their next-closest group
// (when there are enough groups that it won't erase the structure).
function reviewGroups(groups, assignments, ranked, features) {
  // Misfits: compare each file with the centre of each group's members.
  const byId = new Map(features.map((f) => [f.id, f]));
  const centres = new Map();
  for (const g of groups) {
    const members = [...assignments].filter(([, a]) => a.group === g.name).map(([id]) => byId.get(id).vector);
    if (members.length < 2) continue;
    centres.set(g.name, members[0].map((_, d) => members.reduce((sum, v) => sum + v[d], 0) / members.length));
  }
  for (const [fileId, a] of assignments) {
    const vector = byId.get(fileId).vector;
    const own = centres.get(a.group);
    if (!own) continue;
    let best = { name: a.group, score: similarity(vector, own) };
    for (const [name, centre] of centres) {
      const score = similarity(vector, centre);
      if (name !== a.group && score > best.score) best = { name, score };
    }
    if (best.name !== a.group && best.score - similarity(vector, own) > MISFIT_MARGIN) {
      a.group = best.name;
      a.reason = `${a.reason ? `${a.reason} — ` : ''}closer to the rest of this group`;
    }
  }

  const counts = () => {
    const c = new Map(groups.map((g) => [g.name, 0]));
    for (const a of assignments.values()) c.set(a.group, (c.get(a.group) || 0) + 1);
    return c;
  };
  let count = counts();
  if (groups.length > 3) {
    for (const [fileId, a] of assignments) {
      if (count.get(a.group) !== 1) continue;
      const next = ranked.get(fileId).find((r) => r.name !== a.group && count.get(r.name) >= 1);
      if (next) { a.group = next.name; count = counts(); }
    }
  }
  return groups.filter((g) => count.get(g.name) > 0);
}

// The plan's own summary is written before any file is placed, so it tends to
// be generic; this one describes what actually came out.
async function finalSummary({ model, request, result, signal }) {
  let outline;
  if (result.axes) {
    const a = result.axes;
    outline = `Horizontal axis: ${a.left} → ${a.right}.${a.top ? ` Vertical axis: ${a.bottom} → ${a.top}.` : ''} ${result.placements.length} files placed.`;
  } else {
    const counts = new Map();
    for (const a of result.assignments) counts.set(a.topic || a.group, (counts.get(a.topic || a.group) || 0) + 1);
    outline = [...counts].map(([name, n]) => `${name} (${n})`).join(', ');
  }
  const reply = await chat({
    model,
    numCtx: 4096,
    messages: [{ role: 'user', content: `Request: ${request}\nArrangement: ${outline}\n\nIn two plain sentences, tell the user how their files were arranged and what stands out. No preamble.` }],
  }, signal);
  return clean(reply.message?.content).slice(0, 400);
}

// ---- Organize ----------------------------------------------------------------------------

// files: the workspace's file records. settings: Organize settings.
// → { view, summary, filters, topics + assignments | groups + assignments | axes + placements }
async function organize({ files, annotations, partial = false, read = {}, extras = {}, prompt, arrangeAs, settings, researchKey, onStep, signal }) {
  const { model, embedModel, visionModel, describeImages } = settings;
  if (files.length === 0) throw new AiError('Add a folder with some files first');
  const request = `${clean(prompt) || 'Organise these files in the most useful way.'}${partial ? ' (These are a selection of the user’s files.)' : ''}`;

  onStep(`Reading ${files.length} files`);
  const features = await buildFeatures(files, { model, embedModel, visionModel, describeImages, onStep, signal, read });
  const catalog = features.map((f) => f.line).join('\n') + connectionsText(features, annotations);
  const numCtx = contextFor(catalog);
  const system = systemMessage(catalog);

  let researchNotes = '';
  if (researchKey) researchNotes = await research({ model, system, request, key: researchKey, numCtx, onStep, signal });
  else if (settings.webSearch) onStep('Web search is on, but no Ollama key is saved — skipping research');

  let view = arrangeAs;
  if (!VIEW_NAMES[view]) {
    onStep('Choosing a view');
    view = await chooseView({ model, system, request, numCtx, signal });
  }

  const plan = await makePlan({ model, system, request, researchNotes, view, features, numCtx, onStep, signal });
  const pathOf = new Map(features.map((f) => [f.id, f.file.path]));
  const result = { view, summary: clean(plan.summary), filters: (plan.filters || []).filter((f) => f?.category && f?.value) };

  if (view === 'canvas' || view === 'list') {
    const seen = new Set();
    let groups = (plan.groups || [])
      .map((g) => ({ name: clean(g.name), description: clean(g.description), parent: clean(g.parent) }))
      .filter((g) => g.name && !seen.has(g.name.toLowerCase()) && seen.add(g.name.toLowerCase()));
    if (groups.length === 0) throw new AiError('The model didn’t come up with any groups — try rephrasing the request');
    const { assignments, ranked } = await assignGroups({ model, request, groups, features, embedModel, numCtx, onStep, signal });
    onStep('Reviewing');
    groups = reviewGroups(groups, assignments, ranked, features);
    result.groupList = groups; // for the extras (frame notes), dropped below
    const list = [...assignments].map(([id, a]) => ({ path: pathOf.get(id), reason: a.reason, [view === 'canvas' ? 'topic' : 'group']: a.group }));
    if (view === 'canvas') Object.assign(result, { topics: groups.map((g) => g.name), assignments: list });
    else Object.assign(result, { groups: groups.map(({ name, parent }) => ({ name, parent: groups.some((g) => g.name === parent) ? parent : '' })), assignments: list });
  } else {
    const axes = {
      horizontal: { left: clean(plan.horizontal?.left) || 'Left', right: clean(plan.horizontal?.right) || 'Right', measures: clean(plan.horizontal?.measures) },
      ...(view === 'quad' ? { vertical: { bottom: clean(plan.vertical?.bottom) || 'Bottom', top: clean(plan.vertical?.top) || 'Top', measures: clean(plan.vertical?.measures) } } : {}),
    };
    const placed = await assignBins({ model, request, axes, features, embedModel, numCtx, onStep, signal });
    Object.assign(result, {
      axes: { left: axes.horizontal.left, right: axes.horizontal.right, ...(axes.vertical ? { top: axes.vertical.top, bottom: axes.vertical.bottom } : {}) },
      placements: placed.map((p) => ({ path: p.feature.file.path, x: p.x, y: p.y, reason: p.reason })),
    });
  }
  if (Object.values(extras).some(Boolean)) {
    const arrangement = result.topics ? `topics: ${result.topics.join(', ')}` : result.groups ? `groups: ${result.groups.map((g) => g.name).join(', ')}`
      : `axis ${result.axes.left} → ${result.axes.right}${result.axes.top ? `; ${result.axes.bottom} → ${result.axes.top}` : ''}`;
    Object.assign(result, await localExtras({ model, system, request, extras, features, arrangement, groups: result.groupList, view, numCtx, onStep, signal }).catch((error) => {
      if (error.name === 'AbortError') throw error;
      onStep('Couldn’t add the extras — continuing without');
      return {};
    }));
  }
  delete result.groupList;
  onStep('Summarising');
  result.summary = await finalSummary({ model, request, result, signal }).catch((error) => {
    if (error.name === 'AbortError') throw error;
    return result.summary;
  }) || result.summary;
  onStep('Done');
  return result;
}

// Shared with the Claude pipeline (organize-claude.js).
module.exports = { organize, VIEW_NAMES, FILTERS_SCHEMA, PLAN_ASK, systemMessage, shortReason };
