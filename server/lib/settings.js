// Read/write prototype/.env from the TEKI web UI (admin only).
// Secret values are never sent back to the browser - only whether they are set.
const fs = require('fs');
const path = require('path');

const ENV_FILE = require('./paths').at('.env');
const EXAMPLE = path.join(__dirname, '..', '.env.example');

const f = (key, label, extra = {}) => ({ key, label, ...extra });
const GROUPS = {
  anthropic: { title: 'Claude (Anthropic)', help: 'console.anthropic.com > Settings > API keys', fields: [
    f('ANTHROPIC_API_KEY', 'API key', { secret: true, placeholder: 'sk-ant-...' }),
    f('ANTHROPIC_MODEL', 'Model', { placeholder: 'claude-sonnet-4-5' })] },
  openai: { title: 'ChatGPT (OpenAI)', help: 'platform.openai.com/api-keys', fields: [
    f('OPENAI_API_KEY', 'API key', { secret: true, placeholder: 'sk-...' }),
    f('OPENAI_MODEL', 'Model', { placeholder: 'gpt-4.1-mini' })] },
  xai: { title: 'Grok (xAI)', help: 'console.x.ai > API keys', fields: [
    f('XAI_API_KEY', 'API key', { secret: true, placeholder: 'xai-...' }),
    f('XAI_MODEL', 'Model', { placeholder: 'grok-4' }),
    f('XAI_BASE_URL', 'Base URL (optional)', { placeholder: 'https://api.x.ai/v1' })] },
  superagi: { title: 'SuperAGI', help: 'your SuperAGI deployment > API keys', fields: [
    f('SUPERAGI_BASE_URL', 'Base URL', { placeholder: 'https://app.superagi.com/api' }),
    f('SUPERAGI_API_KEY', 'API key', { secret: true }),
    f('SUPERAGI_AGENT_ID', 'Agent ID'),
    f('SUPERAGI_RUN_PATH', 'Run path', { placeholder: '/agent/{id}/run' })] },
  gemini: { title: 'Gemini (Google)', help: 'aistudio.google.com/apikey', fields: [
    f('GEMINI_API_KEY', 'API key', { secret: true, placeholder: 'AIza...' }),
    f('GEMINI_MODEL', 'Model', { placeholder: 'gemini-2.5-flash' })] },
  azure: { title: 'Copilot (Azure OpenAI)', help: 'Azure portal > Azure OpenAI resource > Keys and Endpoint', fields: [
    f('AZURE_OPENAI_ENDPOINT', 'Endpoint', { placeholder: 'https://YOUR-RESOURCE.openai.azure.com' }),
    f('AZURE_OPENAI_API_KEY', 'API key', { secret: true }),
    f('AZURE_OPENAI_DEPLOYMENT', 'Deployment name'),
    f('AZURE_OPENAI_API_VERSION', 'API version', { placeholder: '2024-10-21' })] },
  bedrock: { title: 'Bedrock (AWS)', help: 'AWS console > Amazon Bedrock > API keys; enable Model access', fields: [
    f('AWS_BEARER_TOKEN_BEDROCK', 'Bedrock API key', { secret: true }),
    f('AWS_REGION', 'Region', { placeholder: 'us-east-1' }),
    f('BEDROCK_MODEL_ID', 'Model ID', { placeholder: 'us.amazon.nova-lite-v1:0' })] },
  agentforce: { title: 'Agentforce (Salesforce)', help: 'External Client App with Client Credentials Flow + Agent ID', fields: [
    f('SF_MY_DOMAIN', 'My Domain', { placeholder: 'yourcompany.my.salesforce.com' }),
    f('SF_CLIENT_ID', 'Consumer key', { secret: true }),
    f('SF_CLIENT_SECRET', 'Consumer secret', { secret: true }),
    f('SF_AGENT_ID', 'Agent ID', { placeholder: '0Xx...' })] },
  servicenow: { title: 'Now Assist (ServiceNow)', help: 'Scripted REST API that returns {"reply": "..."}', fields: [
    f('SERVICENOW_WEBHOOK_URL', 'Webhook URL', { placeholder: 'https://INSTANCE.service-now.com/api/.../chat' }),
    f('SERVICENOW_USER', 'User'),
    f('SERVICENOW_PASSWORD', 'Password', { secret: true })] },
  fallback: { title: 'Fallback for agents without a key', help: 'ollama = free local model (ollama.com); compatible = any OpenAI-compatible endpoint', fields: [
    f('FALLBACK_PROVIDER', 'Fallback', { options: ['', 'ollama', 'compatible'] }),
    f('OLLAMA_URL', 'Ollama URL', { placeholder: 'http://localhost:11434' }),
    f('OLLAMA_MODEL', 'Ollama model', { placeholder: 'llama3.2' }),
    f('COMPAT_BASE_URL', 'Compatible base URL', { placeholder: 'https://.../v1' }),
    f('COMPAT_API_KEY', 'Compatible API key', { secret: true }),
    f('COMPAT_MODEL', 'Compatible model')] },
  spotify: { title: 'Spotify sign-in', help: 'developer.spotify.com/dashboard > Create app > Web API + Web Playback SDK', fields: [
    f('SPOTIFY_CLIENT_ID', 'Client ID'),
    f('SPOTIFY_CLIENT_SECRET', 'Client secret', { secret: true }),
    f('SPOTIFY_REDIRECT_URI', 'Redirect URI', { placeholder: 'http://127.0.0.1:3000/api/spotify/callback' })] },
  reports: { title: 'Automatic reports', help: 'Daily task PDF time and weekly performance PDF day (24h time, blank = off)', fields: [
    f('REPORT_TIME', 'Daily report time', { placeholder: '17:00' }),
    f('MORNING_BRIEF_TIME', 'TEKI Bot morning brief in #general', { placeholder: '08:00' }),
    f('WEEKLY_REPORT_DAY', 'Weekly report day', { options: ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] })] },
  email: { title: 'Email delivery (SMTP)', help: 'Email verification blank = required for everyone once email works; off = not required. Gmail: smtp.gmail.com, port 465, secure on, your Gmail + an App Password (myaccount.google.com/apppasswords). Outlook/M365: smtp.office365.com, port 587.', fields: [
    f('SMTP_HOST', 'SMTP server', { placeholder: 'smtp.gmail.com' }),
    f('SMTP_PORT', 'Port', { placeholder: '465' }),
    f('SMTP_SECURE', 'Secure (SSL)', { options: ['', 'on', 'off'] }),
    f('SMTP_USER', 'Username / email'),
    f('SMTP_PASS', 'Password / app password', { secret: true }),
    f('SMTP_FROM', 'From address', { placeholder: 'TEKI SUPPORT <you@gmail.com>' }),
    f('REPORT_EMAIL_TO', 'Send reports to', { placeholder: 'boss@company.com, team@company.com' }),
    f('EMAIL_VERIFICATION', 'Email verification', { options: ['', 'off'], emptyLabel: 'on (when email is set up)' })] },
  teams: { title: 'Microsoft Teams delivery', help: 'Teams channel > ... > Workflows > "Post to a channel when a webhook request is received" > copy the URL', fields: [
    f('TEAMS_WEBHOOK_URL', 'Teams webhook URL', { secret: true })] },
  advisories: { title: 'Security advisories', help: 'TEKI Bot watches vendor security feeds and posts in #security-advisories. Sources and the product watchlist are in the Security tab.', fields: [
    f('ADVISORIES', 'Advisory watcher', { options: ['', 'off'], emptyLabel: 'on' }),
    f('ADVISORY_CHECK_MINUTES', 'Check every (minutes, min 15)', { placeholder: '60' }),
    f('ADVISORY_DIGEST_TIME', 'Daily email digest time (or off)', { placeholder: '07:30' }),
    f('ADVISORY_AUTO_TICKET', 'Auto-ticket critical watchlist matches', { options: ['', 'off'], emptyLabel: 'on' }),
    f('NVD_API_KEY', 'NVD API key (optional, higher limits)', { secret: true })] },
  virustotal: { title: 'VirusTotal', help: 'Free API key: virustotal.com > sign in > your profile > API key. Lookups only; TEKI never uploads files.', fields: [
    f('VIRUSTOTAL_API_KEY', 'API key', { secret: true })] },
  sla: { title: 'Ticket SLA targets (hours)', help: 'Time allowed to resolve a ticket by priority. You get a warning 30 minutes before it is due.', fields: [
    f('SLA_HIGH_HOURS', 'High', { placeholder: '4' }),
    f('SLA_NORMAL_HOURS', 'Normal', { placeholder: '24' }),
    f('SLA_LOW_HOURS', 'Low', { placeholder: '72' })] },
  server: { title: 'Team access and backups', help: 'Self sign-up blank = anyone on the network can create an account; off = only admins add users. HTTPS needs a server restart. Backups copy accounts, chats, reports and files to prototype/backups daily.', fields: [
    f('ALLOW_SIGNUP', 'Self sign-up', { options: ['', 'off'] }),
    f('HTTPS', 'HTTPS (self-signed)', { options: ['', 'on'] }),
    f('HTTPS_PORT', 'HTTPS port', { placeholder: '3443' }),
    f('BACKUP_TIME', 'Daily backup time', { placeholder: '23:00' }),
    f('BACKUP_KEEP', 'Backups to keep', { placeholder: '14' })] }
};
const ALL = Object.values(GROUPS).flatMap(g => g.fields);

