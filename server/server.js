// TEKI SUPPORT - chat group server prototype
// Run: npm install && npm start  ->  http://localhost:3000
const path = require('path');
const crypto = require('crypto');
const paths = require('./lib/paths');
try { process.loadEnvFile(paths.at('.env')); } catch { /* no .env yet */ }

const express = require('express');
const http = require('http');
const fs = require('fs');
const { execFile } = require('child_process');
const { Server } = require('socket.io');
const config = require('./config.json');
const { buildDocx, buildPdf, buildTaskPdf, buildPerfPdf } = require('./lib/report');
const settings = require('./lib/settings');
const taskLib = require('./lib/tasks');
const spotify = require('./lib/spotify');
const files = require('./lib/files');
const aiops = require('./lib/aiops');
const vt = require('./lib/vt');
const mailer = require('./lib/mailer');
const backup = require('./lib/backup');
const auth = require('./lib/auth');
auth.setVerifyCheck(() => mailer.smtpReady() && (process.env.EMAIL_VERIFICATION || '').trim() !== 'off');
auth.setEmailCheck(() => mailer.smtpReady());
async function sendCode(username, email, code, purpose, detail) {
  console.log(`[TEKI] ${purpose} code for @${username} (${email}): ${code}`); // fallback for the person running the server
  const T = {
    'sign-in': ['Your TEKI SUPPORT sign-in code', 'Use this code to finish signing in:'],
    'reset': ['Reset your TEKI SUPPORT password', 'Someone (hopefully you) asked to reset the password on your TEKI SUPPORT account. Enter this code to choose a new password:'],
    'ai-key': [`Confirm your ${detail || 'AI'} key in TEKI SUPPORT`, `Someone (hopefully you) added a personal ${detail || 'AI vendor'} API key to your TEKI SUPPORT account. Enter this code in My settings > AI accounts to confirm it:`],
    'spotify-app': ['Confirm your Spotify app keys in TEKI SUPPORT', 'Someone (hopefully you) added Spotify app keys to your TEKI SUPPORT account. Enter this code in My settings > Spotify to confirm them:']
  }[purpose] || ['Verify your email for TEKI SUPPORT', 'Enter this code in TEKI SUPPORT to verify your email address:'];
  const [title, line] = T;
  try {
    await mailer.sendMail({ to: email, subject: title, text: `${line}\n\n${code}\n\nThe code expires in 15 minutes. If you did not request it, ignore this email.`,
      bodyHtml: `<p>${line}</p><p style="font-size:30px;font-weight:700;letter-spacing:8px;background:#eef3fd;border-radius:10px;padding:12px;text-align:center;color:#1d2433">${code}</p><p style="color:#6b7385">The code expires in 15 minutes. If you did not request it, you can ignore this email.</p>` });
    return { sent: true };
  } catch (e) { console.error('[TEKI] email failed:', e.message); return { sent: false, error: e.message }; }
}
const os = require('os');
const https = require('https');
const agents = require('./lib/agents');
const userkeys = require('./lib/userkeys');
const advisories = require('./lib/advisories');

const PORT = process.env.PORT || 3000;
const DATA_FILE = paths.at('data', 'state.json');
const REPORT_DIR = paths.at('reports');
const MAX_MESSAGES = 500;

// ---------- state ----------
const allChannels = config.categories.flatMap(c => c.channels);
const channelById = id => allChannels.find(c => c.id === id);
const channelIds = allChannels.map(c => c.id);
const agentChannels = allChannels.filter(c => c.agent);

let state = { messages: {}, tickets: [], users: {}, nextTicket: 1, tasks: [], nextTask: 1, lastAutoReport: null, kb: [], nextKb: 1, audit: [], announcements: [], nextAnn: 1 };
try { state = { ...state, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) }; } catch { /* first run */ }
state.forum = state.forum || { topics: [], next: 1 }; state.reports = state.reports || []; state.nextReport = state.nextReport || 1;
state.tasks = state.tasks || []; state.nextTask = state.nextTask || 1; state.kb = state.kb || []; state.nextKb = state.nextKb || 1; state.audit = state.audit || []; state.announcements = state.announcements || []; state.nextAnn = state.nextAnn || 1;
channelIds.forEach(id => { state.messages[id] = state.messages[id] || []; });
for (const k of Object.keys(state.users)) {
  if (k.includes('@') || !state.users[k].name) delete state.users[k]; // drop entries from older versions
  else state.users[k].status = 'Offline';
}
const sockets = {}; // username -> Set(socket.id)
// ---------- direct messages ----------
const isDm = id => /^dm:[a-z0-9._-]{3,20}\|[a-z0-9._-]{3,20}$/.test(String(id || ''));
const dmMembers = id => String(id).slice(3).split('|');
const dmId = (a, b) => 'dm:' + [a, b].sort().join('|');
const canAccess = (user, id) => channelIds.includes(id) || (isDm(id) && dmMembers(id).includes(user.username) && dmMembers(id).every(u => auth.listUsers().some(x => x.username === u)));
const emitTo = (username, ev, data) => { for (const sid of (sockets[username] || [])) io.to(sid).emit(ev, data); };

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2));
  }, 300);
}

// ---------- helpers ----------
const SECRET_PATTERNS = [
  { name: 'Anthropic API key', re: /sk-ant-[A-Za-z0-9_\-]{10,}/g },
  { name: 'OpenAI API key', re: /sk-(?:proj-)?[A-Za-z0-9_\-]{20,}/g },
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/g },
  { name: 'Google API key', re: /AIza[0-9A-Za-z_\-]{35}/g },
  { name: 'GitHub token', re: /gh[pousr]_[A-Za-z0-9]{30,}/g },
  { name: 'Private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: 'Password', re: /\b(password|passwd|pwd)\s*[:=]\s*\S+/gi }
];
function scanSecrets(text) {
  const found = [];
  let clean = text;
  for (const p of SECRET_PATTERNS) {
    if (clean.match(p.re)) { found.push(p.name); clean = clean.replace(p.re, '[REDACTED]'); }
  }
  return { clean, found };
}

// extra: { parentId, files: [meta] }
function post(channel, user, text, kind = 'user', username = null, extra = {}) {
  const msg = { id: Date.now() + Math.random().toString(36).slice(2, 6), channel, user, username, text, kind, ts: new Date().toISOString() };
  if (extra.parentId) msg.parentId = extra.parentId;
  if (extra.files && extra.files.length) msg.files = extra.files;
  if (extra.privateTo && !isDm(channel)) msg.privateTo = extra.privateTo; // private AI chat: only its owner sees it
  // @mention alerts for real users (not agents)
  const mentions = [...new Set((String(text).match(/@([a-z0-9._-]{3,20})\b/gi) || []).map(m => m.slice(1).toLowerCase()))]
    .filter(u => state.users[u] && u !== username);
  if (mentions.length) {
    msg.mentions = mentions;
    for (const u of mentions) for (const sid of (sockets[u] || [])) io.to(sid).emit('mention', { channel, from: user, text: String(text).slice(0, 200), id: msg.id, parentId: msg.parentId || null });
  }
  const list = state.messages[channel] = state.messages[channel] || [];
  list.push(msg);
  if (list.length > MAX_MESSAGES) list.splice(0, list.length - MAX_MESSAGES);
  if (isDm(channel)) {
    // private: deliver only to the two people, whether or not they have the DM open
    for (const u of dmMembers(channel)) emitTo(u, 'dm', msg);
    save();
    return msg;
  }
  if (msg.privateTo) { emitTo(msg.privateTo, 'message', msg); save(); return msg; }
  io.to(channel).emit('message', msg);
  io.emit('activity', { channel });
  save();
  return msg;
}
const bot = (channel, text) => post(channel, 'TEKI Bot', text, 'bot');

function publicState() {
  const accounts = auth.listUsers().filter(a => !a.disabled);
  const users = accounts.map(a => {
    const u = state.users[a.username] || { name: a.name, status: 'Offline', statusSince: a.createdAt };
    return { username: a.username, ...u, name: a.name, nickname: a.nickname, display: a.display, emailVerified: a.emailVerified, avatar: a.avatar, title: a.title, role: a.role, muted: !!a.mutedUntil, online: !!(sockets[a.username] && sockets[a.username].size), nowPlaying: spotify.nowPlaying[a.username] || null };
  });
  const activity = channelIds.map(id => ({
    channel: id,
    messages: state.messages[id].filter(m => m.kind === 'user').length,
    lastAt: (state.messages[id].at(-1) || {}).ts || null
  }));
  return { users, tickets: state.tickets, tasks: [], kb: state.kb, activity, agents: agentChannels.map(agents.agentStatus), reportTime: (process.env.REPORT_TIME || '').trim(),
    weeklyDay: (process.env.WEEKLY_REPORT_DAY || '').trim(), ticketStatuses: TICKET_STATUSES, emailReady: mailer.smtpReady(), delivery: { email: mailer.emailReady(), teams: mailer.teamsReady() }, sla: SLA_HOURS() };
}
// tasks are private (v5.6): each member only ever receives their own
const tasksOf = username => state.tasks.filter(t => t.createdBy === username);
// a message is visible to everyone unless it was made private to one member (private AI chats)
const visibleTo = (m, username) => !m.privateTo || m.privateTo === username;
const pushTasks = username => emitTo(username, 'tasks', tasksOf(username));
const broadcastState = () => { io.emit('state', publicState()); for (const u of Object.keys(sockets)) if (sockets[u].size) pushTasks(u); };
// a TEKI Bot note only one person sees (not stored)
const whisper = (username, channel, text) => emitTo(username, isDm(channel) ? 'dm' : 'message', { id: 'x' + Date.now() + Math.random().toString(36).slice(2, 5), channel, user: 'TEKI Bot', kind: 'bot', ts: new Date().toISOString(), text, ephemeral: true });

function setStatus(user, status) {
  if (!config.statuses.includes(status)) return false;
  state.users[user.username] = { ...(state.users[user.username] || {}), name: user.name, status, statusSince: new Date().toISOString() };
  save();
  broadcastState();
  return true;
}

// ---------- AI agents ----------
const busy = new Set();
// TEKI Manager (built-in super-agent): recommends priorities from the member's own private tasks and tickets
function managerAdvice(user) {
  const t0 = today();
  const in7 = new Date(Date.parse(t0) + 7 * 864e5).toISOString().slice(0, 10);
  const open = tasksOf(user.username).filter(t => t.status === 'Open');
  const late = open.filter(t => t.due && t.due < t0);
  const urgent = open.filter(t => t.priority === 'Urgent' && !late.includes(t));
  const dueToday = open.filter(t => t.due === t0 && !late.includes(t) && !urgent.includes(t));
  const soon = open.filter(t => t.due && t.due > t0 && t.due <= in7);
  const tickets = state.tickets.filter(x => ticketOpen(x) && (x.assignee === user.name || x.assignee === user.username));
  const items = [];
  const add = (why, arr) => arr.slice(0, 3).forEach(t => items.push(`${why}: #${t.id} ${t.title}${t.due ? ` (target ${t.due}${t.dueTime ? ' ' + t.dueTime : ''})` : ''}${t.targetGoal ? `\n   Goal: ${t.targetGoal}` : ''}${t.recommendation ? `\n   Recommendation: ${t.recommendation}` : ''}`));
  add('Overdue', late); add('Urgent', urgent); add('Due today', dueToday); add('Due this week', soon);
  if (tickets.length) items.push(`Open tickets assigned to you: ${tickets.length}. Start with #${tickets[0].id} ${tickets[0].title}.`);
  if (!items.length) return `Hi ${user.display || user.name}, you have no overdue, urgent or near-term tasks. Good time to clear tickets or add a task with /task.`;
  return `Hi ${user.display || user.name}, here are your priorities from your own private tasks and tickets:\n` + items.map((x, i) => `${i + 1}. ${x}`).join('\n') + '\n\nOnly you can see this. Use Share to channel if the team should see it.';
}

async function agentReply(agentChannel, postChannel, user, parentId = null) {
  // AI chats are private (v5.6): the question and the answer are only seen by the member who asked
  const owner = user.username;
  const key = agentChannel.id + '>' + postChannel + '>' + (parentId || '') + '>' + owner;
  if (busy.has(key)) return;
  busy.add(key);
  emitTo(owner, 'typing', { channel: postChannel, name: agentChannel.agent.name, on: true });
  try {
    if (agentChannel.agent.provider === 'teki') {
      post(postChannel, agentChannel.agent.name, managerAdvice(user), 'agent', null, { parentId, privateTo: owner });
      return;
    }
    const all = (state.messages[postChannel] || []).filter(m => visibleTo(m, owner));
    const history = parentId ? all.filter(m => m.id === parentId || m.parentId === parentId).slice(-20) : all.filter(m => !m.parentId).slice(-20);
    const provider = agentChannel.agent.provider;
    const overrides = user.username ? userkeys.overridesFor(user.username, provider) : null;
    const personal = overrides ? { provider, overrides, owner: user.username } : null;
    const r = await agents.ask(agentChannel, history, { user: user.name, channel: postChannel, kb: kbContext(history), personal });
    if (personal) userkeys.markUsed(user.username, provider, r && r.personalError);
    if (r) {
      const label = agents.PERSONAL[provider] ? agents.PERSONAL[provider].label : provider;
      const note = r.personal ? `\n\n_🔑 Answered with ${user.display || user.name}'s own ${label} key._`
        : r.personalError ? `\n\n_⚠️ ${user.display || user.name}'s personal ${label} key failed (${String(r.personalError).slice(0, 120)}), so the team setup answered. Check My settings > AI accounts._` : '';
      post(postChannel, r.author, r.text + note, 'agent', null, { parentId, privateTo: owner });
    }
  } catch (e) {
    post(postChannel, agentChannel.agent.name, `Sorry, I could not reach my provider: ${e.message}`, 'agent', null, { parentId, privateTo: owner });
  } finally {
    busy.delete(key);
    emitTo(owner, 'typing', { channel: postChannel, name: agentChannel.agent.name, on: false });
  }
}

function triggerAgents(channel, text, user, parentId = null) {
  const ch = channelById(channel);
  const mentioned = agentChannels.filter(c => new RegExp(`@${c.agent.handle}\\b`, 'i').test(text));
  if (mentioned.length) return mentioned.forEach(c => agentReply(c, channel, user, parentId));
  if (ch.agent && ch.agent.autoReply && !parentId) agentReply(ch, channel, user);
}
// first reply on a ticket from someone other than the person who opened it
function markFirstResponse(channel, user) {
  let changed = false;
  for (const t of state.tickets) if (t.channel === channel && ticketOpen(t) && !t.firstResponseAt && t.openedByUser && t.openedByUser !== user.username) { t.firstResponseAt = new Date().toISOString(); changed = true; }
  if (changed) { save(); broadcastState(); }
}
// ---------- AI ops: summary, knowledge base, triage ----------
function pickAgent(channel) {
  const ch = channelById(channel);
  return [ch, ...agentChannels].find(c => c && c.agent && agents.resolve(c.agent)) || null;
}
async function aiRun(system, text, channel) {
  const c = pickAgent(channel);
  if (!c) return null;
  try { const r = await agents.complete(c.agent, system, text); return r && r.text ? { text: r.text, via: `${c.agent.name} via ${r.via}` } : null; }
  catch (e) { console.error('AI failed:', e.message); return null; }
}
function kbContext(history) {
  const last = [...history].reverse().find(m => m.kind === 'user');
  const hits = aiops.relevantKb(state.kb, last && last.text);
  return hits.map(k => `KB #${k.id} ${k.title}\nProblem: ${k.problem}\nSolution: ${k.solution}`).join('\n\n');
}

async function summarize(channel, hours = 24) {
  const since = Date.now() - hours * 3600e3;
  const msgs = state.messages[channel].filter(m => Date.parse(m.ts) >= since && m.kind !== 'system' && !m.privateTo && !/^Shift handover summary/.test(m.text));
  const inWindow = x => x && Date.parse(x) >= since;
  const ctx = {
    opened: state.tickets.filter(t => t.channel === channel && inWindow(t.openedAt)), closed: state.tickets.filter(t => t.channel === channel && inWindow(t.closedAt)),
    tasksAdded: [], tasksDone: [], openTasks: [] // tasks are private to each member (v5.6), so never in a shared summary
  };
  if (!msgs.length) return bot(channel, `Shift handover summary (last ${hours}h): no activity in #${channel}.`);
  const facts = `Channel #${channel}, last ${hours} hours.\nTickets opened: ${ctx.opened.map(t => '#' + t.id + ' ' + t.title).join('; ') || 'none'}\n` +
    `Tickets closed: ${ctx.closed.map(t => '#' + t.id + ' ' + t.title + (t.note ? ' (' + t.note + ')' : '')).join('; ') || 'none'}\n` +
    `Open tasks: ${ctx.openTasks.map(t => '#' + t.id + ' ' + t.title + (t.assignee ? ' @' + t.assignee : '')).join('; ') || 'none'}\n\nConversation:\n` +
    msgs.slice(-120).map(aiops.line).join('\n');
  const r = await aiRun(aiops.SUMMARY_SYSTEM, facts, channel);
  return bot(channel, `Shift handover summary - #${channel}, last ${hours}h${r ? ` (${r.via})` : ''}\n${r ? r.text : aiops.fallbackSummary(msgs, ctx)}`);
}

