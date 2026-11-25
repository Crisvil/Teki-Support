// AI agent connectors for the TEKI SUPPORT vendor channels.
// Each vendor channel in config.json has an "agent" with a "provider".
// Keys and settings come from prototype/.env (see .env.example).
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

// A member's personal API key (v5.4) is applied only for that one request, via this per-call override.
const personal = new AsyncLocalStorage();
const env = k => { const o = personal.getStore(); return ((o && o[k] != null ? o[k] : process.env[k]) || '').trim(); };
const TIMEOUT = 60000;

async function postJson(url, body, headers = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT)
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!r.ok) {
    const msg = (data.error && (data.error.message || data.error)) || data.message || data[0]?.message || text.slice(0, 300);
    throw new Error(`HTTP ${r.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return data;
}

// ---------- providers ----------
// call({ system, turns }) -> reply text.  turns = [{ role: 'user'|'assistant', text }]
const PROVIDERS = {
  anthropic: {
    label: 'Anthropic Claude API',
    needs: ['ANTHROPIC_API_KEY'],
    model: () => env('ANTHROPIC_MODEL') || 'claude-sonnet-4-5',
    async call({ system, turns }) {
      const d = await postJson('https://api.anthropic.com/v1/messages', {
        model: this.model(), max_tokens: 1024, system,
        messages: turns.map(t => ({ role: t.role, content: t.text }))
      }, { 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' });
      return d.content.map(c => c.text || '').join('\n');
    }
  },

  openai: {
    label: 'OpenAI API',
    needs: ['OPENAI_API_KEY'],
    model: () => env('OPENAI_MODEL') || 'gpt-4.1-mini',
    async call({ system, turns }) {
      const base = env('OPENAI_BASE_URL') || 'https://api.openai.com/v1';
      const d = await postJson(`${base}/chat/completions`, {
        model: this.model(),
        messages: [{ role: 'system', content: system }, ...turns.map(t => ({ role: t.role, content: t.text }))]
      }, { authorization: `Bearer ${env('OPENAI_API_KEY')}` });
      return d.choices[0].message.content;
    }
  },

  // xAI Grok: OpenAI-compatible chat completions (https://api.x.ai/v1). Set XAI_MODEL to the Grok model you have access to.
  xai: {
    label: 'Grok (xAI)',
    needs: ['XAI_API_KEY'],
    model: () => env('XAI_MODEL') || 'grok-4',
    async call({ system, turns }) {
      const base = (env('XAI_BASE_URL') || 'https://api.x.ai/v1').replace(/\/$/, '');
      const d = await postJson(`${base}/chat/completions`, {
        model: this.model(),
        messages: [{ role: 'system', content: system }, ...turns.map(t => ({ role: t.role, content: t.text }))]
      }, { authorization: `Bearer ${env('XAI_API_KEY')}` });
      return d.choices[0].message.content;
    }
  },

  // SuperAGI (open-source agent platform). Set SUPERAGI_BASE_URL, SUPERAGI_API_KEY and the agent id.
  // The run path is configurable because it depends on your SuperAGI deployment; check its API docs.
  superagi: {
    label: 'SuperAGI',
    needs: ['SUPERAGI_API_KEY', 'SUPERAGI_AGENT_ID'],
    model: () => 'agent ' + env('SUPERAGI_AGENT_ID'),
    async call({ system, turns }) {
      const base = (env('SUPERAGI_BASE_URL') || 'https://app.superagi.com/api').replace(/\/$/, '');
      const path = (env('SUPERAGI_RUN_PATH') || '/agent/{id}/run').replace('{id}', encodeURIComponent(env('SUPERAGI_AGENT_ID')));
      const input = [system, ...turns.map(t => `${t.role === 'user' ? 'User' : 'Agent'}: ${t.text}`)].join('\n\n');
      const d = await postJson(`${base}${path}`, { input }, { 'x-api-key': env('SUPERAGI_API_KEY') });
      return d.output || d.response || d.text || JSON.stringify(d);
    }
  },

  // Built-in TEKI Manager: no outside vendor. It answers from the member's own tasks and tickets (see server.js managerAdvice).
  teki: {
    label: 'TEKI Manager (built-in)',
    needs: [],
    model: () => 'built-in',
    async call() { return ''; }
  },

  gemini: {
    label: 'Google Gemini API',
    needs: ['GEMINI_API_KEY'],
    model: () => env('GEMINI_MODEL') || 'gemini-2.5-flash',
    async call({ system, turns }) {
      const d = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${this.model()}:generateContent`, {
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map(t => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] }))
      }, { 'x-goog-api-key': env('GEMINI_API_KEY') });
      const parts = d.candidates?.[0]?.content?.parts || [];
      return parts.map(p => p.text || '').join('\n') || '(no answer - the response may have been blocked)';
    }
  },

  azure: {
    label: 'Azure OpenAI (Microsoft)',
    needs: ['AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_DEPLOYMENT'],
    model: () => env('AZURE_OPENAI_DEPLOYMENT'),
    async call({ system, turns }) {
      const ver = env('AZURE_OPENAI_API_VERSION') || '2024-10-21';
      const url = `${env('AZURE_OPENAI_ENDPOINT').replace(/\/$/, '')}/openai/deployments/${this.model()}/chat/completions?api-version=${ver}`;
      const d = await postJson(url, {
        messages: [{ role: 'system', content: system }, ...turns.map(t => ({ role: t.role, content: t.text }))]
      }, { 'api-key': env('AZURE_OPENAI_API_KEY') });
      return d.choices[0].message.content;
    }
  },

  bedrock: {
    label: 'Amazon Bedrock (Converse API)',
    needs: ['AWS_BEARER_TOKEN_BEDROCK'],
    model: () => env('BEDROCK_MODEL_ID') || 'us.amazon.nova-lite-v1:0',
    async call({ system, turns }) {
      const region = env('AWS_REGION') || 'us-east-1';
      const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(this.model())}/converse`;
      const d = await postJson(url, {
        system: [{ text: system }],
        messages: turns.map(t => ({ role: t.role, content: [{ text: t.text }] })),
        inferenceConfig: { maxTokens: 1024 }
      }, { authorization: `Bearer ${env('AWS_BEARER_TOKEN_BEDROCK')}` });
      return d.output.message.content.map(c => c.text || '').join('\n');
    }
  },

  agentforce: {
    label: 'Salesforce Agentforce (Agent API)',
    needs: ['SF_MY_DOMAIN', 'SF_CLIENT_ID', 'SF_CLIENT_SECRET', 'SF_AGENT_ID'],
    model: () => env('SF_AGENT_ID'),
    session: null,
    async token() {
      const r = await fetch(`https://${env('SF_MY_DOMAIN')}/services/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env('SF_CLIENT_ID'), client_secret: env('SF_CLIENT_SECRET') }),
        signal: AbortSignal.timeout(TIMEOUT)
      });
      const d = await r.json();
      if (!r.ok) throw new Error(`Salesforce login failed: ${d.error_description || d.error || r.status}`);
      return d.access_token;
    },
    async call({ turns }) {
      const api = 'https://api.salesforce.com/einstein/ai-agent/v1';
      if (!this.session || Date.now() - this.session.started > 20 * 60000) {
        const token = await this.token();
        const s = await postJson(`${api}/agents/${env('SF_AGENT_ID')}/sessions`, {
          externalSessionKey: crypto.randomUUID(),
          instanceConfig: { endpoint: `https://${env('SF_MY_DOMAIN')}` },
          streamingCapabilities: { chunkTypes: ['Text'] },
          bypassUser: true
        }, { authorization: `Bearer ${token}` });
        this.session = { id: s.sessionId, token, seq: 0, started: Date.now() };
      }
      const last = turns[turns.length - 1].text;
      const d = await postJson(`${api}/sessions/${this.session.id}/messages`, {
        message: { sequenceId: ++this.session.seq, type: 'Text', text: last }
      }, { authorization: `Bearer ${this.session.token}` });
      return (d.messages || []).map(m => m.message).filter(Boolean).join('\n') || '(Agentforce returned no text)';
    }
  },

  servicenow: {
    label: 'ServiceNow (Scripted REST webhook)',
    needs: ['SERVICENOW_WEBHOOK_URL'],
    model: () => 'webhook',
    async call({ system, turns, meta }) {
      const headers = {};
      if (env('SERVICENOW_USER')) headers.authorization = 'Basic ' + Buffer.from(`${env('SERVICENOW_USER')}:${env('SERVICENOW_PASSWORD')}`).toString('base64');
      const d = await postJson(env('SERVICENOW_WEBHOOK_URL'), {
        message: turns[turns.length - 1].text, user: meta.user, channel: meta.channel, system, history: turns
      }, headers);
      return d.reply || d.result?.reply || d.result || JSON.stringify(d);
    }
  },

  // Any OpenAI-compatible endpoint (LM Studio, vLLM, OpenRouter, Groq, a vendor gateway...)
  compatible: {
    label: 'OpenAI-compatible endpoint',
    needs: ['COMPAT_BASE_URL'],
    model: () => env('COMPAT_MODEL') || 'default',
    async call({ system, turns }) {
      const headers = env('COMPAT_API_KEY') ? { authorization: `Bearer ${env('COMPAT_API_KEY')}` } : {};
      const d = await postJson(`${env('COMPAT_BASE_URL').replace(/\/$/, '')}/chat/completions`, {
        model: this.model(),
        messages: [{ role: 'system', content: system }, ...turns.map(t => ({ role: t.role, content: t.text }))]
      }, headers);
      return d.choices[0].message.content;
    }
  },

  // Free, runs on your own PC: https://ollama.com  ->  ollama pull llama3.2
  ollama: {
    label: 'Ollama (local, free)',
    needs: ['OLLAMA_URL'],
    model: () => env('OLLAMA_MODEL') || 'llama3.2',
    async call({ system, turns }) {
      const d = await postJson(`${env('OLLAMA_URL').replace(/\/$/, '')}/api/chat`, {
        model: this.model(), stream: false,
        messages: [{ role: 'system', content: system }, ...turns.map(t => ({ role: t.role, content: t.text }))]
      });
      return d.message.content;
    }
  }
};

