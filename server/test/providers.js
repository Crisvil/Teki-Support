// Checks that every provider builds the right request and reads the reply (fetch is mocked).
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); };
const replies = {
  'api.anthropic.com': { content: [{ type: 'text', text: 'claude ok' }] },
  'api.openai.com': { choices: [{ message: { content: 'openai ok' } }] },
  'generativelanguage.googleapis.com': { candidates: [{ content: { parts: [{ text: 'gemini ok' }] } }] },
  'openai.azure.com': { choices: [{ message: { content: 'azure ok' } }] },
  'bedrock-runtime': { output: { message: { content: [{ text: 'bedrock ok' }] } } },
  'oauth2/token': { access_token: 'sf-token' },
  '/sessions/sess-1/messages': { messages: [{ type: 'Inform', message: 'agentforce ok' }] },
  '/sessions': { sessionId: 'sess-1' },
  'snow.example': { result: { reply: 'servicenow ok' } },
  '11434': { message: { content: 'ollama ok' } }
};
const calls = [];
global.fetch = async (url, opts) => {
  calls.push({ url, opts });
  const key = Object.keys(replies).find(k => url.includes(k));
  return { ok: true, status: 200, text: async () => JSON.stringify(replies[key]), json: async () => replies[key] };
};
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', GEMINI_API_KEY: 'g',
  AZURE_OPENAI_ENDPOINT: 'https://x.openai.azure.com', AZURE_OPENAI_API_KEY: 'z', AZURE_OPENAI_DEPLOYMENT: 'gpt',
  AWS_BEARER_TOKEN_BEDROCK: 'b', SF_MY_DOMAIN: 'acme.my.salesforce.com', SF_CLIENT_ID: 'c', SF_CLIENT_SECRET: 's', SF_AGENT_ID: '0Xx',
  SERVICENOW_WEBHOOK_URL: 'https://snow.example/api/teki', OLLAMA_URL: 'http://localhost:11434', FALLBACK_PROVIDER: ''
});
const { ask, buildTurns } = require('../lib/agents');
const history = [
  { user: 'Claude', kind: 'agent', text: 'old answer before any question' },
  { user: 'Ana', kind: 'user', text: 'hi' },
  { user: 'Ben', kind: 'user', text: 'MCP fails' }
];
const turns = buildTurns(history, 'Claude');
assert(turns.length === 1 && turns[0].role === 'user' && turns[0].text.includes('Ana: hi\nBen: MCP fails'), 'turns merged, start with user');

(async () => {
  for (const [provider, expect] of [['anthropic', 'claude ok'], ['openai', 'openai ok'], ['gemini', 'gemini ok'], ['azure', 'azure ok'],
    ['bedrock', 'bedrock ok'], ['agentforce', 'agentforce ok'], ['servicenow', 'servicenow ok'], ['ollama', 'ollama ok']]) {
    const ch = { id: 'x', name: 'x', topic: 't', agent: { name: 'Agent', handle: 'a', provider } };
    const r = await ask(ch, history, { user: 'Ben', channel: 'x' });
    assert(r.text === expect, `${provider} -> "${r.text}"`);
  }
  const g = calls.find(c => c.url.includes('generativelanguage'));
  assert(JSON.parse(g.opts.body).contents[0].role === 'user' && g.opts.headers['x-goog-api-key'] === 'g', 'gemini request shape');
  const bd = calls.find(c => c.url.includes('bedrock-runtime'));
  assert(bd.url.includes('us-east-1') && bd.opts.headers.authorization === 'Bearer b', 'bedrock request shape');
  process.env.ANTHROPIC_API_KEY = '';
  const off = await ask({ id: 'x', name: 'x', topic: 't', agent: { name: 'Claude', handle: 'c', provider: 'anthropic' } }, history, {});
  assert(off.text.includes('not connected') && off.text.includes('ANTHROPIC_API_KEY'), 'unconfigured agent explains how to connect');
  console.log('All provider tests passed.');
})();