function saveKb(k, by) {
  const clean = v => String(v || '').trim().slice(0, 4000);
  const tags = (Array.isArray(k.tags) ? k.tags : String(k.tags || '').split(',')).map(t => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 8);
  let item = k.id ? state.kb.find(x => x.id === Number(k.id)) : null;
  if (!clean(k.title) || !clean(k.solution)) return null;
  if (item) Object.assign(item, { title: clean(k.title).slice(0, 140), problem: clean(k.problem), solution: clean(k.solution), tags, updatedAt: new Date().toISOString(), updatedBy: by });
  else {
    item = { id: state.nextKb++, title: clean(k.title).slice(0, 140), problem: clean(k.problem), solution: clean(k.solution), tags, ticketId: k.ticketId || null,
      channel: k.channel || null, author: by, source: k.source || 'manual', createdAt: new Date().toISOString() };
    state.kb.push(item);
  }
  save(); broadcastState();
  return item;
}

async function kbFromTicket(t, by) {
  const msgs = state.messages[t.channel].filter(m => Date.parse(m.ts) >= Date.parse(t.openedAt) - 60000 && m.kind !== 'system' && !m.privateTo);
  const convo = `Ticket #${t.id}: ${t.title}\nCategory: ${t.category || '-'}\nClose note: ${t.note || '-'}\n\nConversation:\n` + msgs.slice(-80).map(aiops.line).join('\n');
  const r = await aiRun(aiops.KB_SYSTEM, convo, t.channel);
  const j = (r && aiops.json(r.text)) || aiops.fallbackKb(t, msgs);
  const k = saveKb({ ...j, ticketId: t.id, channel: t.channel, source: r ? 'ai' : 'auto' }, by);
  if (k) bot(t.channel, `Knowledge base article #${k.id} saved from ticket #${t.id}: **${k.title}**${r ? ` (${r.via})` : ''}. Find it in the KB tab or with search.`);
  return k;
}

const TICKET_STATUSES = ['Open', 'In progress', 'Scheduled', 'On hold', 'Closed'];
const ticketOpen = t => t.status !== 'Closed';
const SLA_HOURS = () => ({ High: +(process.env.SLA_HIGH_HOURS || 4), Normal: +(process.env.SLA_NORMAL_HOURS || 24), Low: +(process.env.SLA_LOW_HOURS || 72) });
function setSla(t) { t.slaDue = new Date(Date.parse(t.openedAt) + (SLA_HOURS()[t.priority || 'Normal'] || 24) * 3600e3).toISOString(); t.slaWarned = false; t.slaBreached = false; }

async function createTicket(user, channel, title) {
  const t = { id: state.nextTicket++, title: String(title).trim().slice(0, 200), channel, openedBy: user.name, openedByUser: user.username, assignee: user.name,
    status: 'Open', priority: 'Normal', category: 'Other', openedAt: new Date().toISOString(), closedAt: null, note: '', firstResponseAt: null };
  setSla(t);
  state.tickets.push(t);
  setStatus(user, 'On ticket');
  bot(channel, `Ticket #${t.id} opened by ${user.name}: ${t.title}`);
  audit(user, 'ticket.open', `#${t.id} ${t.title}`);
  const team = Object.entries(state.users).map(([u, x]) => `${u} (${x.name})`).join(', ');
  const r = await aiRun(aiops.TRIAGE_SYSTEM, `Ticket: ${t.title}\nChannel: #${channel}\nTeam usernames: ${team}`, channel);
  const tri = (r && aiops.json(r.text)) || aiops.fallbackTriage(t.title);
  t.priority = ['High', 'Normal', 'Low'].includes(tri.priority) ? tri.priority : 'Normal';
  t.category = aiops.CATEGORIES.includes(tri.category) ? tri.category : 'Other';
  setSla(t);
  const sug = tri.assignee && state.users[String(tri.assignee).toLowerCase()] ? String(tri.assignee).toLowerCase() : null;
  save(); broadcastState();
  bot(channel, `Triage for ticket #${t.id}: **${t.priority}** priority, ${t.category}. SLA due ${new Date(t.slaDue).toLocaleString()}.` +
    (sug && sug !== user.username ? ` Suggested owner: @${sug} (type /assign ${t.id} ${sug}).` : '') + ` ${r ? `(${r.via}${tri.reason ? ' - ' + tri.reason : ''})` : `(${tri.reason})`}`);
  return t;
}
async function closeTicket(user, channel, id, note) {
  const t = state.tickets.find(x => x.id === Number(id));
  if (!t || t.status === 'Closed') return null;
  Object.assign(t, { status: 'Closed', closedAt: new Date().toISOString(), note: String(note || '').slice(0, 500), closedBy: user.name });
  save(); broadcastState();
  bot(channel, `Ticket #${t.id} closed by ${user.name}${t.note ? ` - ${t.note}` : ''}`);
  audit(user, 'ticket.close', `#${t.id}`);
  kbFromTicket(t, user.username);
  return t;
}

// ---------- audit log ----------
function audit(user, action, detail = '') {
  state.audit.push({ at: new Date().toISOString(), user: user ? (user.username || user) : 'system', action, detail: String(detail).slice(0, 300) });
  if (state.audit.length > 3000) state.audit.splice(0, state.audit.length - 3000);
  save();
}

async function vtLookup(channel, user, q) {
  let wantEmail = false;
  q = String(q || '').replace(/\s+(--email|email)$/i, () => { wantEmail = true; return ''; }).trim();
  if (!q) return bot(channel, 'Usage: /vt <url | domain | IP | file hash> [email]. Example: /vt example.com email');
  audit(user, 'vt.lookup', (vt.classify(q) || {}).type || 'invalid');
  let r;
  try { r = await vt.lookup(q); } catch (e) { return bot(channel, `VirusTotal lookup failed: ${e.message}`); }
  const text = vt.format(r);
  bot(channel, text);
  if (!wantEmail || r.error) return;
  const to = auth.emailOf(user.username);
  if (!to) return bot(channel, `${user.display}: add and verify your email in My settings to receive VirusTotal reports by email.`);
  try {
    const s = r.stats || {}, verdict = r.notFound ? 'No report found' : s.malicious >= 3 ? 'LIKELY MALICIOUS' : s.malicious || s.suspicious ? 'SUSPICIOUS' : 'Not flagged';
    const color = r.notFound ? '#6b7385' : s.malicious >= 3 ? '#c8463d' : s.malicious || s.suspicious ? '#d39a1c' : '#2e9d5b';
    const e = mailer.htmlEsc;
    await mailer.sendMail({ to, subject: `VirusTotal report: ${r.id}`, text: text.replace(/\*\*/g, '') + `\n\nRequested by ${user.name} in #${channel}.`,
      bodyHtml: `<p><b>${e(r.type)}:</b> ${e(r.id)}</p><p style="font-size:18px;font-weight:700;color:${color}">${e(verdict)}</p>` +
        (r.stats ? `<table style="border-collapse:collapse;font-size:13px">${[['Malicious', s.malicious], ['Suspicious', s.suspicious], ['Harmless', s.harmless], ['Undetected', s.undetected]].map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7385">${k}</td><td style="padding:4px 0;font-weight:600">${v}</td></tr>`).join('')}</table>` : '') +
        (r.categories && r.categories.length ? `<p>Categories: ${e(r.categories.join(', '))}</p>` : '') +
        `<p><a href="${e(r.link)}">Open the full report on VirusTotal</a></p><p style="color:#6b7385">Requested by ${e(user.name)} in #${e(channel)}. No report or zero detections does not prove something is safe.</p>` });
    bot(channel, `Report emailed to ${auth.maskEmail(to)}.`);
    audit(user, 'vt.email', r.type);
  } catch (err) { bot(channel, `Could not email the report: ${err.message}`); }
}

// ---------- actionable tasks ----------
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const knownUser = u => (!u ? null : state.users[u] ? u : (auth.findUser(u) || {}).username || null);

function addTask({ title, due, priority, channel, by, source = 'manual', dueTime, repeat, parentTaskId, description, targetGoal, recommendation }) {
  title = String(title || '').trim().slice(0, 140);
  if (!title || !by) return null;
  const txt = (v, n) => String(v || '').trim().slice(0, n);
  // private task: only the member who created it sees it, and it is theirs
  const t = { id: state.nextTask++, title, channel, createdBy: by, assignee: by,
    description: txt(description, 2000), targetGoal: txt(targetGoal, 300), recommendation: txt(recommendation, 2000), due: /^\d{4}-\d{2}-\d{2}$/.test(due || '') ? due : null,
    dueTime: /^\d{2}:\d{2}$/.test(dueTime || '') ? dueTime : null, repeat: taskLib.REPEATS.includes(repeat) ? repeat || '' : '', parentTaskId: parentTaskId || null,
    priority: taskLib.PRIORITIES.includes(priority) ? priority : 'Normal', status: 'Open', source, createdAt: new Date().toISOString(), doneAt: null };
  if (t.repeat && !t.due) t.due = today();
  if ((t.dueTime || t.priority === 'Urgent') && !t.due) t.due = today();
  state.tasks.push(t);
  save(); broadcastState();
  return t;
}
function toggleTask(id, user) {
  const t = state.tasks.find(x => x.id === Number(id));
  if (!t || t.createdBy !== user.username) return null;
  t.status = t.status === 'Open' ? 'Done' : 'Open';
  t.doneAt = t.status === 'Done' ? new Date().toISOString() : null;
  t.doneBy = t.status === 'Done' ? user.username : null;
  if (t.status === 'Done' && t.repeat && !t.nextCreated) {
    t.nextCreated = true;
    const n = addTask({ title: t.title, due: taskLib.nextDue(t.due && t.due > today() ? t.due : today(), t.repeat), dueTime: t.dueTime, repeat: t.repeat,
      priority: t.priority, channel: t.channel, by: t.createdBy, source: 'repeat', parentTaskId: t.id, description: t.description, targetGoal: t.targetGoal, recommendation: t.recommendation });
    if (n) whisper(t.createdBy, t.channel, `Repeating task: next "${n.title}" created as #${n.id}, target ${n.due}${n.dueTime ? ' ' + n.dueTime : ''} (${t.repeat}).`);
  }
  save(); broadcastState();
  return t;
}

function editTask(user, id, p = {}) {
  const t = state.tasks.find(x => x.id === Number(id));
  if (!t || t.createdBy !== user.username) return { error: 'Task not found.' };
  const txt = (v, n) => String(v || '').trim().slice(0, n);
  if (p.title !== undefined) { const v = txt(p.title, 140); if (!v) return { error: 'Title is required.' }; t.title = v; }
  for (const [k, n] of [['description', 2000], ['targetGoal', 300], ['recommendation', 2000]]) if (p[k] !== undefined) t[k] = txt(p[k], n);
  if (p.due !== undefined) { t.due = /^\d{4}-\d{2}-\d{2}$/.test(p.due || '') ? p.due : null; t.remindSent = false; t.overdueSent = false; }
  if (p.dueTime !== undefined) { t.dueTime = /^\d{2}:\d{2}$/.test(p.dueTime || '') ? p.dueTime : null; t.remindSent = false; }
  if (p.priority !== undefined && taskLib.PRIORITIES.includes(p.priority)) t.priority = p.priority;
  if (p.repeat !== undefined && taskLib.REPEATS.includes(p.repeat)) t.repeat = p.repeat;
  save(); pushTasks(user.username);
  return { ok: true, task: t };
}

async function extractTasks(channel, user) {
  const msgs = state.messages[channel].filter(m => visibleTo(m, user.username)).slice(-60);
  const ch = channelById(channel);
  const candidates = [ch, ...agentChannels].filter(c => c && c.agent && agents.resolve(c.agent));
  let found = [], via = 'keyword scan (no AI agent connected)';
  if (candidates.length) {
    const convo = msgs.filter(m => m.kind !== 'system').map(m => `${m.username ? '@' + m.username : m.user}: ${m.text}`).join('\n');
    try {
      const r = await agents.complete(candidates[0].agent, taskLib.EXTRACT_SYSTEM + ` Today is ${today()}.`, convo);
      found = taskLib.parseAiTasks(r && r.text, Object.keys(state.users));
      via = `${candidates[0].agent.name} via ${r.via}`;
    } catch (e) { via = `keyword scan (AI failed: ${e.message})`; found = taskLib.heuristicExtract(msgs); }
  } else found = taskLib.heuristicExtract(msgs);
  const existing = new Set(tasksOf(user.username).filter(t => t.status === 'Open').map(t => t.title.toLowerCase()));
  const added = found.filter(x => !existing.has(x.title.toLowerCase())).map(x => addTask({ ...x, description: x.assignee ? `For @${x.assignee} (found in #${channel})` : `Found in #${channel}`, channel, by: user.username, source: 'ai' })).filter(Boolean);
  whisper(user.username, channel, added.length
    ? `Added ${added.length} action item${added.length > 1 ? 's' : ''} to your private task list (${via}):\n` + added.map(t => `#${t.id} ${t.title}${t.due ? ' target ' + t.due : ''}`).join('\n')
    : `No new action items found in recent messages (${via}).`);
  return added;
}

// ---------- task report PDF (on demand + daily) ----------
// owner = username for a member's private task report; none = team report (task counts only, no titles)
function generateTaskReport(by, owner) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const d = new Date();
  const stamp = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '');
  const file = `teki-task-report-${owner ? 'my-' : 'team-'}${stamp}${owner ? '-' + crypto.randomBytes(3).toString('hex') : ''}.pdf`;
  if (owner) { state.reportOwners = state.reportOwners || {}; state.reportOwners[file] = owner; save(); }
  const names = Object.fromEntries(Object.entries(state.users).map(([u, x]) => [u, x.name]));
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(path.join(REPORT_DIR, file));
    out.on('finish', () => resolve(file));
    out.on('error', reject);
    buildTaskPdf({ workspace: config.workspaceName, generatedAt: d, by, tasks: owner ? tasksOf(owner) : state.tasks, countsOnly: !owner, personal: !!owner, tickets: state.tickets, names, today: today() }, out);
  });
}
const reportOwner = f => (state.reportOwners || {})[f] || null;
const canSeeReport = (f, username) => { const o = reportOwner(f); return !o || o === username; };
const pushReports = () => { for (const u of Object.keys(sockets)) if (sockets[u].size) emitTo(u, 'reports', listReports(u)); };
function listReports(username) {
  try {
    return fs.readdirSync(REPORT_DIR).filter(f => /^teki-(task|weekly)-report-[\w-]+\.pdf$/.test(f) && canSeeReport(f, username))
      .map(f => ({ file: f, bytes: fs.statSync(path.join(REPORT_DIR, f)).size, at: fs.statSync(path.join(REPORT_DIR, f)).mtime }))
      .sort((a, b) => b.at - a.at).slice(0, 30);
  } catch { return []; }
}
// ---------- weekly performance report ----------
function perfData(days = 7) {
  const to = today();
  const fromMs = Date.parse(to + 'T00:00:00') - (days - 1) * 864e5;
  const inRange = x => x && Date.parse(x) >= fromMs;
  const closed = state.tickets.filter(t => t.status === 'Closed' && inRange(t.closedAt));
  const opened = state.tickets.filter(t => inRange(t.openedAt));
  const resH = t => (Date.parse(t.closedAt) - Date.parse(t.openedAt)) / 3600e3;
  const metSla = t => !t.slaDue || Date.parse(t.closedAt) <= Date.parse(t.slaDue);
  const avg = a => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10 : null);
  const pct = (a, f) => (a.length ? Math.round(a.filter(f).length / a.length * 100) : null);
  const engineers = Object.entries(state.users).map(([u, x]) => {
    const mine = closed.filter(t => t.assignee === x.name);
    let messages = 0;
    for (const id of channelIds) for (const m of state.messages[id]) if (m.username === u && inRange(m.ts)) messages++;
    return { name: x.name, ticketsClosed: mine.length, avgResolutionH: avg(mine.map(resH)), slaMetPct: pct(mine, metSla),
      tasksDone: state.tasks.filter(t => t.assignee === u && t.status === 'Done' && inRange(t.doneAt)).length,
      tasksOverdue: state.tasks.filter(t => t.assignee === u && t.status === 'Open' && t.due && t.due < to).length, messages };
  }).filter(e => e.ticketsClosed || e.tasksDone || e.messages || e.tasksOverdue).sort((a, b) => b.ticketsClosed + b.tasksDone - (a.ticketsClosed + a.tasksDone));
  const daily = Array.from({ length: days }, (_, i) => {
    const d = new Date(fromMs + i * 864e5); const key = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    return { day: key, opened: opened.filter(t => new Date(t.openedAt).toLocaleDateString('en-CA') === key).length,
      closed: closed.filter(t => new Date(t.closedAt).toLocaleDateString('en-CA') === key).length };
  });
  return { workspace: config.workspaceName, generatedAt: new Date(), from: daily[0].day, to,
    kpis: { opened: opened.length, closed: closed.length, slaMet: pct(closed, metSla), avgRes: avg(closed.map(resH)),
      tasksDone: state.tasks.filter(t => t.status === 'Done' && inRange(t.doneAt)).length, overdue: state.tasks.filter(t => t.status === 'Open' && t.due && t.due < to).length },
    engineers, daily };
}
function writePdf(kind, build, data) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const d = new Date();
  const stamp = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '');
  const file = `teki-${kind}-report-${stamp}.pdf`;
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(path.join(REPORT_DIR, file));
    out.on('finish', () => resolve(file)); out.on('error', reject);
    build(data, out);
  });
}
const generateWeeklyReport = () => writePdf('weekly', buildPerfPdf, perfData(7));