const isReady = key => !!PROVIDERS[key] && PROVIDERS[key].needs.every(n => env(n));

// Which provider actually answers for an agent: its own, else the fallback.
function resolve(agent) {
  if (isReady(agent.provider)) return { key: agent.provider, fallback: false };
  const fb = env('FALLBACK_PROVIDER');
  if (fb && isReady(fb)) return { key: fb, fallback: true };
  return null;
}

function agentStatus(channel) {
  const a = channel.agent;
  const p = PROVIDERS[a.provider];
  const r = resolve(a);
  return {
    channel: channel.id, name: a.name, handle: a.handle, provider: a.provider,
    providerLabel: p ? p.label : a.provider,
    needs: p ? p.needs : [],
    state: !r ? 'offline' : r.fallback ? 'fallback' : 'connected',
    via: r ? PROVIDERS[r.key].label : null,
    model: r ? PROVIDERS[r.key].model() : null
  };
}

// Turn channel history into alternating user/assistant turns (needed by Claude, Gemini, Bedrock).
function buildTurns(history, agentName) {
  const turns = [];
  for (const m of history) {
    if (m.kind === 'system') continue;
    const role = m.user === agentName ? 'assistant' : 'user';
    if (role === 'assistant' && !turns.length) continue;
    const text = role === 'user' ? `${m.user}: ${m.text}` : m.text;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text += '\n' + text;
    else turns.push({ role, text });
  }
  while (turns.length && turns[turns.length - 1].role !== 'user') turns.pop();
  return turns;
}

