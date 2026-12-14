// Claude (Anthropic's Messages API), for Organize when Settings → AI is set to
// Claude. Called only from the main process; the key never reaches the page.
//   ask()      a plain request → its text (web research uses this, with
//              Claude's own web search tool)
//   callTool() a request that must answer by filling in one tool's input —
//              how Organize gets reliably shaped JSON (plans, placements)
// Both report the request's token usage (input, cached input, output) via onUsage.
const { AiError } = require('./ollama');

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';
const RETRIES = 2; // for rate limits and overloads
const webSearchTool = (maxUses) => ({ type: 'web_search_20250305', name: 'web_search', max_uses: maxUses });

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); }, { once: true });
});

async function request(key, body, signal) {
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': API_VERSION },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new AiError('Couldn’t reach Claude — check your internet connection');
    }
    if (res.ok) return res.json();
    const detail = await res.json().catch(() => ({}));
    const retryable = res.status === 429 || res.status === 529 || res.status >= 500;
    if (retryable && attempt < RETRIES) {
      const after = Number(res.headers.get('retry-after'));
      await wait((Number.isFinite(after) && after > 0 ? after : 2 ** attempt * 5) * 1000, signal);
      continue;
    }
    if (res.status === 401) throw new AiError('Your Claude API key was rejected — check it in Settings');
    if (res.status === 403) throw new AiError('Your Claude API key isn’t allowed to use this model');
    if (res.status === 429) throw new AiError('Claude’s rate limit was reached — try again in a minute');
    if (res.status === 529) throw new AiError('Claude is overloaded right now — try again shortly');
    throw new AiError(`Claude couldn’t do that: ${detail.error?.message || `error ${res.status}`}`);
  }
}

// The workspace catalog goes in the system prompt, marked for caching, so the
// several requests of one Organize run read it from the cache (about a tenth
// of the price) after the first. The cache covers everything up to the mark —
// tools, then system — so every request in a run must send the same tools.
function systemBlocks(text) {
  return [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];
}

const reportUsage = (data, onUsage) => onUsage?.({
  input: data.usage?.input_tokens || 0,
  cached: (data.usage?.cache_read_input_tokens || 0),
  cacheWrite: (data.usage?.cache_creation_input_tokens || 0),
  output: data.usage?.output_tokens || 0,
});

// → the reply's text. webSearch: how many searches Claude may run first (0 = none).
async function ask({ key, model, system, prompt, webSearch = 0, maxTokens = 1000, onUsage }, signal) {
  const data = await request(key, {
    model,
    max_tokens: maxTokens,
    system: systemBlocks(system),
    messages: [{ role: 'user', content: prompt }],
    ...(webSearch ? { tools: [webSearchTool(webSearch)] } : {}),
  }, signal);
  reportUsage(data, onUsage);
  return data.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim();
}

// tools: the run's fixed tool list; name: the one Claude must fill in now.
// → { input, truncated } (truncated: the answer hit max_tokens, so its end may be missing).
async function callTool({ key, model, system, prompt, tools, name, maxTokens = 16000, onUsage }, signal) {
  const data = await request(key, {
    model,
    max_tokens: maxTokens,
    system: systemBlocks(system),
    messages: [{ role: 'user', content: prompt }],
    tools,
    tool_choice: { type: 'tool', name },
  }, signal);
  reportUsage(data, onUsage);
  const use = data.content.find((block) => block.type === 'tool_use' && block.name === name);
  if (!use) throw new AiError('Claude didn’t return a plan — try again');
  return { input: use.input || {}, truncated: data.stop_reason === 'max_tokens' };
}

module.exports = { ask, callTool };