async function deliverReport(file) {
  const weekly = file.includes('-weekly-');
  let facts, text;
  if (weekly) {
    const k = perfData(7).kpis;
    facts = [['Tickets closed', k.closed], ['Tickets opened', k.opened], ['SLA met', k.slaMet == null ? '-' : k.slaMet + '%'], ['Avg resolution', k.avgRes == null ? '-' : k.avgRes + ' h'], ['Tasks done', k.tasksDone]];
    text = 'Weekly performance report attached (PDF).';
  } else {
    const owner = reportOwner(file);
    const open = (owner ? tasksOf(owner) : state.tasks).filter(t => t.status === 'Open');
    facts = [['Open tasks', open.length], ['Overdue', open.filter(t => t.due && t.due < today()).length], ['Open tickets', state.tickets.filter(ticketOpen).length]];
    text = owner ? `Actionable task report for ${(auth.findUser(owner) || {}).name || owner} attached (PDF).\n\nOpen tasks:\n` + open.slice(0, 8).map(t => `- ${t.title}${t.due ? ' (target ' + t.due + ')' : ''}`).join('\n')
      : 'Team task report attached (PDF). Task details are private to each member; the report shows counts per engineer and open tickets.';
  }
  const r = await mailer.deliver({ subject: `${config.workspaceName} - ${weekly ? 'Weekly performance' : 'Actionable task'} report ${today()}`, text, facts,
    attachments: [{ filename: file, path: path.join(REPORT_DIR, file) }] });
  audit('system', 'report.deliver', `${file}: ${r.summary}`);
  return r;
}

// ---------- SLA timers ----------
const userByName = name => Object.entries(state.users).find(([, x]) => x.name === name);
setInterval(() => {
  const now = Date.now();
  for (const t of state.tickets) {
    if (!ticketOpen(t) || !t.slaDue) continue;
    const due = Date.parse(t.slaDue);
    const who = userByName(t.assignee);
    const tag = who ? '@' + who[0] : t.assignee;
    if (!t.slaWarned && now >= due - 30 * 60000 && now < due) {
      t.slaWarned = true; save();
      bot(t.channel, `SLA warning: ticket #${t.id} "${t.title}" (${t.priority}) is due in ${Math.max(1, Math.round((due - now) / 60000))} minutes. ${tag}`);
    }
    if (!t.slaBreached && now >= due) {
      t.slaBreached = true; t.slaWarned = true; save(); broadcastState();
      bot(t.channel, `SLA breached: ticket #${t.id} "${t.title}" (${t.priority}) passed its ${SLA_HOURS()[t.priority]}h target. ${tag} please update or escalate.`);
      audit('system', 'sla.breach', `#${t.id}`);
    }
  }
}, Number(process.env.SLA_CHECK_MS) || 30000);

setInterval(async () => {
  const at = (process.env.REPORT_TIME || '').trim();
  if (!/^\d{1,2}:\d{2}$/.test(at)) return;
  const now = new Date();
  const hm = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (hm !== at.replace(/^0(\d)/, '$1') || state.lastAutoReport === today()) return;
  state.lastAutoReport = today(); save();
  try {
    const file = await generateTaskReport('TEKI scheduler');
    const d = await deliverReport(file);
    bot('announcements', `Daily team task report is ready: **${file}** (${d.summary}). Your own task list PDF: Reports tab > Task report.`);
    const wd = (process.env.WEEKLY_REPORT_DAY || '').trim();
    if (wd && new Date().toLocaleDateString('en-US', { weekday: 'long' }) === wd) {
      const wf = await generateWeeklyReport();
      const wdl = await deliverReport(wf);
      bot('announcements', `Weekly performance report is ready: **${wf}** (${wdl.summary}).`);
    }
    pushReports();
  } catch (e) { console.error('auto report failed', e); }
}, 30000);

setInterval(() => {
  const at = (process.env.BACKUP_TIME || '').trim();
  if (!/^\d{1,2}:\d{2}$/.test(at)) return;
  const now = new Date();
  if (`${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}` !== at.replace(/^0(\d)/, '$1') || state.lastBackup === today()) return;
  state.lastBackup = today(); save();
  setTimeout(() => { try { const b = backup.backupNow(); audit('system', 'backup.create', b.name); } catch (e) { console.error('backup failed', e); } }, 1000);
}, 30000);

// ---------- TEKI Bot: welcome, announcements, morning brief ----------
function welcomeMember(u) {
  bot('general', `👋 Welcome to TEKI SUPPORT, **${u.name}** (@${u.username})! Add your profile photo, say hi here, and check #announcements for team news. Type /help to see what I can do.`);
}
async function publishAnnouncement(a) {
  post('announcements', 'TEKI Bot', `📢 **${a.title}**\n${a.text}\n— ${a.byName || 'Admin'}`, 'announce');
  io.emit('announcement', { title: a.title, text: a.text.slice(0, 200) });
  a.sent = true; a.sentAt = new Date().toISOString();
  let emailed = '';
  if (a.email) {
    const list = auth.verifiedEmails();
    if (!list.length) emailed = ' (no verified emails to send to)';
    else {
      try {
        await mailer.sendMail({ to: process.env.SMTP_FROM || process.env.SMTP_USER, bcc: list.join(','), subject: `📢 ${a.title}`, text: `${a.text}\n\n— ${a.byName || 'Admin'}, TEKI SUPPORT`,
          bodyHtml: `<p style="white-space:pre-wrap">${mailer.htmlEsc(a.text)}</p><p style="color:#6b7385">— ${mailer.htmlEsc(a.byName || 'Admin')}</p>` });
        emailed = ` (emailed to ${list.length} member${list.length > 1 ? 's' : ''})`;
      } catch (e) { emailed = ` (email failed: ${e.message})`; }
    }
  }
  a.result = 'posted' + emailed;
  audit(a.by || 'system', 'announce', `${a.title}${emailed}`);
  save();
  return a;
}
setInterval(() => {
  for (const a of state.announcements) if (!a.sent && Date.parse(a.at) <= Date.now()) publishAnnouncement(a);
  const at = (process.env.MORNING_BRIEF_TIME || '08:00').trim();
  const now = new Date();
  if (/^\d{1,2}:\d{2}$/.test(at) && `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}` === at.replace(/^0(\d)/, '$1') && state.lastBrief !== today()) {
    state.lastBrief = today(); save(); morningBrief();
  }
}, Number(process.env.ANN_CHECK_MS) || 30000);
function morningBrief() {
  const open = state.tickets.filter(ticketOpen), late = open.filter(t => t.slaDue && Date.parse(t.slaDue) < Date.now());
  const visits = open.filter(t => t.schedule && t.schedule.at && t.schedule.at.slice(0, 10) === today()).sort((a, b) => a.schedule.at.localeCompare(b.schedule.at));
  const urgent = state.tasks.filter(t => t.status === 'Open' && (t.priority === 'Urgent' || (t.due && t.due <= today())));
  // personal: each member privately gets their own urgent / due-today tasks
  for (const u of new Set(urgent.map(t => t.createdBy))) { const mine = urgent.filter(t => t.createdBy === u); if (sockets[u] && sockets[u].size) emitTo(u, 'mention', { channel: 'general', from: 'TEKI Bot', text: `☀️ Your urgent / due today: ${mine.slice(0, 5).map(t => t.title).join('; ')}`, id: null }); }
  const d = new Date().toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric' });
  bot('general', `☀️ Good morning, team! Here's ${d}:\n` +
    `- Open tickets: **${open.length}**${late.length ? ` (${late.length} past SLA)` : ''}\n` +
    `- Support scheduled today: ${visits.length ? visits.map(t => `#${t.id} ${t.schedule.at.slice(11, 16)} ${t.schedule.mode || ''} ${t.schedule.location || ''} (${t.assignee})`).join('; ') : 'none'}\n` +
    `- Urgent / due-today tasks across the team: **${urgent.length}** (each member sees their own in the Tasks tab)\n` +
    `Have a productive day! 💪`);
}

// ---------- security advisories (v5.4) ----------
const ADV_CHANNEL = 'security-advisories';
const ADV_MINUTES = () => Math.max(15, +(process.env.ADVISORY_CHECK_MINUTES || 60));
const SEV_ICON = { Critical: '🔴', High: '🟠', Medium: '🟡', Low: '🔵', Info: '⚪' };
const advLine = i => `${i.kev ? '🚨' : SEV_ICON[i.severity] || (i.kind === 'status' ? '📶' : '⚪')} **${i.vendor}** ${i.severity ? `[${i.severity}] ` : ''}${i.title}${i.kev ? ' — **actively exploited (CISA KEV)**' : ''} ${i.url}`;
const sevRank = i => (i.kev ? -1 : ['Critical', 'High', 'Medium', 'Low', 'Info'].indexOf(i.severity) + 1 || 9);

function advOwners(ws) {
  const owners = [...new Set(ws.flatMap(w => w.owners))].filter(u => state.users[u] || auth.findUser(u));
  return owners.length ? owners : auth.listUsers().filter(a => a.role === 'admin' && !a.disabled).map(a => a.username);
}
function advisoryTicket(i, ws, by) {
  const done = advisories.ticketed(i.id);
  if (done && state.tickets.find(t => t.id === done)) return { existing: done };
  const owner = advOwners(ws)[0];
  const ownerName = owner ? ((auth.findUser(owner) || {}).name || owner) : 'Unassigned';
  const kevDue = (i.summary.match(/Due: (\d{4}-\d{2}-\d{2})/) || [])[1];
  const t = { id: state.nextTicket++, title: `Patch: ${i.vendor} – ${i.title}`.slice(0, 200), channel: ADV_CHANNEL, openedBy: by ? by.name : 'TEKI Bot', openedByUser: by ? by.username : null,
    assignee: ownerName, status: 'Open', priority: 'High', category: 'Security', openedAt: new Date().toISOString(), closedAt: null,
    note: '', firstResponseAt: null, dueDate: kevDue || new Date(Date.now() + (i.kev || i.severity === 'Critical' ? 3 : 7) * 864e5).toISOString().slice(0, 10),
    advisory: { id: i.id, url: i.url, cves: i.cves, kev: i.kev, severity: i.severity } };
  setSla(t);
  state.tickets.push(t);
  advisories.markTicketed(i.id, t.id);
  audit(by || 'system', 'ticket.open', `#${t.id} from advisory ${i.id}`);
  save(); broadcastState();
  return { ticket: t, owner };
}

function processAdvisories(fresh) {
  if (!fresh.length) return { posted: 0, tickets: 0, alerts: 0 };
  const autoTicket = (process.env.ADVISORY_AUTO_TICKET || '').trim() !== 'off';
  const bySource = {};
  for (const i of fresh) (bySource[i.source] = bySource[i.source] || []).push(i);
  let posted = 0, tickets = 0, alerts = 0;
  for (const [src, list] of Object.entries(bySource)) {
    const watched = list.map(i => ({ i, ws: advisories.matches(i) }));
    const plain = watched.filter(x => !x.ws.length);
    // watchlist hits always get their own message, alert and (if urgent) a ticket
    for (const { i, ws } of watched.filter(x => x.ws.length)) {
      const owners = advOwners(ws);
      let line = `${advLine(i)}\n👀 Watchlist: **${ws.map(w => w.product).join(', ')}** ${owners.map(u => '@' + u).join(' ')}`;
      if (autoTicket && advisories.urgent(i)) {
        const r = advisoryTicket(i, ws);
        if (r.ticket) { line += `\n🎫 Ticket #${r.ticket.id} opened to patch (target ${r.ticket.dueDate}, owner ${r.ticket.assignee}).`; tickets++; }
      }
      post(ADV_CHANNEL, 'TEKI Bot', line, 'advisory');
      for (const u of owners) emitTo(u, 'advisory:alert', { title: `${i.vendor}: ${i.title}`.slice(0, 160), severity: i.severity, kev: i.kev, urgent: advisories.urgent(i), products: ws.map(w => w.product), url: i.url });
      alerts++; posted++;
    }
    if (!plain.length) continue;
    if (plain.length <= 5) { for (const { i } of plain) { post(ADV_CHANNEL, 'TEKI Bot', advLine(i), 'advisory'); posted++; } continue; }
    const top = plain.map(x => x.i).sort((a, b) => sevRank(a) - sevRank(b)).slice(0, 8);
    const src0 = advisories.SOURCES.find(s => s.id === src);
    post(ADV_CHANNEL, 'TEKI Bot', `🛡️ **${plain.length} new from ${src0 ? src0.vendor : src}** — top ${top.length}:\n` + top.map(advLine).join('\n') + '\nSee all in the Security tab.', 'advisory');
    posted++;
  }
  if (alerts) io.emit('activity', { channel: ADV_CHANNEL });
  io.emit('advisories:new', { count: fresh.length });
  return { posted, tickets, alerts };
}

async function runAdvisoryCheck(by) {
  const r = await advisories.check();
  if (r.firstRun) {
    const inf = advisories.info();
    bot(ADV_CHANNEL, `🛡️ TEKI Bot is now watching **${inf.sources.filter(s => s.enabled).length} security sources** (network vendors, Microsoft/OS, CISA KEV, NVD, cloud & AI). ` +
      `${r.total} recent advisories are in the Security tab. New ones will be posted here. Admins: add the products you support to the watchlist (Security tab) to get alerts and automatic patch tickets.`);
  }
  const p = processAdvisories(r.fresh);
  if (by) audit(by, 'advisories.check', `${r.fresh.length} new, ${r.errors.length} source errors`);
  return { fresh: r.fresh.length, errors: r.errors, firstRun: r.firstRun, total: r.total, ...p };
}