// Vendors a member can connect with their own key, and the settings each needs.
const PERSONAL = {
  anthropic: { label: 'Claude (Anthropic)', fields: [['ANTHROPIC_API_KEY', 'API key', true], ['ANTHROPIC_MODEL', 'Model (optional)']], help: 'console.anthropic.com > Settings > API keys' },
  openai: { label: 'ChatGPT (OpenAI)', fields: [['OPENAI_API_KEY', 'API key', true], ['OPENAI_MODEL', 'Model (optional)']], help: 'platform.openai.com/api-keys' },
  gemini: { label: 'Gemini (Google)', fields: [['GEMINI_API_KEY', 'API key', true], ['GEMINI_MODEL', 'Model (optional)']], help: 'aistudio.google.com/apikey' },
  azure: { label: 'Copilot (Azure OpenAI)', fields: [['AZURE_OPENAI_ENDPOINT', 'Endpoint'], ['AZURE_OPENAI_API_KEY', 'API key', true], ['AZURE_OPENAI_DEPLOYMENT', 'Deployment name'], ['AZURE_OPENAI_API_VERSION', 'API version (optional)']], help: 'Azure portal > your Azure OpenAI resource > Keys and Endpoint' },
  xai: { label: 'Grok (xAI)', fields: [['XAI_API_KEY', 'API key', true], ['XAI_MODEL', 'Model (optional)']], help: 'console.x.ai > API keys' },
  bedrock: { label: 'Bedrock (AWS)', fields: [['AWS_BEARER_TOKEN_BEDROCK', 'Bedrock API key', true], ['AWS_REGION', 'Region (optional)'], ['BEDROCK_MODEL_ID', 'Model ID (optional)']], help: 'AWS console > Amazon Bedrock > API keys' }
};
const withPersonal = (overrides, fn) => (overrides ? personal.run(overrides, fn) : fn());