function view() {
  const out = {};
  for (const [id, g] of Object.entries(GROUPS)) {
    out[id] = {
      title: g.title, help: g.help,
      fields: g.fields.map(x => {
        const v = (process.env[x.key] || '').trim();
        return { ...x, set: !!v, value: x.secret ? '' : v };
      })
    };
  }
  return out;
}

// values: { KEY: 'new value' }. For secrets, '' means "keep current"; use clear: ['KEY'] to remove.
function save(values = {}, clear = []) {
  const updates = {};
  for (const x of ALL) {
    if (clear.includes(x.key)) { updates[x.key] = ''; continue; }
    if (!(x.key in values)) continue;
    const v = String(values[x.key] ?? '').replace(/[\r\n]/g, '').trim();
    if (x.secret && !v) continue;
    if (x.options && !x.options.includes(v)) continue;
    updates[x.key] = v;
  }
  let lines = [];
  if (fs.existsSync(ENV_FILE)) lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
  else if (fs.existsSync(EXAMPLE)) lines = fs.readFileSync(EXAMPLE, 'utf8').split(/\r?\n/);
  const seen = new Set();
  lines = lines.map(l => {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && m[1] in updates) { seen.add(m[1]); return `${m[1]}=${updates[m[1]]}`; }
    return l;
  });
  for (const [k, v] of Object.entries(updates)) if (!seen.has(k)) lines.push(`${k}=${v}`);
  fs.writeFileSync(ENV_FILE, lines.join('\n').replace(/\n*$/, '\n'));
  for (const [k, v] of Object.entries(updates)) {
    if (v) process.env[k] = v; else delete process.env[k];
  }
  return Object.keys(updates);
}

module.exports = { view, save, GROUPS };