async function sendAdvisoryDigest(force) {
  const since = advisories.lastDigest() || new Date(Date.now() - 864e5).toISOString();
  const items = advisories.digestItems(since).sort((a, b) => sevRank(a) - sevRank(b)).slice(0, 40);
  const optOut = new Set(state.advisoryOptOut || []);
  const to = auth.listUsers().filter(a => !a.disabled && !optOut.has(a.username)).map(a => auth.emailOf(a.username)).filter(Boolean);
  advisories.setLastDigest(new Date().toISOString());
  if (!items.length && !force) return { sent: 0, items: 0, note: 'nothing new' };
  if (!to.length) return { sent: 0, items: items.length, note: 'no verified emails' };
  if (!mailer.smtpReady()) return { sent: 0, items: items.length, note: 'email not set up' };
  const e = mailer.htmlEsc;
  const color = i => (i.kev ? '#c8463d' : { Critical: '#c8463d', High: '#d9822b', Medium: '#d3a51c', Low: '#4f86f7' }[i.severity] || '#6b7385');
  const rows = items.map(i => `<tr><td style="padding:6px 8px;border-top:1px solid #eee;white-space:nowrap"><span style="color:#fff;background:${color(i)};border-radius:4px;padding:1px 6px;font-size:11px">${e(i.kev ? 'KEV' : i.severity || '—')}</span></td>` +
    `<td style="padding:6px 8px;border-top:1px solid #eee;font-weight:600">${e(i.vendor)}</td><td style="padding:6px 8px;border-top:1px solid #eee"><a href="${e(i.url)}" style="color:#2f5fd0">${e(i.title)}</a>${advisories.matches(i).length ? ' <b style="color:#c8463d">👀 watchlist</b>' : ''}</td></tr>`).join('');
  try {
    await mailer.sendMail({ to: process.env.SMTP_FROM || process.env.SMTP_USER, bcc: to.join(','), subject: `🛡️ TEKI security digest: ${items.length} new advisor${items.length === 1 ? 'y' : 'ies'}`,
      text: items.map(i => `[${i.kev ? 'KEV' : i.severity || '-'}] ${i.vendor}: ${i.title}\n${i.url}`).join('\n\n') || 'No new advisories.',
      bodyHtml: items.length ? `<p>New security advisories since the last digest (most urgent first):</p><table style="border-collapse:collapse;font-size:13px;width:100%">${rows}</table><p style="color:#6b7385">Turn this email off in TEKI: My settings &gt; Security.</p>` : '<p>No new advisories.</p>' });
    return { sent: to.length, items: items.length };
  } catch (err) { return { sent: 0, items: items.length, note: 'email failed: ' + err.message }; }
}

if ((process.env.ADVISORIES || '').trim() !== 'off') {
  const every = Number(process.env.ADV_CHECK_MS) || ADV_MINUTES() * 60000;
  setTimeout(() => runAdvisoryCheck().catch(e => console.error('[TEKI] advisory check failed:', e.message)), Number(process.env.ADV_FIRST_MS) || 20000);
  setInterval(() => runAdvisoryCheck().catch(e => console.error('[TEKI] advisory check failed:', e.message)), every);
  setInterval(() => {
    const at = (process.env.ADVISORY_DIGEST_TIME || '07:30').trim(), now = new Date();
    if (at !== 'off' && /^\d{1,2}:\d{2}$/.test(at) && `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}` === at.replace(/^0(\d)/, '$1') && state.lastAdvDigest !== today()) {
      state.lastAdvDigest = today(); save(); sendAdvisoryDigest().then(r => console.log('[TEKI] advisory digest:', JSON.stringify(r)));
    }
  }, Number(process.env.ANN_CHECK_MS) || 30000);
}

// ---------- moderation (v5.5): delete messages, reports, kick/ban/timeout/warn ----------
function findMessage(channel, id) {
  const list = state.messages[channel] || [];
  const i = list.findIndex(m => m.id === id);
  return i >= 0 ? { list, i, m: list[i] } : null;
}
function deleteMessage(user, channel, id, reason) {
  const f = findMessage(channel, id);
  if (!f) return { error: 'Message not found.' };
  const isAdmin = roleOf(user.username) === 'admin';
  if (!isAdmin && f.m.username !== user.username) return { error: 'You can only delete your own messages.' };
  // a deleted parent takes its thread replies with it
  const gone = new Set([id, ...f.list.filter(m => m.parentId === id).map(m => m.id)]);
  state.messages[channel] = f.list.filter(m => !gone.has(m.id));
  const data = { channel, ids: [...gone] };
  if (isDm(channel)) dmMembers(channel).forEach(u => emitTo(u, 'message:deleted', data)); else io.to(channel).emit('message:deleted', data);
  if (f.m.username !== user.username) audit(user, 'mod.delete_message', `#${channel} by @${f.m.username || f.m.user}: ${String(f.m.text || '').slice(0, 80)}${reason ? ' — ' + reason : ''}`);
  for (const r of state.reports) if (r.status === 'open' && r.target.channel === channel && gone.has(r.target.id)) { r.status = 'resolved'; r.resolution = 'message deleted'; r.closedBy = user.username; r.closedAt = new Date().toISOString(); }
  save();
  return { ok: true, deleted: gone.size };
}
function createReport(user, { kind = 'message', channel, id, topicId, replyId, reason }) {
  reason = String(reason || '').trim().slice(0, 300);
  if (!reason) throw new Error('Tell the admin what is wrong (reason).');
  let target, author, text;
  if (kind === 'forum') {
    const t = state.forum.topics.find(x => x.id === Number(topicId));
    if (!t) throw new Error('Topic not found.');
    const r = replyId ? t.replies.find(x => x.id === Number(replyId)) : null;
    if (replyId && !r) throw new Error('Reply not found.');
    target = { kind, topicId: t.id, replyId: r ? r.id : null }; author = r ? r.by : t.by; text = r ? r.text : `${t.title}\n${t.body}`;
  } else {
    if (!canAccess(user, channel)) throw new Error('Not allowed.');
    const f = findMessage(channel, id);
    if (!f) throw new Error('Message not found.');
    target = { kind: 'message', channel, id }; author = f.m.username; text = f.m.text;
  }
  if (!author) throw new Error('Bot and AI messages cannot be reported. Tell an admin directly.');
  if (author === user.username) throw new Error('You cannot report your own message.');
  if (state.reports.some(r => r.status === 'open' && r.reporter === user.username && JSON.stringify(r.target) === JSON.stringify(target))) throw new Error('You already reported this. An admin will review it.');
  const rep = { id: state.nextReport++, target, author, text: String(text || '').slice(0, 500), reporter: user.username, reason, at: new Date().toISOString(), status: 'open' };
  state.reports.push(rep);
  if (state.reports.length > 1000) state.reports.splice(0, state.reports.length - 1000);
  audit(user, 'report.create', `#${rep.id} against @${author}`);
  save();
  for (const a of auth.listUsers().filter(x => x.role === 'admin' && !x.disabled)) emitTo(a.username, 'report:new', { id: rep.id, author, reporter: user.display || user.name, reason });
  return rep;
}
function notifyModeration(username, payload) {
  if (sockets[username] && sockets[username].size) { emitTo(username, 'moderation', payload); return true; }
  return false;
}
function moderate(admin, u, action, body) {
  if (u === admin.username && ['kick', 'ban', 'mute', 'warn'].includes(action)) throw new Error('You cannot do that to your own account.');
  const name = (auth.findUser(u) || {}).name || u;
  const reason = String(body.reason || '').trim().slice(0, 200);
  if (action === 'kick') {
    const n = auth.kick(u);
    kickUser(u, `You were removed from TEKI SUPPORT by an admin${reason ? ': ' + reason : '.'} You can sign in again.`);
    setStatus({ username: u, name }, 'Offline');
    audit(admin, 'mod.kick', `@${u} (${n} sessions)${reason ? ' — ' + reason : ''}`);
    return { ok: true, sessions: n };
  }
  if (action === 'ban') {
    auth.ban(u, reason, admin.username);
    kickUser(u, `Your account was banned by an admin${reason ? ': ' + reason : '.'}`);
    setStatus({ username: u, name }, 'Offline');
    audit(admin, 'mod.ban', `@${u}${reason ? ' — ' + reason : ''}`);
    broadcastState();
    return { ok: true };
  }
  if (action === 'unban') { auth.unban(u); audit(admin, 'mod.unban', '@' + u); broadcastState(); return { ok: true }; }
  if (action === 'mute') {
    const m = auth.mute(u, body.minutes, reason, admin.username);
    notifyModeration(u, { type: 'mute', until: m.until, reason: m.reason });
    audit(admin, 'mod.timeout', `@${u} until ${m.until}${reason ? ' — ' + reason : ''}`);
    broadcastState();
    return { ok: true, until: m.until };
  }
  if (action === 'unmute') { auth.unmute(u); notifyModeration(u, { type: 'unmute' }); audit(admin, 'mod.timeout_end', '@' + u); broadcastState(); return { ok: true }; }
  if (action === 'warn') {
    const total = auth.warn(u, body.reason, admin.username);
    if (sockets[u] && sockets[u].size) emitTo(u, 'moderation', { type: 'warn', warnings: auth.unseenWarnings(u) });
    audit(admin, 'mod.warn', `@${u} (#${total}) — ${String(body.reason).slice(0, 120)}`);
    return { ok: true, warnings: total };
  }
  return null;
}
const MOD_ACTIONS = ['kick', 'ban', 'unban', 'mute', 'unmute', 'warn'];

// ---------- forum (v5.5): topics with replies; the live lobby is the #lobby channel ----------
const FORUM_MAX_TOPICS = 500;
function topicSummary(t) {
  const last = t.replies.at(-1);
  return { id: t.id, title: t.title, by: t.by, byName: t.byName, at: t.at, pinned: !!t.pinned, locked: !!t.locked, replies: t.replies.length,
    lastAt: last ? last.at : t.at, lastBy: last ? last.byName : t.byName, excerpt: t.body.slice(0, 160), reactions: t.reactions || {} };
}
function forumMentions(text, from, topic) {
  const users = [...new Set((String(text).match(/@([a-z0-9._-]{3,20})\b/gi) || []).map(m => m.slice(1).toLowerCase()))].filter(u => state.users[u] && u !== from.username);
  for (const u of users) emitTo(u, 'mention', { channel: 'forum', from: from.display || from.name, text: `[Forum: ${topic.title}] ${String(text).slice(0, 150)}`, id: 'forum-' + topic.id, topicId: topic.id });
}
const forumGuard = user => { const m = auth.mutedUntil(user.username); if (m) throw new Error(`You are timed out until ${new Date(m.until).toLocaleString()}. You can still read.`); };
const forumBroadcast = (id, kind) => io.emit('forum:update', { id, kind });

// ---------- username change: update every reference ----------
function renameEverywhere(o, n) {
  if (state.users[o]) { state.users[n] = state.users[o]; delete state.users[o]; }
  for (const t of state.tasks) for (const k of ['assignee', 'createdBy', 'doneBy']) if (t[k] === o) t[k] = n;
  for (const k of state.kb) for (const f of ['author', 'updatedBy']) if (k[f] === o) k[f] = n;
  for (const t of state.tickets) if (t.openedByUser === o) t.openedByUser = n;
  for (const key of Object.keys(state.messages)) {
    for (const m of state.messages[key]) {
      if (m.username === o) m.username = n;
      if (m.mentions) m.mentions = m.mentions.map(x => (x === o ? n : x));
      if (m.reactions) for (const e of Object.keys(m.reactions)) m.reactions[e] = m.reactions[e].map(x => (x === o ? n : x));
    }
    if (isDm(key) && dmMembers(key).includes(o)) {
      const nk = dmId(...dmMembers(key).map(x => (x === o ? n : x)));
      state.messages[nk] = state.messages[key]; delete state.messages[key];
      for (const m of state.messages[nk]) m.channel = nk;
    }
  }
  files.rename(o, n); spotify.rename(o, n); userkeys.rename(o, n); advisories.rename(o, n);
  for (const t of state.forum.topics) { if (t.by === o) t.by = n; for (const r of t.replies) if (r.by === o) r.by = n; for (const e of Object.keys(t.reactions || {})) t.reactions[e] = t.reactions[e].map(x => (x === o ? n : x)); }
  for (const r of state.reports) { if (r.author === o) r.author = n; if (r.reporter === o) r.reporter = n; }
  if (state.advisoryOptOut) state.advisoryOptOut = state.advisoryOptOut.map(x => (x === o ? n : x));
  if (sockets[o]) { sockets[n] = sockets[o]; delete sockets[o]; }
  save();
}