// Quick check that a member's key works (a one-word reply).
async function testPersonal(provider, overrides) {
  const p = PROVIDERS[provider];
  if (!p || !PERSONAL[provider]) throw new Error('This vendor does not support personal keys.');
  return withPersonal(overrides, async () => {
    const missing = p.needs.filter(n => !env(n));
    if (missing.length) throw new Error('Missing: ' + missing.join(', '));
    const out = await p.call({ system: 'Reply with the single word OK.', turns: [{ role: 'user', text: 'Connection test from TEKI SUPPORT. Reply OK.' }], meta: { user: 'TEKI', channel: 'test' } });
    return { ok: true, reply: String(out || '').trim().slice(0, 60), model: p.model() };
  });
}

async function ask(channel, history, meta) {
  // a member's own key for this vendor answers their question (falls back to the team setup if it fails)
  if (meta && meta.personal && meta.personal.provider === channel.agent.provider) {
    const { provider, overrides, owner } = meta.personal;
    try {
      return await withPersonal(overrides, async () => {
        const p = PROVIDERS[provider];
        const system = systemPrompt(channel, false, meta);
        const turns = buildTurns(history, channel.agent.name);
        if (!turns.length) return null;
        const text = await p.call({ system, turns, meta });
        return { author: channel.agent.name, personal: owner, text: (text || '').trim() || '(empty reply)' };
      });
    } catch (e) {
      if (!resolve(channel.agent)) throw new Error(`your personal key failed (${e.message})`);
      meta = { ...meta, personalError: e.message };
    }
  }
  const a = channel.agent;
  const r = resolve(a);
  if (!r) {
    const p = PROVIDERS[a.provider];
    return {
      author: a.name,
      text: `I'm not connected yet. To connect me, add ${p ? p.needs.map(n => '`' + n + '`').join(', ') : 'the provider settings'} to prototype/.env and restart the server.\n` +
        'No vendor key yet? Install Ollama (free) and set `FALLBACK_PROVIDER=ollama` so every agent can answer locally.'
    };
  }
  const p = PROVIDERS[r.key];
  const system = systemPrompt(channel, r.fallback, meta);
  const turns = buildTurns(history, r.fallback ? `${a.name} (via ${p.label})` : a.name);
  if (!turns.length) return null;
  const text = await p.call({ system, turns, meta });
  return { author: r.fallback ? `${a.name} (via ${p.label})` : a.name, text: (text || '').trim() || '(empty reply)', personalError: meta && meta.personalError };
}
function systemPrompt(channel, fallback, meta) {
  const a = channel.agent;
  return `You are the ${a.name} integration assistant in TEKI SUPPORT, a chat server for technical support engineers and IT specialists. ` +
    `Channel #${channel.name}: ${channel.topic}. Help engineers integrate, configure and troubleshoot this product for their clients. ` +
    'Give short, practical answers with numbered steps, commands or config snippets. Say so when you are unsure. Never ask for or repeat secrets.' +
    (fallback ? ` You are a general model answering on behalf of the ${a.name} channel; do not claim to be ${a.name} itself.` : '') +
    (meta && meta.kb ? `\n\nRelevant articles from the team's knowledge base (prefer these fixes when they apply):\n${meta.kb}` : '');
}

// One-off prompt with a custom system message (used for task extraction and key tests).
async function complete(agent, system, text) {
  const r = resolve(agent);
  if (!r) return null;
  const out = await PROVIDERS[r.key].call({ system, turns: [{ role: 'user', text }], meta: { user: 'TEKI', channel: 'tasks' } });
  return { text: (out || '').trim(), via: PROVIDERS[r.key].label };
}
function reset() { PROVIDERS.agentforce.session = null; }

module.exports = { ask, agentStatus, buildTurns, complete, reset, resolve, PROVIDERS, PERSONAL, testPersonal };
