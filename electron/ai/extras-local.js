// Organize's extras with a local model (Ollama), after the arrangement is
// settled — the same result fields as the Claude pipeline (organize-claude.js
// collectExtras), each only when switched on:
//   connections   one request: arrows for implications the arrangement doesn't show
//   importance / tags / details   per file, in small batches (short JSON keys)
//   groupNotes    the groups' own descriptions, when frames are on
const { chat } = require('./ollama');

const BATCH_SIZE = 15;
const MAX_CONNECTIONS = 6;

const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const parse = (content) => { try { return JSON.parse(content); } catch { return {}; } };

function batches(list) {
  const out = [];
  for (let i = 0; i < list.length; i += BATCH_SIZE) out.push(list.slice(i, i + BATCH_SIZE));
  return out;
}

// arrangement: a short text of how files were arranged (groups or axes).
async function localExtras({ model, system, request, extras, features, arrangement, groups, view, numCtx, onStep, signal }) {
  const out = { frames: Boolean(extras.frames) && view === 'canvas' };
  const byId = new Map(features.map((f) => [f.id, f]));
  const pathOf = (id) => byId.get(id)?.file.path;

  if (extras.connections) {
    onStep('Looking for connections');
    const reply = await chat({
      model,
      numCtx,
      messages: [system, { role: 'user', content: `Request: ${request}\nArrangement: ${arrangement}\n\nList arrows from one file to another, only where one implies, answers, leads to or depends on the other in a way the arrangement itself won't show (never just "same group" or neighbours on an axis), or where the request asks for links. At most ${MAX_CONNECTIONS}; an empty list is fine. Each label 1–4 words.` }],
      format: {
        type: 'object',
        properties: { c: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' }, l: { type: 'string' } }, required: ['a', 'b', 'l'] } } },
        required: ['c'],
      },
    }, signal);
    const seen = new Set();
    out.connections = (parse(reply.message?.content).c || []).filter((c) => {
      const pair = [c.a, c.b].sort().join('|');
      if (!pathOf(c.a) || !pathOf(c.b) || c.a === c.b || seen.has(pair)) return false;
      seen.add(pair);
      return true;
    }).slice(0, MAX_CONNECTIONS).map((c) => ({ from: pathOf(c.a), to: pathOf(c.b), label: clean(c.l).slice(0, 40) }));
  }

  if (extras.importance || extras.tags || extras.details) {
    const asks = [
      extras.importance && 's: "L" for the few files most central to the request, "S" for marginal ones, "" for most.',
      extras.tags && 't: 1–3 short lower-case tags, comma-separated, reusing the same tags across files.',
      extras.details && 'd: only missing title / author / date / medium you are confident of (omit unknown).',
    ].filter(Boolean).join('\n');
    if (extras.importance) out.sizes = {};
    if (extras.tags) out.tags = {};
    if (extras.details) out.details = {};
    for (const [b, batch] of batches(features).entries()) {
      onStep(`Adding details (${Math.min((b + 1) * BATCH_SIZE, features.length)} of ${features.length})`);
      const reply = await chat({
        model,
        numCtx,
        messages: [system, { role: 'user', content: `Request: ${request}\n\nFor each of these files: ${batch.map((f) => f.id).join(', ')}\n${asks}` }],
        format: {
          type: 'object',
          properties: {
            r: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  f: { type: 'string' },
                  s: { type: 'string' },
                  t: { type: 'string' },
                  d: { type: 'object', properties: { title: { type: 'string' }, author: { type: 'string' }, date: { type: 'string' }, medium: { type: 'string' } } },
                },
                required: ['f'],
              },
            },
          },
          required: ['r'],
        },
      }, signal);
      for (const x of parse(reply.message?.content).r || []) {
        const p = pathOf(x.f);
        if (!p) continue;
        if (out.sizes && (x.s === 'L' || x.s === 'S')) out.sizes[p] = x.s;
        if (out.tags) {
          const tags = String(x.t || '').split(',').map((t) => clean(t).toLowerCase()).filter(Boolean).slice(0, 3);
          if (tags.length) out.tags[p] = tags;
        }
        if (out.details) {
          const d = Object.fromEntries(['title', 'author', 'date', 'medium'].map((k) => [k, clean(x.d?.[k])]).filter(([, v]) => v));
          if (Object.keys(d).length) out.details[p] = d;
        }
      }
    }
  }
  if (out.frames) out.groupNotes = Object.fromEntries((groups || []).filter((g) => g.description).map((g) => [g.name, g.description]));
  return out;
}

module.exports = { localExtras };