// ---------- tickets: status, target date, scheduled support ----------
const nameOfUser = u => (auth.listUsers().find(x => x.username === u) || {}).name;
const fmtWhen = at => new Date(at).toLocaleString('en-PH', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
async function updateTicket(user, id, p = {}) {
  const t = state.tickets.find(x => x.id === Number(id));
  if (!t) return { error: 'No such ticket' };
  const can = roleOf(user.username) === 'admin' || t.assignee === user.name || t.openedByUser === user.username;
  if (!can) return { error: 'Only the owner, the person who opened it, or an admin can change this ticket.' };
  const changes = [];
  if (p.priority && ['High', 'Normal', 'Low'].includes(p.priority) && p.priority !== t.priority) { t.priority = p.priority; setSla(t); changes.push(`priority ${p.priority}`); }
  if (p.assignee) { const n = nameOfUser(String(p.assignee).toLowerCase()); if (n && n !== t.assignee) { t.assignee = n; changes.push(`owner ${n}`); } }
  if (p.dueDate !== undefined) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(p.dueDate || '') ? p.dueDate : null;
    if (d !== (t.dueDate || null)) { t.dueDate = d; changes.push(d ? `target close date ${d}` : 'target date cleared'); }
  }
  if (p.schedule !== undefined) {
    if (!p.schedule || !p.schedule.at) { if (t.schedule) { t.schedule = null; changes.push('support appointment cancelled'); if (t.status === 'Scheduled') t.status = 'Open'; } }
    else {
      const at = new Date(p.schedule.at);
      if (isNaN(at)) return { error: 'Pick a valid date and time for the support.' };
      t.schedule = { at: at.toISOString(), mode: p.schedule.mode === 'remote' ? 'remote' : 'onsite', location: String(p.schedule.location || '').slice(0, 120), notes: String(p.schedule.notes || '').slice(0, 300), by: user.name, remindSent: false };
      if (t.status !== 'Closed') t.status = 'Scheduled';
      changes.push(`support scheduled ${fmtWhen(t.schedule.at)}, ${t.schedule.mode}${t.schedule.location ? ' at ' + t.schedule.location : ''}`);
    }
  }
  if (p.status && TICKET_STATUSES.includes(p.status) && p.status !== t.status) {
    if (p.status === 'Closed') { await closeTicket(user, t.channel, t.id, p.note || ''); return { ok: true }; }
    if (t.status === 'Closed') { t.closedAt = null; t.closedBy = null; changes.push('reopened'); }
    t.status = p.status; changes.push(`status ${p.status}`);
  }
  if (!changes.length) return { ok: true };
  save(); broadcastState();
  bot(t.channel, `Ticket #${t.id} updated by ${user.display}: ${changes.join(', ')}.`);
  audit(user, 'ticket.update', `#${t.id}: ${changes.join(', ')}`);
  return { ok: true };
}
function ticketIcs(t) {
  const z = d => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = v => String(v || '').replace(/[\\,;]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const end = new Date(Date.parse(t.schedule.at) + 3600e3);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TEKI SUPPORT//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:teki-ticket-${t.id}-${z(t.schedule.at)}@teki-support`, `DTSTAMP:${z(new Date())}`, `DTSTART:${z(t.schedule.at)}`, `DTEND:${z(end)}`,
    `SUMMARY:${esc(`TEKI Support #${t.id}: ${t.title}`)}`, `LOCATION:${esc(t.schedule.mode === 'remote' ? 'Remote' : t.schedule.location)}`,
    `DESCRIPTION:${esc(`${t.priority} priority ${t.category || ''} ticket. Owner: ${t.assignee}. ${t.schedule.notes || ''}`)}`,
    'BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', 'DESCRIPTION:TEKI support in 30 minutes', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

// ---------- reminders: scheduled support + task due times ----------
const userByDisplayName = name => Object.entries(state.users).find(([, x]) => x.name === name);
setInterval(() => {
  const now = Date.now();
  for (const t of state.tickets) {
    if (!ticketOpen(t) || !t.schedule || t.schedule.remindSent) continue;
    const at = Date.parse(t.schedule.at);
    if (now >= at - 30 * 60000 && now < at + 3600e3) {
      t.schedule.remindSent = true; save();
      const who = userByDisplayName(t.assignee);
      bot(t.channel, `⏰ Reminder: support for ticket #${t.id} "${t.title}" is at ${fmtWhen(t.schedule.at)} (${t.schedule.mode}${t.schedule.location ? ', ' + t.schedule.location : ''}). ${who ? '@' + who[0] : t.assignee}`);
      if (who) emitTo(who[0], 'mention', { channel: t.channel, from: 'TEKI Bot', text: `Support for #${t.id} starts ${fmtWhen(t.schedule.at)}`, id: null });
    }
  }
  for (const t of state.tasks) {
    if (t.status !== 'Open' || !t.due) continue;
    const dueAt = new Date(`${t.due}T${t.dueTime || '17:00'}:00`).getTime();
    const notify = (text) => { whisper(t.createdBy, t.channel, text); emitTo(t.createdBy, 'mention', { channel: t.channel, from: 'TEKI Bot', text, id: null }); };
    if (!t.remindSent && (t.dueTime || t.priority === 'Urgent') && now >= dueAt - 30 * 60000 && now < dueAt) {
      t.remindSent = true; save();
      notify(`⏰ ${t.priority === 'Urgent' ? 'URGENT task' : 'Task'} #${t.id} "${t.title}" reaches its target in ${Math.max(1, Math.round((dueAt - now) / 60000))} minutes.`);
    }
    if (!t.overdueSent && now >= dueAt) {
      t.overdueSent = true; t.remindSent = true; save(); broadcastState();
      notify(`🚨 Task #${t.id} "${t.title}" is past its target date${t.priority === 'Urgent' ? ' (URGENT)' : ''}.`);
    }
  }
}, Number(process.env.REMIND_CHECK_MS) || 30000);

// ---------- slash commands ----------
const HELP = [
  '/help - list commands',
  '/advisories [vendor or keyword] - latest security advisories (e.g. /advisories fortinet)',
  '/vtscan <url> - fresh VirusTotal scan of a URL · /vtmail <email> - check a sender\'s domain',
  '/agents - AI agent connection status',
  '/status <Available|Busy|On ticket|Researching|Writing report|Offline>',
  '/ticket <title> - open a ticket in this channel',
  '/assign <id> <username or full name> - assign a ticket',
  '/close <id> [note] - close a ticket',
  '/ask <question> - ask this channel\'s AI agent',
  '/summary [hours] - AI shift handover summary of this channel (default 24h)',
  '/kb [words] - search the knowledge base',
  '@claude @chatgpt @gemini @copilot @bedrock @agentforce @nowassist - call an agent in any channel',
  '/task <what> [due:YYYY-MM-DD] [at:HH:MM] [!urgent|!high|!low] [repeat:daily|weekdays|weekly|monthly] - add a private task (only you see it)',
  '/schedule <ticket id> YYYY-MM-DD HH:MM [onsite|remote] [location] - book the support',
  '/due <ticket id> YYYY-MM-DD - set the target close date',
  '/announce Title | message - post an announcement (admins)',
  '/done <id> - mark a task done (again to reopen)',
  '/tasks - list your open tasks (only you see the list)',
  '/extract - pull action items from this channel with AI',
  '/report - create the actionable task report PDF now',
  '/weekly - create the weekly performance report PDF now',
  '/priority <ticket id> <High|Normal|Low> - change ticket priority (resets SLA)',
  '/vt <url | domain | IP | hash> - VirusTotal reputation check',
  '/cve <CVE-YYYY-NNNN> - look up a CVE on NVD',
  '/nmap <target> - quick scan, allow-listed targets only'
].join('\n');

async function handleCommand(user, channel, text) {
  const [cmd, ...rest] = text.trim().split(/\s+/);
  const arg = rest.join(' ');
  switch (cmd.toLowerCase()) {
    case '/help':
      return bot(channel, HELP);
    case '/vtscan': {
      if (!arg) return bot(channel, 'Usage: /vtscan <url> - submits the URL to VirusTotal for a fresh scan (the URL is shared with VirusTotal).');
      bot(channel, `🔎 Scanning ${arg.slice(0, 200)} on VirusTotal… (up to a minute)`);
      const r = await vt.scanUrl(arg, { waitMs: +process.env.VT_SCAN_WAIT_MS || 60000, pollMs: +process.env.VT_SCAN_POLL_MS || 5000 }).catch(e => ({ error: e.message }));
      return bot(channel, r.error ? r.error : r.pending ? `Still scanning: ${r.link}` : vt.format(r).replace(/^VirusTotal url:/, 'VirusTotal **fresh scan**:'));
    }
    case '/vtmail': {
      if (!arg) return bot(channel, 'Usage: /vtmail name@domain.com - checks the sender domain (VirusTotal, MX, SPF, DMARC). To analyze a whole email use the Security tab.');
      const r = await vt.emailDomain(arg).catch(e => ({ error: e.message }));
      return bot(channel, r.error ? r.error : vt.formatDomain(r));
    }
    case '/advisories': case '/adv': {
      const l = advisories.list({ q: arg || undefined, limit: 6 });
      return bot(channel, l.length ? `🛡️ Latest advisories${arg ? ` for "${arg}"` : ''}:\n` + l.map(advLine).join('\n') + '\nMore in the Security tab.' : `No advisories found${arg ? ` for "${arg}"` : ''}. (They are checked every ${ADV_MINUTES()} minutes.)`);
    }
    case '/agents':
      return bot(channel, agentChannels.map(agents.agentStatus).map(a =>
        `${a.state === 'connected' ? '[connected]' : a.state === 'fallback' ? '[fallback]' : '[not connected]'} ${a.name} (@${a.handle}) - ${a.via || 'needs ' + a.needs.join(', ')}${a.model ? ' · ' + a.model : ''}`).join('\n'));
    case '/status':
      return setStatus(user, arg)
        ? bot(channel, `${user.name} is now **${arg}**`)
        : bot(channel, `Unknown status. Use one of: ${config.statuses.join(', ')}`);
    case '/ticket':
      if (!arg) return bot(channel, 'Usage: /ticket <title>');
      return createTicket(user, channel, arg);
    case '/summary': case '/handover':
      return summarize(channel, Math.min(168, Math.max(1, parseInt(rest[0], 10) || 24)));
    case '/kb': {
      const hits = arg ? state.kb.filter(k => `${k.title} ${k.problem} ${k.solution} ${(k.tags || []).join(' ')}`.toLowerCase().includes(arg.toLowerCase())) : state.kb.slice(-5);
      return bot(channel, hits.length ? hits.slice(-8).map(k => `KB #${k.id} **${k.title}**\n${k.solution.split('\n').slice(0, 3).join('\n')}`).join('\n\n') : 'No knowledge base articles found.');
    }
    case '/assign': {
      const t = state.tickets.find(x => x.id === Number(rest[0]));
      const who = rest.slice(1).join(' ');
      if (!t || !who) return bot(channel, 'Usage: /assign <id> <username or full name>');
      const u = auth.findUser(who);
      t.assignee = u ? u.name : who;
      save(); broadcastState();
      return bot(channel, `Ticket #${t.id} assigned to ${t.assignee}${u ? '' : ' (no account found with that name)'}`);
    }
    case '/close': {
      const t = await closeTicket(user, channel, rest[0], rest.slice(1).join(' '));
      return t ? null : bot(channel, 'Usage: /close <open ticket id> [what fixed it]');
    }
    case '/ask': {
      if (!arg) return bot(channel, 'Usage: /ask <question>');
      const ch = channelById(channel);
      const target = ch.agent ? ch : agentChannels.find(c => agents.agentStatus(c).state !== 'offline') || agentChannels[0];
      return agentReply(target, channel, user);
    }
    case '/task': {
      const t = addTask({ ...taskLib.parseTaskText(arg), channel, by: user.username });
      if (t) return whisper(user.username, channel, `Task #${t.id} added to your private list: ${t.title}${t.due ? ` (target ${t.due}${t.dueTime ? ' ' + t.dueTime : ''})` : ''}${t.priority !== 'Normal' ? ' · ' + t.priority : ''}`);
      return whisper(user.username, channel, 'Usage: /task <what> [due:YYYY-MM-DD] [at:HH:MM] [!urgent|!high|!low] [repeat:daily]');
    }
    case '/done': {
      const t = toggleTask(rest[0], user);
      return whisper(user.username, channel, t ? `Task #${t.id} ${t.status === 'Done' ? 'done ✅' : 'reopened'}: ${t.title}` : 'Usage: /done <your task id>');
    }
    case '/tasks': {
      const open = tasksOf(user.username).filter(t => t.status === 'Open');
      return whisper(user.username, channel, open.length ? 'Your open tasks (only you see this):\n' + open.map(t => `#${t.id} ${t.title}${t.due ? ' · target ' + t.due : ''}${t.priority !== 'Normal' ? ' · ' + t.priority : ''}`).join('\n') : 'You have no open tasks.');
    }
    case '/extract':
      return extractTasks(channel, user);
    case '/report': {
      const file = await generateTaskReport(user.name);
      pushReports();
      return bot(channel, `Task report created: **${file}**. Open the Reports tab to download the PDF.`);
    }
    case '/promote': case '/demote': {
      if (roleOf(user.username) !== 'admin') return bot(channel, 'Only an admin can change roles.');
      try { auth.guardLastAdmin(String(rest[0] || '').toLowerCase().replace(/^@/, ''), cmd.toLowerCase() === '/promote' ? 'admin' : 'member'); } catch (e) { return bot(channel, e.message); }
      const u = auth.setRole(rest[0], cmd.toLowerCase() === '/promote' ? 'admin' : 'member');
      if (u) audit(user, 'user.role', `@${u.username} -> ${u.role}`);
      return bot(channel, u ? `@${u.username} is now ${u.role}.` : 'Usage: /promote <username>');
    }
    case '/announce': {
      if (roleOf(user.username) !== 'admin') return bot(channel, 'Only an admin can post announcements.');
      const [title, ...body] = arg.split('|');
      if (!title || !body.join('|').trim()) return bot(channel, 'Usage: /announce Title | message');
      publishAnnouncement({ id: state.nextAnn++, title: title.trim().slice(0, 120), text: body.join('|').trim().slice(0, 2000), by: user.username, byName: user.display, email: false });
      return;
    }
    case '/schedule': {
      const m = arg.match(/^(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})(?:\s+(onsite|remote))?(?:\s+(.+))?$/i);
      if (!m) return bot(channel, 'Usage: /schedule <ticket id> YYYY-MM-DD HH:MM [onsite|remote] [location]');
      const r = await updateTicket(user, m[1], { schedule: { at: `${m[2]}T${m[3].padStart(5, '0')}`, mode: (m[4] || 'onsite').toLowerCase(), location: m[5] || '' } });
      return r.error ? bot(channel, r.error) : null;
    }
    case '/due': {
      const r = await updateTicket(user, rest[0], { dueDate: rest[1] || null });
      return r.error ? bot(channel, r.error) : null;
    }
    case '/weekly': {
      const file = await generateWeeklyReport();
      pushReports();
      audit(user, 'report.weekly', file);
      return bot(channel, `Weekly performance report created: **${file}**. Open the Reports tab to download the PDF.`);
    }
    case '/priority': {
      const t = state.tickets.find(x => x.id === Number(rest[0]));
      const pr = (rest[1] || '').charAt(0).toUpperCase() + (rest[1] || '').slice(1).toLowerCase();
      if (!t || !['High', 'Normal', 'Low'].includes(pr)) return bot(channel, 'Usage: /priority <ticket id> <High|Normal|Low>');
      t.priority = pr; setSla(t); save(); broadcastState();
      audit(user, 'ticket.priority', `#${t.id} -> ${pr}`);
      return bot(channel, `Ticket #${t.id} is now ${pr} priority. New SLA due ${new Date(t.slaDue).toLocaleString()}.`);
    }
    case '/vt':
      return vtLookup(channel, user, arg);
    case '/cve':
      return lookupCve(channel, arg);
    case '/nmap':
      return runNmap(channel, user.name, arg);
    default:
      return bot(channel, `Unknown command ${cmd}. Type /help`);
  }
}

async function lookupCve(channel, id) {
  if (!/^CVE-\d{4}-\d{4,}$/i.test(id || '')) return bot(channel, 'Usage: /cve CVE-2024-3094');
  try {
    const r = await fetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${encodeURIComponent(id.toUpperCase())}`, { signal: AbortSignal.timeout(30000) });
    const data = await r.json();
    const v = data.vulnerabilities && data.vulnerabilities[0];
    if (!v) return bot(channel, `${id} not found on NVD.`);
    const c = v.cve;
    const desc = (c.descriptions.find(d => d.lang === 'en') || {}).value || '';
    const m = c.metrics || {};
    const cv = (m.cvssMetricV31 || m.cvssMetricV30 || m.cvssMetricV2 || [])[0];
    const score = cv ? `${cv.cvssData.baseScore} ${cv.cvssData.baseSeverity || cv.baseSeverity || ''}` : 'n/a';
    return bot(channel, `${c.id} - CVSS ${score}\n${desc}\nhttps://nvd.nist.gov/vuln/detail/${c.id}`);
  } catch (e) {
    return bot(channel, `CVE lookup failed: ${e.message}`);
  }
}

function runNmap(channel, name, target) {
  if (!config.security.nmapAllowedTargets.includes(target)) {
    return bot(channel, `Target not allowed. Allowed: ${config.security.nmapAllowedTargets.join(', ')} (edit config.json)`);
  }
  bot(channel, `${name} started: nmap -F ${target}`);
  execFile('nmap', ['-F', target], { timeout: 90000 }, (err, stdout) => {
    if (err && err.code === 'ENOENT') return bot(channel, 'nmap is not installed on the server.');
    if (err) return bot(channel, `nmap failed: ${err.message}`);
    bot(channel, '```\n' + stdout.trim() + '\n```');
  });
}

// ---------- web ----------
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const roleOf = u => (auth.listUsers().find(x => x.username === u) || {}).role;
auth.setSignupCheck(() => (process.env.ALLOW_SIGNUP || '').trim() !== 'off');
const lanAddresses = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
function kickUser(username, reason) { for (const sid of [...(sockets[username] || [])]) { const s = io.sockets.sockets.get(sid); if (s) { if (reason) s.emit('refresh', reason); s.disconnect(true); } } }
const jsonSmall = express.json({ limit: '20kb' }), jsonBig = express.json({ limit: '12mb' }); // pasted email sources can be large
app.use((req, res, next) => (req.path === '/api/vt/analyze-email' ? jsonBig : jsonSmall)(req, res, next));
// no-cache so browsers always load the latest page files after an update
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));

const tokenOf = req => (req.headers.authorization || '').replace(/^Bearer\s*/i, '').trim() || req.query.token;
const VERIFY_OK = new Set(['/api/me', '/api/verify/send', '/api/verify/confirm', '/api/logout', '/api/me/email']);
const requireUser = (req, res, next) => {
  req.user = auth.userFromToken(tokenOf(req));
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  if (req.user.mustVerify && !VERIFY_OK.has(req.path)) return res.status(403).json({ error: 'Please verify your email first.', verify: true });
  next();
};
const meta = req => ({ ip: req.ip, agent: req.headers['user-agent'] });

