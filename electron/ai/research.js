// Optional web research before planning (Settings → web search on, with an
// Ollama key): the model may call web_search / web_fetch (Ollama's hosted web
// API) a few times, then writes short notes that inform the plan.
const { chat } = require('./ollama');

const OLLAMA_WEB = 'https://ollama.com/api';
const MAX_TOOL_ROUNDS = 6;
const TOOL_RESULT_LIMIT = 8000; // characters per tool result

const WEB_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web. Returns titles, URLs and snippets.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: 'Fetch one web page by URL and return its main text.',
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    },
  },
];

async function callWebTool(name, args, key, signal) {
  const endpoint = name === 'web_search' ? 'web_search' : 'web_fetch';
  const body = name === 'web_search' ? { query: String(args.query || ''), max_results: 5 } : { url: String(args.url || '') };
  try {
    const res = await fetch(`${OLLAMA_WEB}/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal,
    });
    if (res.status === 401 || res.status === 403) return 'Web search failed: the Ollama key was rejected.';
    if (!res.ok) return `Web request failed (${res.status}).`;
    return JSON.stringify(await res.json()).slice(0, TOOL_RESULT_LIMIT);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return 'Web request failed: no connection.';
  }
}

const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();

// → research notes ('' if nothing was worth looking up)
async function research({ model, system, request, key, numCtx, onStep, signal }) {
  onStep('Thinking about what to look up');
  const messages = [
    system,
    { role: 'user', content: `Request: ${request}\n\nIf web research would help (e.g. unfamiliar artists, places, movements, terms), use the web tools. Then write brief notes of what you learned that matters for arranging these files. If no research is needed, just say so.` },
  ];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const reply = await chat({ model, messages, tools: WEB_TOOLS, numCtx }, signal);
    messages.push(reply.message);
    const calls = reply.message.tool_calls || [];
    if (calls.length === 0) return clean(reply.message.content);
    for (const call of calls) {
      const { name, arguments: args } = call.function;
      onStep(name === 'web_search' ? `Searching: ${clean(args.query)}` : `Reading: ${clean(args.url)}`);
      messages.push({ role: 'tool', tool_name: name, content: await callWebTool(name, args, key, signal) });
    }
  }
  return '';
}

module.exports = { research };
