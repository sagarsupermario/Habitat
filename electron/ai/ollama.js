// Talking to Ollama (the local model runner) at localhost:11434: chat,
// embeddings, which models are installed and what each can do, downloads.
const OLLAMA = 'http://127.0.0.1:11434';

class AiError extends Error {}

async function ollama(endpoint, body, signal) {
  let res;
  try {
    res = await fetch(`${OLLAMA}${endpoint}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new AiError('Ollama isn’t running — open the Ollama app (ollama.com)');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (res.status === 404 && /not found/i.test(text)) throw new AiError('A model Organize needs isn’t downloaded — see Settings');
    throw new AiError(`Ollama returned an error (${res.status})`);
  }
  return res.json();
}

// numCtx: how much text the model can hold at once (tokens). Bigger costs memory.
function chat({ model, messages, tools, format, think = false, numCtx = 16384, temperature = 0.3 }, signal) {
  return ollama('/api/chat', {
    model, messages, tools, format, think, stream: false, options: { num_ctx: numCtx, temperature },
  }, signal);
}

// texts → one vector per text (cosine-comparable).
async function embed(model, texts, signal) {
  const out = [];
  const BATCH = 32;
  for (let i = 0; i < texts.length; i += BATCH) {
    const res = await ollama('/api/embed', { model, input: texts.slice(i, i + BATCH) }, signal);
    out.push(...(res.embeddings || []));
  }
  return out;
}

// Installed models with what they can do (tools, vision, embedding).
async function listModels() {
  const tags = await ollama('/api/tags');
  return Promise.all((tags.models || []).map(async (m) => {
    const info = await ollama('/api/show', { model: m.name }).catch(() => ({}));
    const caps = info.capabilities || [];
    return { name: m.name, size: m.size, tools: caps.includes('tools'), vision: caps.includes('vision'), embedding: caps.includes('embedding') };
  }));
}

// Streams download progress: onProgress({ status, completed, total }).
async function pullModel(name, onProgress) {
  const res = await fetch(`${OLLAMA}/api/pull`, { method: 'POST', body: JSON.stringify({ model: name, stream: true }) })
    .catch(() => { throw new AiError('Ollama isn’t running — open the Ollama app (ollama.com)'); });
  if (!res.ok || !res.body) throw new AiError(`Couldn’t download ${name}`);
  const decoder = new TextDecoder();
  let buffered = '';
  for await (const chunk of res.body) {
    buffered += decoder.decode(chunk, { stream: true });
    const lines = buffered.split('\n');
    buffered = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.error) throw new AiError(event.error);
      onProgress(event);
    }
  }
}

module.exports = { AiError, chat, embed, listModels, pullModel };