app.post('/api/register', async (req, res) => {
  try {
    const r = auth.register(req.body || {}, { meta: meta(req) });
    audit(r.user, 'user.register', `${r.user.name} (${r.user.role}) from ${req.ip}`);
    welcomeMember(r.user);
    if (r.user.mustVerify && r.user.email) { const v = auth.startVerify(r.user.username); r.codeSent = await sendCode(r.user.username, v.email, v.code, 'verification'); }
    res.json(r);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/login', async (req, res) => {
  try {
    const r = auth.login(req.body || {}, meta(req));
    if (r.needCode) {
      const sent = await sendCode(r.user.username, r.to, r.code, 'sign-in');
      audit(r.user.username, 'user.login_code_sent', req.ip);
      return res.json({ needCode: true, ticket: r.ticket, email: r.email, sent: sent.sent });
    }
    audit(r.user, 'user.login', req.ip); res.json(r);
  } catch (e) { audit(String((req.body || {}).username || '?').slice(0, 40), 'user.login_failed', `${e.message} from ${req.ip}`); res.status(400).json({ error: e.message }); }
});
app.post('/api/login/code', (req, res) => {
  try { const r = auth.loginCode(req.body || {}, meta(req)); audit(r.user, 'user.login', `${req.ip} (2-step)`); res.json(r); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// ---------- forgot password (public; the same answer whether or not the account exists) ----------
const FORGOT_OK = 'If that account has a verified email address, a reset code was sent to it.';
app.post('/api/password/forgot', async (req, res) => {
  const id = String((req.body || {}).identifier || '').slice(0, 120);
  try {
    const r = auth.startPasswordReset(id);
    if (r) {
      const sent = await sendCode(r.username, r.email, r.code, 'reset');
      audit(r.username, 'user.password_reset_requested', `${req.ip}${sent.sent ? '' : ' (email failed)'}`);
    }
  } catch (e) { console.error('[TEKI] reset request failed:', e.message); }
  res.json({ ok: true, message: FORGOT_OK });
});
app.post('/api/password/reset', (req, res) => {
  const b = req.body || {};
  try {
    const u = auth.confirmPasswordReset(String(b.identifier || '').slice(0, 120), b.code, String(b.password || ''));
    audit(u.username, 'user.password_reset', req.ip);
    res.json({ ok: true, message: 'Password changed. Sign in with your new password.' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/verify/send', requireUser, async (req, res) => {
  try {
    const v = auth.startVerify(req.user.username, (req.body || {}).email);
    const r = await sendCode(req.user.username, v.email, v.code, 'verification');
    res.json({ ok: true, email: auth.maskEmail(v.email), sent: r.sent, error: r.sent ? undefined : 'The email could not be sent: ' + r.error + '. Ask your admin.' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/verify/confirm', requireUser, (req, res) => {
  try { const u = auth.confirmVerify(req.user.username, (req.body || {}).code); audit(req.user, 'user.email_verified', u.email); broadcastState(); res.json({ user: u }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- my settings ----------
app.post('/api/me/profile', requireUser, (req, res) => {
  try {
    const u = auth.updateProfile(req.user.username, req.body || {});
    if (state.users[u.username]) state.users[u.username].name = u.name;
    save(); broadcastState(); audit(req.user, 'user.profile', `name "${u.name}", nickname "${u.nickname}"`);
    kickUser(u.username, 'refresh');
    res.json({ user: u });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/me/username', requireUser, (req, res) => {
  try {
    const old = req.user.username;
    const u = auth.renameUser(old, (req.body || {}).username, (req.body || {}).password);
    renameEverywhere(old, u.username);
    audit(u, 'user.rename', `@${old} -> @${u.username}`);
    broadcastState();
    kickUser(u.username, 'refresh');
    res.json({ user: u });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/me/email', requireUser, async (req, res) => {
  try {
    const v = auth.changeEmail(req.user.username, (req.body || {}).email, (req.body || {}).password);
    const r = await sendCode(req.user.username, v.email, v.code, 'verification');
    audit(req.user, 'user.email_change_requested', v.email);
    res.json({ ok: true, email: auth.maskEmail(v.email), sent: r.sent, error: r.sent ? undefined : 'The email could not be sent: ' + r.error });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/me/2fa', requireUser, (req, res) => {
  try {
    if ((req.body || {}).enabled && !mailer.smtpReady()) throw new Error('Email is not set up on this server yet, so 2-step sign-in cannot be used.');
    const u = auth.setTwoFactor(req.user.username, !!(req.body || {}).enabled, (req.body || {}).password);
    audit(req.user, 'user.2fa', u.twoFactor ? 'on' : 'off'); res.json({ user: u });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/me/security', requireUser, (req, res) => res.json({
  sessions: auth.listSessions(req.user.username, tokenOf(req)),
  activity: state.audit.filter(e => e.user === req.user.username && /^user\./.test(e.action)).slice(-15).reverse(),
  emailReady: mailer.smtpReady(), verificationOn: mailer.smtpReady() && (process.env.EMAIL_VERIFICATION || '').trim() !== 'off'
}));
app.post('/api/me/sessions/revoke', requireUser, (req, res) => {
  const n = auth.revokeOtherSessions(req.user.username, tokenOf(req));
  audit(req.user, 'user.sessions_revoked', `${n} other sessions`);
  res.json({ ok: true, revoked: n });
});
// ---------- personal codes by email (AI keys, Spotify app keys) ----------
// Where a confirmation code goes: the member's verified email; without email set up on the server it goes to the server log.
async function sendPersonalCode(user, code, purpose, detail) {
  const ready = mailer.smtpReady();
  const to = auth.emailOf(user.username) || (!ready ? user.email : null);
  if (ready && !to) return { error: 'Add and verify your email in My settings > Email & password first. The confirmation code is sent there.' };
  const r = await sendCode(user.username, to || '(no email)', code, purpose, detail);
  return r.sent ? { sent: true, to: auth.maskEmail ? auth.maskEmail(to) : to }
    : { sent: false, note: ready ? `The email could not be sent (${r.error}). Ask your admin for the code in the server log.` : 'Email is not set up on this server yet, so the code was written to the server log. Ask your admin for it (desktop app: Server > Show server log).' };
}

// ---------- members' own Spotify app keys (v5.4) ----------
app.post('/api/me/spotify-app', requireUser, async (req, res) => {
  const { clientId, clientSecret } = req.body || {};
  let code;
  try { code = await spotify.startApp(req.user.username, clientId, clientSecret); } catch (e) { return res.status(400).json({ error: e.message }); }
  const r = await sendPersonalCode(req.user, code, 'spotify-app');
  if (r.error) { spotify.removeApp(req.user.username); return res.status(400).json({ error: r.error }); }
  audit(req.user, 'user.spotify_app_pending', '');
  res.json({ ok: true, ...r });
});
app.post('/api/me/spotify-app/confirm', requireUser, (req, res) => {
  try { const st = spotify.confirmApp(req.user.username, (req.body || {}).code); audit(req.user, 'user.spotify_app_added', ''); broadcastState(); res.json({ ok: true, status: st }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/me/spotify-app', requireUser, (req, res) => {
  const st = spotify.removeApp(req.user.username); delete spotify.nowPlaying[req.user.username];
  audit(req.user, 'user.spotify_app_removed', ''); broadcastState(); res.json({ ok: true, status: st });
});

// ---------- personal AI vendor keys (v5.4) ----------
app.get('/api/me/aikeys', requireUser, (req, res) => res.json({ vendors: userkeys.list(req.user.username), emailReady: mailer.smtpReady() }));
app.post('/api/me/aikeys', requireUser, async (req, res) => {
  const { provider, values, skipTest } = req.body || {};
  let clean;
  try { clean = userkeys.clean(provider, values); } catch (e) { return res.status(400).json({ error: e.message }); }
  let test = null;
  if (!skipTest) {
    try { test = await agents.testPersonal(provider, clean); }
    catch (e) { audit(req.user, 'user.aikey_test_failed', provider); return res.status(400).json({ error: `The vendor rejected this key: ${String(e.message).slice(0, 200)}` }); }
  }
  const code = userkeys.startPending(req.user.username, provider, clean);
  const label = agents.PERSONAL[provider].label;
  const r = await sendPersonalCode(req.user, code, 'ai-key', label);
  if (r.error) { userkeys.remove(req.user.username, provider); return res.status(400).json({ error: r.error }); }
  audit(req.user, 'user.aikey_pending', provider);
  res.json({ ok: true, test, ...r });
});
app.post('/api/me/aikeys/confirm', requireUser, (req, res) => {
  const { provider, code } = req.body || {};
  try { const vendors = userkeys.confirm(req.user.username, provider, code); audit(req.user, 'user.aikey_added', provider); res.json({ ok: true, vendors }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/me/aikeys/:provider', requireUser, (req, res) => {
  userkeys.remove(req.user.username, req.params.provider); audit(req.user, 'user.aikey_removed', req.params.provider);
  res.json({ ok: true, vendors: userkeys.list(req.user.username) });
});

// public info for the sign-in page (no secrets)
app.get('/api/public-info', (_req, res) => res.json({ verification: mailer.smtpReady() && (process.env.EMAIL_VERIFICATION || '').trim() !== 'off', signupOpen: (process.env.ALLOW_SIGNUP || '').trim() !== 'off' }));
app.post('/api/logout', (req, res) => { auth.logout(tokenOf(req)); res.json({ ok: true }); });
app.get('/api/me', requireUser, (req, res) => res.json({ user: req.user }));
const requireAdmin = (req, res, next) => requireUser(req, res, () => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only. Ask your TEKI admin.' })));
// ---------- VirusTotal: URL scan, sender domain, email analyzer (v5.5) ----------
async function vtDeliver(user, { post, email, channel, title, text }) {
  const out = {};
  if (post) { const ch = channelIds.includes(channel) && channel !== 'announcements' && channel !== ADV_CHANNEL ? channel : 'security-ops'; bot(ch, `${text}\n— requested by ${user.display}`); out.postedTo = ch; }
  if (email) {
    const to = auth.emailOf(user.username);
    if (!to) out.emailError = 'Verify your email in My settings to receive reports.';
    else { try { await mailer.sendMail({ to, subject: title, text: text.replace(/\*\*/g, ''), bodyHtml: `<pre style="white-space:pre-wrap;font-family:Segoe UI,Arial,sans-serif;font-size:13px">${mailer.htmlEsc(text.replace(/\*\*/g, ''))}</pre>` }); out.emailed = to; } catch (e) { out.emailError = e.message; } }
  }
  return out;
}
app.post('/api/vt/scan-url', requireUser, async (req, res) => {
  const b = req.body || {};
  audit(req.user, 'vt.scan_url', '');
  try {
    const r = await vt.scanUrl(b.url, { waitMs: +process.env.VT_SCAN_WAIT_MS || 60000, pollMs: +process.env.VT_SCAN_POLL_MS || 5000 });
    if (r.error) return res.status(400).json(r);
    const text = r.pending ? `VirusTotal URL scan submitted: **${r.id}** - still scanning.\n${r.link}` : vt.format(r).replace(/^VirusTotal url:/, 'VirusTotal **fresh scan**:');
    res.json({ result: r, text, ...(await vtDeliver(req.user, { ...b, title: `VirusTotal URL scan: ${r.id}`, text })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/vt/email-domain', requireUser, async (req, res) => {
  const b = req.body || {};
  audit(req.user, 'vt.email_domain', '');
  try {
    const r = await vt.emailDomain(b.email);
    if (r.error) return res.status(400).json(r);
    const text = vt.formatDomain(r);
    res.json({ result: r, text, ...(await vtDeliver(req.user, { ...b, title: `Sender check: ${r.domain}`, text })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/vt/analyze-email', requireUser, express.raw({ type: ['application/octet-stream', 'message/rfc822', 'text/plain'], limit: '10mb' }), async (req, res) => {
  const isRaw = Buffer.isBuffer(req.body);
  const b = isRaw ? { raw: req.body.toString('latin1'), post: req.query.post === '1', email: req.query.email === '1', channel: req.query.channel } : (req.body || {});
  audit(req.user, 'vt.analyze_email', '');
  try {
    const r = await vt.analyzeEmail(b.raw);
    const text = vt.formatEmail(r);
    res.json({ result: r, text, ...(await vtDeliver(req.user, { ...b, title: `Email analysis: ${r.verdict}`, text })) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- profiles (v5.5) ----------
app.post('/api/me/profile-info', requireUser, (req, res) => {
  try { const u = auth.setProfile(req.user.username, req.body || {}); audit(req.user, 'user.profile_info', ''); broadcastState(); res.json({ user: u }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/users/:username/profile', requireUser, (req, res) => {
  const c = auth.profileCard(String(req.params.username).toLowerCase());
  if (!c) return res.status(404).json({ error: 'No such member.' });
  const st = state.users[c.username] || {};
  res.json({ ...c, online: !!(sockets[c.username] && sockets[c.username].size), status: st.status || 'Offline', statusSince: st.statusSince || null, nowPlaying: spotify.nowPlaying[c.username] || null,
    stats: { messages7d: Object.entries(state.messages).filter(([k]) => !isDm(k)).reduce((n, [, l]) => n + l.filter(m => m.username === c.username && Date.parse(m.ts) > Date.now() - 7 * 864e5).length, 0),
      ticketsClosed: state.tickets.filter(t => t.closedBy === c.name).length, kb: state.kb.filter(k => k.author === c.username).length } });
});

// ---------- forum topics ----------
app.get('/api/forum', requireUser, (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  let list = state.forum.topics;
  if (q) list = list.filter(t => `${t.title} ${t.body} ${t.replies.map(r => r.text).join(' ')}`.toLowerCase().includes(q));
  res.json(list.map(topicSummary).sort((a, b) => (b.pinned - a.pinned) || b.lastAt.localeCompare(a.lastAt)));
});
app.get('/api/forum/:id', requireUser, (req, res) => {
  const t = state.forum.topics.find(x => x.id === Number(req.params.id));
  t ? res.json(t) : res.status(404).json({ error: 'Topic not found.' });
});
app.post('/api/forum', requireUser, (req, res) => {
  try {
    forumGuard(req.user);
    const title = String((req.body || {}).title || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const body = scanSecrets(String((req.body || {}).body || '').trim().slice(0, 5000)).clean;
    if (title.length < 4) throw new Error('Give the topic a title (at least 4 characters).');
    if (!body) throw new Error('Write the first post.');
    const t = { id: state.forum.next++, title, body, by: req.user.username, byName: req.user.display, at: new Date().toISOString(), pinned: false, locked: false, replies: [], nextReply: 1, reactions: {} };
    state.forum.topics.push(t);
    if (state.forum.topics.length > FORUM_MAX_TOPICS) { const i = state.forum.topics.findIndex(x => !x.pinned); state.forum.topics.splice(i, 1); }
    save(); forumMentions(body, req.user, t); forumBroadcast(t.id, 'topic');
    audit(req.user, 'forum.topic', `#${t.id} ${title}`);
    res.json(t);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/forum/:id/replies', requireUser, (req, res) => {
  try {
    forumGuard(req.user);
    const t = state.forum.topics.find(x => x.id === Number(req.params.id));
    if (!t) throw new Error('Topic not found.');
    if (t.locked && roleOf(req.user.username) !== 'admin') throw new Error('This topic is locked by an admin.');
    const text = scanSecrets(String((req.body || {}).text || '').trim().slice(0, 4000)).clean;
    if (!text) throw new Error('Write a reply.');
    const r = { id: t.nextReply++, by: req.user.username, byName: req.user.display, text, at: new Date().toISOString() };
    t.replies.push(r);
    if (t.by !== req.user.username) emitTo(t.by, 'mention', { channel: 'forum', from: req.user.display, text: `replied to your topic "${t.title}": ${text.slice(0, 120)}`, id: 'forum-' + t.id, topicId: t.id });
    save(); forumMentions(text, req.user, t); forumBroadcast(t.id, 'reply');
    res.json(r);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/forum/:id/react', requireUser, (req, res) => {
  const t = state.forum.topics.find(x => x.id === Number(req.params.id));
  const emoji = String((req.body || {}).emoji || '').slice(0, 16);
  if (!t || !emoji) return res.status(400).json({ error: 'Bad request' });
  t.reactions = t.reactions || {};
  const l = t.reactions[emoji] = t.reactions[emoji] || [];
  const i = l.indexOf(req.user.username); if (i >= 0) l.splice(i, 1); else l.push(req.user.username);
  if (!l.length) delete t.reactions[emoji];
  save(); forumBroadcast(t.id, 'react'); res.json({ reactions: t.reactions });
});
app.post('/api/forum/:id', requireAdmin, (req, res) => {
  const t = state.forum.topics.find(x => x.id === Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'Topic not found.' });
  for (const k of ['pinned', 'locked']) if (typeof (req.body || {})[k] === 'boolean') t[k] = req.body[k];
  save(); forumBroadcast(t.id, 'meta'); audit(req.user, 'forum.moderate', `#${t.id} pinned=${t.pinned} locked=${t.locked}`);
  res.json(topicSummary(t));
});
app.delete('/api/forum/:id', requireUser, (req, res) => {
  const i = state.forum.topics.findIndex(x => x.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Topic not found.' });
  const t = state.forum.topics[i];
  if (t.by !== req.user.username && roleOf(req.user.username) !== 'admin') return res.status(403).json({ error: 'Only the author or an admin can delete this topic.' });
  state.forum.topics.splice(i, 1); save(); forumBroadcast(t.id, 'delete');
  if (t.by !== req.user.username) audit(req.user, 'mod.delete_topic', `#${t.id} by @${t.by}: ${t.title}`);
  res.json({ ok: true });
});
app.delete('/api/forum/:id/replies/:rid', requireUser, (req, res) => {
  const t = state.forum.topics.find(x => x.id === Number(req.params.id));
  const i = t ? t.replies.findIndex(r => r.id === Number(req.params.rid)) : -1;
  if (i < 0) return res.status(404).json({ error: 'Reply not found.' });
  const r = t.replies[i];
  if (r.by !== req.user.username && roleOf(req.user.username) !== 'admin') return res.status(403).json({ error: 'Only the author or an admin can delete this reply.' });
  t.replies.splice(i, 1); save(); forumBroadcast(t.id, 'reply');
  if (r.by !== req.user.username) audit(req.user, 'mod.delete_reply', `topic #${t.id} reply by @${r.by}: ${r.text.slice(0, 80)}`);
  res.json({ ok: true });
});

// ---------- reports + moderation dashboard ----------
app.post('/api/reports', requireUser, (req, res) => { try { res.json({ ok: true, id: createReport(req.user, req.body || {}).id }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get('/api/admin/reports', requireAdmin, (req, res) => {
  const status = req.query.status || 'open';
  res.json(state.reports.filter(r => status === 'all' || r.status === status).slice().reverse().slice(0, 200)
    .map(r => ({ ...r, authorName: (auth.findUser(r.author) || {}).name || r.author, reporterName: (auth.findUser(r.reporter) || {}).name || r.reporter, authorWarnings: (auth.modInfo(r.author) || { warnings: [] }).warnings.length })));
});
app.post('/api/admin/reports/:id', requireAdmin, (req, res) => {
  const r = state.reports.find(x => x.id === Number(req.params.id));
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const { action, note } = req.body || {};
  if (!['dismiss', 'resolve', 'reopen'].includes(action)) return res.status(400).json({ error: 'Unknown action' });
  r.status = action === 'reopen' ? 'open' : action === 'dismiss' ? 'dismissed' : 'resolved';
  r.resolution = String(note || '').slice(0, 200); r.closedBy = req.user.username; r.closedAt = new Date().toISOString();
  audit(req.user, 'report.' + action, `#${r.id} against @${r.author}${note ? ' — ' + note : ''}`);
  save(); res.json(r);
});
app.post('/api/admin/messages/delete', requireAdmin, (req, res) => {
  const { channel, id, topicId, replyId, reason } = req.body || {};
  if (topicId) {
    const t = state.forum.topics.find(x => x.id === Number(topicId));
    if (!t) return res.status(404).json({ error: 'Topic not found.' });
    if (replyId) { const i = t.replies.findIndex(r => r.id === Number(replyId)); if (i < 0) return res.status(404).json({ error: 'Reply not found.' }); const rr = t.replies.splice(i, 1)[0]; audit(req.user, 'mod.delete_reply', `topic #${t.id} by @${rr.by}${reason ? ' — ' + reason : ''}`); }
    else { state.forum.topics.splice(state.forum.topics.indexOf(t), 1); audit(req.user, 'mod.delete_topic', `#${t.id} by @${t.by}${reason ? ' — ' + reason : ''}`); }
    for (const r of state.reports) if (r.status === 'open' && r.target.kind === 'forum' && r.target.topicId === t.id && (!replyId || r.target.replyId === Number(replyId))) { r.status = 'resolved'; r.resolution = 'removed'; r.closedBy = req.user.username; r.closedAt = new Date().toISOString(); }
    save(); forumBroadcast(t.id, 'delete'); return res.json({ ok: true });
  }
  const r = deleteMessage(req.user, channel, id, reason);
  r.error ? res.status(404).json(r) : res.json(r);
});
app.get('/api/admin/users/:username/moderation', requireAdmin, (req, res) => {
  const u = String(req.params.username).toLowerCase();
  const info = auth.modInfo(u);
  if (!info) return res.status(404).json({ error: 'No such user' });
  const recent = Object.entries(state.messages).filter(([k]) => !isDm(k)).flatMap(([, l]) => l.filter(m => m.username === u)).sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 15)
    .map(m => ({ channel: m.channel, id: m.id, ts: m.ts, text: String(m.text || '').slice(0, 200) }));
  res.json({ ...info, recent, sessions: auth.sessionCount(u), reports: state.reports.filter(r => r.author === u).length, actions: state.audit.filter(e => /^mod\./.test(e.action) && e.detail.includes('@' + u)).slice(-15).reverse() });
});
const STARTED = Date.now();
app.get('/api/admin/dashboard', requireAdmin, (_req, res) => {
  const users = auth.listUsers();
  const since = Date.now() - 864e5, week = Date.now() - 7 * 864e5;
  const pub = Object.entries(state.messages).filter(([k]) => !isDm(k));
  const posters = {};
  for (const [, l] of pub) for (const m of l) if (m.username && Date.parse(m.ts) > week) posters[m.username] = (posters[m.username] || 0) + 1;
  const dirSize = d => { try { return fs.readdirSync(d, { withFileTypes: true }).reduce((n, f) => n + (f.isDirectory() ? dirSize(path.join(d, f.name)) : fs.statSync(path.join(d, f.name)).size), 0); } catch { return 0; } };
  res.json({
    version: require('./package.json').version, uptimeSec: Math.round((Date.now() - STARTED) / 1000), node: process.version, dataDir: paths.HOME,
    members: { total: users.length, online: users.filter(u => sockets[u.username] && sockets[u.username].size).length, admins: users.filter(u => u.role === 'admin').length,
      banned: users.filter(u => u.ban).length, disabled: users.filter(u => u.disabled && !u.ban).length, muted: users.filter(u => u.mutedUntil).length, unverified: users.filter(u => !u.emailVerified).length,
      newThisWeek: users.filter(u => u.createdAt && Date.parse(u.createdAt) > week).length },
    activity: { messages24h: pub.reduce((n, [, l]) => n + l.filter(m => m.kind === 'user' && Date.parse(m.ts) > since).length, 0), forumTopics: state.forum.topics.length,
      forumReplies24h: state.forum.topics.reduce((n, t) => n + t.replies.filter(r => Date.parse(r.at) > since).length, 0),
      topPosters: Object.entries(posters).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([u, n]) => ({ username: u, name: (auth.findUser(u) || {}).name || u, messages: n })) },
    work: { ticketsOpen: state.tickets.filter(ticketOpen).length, tasksOpen: state.tasks.filter(t => t.status === 'Open').length, kb: state.kb.length },
    reports: { open: state.reports.filter(r => r.status === 'open').length, total: state.reports.length },
    storage: { dataMB: +(dirSize(paths.at('data')) / 1048576).toFixed(2), uploadsMB: +(dirSize(paths.at('uploads')) / 1048576).toFixed(2), reportsMB: +(dirSize(paths.at('reports')) / 1048576).toFixed(2) },
    moderation: state.audit.filter(e => /^(mod\.|report\.)/.test(e.action)).slice(-20).reverse()
  });
});
// ---------- security advisories API ----------
app.get('/api/advisories', requireUser, (req, res) => res.json(advisories.list({ ...req.query, watch: req.query.watch === '1', limit: +req.query.limit || 200 })));
app.get('/api/advisories/info', requireUser, (req, res) => res.json({ ...advisories.info(), digestOptOut: (state.advisoryOptOut || []).includes(req.user.username),
  everyMinutes: ADV_MINUTES(), digestTime: (process.env.ADVISORY_DIGEST_TIME || '07:30').trim(), autoTicket: (process.env.ADVISORY_AUTO_TICKET || '').trim() !== 'off', enabled: (process.env.ADVISORIES || '').trim() !== 'off' }));
app.post('/api/advisories/check', requireAdmin, async (req, res) => { try { res.json(await runAdvisoryCheck(req.user)); } catch (e) { res.status(500).json({ error: e.message }); } });
app.post('/api/advisories/watchlist', requireAdmin, (req, res) => { const w = advisories.setWatchlist((req.body || {}).watchlist); audit(req.user, 'advisories.watchlist', `${w.length} products`); res.json({ watchlist: w }); });
app.post('/api/advisories/sources', requireAdmin, (req, res) => { advisories.setDisabled((req.body || {}).disabled || []); audit(req.user, 'advisories.sources', ((req.body || {}).disabled || []).join(',') || 'all on'); res.json(advisories.info()); });
app.post('/api/advisories/digest', requireAdmin, async (req, res) => res.json(await sendAdvisoryDigest(true)));
app.post('/api/advisories/ticket', requireUser, (req, res) => {
  const i = advisories.list({ limit: 500 }).find(x => x.id === (req.body || {}).id);
  if (!i) return res.status(404).json({ error: 'Advisory not found.' });
  const r = advisoryTicket(i, advisories.matches(i), req.user);
  if (r.existing) return res.json({ ticketId: r.existing, existing: true });
  bot(ADV_CHANNEL, `🎫 ${req.user.display} opened ticket #${r.ticket.id} to patch: ${i.vendor} – ${i.title}`);
  res.json({ ticketId: r.ticket.id });
});
app.post('/api/me/advisory-digest', requireUser, (req, res) => {
  const set = new Set(state.advisoryOptOut || []);
  if ((req.body || {}).on) set.delete(req.user.username); else set.add(req.user.username);
  state.advisoryOptOut = [...set]; save(); res.json({ on: !set.has(req.user.username) });
});


// theme preference
app.post('/api/me/theme', requireUser, (req, res) => (auth.setTheme(req.user.username, (req.body || {}).theme) ? res.json({ ok: true }) : res.status(400).json({ error: 'Unknown theme' })));

// agent keys / settings (admin)
app.get('/api/settings', requireAdmin, (_req, res) => res.json(settings.view()));
app.post('/api/settings', requireAdmin, (req, res) => {
  const changed = settings.save((req.body || {}).values || {}, (req.body || {}).clear || []);
  if (changed.length) audit(req.user, 'settings.save', changed.join(', '));
  agents.reset();
  broadcastState();
  res.json({ ok: true, changed, view: settings.view() });
});
app.post('/api/agents/:channel/test', requireAdmin, async (req, res) => {
  const ch = agentChannels.find(c => c.id === req.params.channel);
  if (!ch) return res.status(404).json({ error: 'No such agent' });
  if (!agents.resolve(ch.agent)) return res.json({ ok: false, error: 'Not connected - fill in the settings first.' });
  try {
    const r = await agents.complete(ch.agent, 'You are a connection test. Reply with exactly: TEKI test OK', 'Reply with exactly: TEKI test OK');
    res.json({ ok: true, reply: r.text.slice(0, 200), via: r.via });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// file and screenshot sharing
app.post('/api/upload', requireUser, express.raw({ type: () => true, limit: files.MAX_BYTES }), (req, res) => {
  try {
    const ch = channelIds.includes(req.query.channel) ? req.query.channel : 'general';
    res.json(files.store(req.body, req.query.name, req.user.username, ch));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/files/:id', requireUser, (req, res) => {
  const f = files.get(req.params.id);
  if (!f) return res.status(404).send('Not found');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'");
  res.setHeader('Content-Type', f.image ? f.type : 'application/octet-stream');
  const disp = f.image && req.query.dl !== '1' ? 'inline' : 'attachment';
  res.setHeader('Content-Disposition', `${disp}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  fs.createReadStream(files.filePath(f.id)).pipe(res);
});

// direct message list for the signed-in user
app.get('/api/dms', requireUser, (req, res) => {
  const me = req.user.username;
  res.json(Object.keys(state.messages).filter(k => isDm(k) && dmMembers(k).includes(me)).map(k => {
    const last = state.messages[k].at(-1);
    return { channel: k, with: dmMembers(k).find(u => u !== me) || me, lastAt: last ? last.ts : null, lastText: last ? String(last.text || (last.files ? 'sent a file' : '')).slice(0, 60) : '', lastFrom: last ? last.username : null };
  }));
});
app.post('/api/me/avatar', requireUser, express.raw({ type: () => true, limit: 3 * 1024 * 1024 }), (req, res) => {
  try {
    if (!req.body || !req.body.length) { auth.setAvatar(req.user.username, null); broadcastState(); return res.json({ avatar: null }); }
    const f = files.store(req.body, 'avatar-' + req.user.username + '.png', req.user.username, 'general');
    if (!f.image) throw new Error('Please choose a PNG, JPG, GIF or WebP picture.');
    auth.setAvatar(req.user.username, f.id);
    broadcastState();
    res.json({ avatar: f.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// search across messages, tickets, tasks and knowledge base
app.get('/api/search', requireUser, (req, res) => {
  const terms = String(req.query.q || '').toLowerCase().split(/\s+/).filter(t => t.length > 1).slice(0, 6);
  if (!terms.length) return res.json({ messages: [], tickets: [], tasks: [], kb: [] });
  const hit = s => { s = String(s || '').toLowerCase(); return terms.every(t => s.includes(t)); };
  const messages = [];
  const mine = Object.keys(state.messages).filter(k => isDm(k) && dmMembers(k).includes(req.user.username));
  for (const id of channelIds.concat(mine)) for (const m of state.messages[id]) if (m.kind !== 'system' && visibleTo(m, req.user.username) && hit(m.text + ' ' + (m.files || []).map(f => f.name).join(' '))) messages.push(m);
  messages.sort((a, b) => b.ts.localeCompare(a.ts));
  res.json({
    messages: messages.slice(0, 40),
    tickets: state.tickets.filter(t => hit(`${t.title} ${t.note || ''} ${t.category || ''}`)).slice(-20).reverse(),
    tasks: state.tasks.filter(t => hit(t.title)).slice(-20).reverse(),
    kb: (state.kb || []).filter(k => hit(`${k.title} ${k.problem} ${k.solution} ${(k.tags || []).join(' ')}`)).slice(-20).reverse()
  });
});

// calendar file for a scheduled support appointment (Outlook / Google / phone)
app.get('/api/tickets/:id/ics', requireUser, (req, res) => {
  const t = state.tickets.find(x => x.id === Number(req.params.id));
  if (!t || !t.schedule) return res.status(404).send('No scheduled support for this ticket');
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="teki-ticket-${t.id}.ics"`);
  res.send(ticketIcs(t));
});
// announcements (admins)
app.get('/api/announcements', requireAdmin, (_req, res) => res.json(state.announcements.slice(-30).reverse()));
app.post('/api/announcements', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim().slice(0, 120), text = String(b.text || '').trim().slice(0, 2000);
  if (!title || !text) return res.status(400).json({ error: 'Title and message are required.' });
  const a = { id: state.nextAnn++, title, text, by: req.user.username, byName: req.user.display, email: !!b.email, at: b.at ? new Date(b.at).toISOString() : new Date().toISOString(), sent: false };
  if (b.at && isNaN(Date.parse(a.at))) return res.status(400).json({ error: 'Pick a valid date and time.' });
  state.announcements.push(a); save();
  if (!b.at || Date.parse(a.at) <= Date.now()) await publishAnnouncement(a);
  else audit(req.user, 'announce.schedule', `${title} at ${a.at}`);
  res.json(a);
});
app.delete('/api/announcements/:id', requireAdmin, (req, res) => {
  const i = state.announcements.findIndex(a => a.id === Number(req.params.id) && !a.sent);
  if (i < 0) return res.status(404).json({ error: 'Not found or already posted' });
  state.announcements.splice(i, 1); save(); res.json({ ok: true });
});

// task reports
app.get('/api/tasks', requireUser, (req, res) => res.json(tasksOf(req.user.username)));
app.get('/api/reports', requireUser, (req, res) => res.json(listReports(req.user.username)));
app.post('/api/reports/tasks', requireUser, async (req, res) => {
  try { const file = await generateTaskReport(req.user.name, req.user.username); pushReports(); res.json({ file }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/reports/weekly', requireUser, async (req, res) => {
  try { const file = await generateWeeklyReport(); pushReports(); audit(req.user, 'report.weekly', file); res.json({ file }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/reports/send', requireUser, async (req, res) => {
  const f = path.basename(String((req.body || {}).file || ''));
  if (!/^teki-(task|weekly)-report-[\w-]+\.pdf$/.test(f) || !fs.existsSync(path.join(REPORT_DIR, f)) || !canSeeReport(f, req.user.username)) return res.status(404).json({ error: 'Report not found' });
  audit(req.user, 'report.send', f);
  res.json(await deliverReport(f));
});
app.get('/api/reports/file/:file', requireUser, (req, res) => {
  const f = path.basename(req.params.file);
  if (!/^teki-(task|weekly)-report-[\w-]+\.pdf$/.test(f) || !fs.existsSync(path.join(REPORT_DIR, f)) || !canSeeReport(f, req.user.username)) return res.status(404).send('Not found');
  res.download(path.join(REPORT_DIR, f));
});

// Spotify sign-in
app.get('/api/spotify/status', requireUser, (req, res) => res.json(spotify.status(req.user.username)));
app.get('/api/spotify/login', requireUser, (req, res) => {
  if (!spotify.configured(req.user.username)) return res.status(400).send('Spotify is not set up yet. Add your own Spotify app keys in My settings > Spotify, or ask an admin to add the team Spotify app in Admin > Settings.');
  const origin = `${req.protocol}://${req.get('host')}`;
  res.redirect(spotify.loginUrl(req.user.username, origin));
});
app.get('/api/spotify/callback', async (req, res) => {
  try {
    const r = await spotify.callback(req.query);
    res.redirect(`${r.returnTo || ''}/?spotify=${r.error ? 'denied' : 'connected'}`);
  } catch (e) { res.status(400).send(`Spotify sign-in failed: ${e.message} <a href="/">Back to TEKI</a>`); }
});
app.get('/api/spotify/token', requireUser, async (req, res) => {
  try { const t = await spotify.accessToken(req.user.username); t ? res.json(t) : res.status(404).json({ error: 'Not connected' }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// ---------- admin: users, network, backups ----------
app.get('/api/admin/users', requireAdmin, (_req, res) => res.json(auth.listUsers().map(u => ({ ...u, online: !!(sockets[u.username] && sockets[u.username].size) }))));
app.post('/api/admin/users', requireAdmin, (req, res) => {
  try { const r = auth.register(req.body || {}, { byAdmin: true }); audit(req.user, 'user.create', `@${r.user.username} (${r.user.role})`); res.json(r); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/users/:username', requireAdmin, (req, res) => {
  const u = String(req.params.username).toLowerCase();
  const { action, role } = req.body || {};
  try {
    if (action === 'role') { auth.guardLastAdmin(u, role); const r = auth.setRole(u, role); if (!r) throw new Error('No such user'); audit(req.user, 'user.role', `@${u} -> ${role}`); return res.json({ ok: true }); }
    if (action === 'disable' || action === 'enable') {
      if (u === req.user.username && action === 'disable') throw new Error('You cannot disable your own account.');
      if (!auth.setDisabled(u, action === 'disable')) throw new Error('No such user');
      if (action === 'disable') { kickUser(u); setStatus({ username: u, name: (state.users[u] || {}).name || u }, 'Offline'); }
      audit(req.user, 'user.' + action, '@' + u); return res.json({ ok: true });
    }
    if (MOD_ACTIONS.includes(action)) return res.json(moderate(req.user, u, action, req.body || {}));
    if (action === 'verify') { auth.adminVerify(u); audit(req.user, 'user.verify_by_admin', '@' + u); broadcastState(); return res.json({ ok: true }); }
    if (action === 'reset') { const temp = auth.resetPassword(u); if (!temp) throw new Error('No such user'); kickUser(u); audit(req.user, 'user.reset_password', '@' + u); return res.json({ ok: true, tempPassword: temp }); }
    throw new Error('Unknown action');
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/me/password', requireUser, (req, res) => {
  try { auth.changePassword(req.user.username, (req.body || {}).current, (req.body || {}).next); audit(req.user, 'user.change_password', ''); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/admin/network', requireAdmin, (_req, res) => {
  const httpsOn = (process.env.HTTPS || '').trim() === 'on', hp = +(process.env.HTTPS_PORT || 3443);
  res.json({ port: +PORT, httpsOn, httpsPort: hp, httpsRunning: !!httpsServer, signupOpen: (process.env.ALLOW_SIGNUP || '').trim() !== 'off',
    urls: lanAddresses().flatMap(ip => [`http://${ip}:${PORT}`].concat(httpsServer ? [`https://${ip}:${hp}`] : [])),
    firewall: `New-NetFirewallRule -DisplayName "TEKI SUPPORT" -Direction Inbound -Protocol TCP -LocalPort ${PORT}${httpsOn ? ',' + hp : ''} -Action Allow -Profile Private` });
});
app.get('/api/admin/backups', requireAdmin, (_req, res) => res.json({ dir: backup.DIR, time: (process.env.BACKUP_TIME || '').trim(), keep: +(process.env.BACKUP_KEEP || 14), list: backup.list() }));
app.post('/api/admin/backup', requireAdmin, (req, res) => {
  try { const b = backup.backupNow(); audit(req.user, 'backup.create', b.name); res.json(b); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/audit', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  res.json(state.audit.filter(e => !q || `${e.user} ${e.action} ${e.detail}`.toLowerCase().includes(q)).slice(-500).reverse());
});
app.post('/api/spotify/disconnect', requireUser, (req, res) => { spotify.disconnect(req.user.username); delete spotify.nowPlaying[req.user.username]; broadcastState(); res.json({ ok: true }); });
app.get('/api/config', requireUser, (_req, res) => res.json(config));
app.get('/api/state', requireUser, (_req, res) => res.json(publicState()));
app.get('/api/report', requireUser, async (req, res) => {
  const format = req.query.format === 'pdf' ? 'pdf' : 'docx';
  const data = { ...publicState(), workspace: config.workspaceName, generatedAt: new Date(), by: req.user.name };
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="teki-report-${stamp}.pdf"`);
    buildPdf(data, res);
  } else {
    const buf = await buildDocx(data);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="teki-report-${stamp}.docx"`);
    res.send(buf);
  }
});

io.use((socket, next) => {
  const user = auth.userFromToken(socket.handshake.auth && socket.handshake.auth.token);
  if (!user) return next(new Error('unauthorized'));
  if (user.mustVerify) return next(new Error('verify'));
  socket.user = user;
  next();
});

io.on('connection', socket => {
  const user = socket.user;
  let current = null;
  (sockets[user.username] = sockets[user.username] || new Set()).add(socket.id);
  if (!state.users[user.username] || state.users[user.username].status === 'Offline') setStatus(user, 'Available');
  else broadcastState();
  socket.emit('state', publicState());
  setTimeout(() => { const w = auth.unseenWarnings(user.username); if (w.length) socket.emit('moderation', { type: 'warn', warnings: w }); }, 1500);

  socket.on('message:delete', ({ channel, id } = {}, ack) => {
    const r = deleteMessage(user, channel, id);
    ack && ack(r);
  });
  socket.on('report', (body, ack) => { try { ack && ack({ ok: true, id: createReport(user, body || {}).id }); } catch (e) { ack && ack({ error: e.message }); } });

  socket.on('switch', (channel, ack) => {
    if (!canAccess(user, channel)) return;
    if (current) socket.leave(current);
    current = channel;
    socket.join(channel);
    ack && ack((state.messages[channel] || []).filter(m => visibleTo(m, user.username)).slice(-200));
  });
  socket.on('typing', channel => {
    if (!canAccess(user, channel)) return;
    if (isDm(channel)) { const other = dmMembers(channel).find(u => u !== user.username) || user.username; emitTo(other, 'typing', { channel, name: user.name, on: true, human: true }); }
    else socket.to(channel).emit('typing', { channel, name: user.name, on: true, human: true });
  });
  socket.on('react', ({ channel, id, emoji } = {}) => {
    if (!canAccess(user, channel) || typeof emoji !== 'string' || emoji.length > 16 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(emoji)) return;
    const m = (state.messages[channel] || []).find(x => x.id === id);
    if (!m) return;
    m.reactions = m.reactions || {};
    const who = m.reactions[emoji] = m.reactions[emoji] || [];
    const i = who.indexOf(user.username);
    if (i >= 0) who.splice(i, 1); else if (Object.keys(m.reactions).length < 20) who.push(user.username);
    if (!who.length) delete m.reactions[emoji];
    save();
    const data = { channel, id, reactions: m.reactions };
    if (m.privateTo) emitTo(m.privateTo, 'reaction', data);
    else if (isDm(channel)) dmMembers(channel).forEach(u => emitTo(u, 'reaction', data)); else io.to(channel).emit('reaction', data);
  });

  socket.on('message', async ({ channel, text, parentId, fileIds } = {}) => {
    if (!canAccess(user, channel)) return;
    const muted = auth.mutedUntil(user.username);
    if (muted) return emitTo(user.username, isDm(channel) ? 'dm' : 'message', { id: 'x' + Date.now(), channel, user: 'TEKI Bot', kind: 'bot', ts: new Date().toISOString(), text: `🔇 You are timed out until ${new Date(muted.until).toLocaleString()}${muted.reason ? ` (${muted.reason})` : ''}. You can still read.` });
    const att = (Array.isArray(fileIds) ? fileIds : []).slice(0, 10).map(files.get).filter(f => f && f.by === user.username);
    text = String(text || '').slice(0, 4000);
    if (!text.trim() && !att.length) return;
    const parent = parentId ? (state.messages[channel] || []).find(m => m.id === parentId && !m.parentId && visibleTo(m, user.username)) : null;
    const { clean, found } = scanSecrets(text);
    if (isDm(channel)) {
      if (clean.startsWith('/')) return emitTo(user.username, 'dm', { id: 'x' + Date.now(), channel, user: 'TEKI Bot', kind: 'bot', ts: new Date().toISOString(), text: 'Commands work in channels, not in private messages.' });
      post(channel, user.display, clean, 'user', user.username, { parentId: parent ? parent.id : null, files: att });
      if (found.length) emitTo(user.username, 'dm', { id: 'x' + Date.now(), channel, user: 'TEKI Bot', kind: 'bot', ts: new Date().toISOString(), text: `Warning: possible secret detected (${found.join(', ')}) and redacted.` });
      return;
    }
    if (channel === 'announcements' && roleOf(user.username) !== 'admin') {
      return emitTo(user.username, 'message', { id: 'x' + Date.now(), channel, user: 'TEKI Bot', kind: 'bot', ts: new Date().toISOString(), text: 'Only admins post in #announcements. Reply in #general, or send the admin a private message.' });
    }
    if (channel === ADV_CHANNEL && !parent && roleOf(user.username) !== 'admin' && !clean.startsWith('/')) {
      return emitTo(user.username, 'message', { id: 'x' + Date.now(), channel, user: 'TEKI Bot', kind: 'bot', ts: new Date().toISOString(), text: 'TEKI Bot posts advisories here. To discuss one, hover over it and click Reply (thread), or use #security-ops.' });
    }
    // AI chats stay private to the member: a message to an agent (@mention, /ask, or an agent channel) or a reply inside a private AI thread
    const ch = channelById(channel);
    const aiChat = /^\/ask\b/i.test(clean) || agentChannels.some(c => new RegExp(`@${c.agent.handle}\\b`, 'i').test(clean))
      || !!(ch && ch.agent && ch.agent.autoReply && !parent);
    const privateTo = (parent && parent.privateTo) || (aiChat ? user.username : null);
    if (clean.startsWith('/') && !parent && !att.length) {
      if (/^\/(ask|ticket)\b/i.test(clean)) post(channel, user.display, clean, 'user', user.username, { privateTo: /^\/ask\b/i.test(clean) ? user.username : null });
      return handleCommand(user, channel, clean);
    }
    post(channel, user.display, clean, 'user', user.username, { parentId: parent ? parent.id : null, files: att, privateTo });
    if (found.length) bot(channel, `Warning: possible secret detected (${found.join(', ')}) and redacted. Never paste client credentials in chat.`);
    if (clean.trim()) triggerAgents(channel, clean, user, parent ? parent.id : null);
    markFirstResponse(channel, user);
  });

  socket.on('ai:share', ({ channel, id } = {}, ack) => {
    const m = (state.messages[channel] || []).find(x => x.id === id);
    if (!canAccess(user, channel) || !m || m.privateTo !== user.username || m.kind !== 'agent') return ack && ack({ error: 'Only your own AI answers can be shared.' });
    post(channel, m.user, `${m.text}\n\n_Shared to the channel by ${user.display}_`, 'agent', null, {});
    ack && ack({ ok: true });
  });
  socket.on('status', status => setStatus(user, status));
  socket.on('task:add', (t = {}, ack) => { const r = addTask({ ...t, source: 'manual', channel: channelIds.includes(t.channel) ? t.channel : 'general', by: user.username }); ack && ack(r ? { ok: true, id: r.id } : { error: 'Title is required.' }); });
  socket.on('task:edit', ({ id, ...p } = {}, ack) => { const r = editTask(user, id, p); ack && ack(r); });
  socket.on('task:toggle', id => toggleTask(id, user));
  socket.on('task:followup', ({ id, title } = {}) => {
    const p = state.tasks.find(x => x.id === Number(id));
    if (!p || p.createdBy !== user.username || !String(title || '').trim()) return;
    const n = addTask({ title, channel: p.channel, by: user.username, priority: p.priority === 'Urgent' ? 'High' : p.priority, parentTaskId: p.id,
      description: p.description, targetGoal: p.targetGoal, recommendation: p.recommendation });
    if (n) whisper(user.username, p.channel, `Follow-up task #${n.id} added after #${p.id}: ${n.title} (only you see this).`);
  });
  socket.on('ticket:update', async ({ id, ...patch } = {}, ack) => { const r = await updateTicket(user, id, patch); ack && ack(r); });
  socket.on('summary', ({ channel, hours } = {}) => channelIds.includes(channel) && summarize(channel, Math.min(168, Math.max(1, +hours || 24))));
  socket.on('ticket:add', ({ channel, title } = {}) => channelIds.includes(channel) && String(title || '').trim() && createTicket(user, channel, title));
  socket.on('ticket:close', ({ id, note } = {}) => { const t = state.tickets.find(x => x.id === Number(id)); if (t) closeTicket(user, t.channel, id, note); });
  socket.on('kb:save', (k = {}, ack) => {
    const existing = k.id ? state.kb.find(x => x.id === Number(k.id)) : null;
    if (existing && existing.author !== user.username && user.role !== 'admin') return ack && ack({ error: 'Only the author or an admin can edit this article.' });
    const item = saveKb(k, user.username);
    if (item) audit(user, existing ? 'kb.edit' : 'kb.add', `#${item.id} ${item.title}`);
    ack && ack(item ? { ok: true, id: item.id } : { error: 'Title and solution are required.' });
  });
  socket.on('kb:delete', id => {
    const i = state.kb.findIndex(x => x.id === Number(id));
    if (i >= 0 && (state.kb[i].author === user.username || user.role === 'admin')) { audit(user, 'kb.delete', `#${id} ${state.kb[i].title}`); state.kb.splice(i, 1); save(); broadcastState(); }
  });
  socket.on('task:delete', id => {
    const i = state.tasks.findIndex(x => x.id === Number(id));
    if (i >= 0 && state.tasks[i].createdBy === user.username) { state.tasks.splice(i, 1); save(); broadcastState(); }
  });
  socket.on('task:extract', ch => channelIds.includes(ch) && extractTasks(ch, user));
  socket.on('nowplaying', text => {
    const v = text ? String(text).slice(0, 120) : null;
    if (spotify.nowPlaying[user.username] !== v) { if (v) spotify.nowPlaying[user.username] = v; else delete spotify.nowPlaying[user.username]; broadcastState(); }
  });

  socket.on('disconnect', () => {
    // find this connection under whatever username it now belongs to (usernames can change)
    for (const [u, set] of Object.entries(sockets)) {
      if (!set.delete(socket.id)) continue;
      if (!set.size && state.users[u]) setStatus({ username: u, name: state.users[u].name }, 'Offline');
    }
  });
});

// optional HTTPS with a self-signed certificate (for team access over Wi-Fi)
let httpsServer = null;
if ((process.env.HTTPS || '').trim() === 'on') {
  try {
    const dir = paths.at('data', 'tls');
    const keyF = path.join(dir, 'key.pem'), certF = path.join(dir, 'cert.pem');
    if (!fs.existsSync(certF)) {
      const selfsigned = require('selfsigned');
      const alt = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }, ...lanAddresses().map(ip => ({ type: 7, ip })), { type: 2, value: os.hostname() }];
      const pems = selfsigned.generate([{ name: 'commonName', value: 'TEKI SUPPORT' }], { days: 825, keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames: alt }] });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(keyF, pems.private); fs.writeFileSync(certF, pems.cert);
    }
    httpsServer = https.createServer({ key: fs.readFileSync(keyF), cert: fs.readFileSync(certF) }, app);
    io.attach(httpsServer);
    httpsServer.listen(+(process.env.HTTPS_PORT || 3443));
  } catch (e) { console.error('HTTPS could not start:', e.message); httpsServer = null; }
}

server.listen(PORT, () => {
  console.log(`TEKI SUPPORT running on http://localhost:${PORT}`);
  const lan = lanAddresses();
  if (lan.length) console.log(`  team access (same Wi-Fi/LAN): ${lan.map(ip => `http://${ip}:${PORT}`).join('  ')}`);
  if (httpsServer) console.log(`  HTTPS: ${lan.concat('localhost').map(ip => `https://${ip}:${process.env.HTTPS_PORT || 3443}`).join('  ')}`);
  agentChannels.map(agents.agentStatus).forEach(a =>
    console.log(`  agent ${a.name.padEnd(11)} ${a.state.padEnd(10)} ${a.via || 'set ' + a.needs.join(', ')}`));
});
module.exports = { server, getHttps: () => httpsServer };
