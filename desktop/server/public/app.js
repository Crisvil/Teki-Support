/* TEKI SUPPORT v4 - browser client */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: k => { try { localStorage.removeItem(k); } catch {} }
};
let token = store.get('teki-token');
let config, me, current, latest = { users: [], tickets: [], tasks: [], activity: [], agents: [] };
let taskFilter = 'open';
const unread = {};
const typingNow = {};
const socket = io({ autoConnect: false, auth: cb => cb({ token }) });
const todayStr = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

const api = async (url, body, method) => {
  const r = await fetch(url, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (token || '') },
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
};

// ---------- theme ----------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  store.set('teki-theme', t);
  $('#themeSelect').value = t;
}
$('#themeSelect').addEventListener('change', e => {
  applyTheme(e.target.value);
  api('/api/me/theme', { theme: e.target.value }).catch(() => {});
});

// ---------- auth screen ----------
function showAuthError(msg) {
  const el = $('#authError');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
}
function showAuthTab(which) {
  document.querySelectorAll('[data-auth]').forEach(x => x.classList.toggle('active', x.dataset.auth === which));
  $('#signinForm').classList.toggle('hidden', which !== 'signin');
  $('#signupForm').classList.toggle('hidden', which !== 'signup');
  $('#forgotForm').classList.toggle('hidden', which !== 'forgot');
  $('#resetForm').classList.toggle('hidden', which !== 'reset');
  $('#codeForm').classList.toggle('hidden', which !== 'code');
  showAuthError('');
  const focus = { signup: '#upUser', forgot: '#fUser', reset: '#rCode' }[which] || '#inUser';
  $(focus).focus();
}
let resetIdentifier = '';
$('#forgotForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    resetIdentifier = $('#fUser').value.trim();
    const r = await api('/api/password/forgot', { identifier: resetIdentifier });
    showAuthTab('reset');
    $('#resetHint').textContent = r.message + ' Enter the code and choose a new password.';
    showAuthError('');
  } catch (err) { showAuthError(err.message); }
});
$('#fHaveCode').addEventListener('click', e => { e.preventDefault(); resetIdentifier = $('#fUser').value.trim(); showAuthTab('reset'); });
$('#resetForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const r = await api('/api/password/reset', { identifier: resetIdentifier, code: $('#rCode').value, password: $('#rPass').value });
    $('#rCode').value = ''; $('#rPass').value = '';
    showAuthTab('signin');
    showAuthError(r.message);
    $('#authError').classList.remove('hidden');
  } catch (err) { showAuthError(err.message); }
});
document.querySelectorAll('[data-auth]').forEach(b => b.addEventListener('click', () => showAuthTab(b.dataset.auth)));
document.querySelectorAll('[data-goto]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); showAuthTab(a.dataset.goto); }));

let loginTicket = null;
$('#signinForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const r = await api('/api/login', { username: $('#inUser').value, password: $('#inPass').value });
    if (r.needCode) {
      loginTicket = r.ticket;
      $('#codeHint').textContent = r.sent ? `We emailed a 6-digit sign-in code to ${r.email}.` : `Your sign-in code could not be emailed. Ask your admin (it is shown in the TEKI server window).`;
      $('#signinForm').classList.add('hidden'); $('#codeForm').classList.remove('hidden'); $('#codeInput').focus(); showAuthError('');
      return;
    }
    startSession(r);
  } catch (err) { showAuthError(err.message); }
});
$('#codeForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { startSession(await api('/api/login/code', { ticket: loginTicket, code: $('#codeInput').value })); } catch (err) { showAuthError(err.message); }
});
$('#codeBack').addEventListener('click', e => { e.preventDefault(); $('#codeForm').classList.add('hidden'); $('#signinForm').classList.remove('hidden'); });
fetch('/api/public-info').then(r => r.json()).then(i => {
  if (i.verification) { $('#emailOpt').textContent = '(required, we email you a code)'; $('#upEmail').required = true; }
}).catch(() => {});

// ---------- email verification screen ----------
function showVerify(d) {
  token = d.token; me = d.user; store.set('teki-token', token);
  $('#login').classList.add('hidden'); $('#app').classList.add('hidden'); $('#verify').classList.remove('hidden');
  $('#vEmail').value = me.pendingEmail || me.email || '';
  $('#vMsg').textContent = d.codeSent && d.codeSent.sent ? `We sent a code to ${me.email}. Check your inbox (and spam folder).`
    : me.email ? 'Click "Send code" to get a verification code by email.' : 'Add your email address, then click "Send code".';
}
$('#vSendForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { const r = await api('/api/verify/send', { email: $('#vEmail').value }); $('#vMsg').textContent = r.sent ? `Code sent to ${r.email}. It expires in 15 minutes.` : r.error; $('#vCode').focus(); }
  catch (err) { $('#vMsg').textContent = err.message; }
});
$('#vCodeForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { const r = await api('/api/verify/confirm', { code: $('#vCode').value }); $('#verify').classList.add('hidden'); startSession({ token, user: r.user }); }
  catch (err) { $('#vMsg').textContent = err.message; }
});
$('#vLogout').addEventListener('click', async e => { e.preventDefault(); try { await api('/api/logout', {}); } catch {} store.del('teki-token'); location.href = '/'; });
$('#signupForm').addEventListener('submit', async e => {
  e.preventDefault();
  if ($('#upPass').value !== $('#upPass2').value) return showAuthError('Passwords do not match.');
  try {
    startSession(await api('/api/register', { username: $('#upUser').value, name: $('#upName').value, email: $('#upEmail').value, password: $('#upPass').value }));
  } catch (err) { showAuthError(err.message); }
});

async function startSession(d) {
  if (d.user && d.user.mustVerify) return showVerify(d);
  token = d.token;
  me = d.user;
  store.set('teki-token', token);
  config = await api('/api/config');
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#meName').textContent = me.display || me.name;
  $('#meEmail').textContent = '@' + me.username;
  $('#meRole').textContent = me.role === 'admin' ? 'Admin' : 'Member';
  $('#adminTabBtn').classList.toggle('hidden', me.role !== 'admin');
  applyTheme(me.theme || store.get('teki-theme') || 'modern');
  $('#statusSelect').innerHTML = config.statuses.map(s => `<option>${s}</option>`).join('');
  $('#repDocx').href = '/api/report?format=docx&token=' + encodeURIComponent(token);
  $('#repPdf').href = '/api/report?format=pdf&token=' + encodeURIComponent(token);
  renderSecurity();
  if (!$('#tab-virustotal').innerHTML) renderVirusTotal(); // built once so typed input survives live updates
  socket.connect();
  openChannel('general');
  loadReports();
  loadDms();
  initSpotify();
  try { if (!me.avatar && !sessionStorage.getItem('teki-photo-later')) setTimeout(showPhotoPrompt, 800); } catch { setTimeout(showPhotoPrompt, 800); }
}

$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/logout', {}); } catch {}
  store.del('teki-token');
  location.href = '/';
});

// ---------- chat ----------
function render(text) {
  let h = esc(text);
  h = h.replace(/```[a-z]*\n?([\s\S]*?)```/g, (_, c) => `<pre>${c}</pre>`);
  h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  return h;
}
const cache = {};          // channel -> messages
let threadParent = null;   // open thread parent message
let pendingFiles = [];     // uploaded, not yet sent

function fileHtml(f) {
  const url = `/api/files/${f.id}?token=${encodeURIComponent(token)}`;
  if (f.image) return `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${esc(f.name)}" loading="lazy"></a>`;
  const kb = f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB';
  return `<a class="filecard" href="${url}&dl=1"><span class="ico">&#128196;</span><span><strong>${esc(f.name)}</strong><br><span class="muted">${kb}</span></span></a>`;
}
const COLORS = ['#3b6fd8', '#2e9d5b', '#d39a1c', '#c8463d', '#8b5cf6', '#0891b2', '#db2777', '#65a30d'];
const colorFor = s => COLORS[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const initials = n => String(n || '?').replace(/^(engr|sir|ma'am|mr|ms|mrs)\.?\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
function avatarHtml(username, name, size = 36, kind) {
  if (kind === 'bot') return `<img class="av" src="assets/teki-icon.svg" width="${size}" height="${size}" alt="">`;
  if (kind === 'agent') return `<span class="av ai-av" style="width:${size}px;height:${size}px">AI</span>`;
  const u = latest.users.find(x => x.username === username);
  if (u && u.avatar) return `<img class="av" src="/api/files/${u.avatar}?token=${encodeURIComponent(token)}" width="${size}" height="${size}" alt="">`;
  return `<span class="av" style="width:${size}px;height:${size}px;background:${colorFor(username || name)};font-size:${Math.round(size * 0.38)}px">${esc(initials(name))}</span>`;
}
function reactionsHtml(m) {
  const r = m.reactions || {};
  const keys = Object.keys(r);
  if (!keys.length) return '';
  return `<div class="reacts">${keys.map(e => `<button type="button" class="react ${r[e].includes(me.username) ? 'mine' : ''}" data-react="${esc(e)}" data-mid="${m.id}" title="${esc(r[e].map(userName).join(', '))}">${e} <b>${r[e].length}</b></button>`).join('')}
    <button type="button" class="react add" data-react-pick="${m.id}" title="Add reaction">+</button></div>`;
}
function msgHtml(m, opts = {}) {
  const t = new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const replies = opts.inThread ? 0 : (cache[m.channel] || []).filter(x => x.parentId === m.id).length;
  const mine = (m.mentions || []).includes(me.username);
  return `<div class="msg ${m.kind === 'bot' ? 'bot' : m.kind === 'agent' ? 'agent' : m.kind === 'announce' ? 'announce' : ''} ${mine ? 'mentioned' : ''} ${opts.parent ? 'parent' : ''}" data-id="${m.id}">
    ${avatarHtml(m.username, m.user, 36, m.kind === 'bot' || m.kind === 'announce' ? 'bot' : m.kind === 'agent' ? 'agent' : null)}
    <div class="mc"><span class="who ${m.username ? 'link-user' : ''}" ${m.username ? `data-profile="${esc(m.username)}"` : ''}>${esc(m.user)}</span>${m.kind === 'agent' ? '<span class="tag">AI</span>' : ''}${m.privateTo ? '<span class="tag private" title="Only you can see this AI chat">🔒 Private</span>' : ''}<span class="time">${t}</span>
    <div class="acts">${QUICK.map(e => `<button type="button" class="qr" data-react="${e}" data-mid="${m.id}" title="React ${e}">${e}</button>`).join('')}<button type="button" data-react-pick="${m.id}" title="More reactions">&#128512;+</button>${!opts.inThread && !m.parentId && !isDmId(m.channel) ? `<button type="button" data-reply="${m.id}">Reply</button>` : ''}${m.privateTo && m.privateTo === me.username && m.kind === 'agent' ? `<button type="button" data-share="${m.id}" data-share-ch="${esc(m.channel)}" title="Post this AI answer to the channel for everyone">Share to channel</button>` : ''}${m.username && m.username === me.username || me.role === 'admin' ? `<button type="button" data-mdel="${m.id}" title="Delete message">🗑</button>` : ''}${m.username && m.username !== me.username ? `<button type="button" data-mreport="${m.id}" title="Report to admins">🚩</button>` : ''}</div>
    <div class="body">${render(m.text)}</div>
    ${m.files && m.files.length ? `<div class="files">${m.files.map(fileHtml).join('')}</div>` : ''}
    ${reactionsHtml(m)}
    ${replies ? `<button class="replies" type="button" data-reply="${m.id}">${replies} repl${replies > 1 ? 'ies' : 'y'}</button>` : ''}</div>
  </div>`;
}
function addMessage(m) {
  const box = $('#messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  box.insertAdjacentHTML('beforeend', msgHtml(m));
  if (atBottom) box.scrollTop = box.scrollHeight;
}
function refreshMessage(id) {
  const m = (cache[current] || []).find(x => x.id === id);
  const el = document.querySelector(`#messages .msg[data-id="${CSS.escape(id)}"]`);
  if (m && el) el.outerHTML = msgHtml(m);
}

const agentOf = id => latest.agents.find(a => a.channel === id);

const isDmId = id => /^dm:/.test(String(id || ''));
const dmIdWith = u => 'dm:' + [me.username, u].sort().join('|');
const dmOther = id => String(id).slice(3).split('|').find(u => u !== me.username) || me.username;
let dmMeta = {}; // other username -> { lastAt, lastText }
function renderChannels() {
  const others = latest.users.filter(u => u.username !== me.username)
    .sort((a, b) => (dmMeta[b.username]?.lastAt || '').localeCompare(dmMeta[a.username]?.lastAt || '') || (b.online - a.online) || a.name.localeCompare(b.name));
  renderForumSide();
  $('#channels').innerHTML = config.categories.filter(cat => !cat.hidden).map(cat => `
    <div class="cat">${esc(cat.name)}</div>
    ${cat.channels.map(ch => {
      const a = agentOf(ch.id);
      return `<div class="ch ${ch.id === current ? 'active' : ''} ${unread[ch.id] ? 'unread' : ''}" data-id="${ch.id}">
        <span><span class="chi">${ch.icon && ch.icon !== '#' ? ch.icon : '#'}</span> ${esc(ch.name)}${a ? `<span class="ai ${a.state}" title="${esc(a.name)}: ${a.state}">AI</span>` : ''}</span>${unread[ch.id] ? `<span class="${mentionCount[ch.id] ? 'mbadge' : 'badge'}">${mentionCount[ch.id] ? '@' : ''}${unread[ch.id]}</span>` : ''}
      </div>`;
    }).join('')}`).join('') +
    `<div class="cat">Direct messages <span class="oncount">${others.filter(u => u.online).length} online</span></div>` +
    (others.length ? others.map(u => {
      const id = dmIdWith(u.username);
      return `<div class="ch dmrow ${id === current ? 'active' : ''} ${unread[id] ? 'unread' : ''}" data-id="${id}" title="${esc(u.status)}${u.nowPlaying ? ' · ♫ ' + esc(u.nowPlaying) : ''}">
        <span class="dmwho"><span class="avwrap">${avatarHtml(u.username, u.name, 22)}<span class="sdot dot ${esc(u.status)} ${u.online ? '' : 'off'}"></span></span><span class="dmname">${esc(u.name)}</span></span>${unread[id] ? `<span class="badge">${unread[id]}</span>` : ''}
      </div>`;
    }).join('') : '<div class="ch muted" style="cursor:default">No teammates yet</div>');
}
async function loadDms() {
  try { const l = await api('/api/dms'); dmMeta = Object.fromEntries(l.map(d => [d.with, d])); renderChannels(); } catch {}
}
function renderAgentLine() {
  const a = agentOf(current);
  const el = $('#chAgent');
  if (!a) { el.innerHTML = ''; return; }
  const label = { connected: 'connected', fallback: 'answering via fallback', offline: 'not connected' }[a.state];
  el.innerHTML = `AI agent <strong>${esc(a.name)}</strong> · <span class="st ${a.state}">${label}</span>` +
    (a.state === 'offline' ? (me.role === 'admin' ? ` · <a href="#" data-connect="${esc(a.provider)}">connect now</a>` : ' · ask an admin to connect it')
      : ` · ${esc(a.via)}${a.model ? ' · ' + esc(a.model) : ''}`);
}
function renderTyping() {
  const names = Object.keys(typingNow[current] || {});
  $('#typing').textContent = names.length ? `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} typing...` : '';
}
function openChannel(id) {
  closeForumView();
  current = id;
  unread[id] = 0; mentionCount[id] = 0;
  const dm = isDmId(id);
  const other = dm ? latest.users.find(u => u.username === dmOther(id)) || { username: dmOther(id), name: '@' + dmOther(id), status: 'Offline' } : null;
  const ch = dm ? { id, name: other.name, topic: `${other.online ? other.status : 'Offline'} · private conversation, only you two can see it` } : config.categories.flatMap(c => c.channels).find(c => c.id === id);
  $('#chTitle').textContent = dm ? '@ ' + ch.name : `${ch.icon && ch.icon !== '#' ? ch.icon + ' ' : '# '}${ch.name}`;
  $('#chTopic').textContent = ch.topic || '';
  ['#summaryBtn', '#extractBtn'].forEach(b => $(b).classList.toggle('hidden', dm));
  const ro = id === 'announcements' && me.role !== 'admin';
  const advRo = id === 'security-advisories' && me.role !== 'admin';
  $('#composer').classList.toggle('hidden', ro);
  let note = $('#roNote');
  if (!note) { note = document.createElement('div'); note.id = 'roNote'; note.className = 'ro-note'; $('#composer').after(note); }
  note.textContent = advRo ? '🛡️ TEKI Bot posts vendor advisories here. Reply in a thread to discuss one, or type /advisories fortinet to search.' : '📢 Only admins post announcements here. Reply in #general or send an admin a private message.';
  note.classList.toggle('hidden', !ro && !advRo);
  const docs = $('#chDocs');
  docs.classList.toggle('hidden', !ch.docs);
  if (ch.docs) docs.href = ch.docs;
  renderChannels(); renderAgentLine(); renderTyping();
  socket.emit('switch', id, msgs => {
    cache[id] = msgs;
    $('#messages').innerHTML = '';
    if (!msgs.length) {
      addMessage({ user: 'TEKI Bot', kind: 'bot', ts: new Date().toISOString(),
        text: dm ? `This is the start of your private conversation with ${ch.name}. Only the two of you can see these messages.` : ch.agent ? `Welcome to #${ch.name}. Ask ${ch.agent.name} anything about ${ch.topic} - just type your question.`
          : `Welcome to #${ch.name}. Type /help for commands, /task to add a task, or @claude / @chatgpt to call an AI agent.` });
    }
    msgs.filter(m => !m.parentId).forEach(addMessage);
    $('#messages').scrollTop = $('#messages').scrollHeight;
    if (threadParent && threadParent.channel === id) renderThread();
  });
  $('#msgInput').focus();
}

// ---------- state panels ----------
const userName = u => (latest.users.find(x => x.username === u) || {}).name || (u ? '@' + u : 'Unassigned');

function renderState(s) {
  const myTasks = latest.tasks; // each member's tasks arrive on their own 'tasks' event
  latest = s;
  latest.tasks = myTasks || [];
  const mine = s.users.find(u => u.username === me.username);
  if (mine) { $('#statusSelect').value = mine.status; $('#meAvatar').innerHTML = avatarHtml(me.username, me.name, 34) + `<span class="sdot dot ${esc(mine.status)}"></span>`; }
  const order = u => (u.online ? 0 : 1);
  $('#tab-team').innerHTML = `<h3>Engineer status <span class="muted">${s.users.filter(u => u.online).length} online</span></h3>` +
    s.users.slice().sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).map(u => {
      const open = s.tickets.filter(t => t.status !== 'Closed' && t.assignee === u.name).length;
      const tasks = s.tasks.filter(t => t.status === 'Open' && t.assignee === u.username).length;
      return `<div class="row" title="@${esc(u.username)}"><span class="dot ${esc(u.status)}"></span><div class="grow"><strong>${esc(u.name)}</strong>
        <div class="muted">${esc(u.status)} since ${new Date(u.statusSince).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
        ${u.nowPlaying && u.online ? `<div class="np">&#9835; ${esc(u.nowPlaying)}</div>` : ''}</div>
        ${tasks ? `<span class="pill">${tasks} task${tasks > 1 ? 's' : ''}</span>` : ''}${open ? `<span class="pill Open">${open} ticket${open > 1 ? 's' : ''}</span>` : ''}</div>`;
    }).join('');

  renderTickets();
  renderKb();
  const dl = s.delivery || {};
  $('#deliveryNote').innerHTML = (dl.email || dl.teams ? `Reports are sent by ${[dl.email && 'email', dl.teams && 'Teams'].filter(Boolean).join(' and ')} when created automatically. Use Send to deliver one now.`
    : 'Email/Teams delivery is not set up' + (me.role === 'admin' ? ' (<a href="#" data-connect="email">set it up</a>).' : '.')) + (s.weeklyDay ? ` Weekly report every ${esc(s.weeklyDay)}.` : '');
  renderAgents(s);
  renderTasks();
  $('#autoReportNote').textContent = s.reportTime
    ? `Created automatically every day at ${s.reportTime} and announced in #announcements. You can also create one any time.`
    : 'Automatic daily report is off (an admin can set the time in Agents > Settings).';
  if (config) { renderChannels(); renderAgentLine(); }
}

function renderAgents(s) {
  const label = { connected: 'Connected', fallback: 'Fallback', offline: 'Not connected' };
  const admin = me.role === 'admin';
  $('#tab-agents').innerHTML = `<h3>AI agents <span class="muted">${s.agents.filter(a => a.state !== 'offline').length} of ${s.agents.length} answering</span>
      ${admin ? '<button class="small" data-connect="all" type="button">Settings</button>' : ''}</h3>
    <p class="muted">${admin ? 'Click Connect to paste an agent\'s key. It works right away, no restart needed.' : 'Only an admin can connect agents. Ask your TEKI admin.'}</p>` +
    s.agents.map(a => `<div class="card">
      <div class="row"><span class="ai ${a.state}">AI</span><div class="grow"><strong>${esc(a.name)}</strong> <span class="muted">@${esc(a.handle)}</span></div>
        <span class="st ${a.state}" style="font-size:12px;font-weight:600">${label[a.state]}</span>
        ${admin ? `<button class="small ghost" data-connect="${esc(a.provider)}" type="button">${a.state === 'connected' ? 'Edit' : 'Connect'}</button>` : ''}</div>
      <div class="muted">${a.state === 'offline' ? `${esc(a.providerLabel)} · needs ${a.needs.map(n => `<code>${esc(n)}</code>`).join(' ')}` : `${esc(a.via)}${a.model ? ' · ' + esc(a.model) : ''}`}</div>
    </div>`).join('');
}

// ---------- tasks ----------
const dueAtOf = t => (t.due ? new Date(`${t.due}T${t.dueTime || '23:59'}:00`).getTime() : null);
function countdown(ms) {
  const abs = Math.abs(ms), d = Math.floor(abs / 864e5), h = Math.floor(abs % 864e5 / 3600e3), m = Math.floor(abs % 3600e3 / 60000);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function renderTasks() {
  const t0 = todayStr();
  const pr = { Urgent: -1, High: 0, Normal: 1, Low: 2 };
  let list = latest.tasks.slice();
  if (taskFilter === 'open') list = list.filter(t => t.status === 'Open');
  if (taskFilter === 'urgent') list = list.filter(t => t.status === 'Open' && (t.priority === 'Urgent' || (t.due && t.due <= t0)));
  if (taskFilter === 'done') list = list.filter(t => t.status === 'Done').reverse();
  else list.sort((a, b) => pr[a.priority] - pr[b.priority] || (dueAtOf(a) || 9e15) - (dueAtOf(b) || 9e15));
  const open = latest.tasks.filter(t => t.status === 'Open');
  const late = open.filter(t => dueAtOf(t) && dueAtOf(t) < Date.now()).length, urg = open.filter(t => t.priority === 'Urgent').length;
  $('#taskCount').textContent = `${open.length} open${urg ? ` · ${urg} urgent` : ''}${late ? ` · ${late} overdue` : ''}`;
  $('#taskList').innerHTML = list.length ? list.map(t => {
    const at = dueAtOf(t), left = at ? at - Date.now() : null;
    const isLate = t.status === 'Open' && left !== null && left < 0;
    const canDel = t.createdBy === me.username || me.role === 'admin';
    const when = t.due ? `${t.due}${t.dueTime ? ' ' + t.dueTime : ''}` : '';
    const cd = t.status === 'Open' && left !== null && (t.dueTime || t.priority === 'Urgent' || t.due === t0)
      ? ` <span class="countdown ${isLate ? 'late' : left < 3600e3 ? 'warn' : ''}">${isLate ? 'late ' + countdown(left) : countdown(left) + ' left'}</span>` : '';
    return `<div class="task ${t.status === 'Done' ? 'done' : ''}">
      <input type="checkbox" data-toggle="${t.id}" ${t.status === 'Done' ? 'checked' : ''} aria-label="Mark done">
      <div class="grow"><div class="ttl">${t.priority === 'Urgent' ? '<span class="pill Urgent">URGENT</span> ' : ''}${esc(t.title)}</div>
        ${t.description ? `<div class="tdesc">${esc(t.description)}</div>` : ''}
        ${t.recommendation ? `<div class="trec"><strong>Recommendation:</strong> ${esc(t.recommendation)}</div>` : ''}
        <div class="meta">#${t.id} · private to you${t.targetGoal ? ' · goal: ' + esc(t.targetGoal) : ''}${when ? ` <span class="pill ${isLate ? 'late' : ''}">${isLate ? 'overdue ' : 'due '}${esc(when)}</span>` : ''}${cd}
          ${t.priority !== 'Normal' && t.priority !== 'Urgent' ? `<span class="pill ${t.priority}">${t.priority}</span>` : ''}${t.repeat ? `<span class="pill" title="Repeats ${t.repeat}">🔁 ${t.repeat}</span>` : ''}${t.parentTaskId ? `<span class="pill" title="Follows task #${t.parentTaskId}">↳ #${t.parentTaskId}</span>` : ''}${t.source === 'ai' ? '<span class="pill">AI</span>' : ''} <span>#${esc(t.channel)}</span>
          <button type="button" class="link" data-follow="${t.id}" title="Create the next task after this one">+ next task</button>
          <button type="button" class="link" data-edit="${t.id}" title="Edit description, target and recommendation">edit</button></div></div>
      ${canDel ? `<button class="x" data-del="${t.id}" title="Delete task" type="button">&times;</button>` : ''}
    </div>`;
  }).join('') : `<p class="muted">${taskFilter === 'done' ? 'Nothing completed yet.' : taskFilter === 'urgent' ? 'Nothing urgent. 🎉' : 'No open tasks. Add one above, type <code>/task</code> in chat, or click Extract tasks.'}</p>`;
}
setInterval(() => { if (latest.tasks && latest.tasks.length) renderTasks(); }, 30000);
$('#taskForm').addEventListener('submit', e => {
  e.preventDefault();
  socket.emit('task:add', { title: $('#tTitle').value, due: $('#tDue').value || null, dueTime: $('#tTime').value || null,
    priority: $('#tPriority').value, repeat: $('#tRepeat').value, description: $('#tDesc').value, targetGoal: $('#tGoal').value,
    recommendation: $('#tRec').value, channel: isDmId(current) ? 'general' : current }, r => {
    if (r && r.error) alert(r.error);
  });
  $('#tTitle').value = ''; $('#tDue').value = ''; $('#tTime').value = ''; $('#tPriority').value = 'Normal'; $('#tRepeat').value = '';
  $('#tDesc').value = ''; $('#tGoal').value = ''; $('#tRec').value = '';
});
socket.on('tasks', list => { latest.tasks = Array.isArray(list) ? list : []; renderTasks(); });
$('#taskList').addEventListener('click', e => {
  const tg = e.target.closest('[data-toggle]'); if (tg) socket.emit('task:toggle', tg.dataset.toggle);
  const dl = e.target.closest('[data-del]'); if (dl && confirm('Delete this task?')) socket.emit('task:delete', dl.dataset.del);
  const fl = e.target.closest('[data-follow]');
  if (fl) { const title = prompt('Next task (follow-up) title:'); if (title && title.trim()) socket.emit('task:followup', { id: fl.dataset.follow, title }); }
  const ed = e.target.closest('[data-edit]');
  if (ed) {
    const t = latest.tasks.find(x => String(x.id) === ed.dataset.edit); if (!t) return;
    const description = prompt('Description:', t.description || ''); if (description === null) return;
    const targetGoal = prompt('Target (goal, short text):', t.targetGoal || ''); if (targetGoal === null) return;
    const recommendation = prompt('Recommendation:', t.recommendation || ''); if (recommendation === null) return;
    socket.emit('task:edit', { id: t.id, description, targetGoal, recommendation }, r => { if (r && r.error) alert(r.error); });
  }
});
document.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
  taskFilter = b.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(x => x.classList.toggle('active', x === b));
  renderTasks();
}));
$('#extractBtn').addEventListener('click', () => {
  socket.emit('task:extract', current);
  $('#extractBtn').disabled = true;
  setTimeout(() => { $('#extractBtn').disabled = false; }, 4000);
});

// ---------- reports ----------
async function loadReports() { try { renderReports(await api('/api/reports')); } catch {} }
function renderReports(list) {
  $('#reportList').innerHTML = list.length ? list.map(r => `<div class="row"><div class="grow"><a href="/api/reports/file/${encodeURIComponent(r.file)}?token=${encodeURIComponent(token)}">${esc(r.file)}</a>
    <div class="muted">${new Date(r.at).toLocaleString()} · ${Math.round(r.bytes / 1024)} KB</div></div><button class="small ghost" type="button" data-send="${esc(r.file)}" title="Email / Teams">Send</button></div>`).join('') : '<p class="muted">No reports yet.</p>';
}
$('#reportList').addEventListener('click', async e => {
  const b = e.target.closest('[data-send]'); if (!b) return;
  b.disabled = true; b.textContent = 'Sending...';
  try { const r = await api('/api/reports/send', { file: b.dataset.send }); toast(r.sent ? 'Report sent' : 'Not sent', r.summary); } catch (err) { toast('Send failed', err.message); }
  b.disabled = false; b.textContent = 'Send';
});
$('#weeklyBtn').addEventListener('click', async e => {
  const btn = e.target; btn.disabled = true; const old = btn.textContent; btn.textContent = 'Creating PDF...';
  try { const r = await api('/api/reports/weekly', {}); await loadReports(); window.open(`/api/reports/file/${encodeURIComponent(r.file)}?token=${encodeURIComponent(token)}`, '_blank'); }
  catch (err) { alert(err.message); }
  btn.disabled = false; btn.textContent = old;
});

// ---------- tickets (SLA, triage) ----------
let ticketFilter = 'open';
function slaText(t) {
  if (t.status === 'Closed' || !t.slaDue) return '';
  const ms = Date.parse(t.slaDue) - Date.now();
  return `<span class="sla ${ms < 0 ? 'late' : ms < 30 * 60000 ? 'warn' : 'ok'}">${ms < 0 ? `SLA late by ${countdown(ms)}` : `SLA ${countdown(ms)} left`}</span>`;
}
const whenStr = iso => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function renderTickets() {
  let list = latest.tickets.slice().reverse();
  if (ticketFilter === 'open') list = list.filter(t => t.status !== 'Closed');
  if (ticketFilter === 'mine') list = list.filter(t => t.status !== 'Closed' && t.assignee === me.name);
  if (ticketFilter === 'closed') list = list.filter(t => t.status === 'Closed');
  const open = latest.tickets.filter(t => t.status !== 'Closed');
  const late = open.filter(t => t.slaDue && Date.parse(t.slaDue) < Date.now()).length;
  $('#ticketCount').textContent = `${open.length} open${late ? ` · ${late} past SLA` : ''}`;
  const upc = open.filter(t => t.schedule && t.schedule.at && Date.parse(t.schedule.at) > Date.now() - 3600e3 && Date.parse(t.schedule.at) < Date.now() + 7 * 864e5)
    .sort((a, b) => a.schedule.at.localeCompare(b.schedule.at));
  $('#upcoming').innerHTML = upc.length ? `<div class="upc"><h4>📅 Upcoming support (7 days)</h4>${upc.map(t => `<div class="tk" data-topen="${t.id}"><strong>${esc(whenStr(t.schedule.at))}</strong> · #${t.id} ${esc(t.title)} · ${t.schedule.mode === 'remote' ? '💻 remote' : '📍 ' + esc(t.schedule.location || 'onsite')} · ${esc(t.assignee)}</div>`).join('')}</div>` : '';
  $('#ticketList').innerHTML = list.length ? list.map(t => `<div class="tk" data-topen="${t.id}"><div class="top"><div class="grow"><strong>#${t.id}</strong> ${esc(t.title)}</div>
      <span class="pill st-${esc(t.status)}">${esc(t.status)}</span></div>
    <div class="meta">${t.priority ? `<span class="pill ${t.priority}">${t.priority}</span>` : ''}${t.category ? `<span class="pill cat-pill">${esc(t.category)}</span>` : ''}
      <span>${esc(t.assignee)}</span> · <span>#${esc(t.channel)}</span> ${slaText(t)}
      ${t.dueDate && t.status !== 'Closed' ? `<span class="pill ${t.dueDate < todayStr() ? 'late' : ''}">target ${esc(t.dueDate)}</span>` : ''}
      ${t.firstResponseAt ? `<span>· 1st reply ${Math.max(1, Math.round((Date.parse(t.firstResponseAt) - Date.parse(t.openedAt)) / 60000))}m</span>` : ''}
      ${t.status === 'Closed' ? `<span>· closed ${esc(whenStr(t.closedAt))}${t.note ? ' - ' + esc(t.note) : ''}</span>` : ''}</div>
    ${t.schedule && t.status !== 'Closed' ? `<div class="sched">📅 ${esc(whenStr(t.schedule.at))} · ${t.schedule.mode === 'remote' ? 'remote' : 'onsite' + (t.schedule.location ? ' at ' + esc(t.schedule.location) : '')}</div>` : ''}</div>`).join('')
    : `<p class="muted">${ticketFilter === 'closed' ? 'No closed tickets yet.' : 'No open tickets. Open one above or type <code>/ticket &lt;title&gt;</code>.'}</p>`;
}
let tmId = null;
const toLocalInput = iso => { const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
function openTicket(id) {
  const t = latest.tickets.find(x => x.id === Number(id)); if (!t) return;
  tmId = t.id;
  $('#tmTitle').textContent = `#${t.id} ${t.title}`;
  $('#tmInfo').innerHTML = `${esc(t.category || '')} · opened by ${esc(t.openedBy)} ${esc(whenStr(t.openedAt))} · #${esc(t.channel)} ${slaText(t)}${t.closedAt ? ` · closed ${esc(whenStr(t.closedAt))} by ${esc(t.closedBy || '')}` : ''}`;
  $('#tmStatus').innerHTML = (latest.ticketStatuses || ['Open', 'Closed']).map(x => `<option ${x === t.status ? 'selected' : ''}>${x}</option>`).join('');
  $('#tmPriority').value = t.priority || 'Normal';
  $('#tmOwner').innerHTML = latest.users.map(u => `<option value="${esc(u.username)}" ${u.name === t.assignee ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
  $('#tmDue').value = t.dueDate || '';
  $('#tmAt').value = t.schedule ? toLocalInput(t.schedule.at) : '';
  $('#tmMode').value = t.schedule ? t.schedule.mode : 'onsite';
  $('#tmLoc').value = t.schedule ? t.schedule.location : '';
  $('#tmNotes').value = t.schedule ? t.schedule.notes : '';
  $('#tmIcs').classList.toggle('hidden', !t.schedule);
  $('#tmIcs').href = `/api/tickets/${t.id}/ics?token=${encodeURIComponent(token)}`;
  $('#tmCloseTicket').textContent = t.status === 'Closed' ? 'Reopen ticket' : 'Close ticket…';
  $('#tmMsg').textContent = '';
  $('#ticketModal').classList.remove('hidden');
}
function saveTicket(patch) {
  socket.emit('ticket:update', { id: tmId, ...patch }, r => {
    if (r && r.error) { $('#tmMsg').textContent = r.error; return; }
    $('#ticketModal').classList.add('hidden');
  });
}
$('#tmSave').addEventListener('click', () => {
  const t = latest.tickets.find(x => x.id === tmId);
  const owner = latest.users.find(u => u.username === $('#tmOwner').value);
  const patch = { status: $('#tmStatus').value, priority: $('#tmPriority').value, dueDate: $('#tmDue').value || null };
  if (!owner || owner.name !== t.assignee) patch.assignee = $('#tmOwner').value;
  if ($('#tmAt').value) patch.schedule = { at: $('#tmAt').value, mode: $('#tmMode').value, location: $('#tmLoc').value, notes: $('#tmNotes').value };
  if (patch.status === 'Closed' && t.status !== 'Closed') { const n = prompt('What fixed it? (saved as a knowledge base article)'); if (n === null) return; patch.note = n; }
  saveTicket(patch);
});
$('#tmClearSched').addEventListener('click', () => { if (confirm('Cancel the support appointment?')) saveTicket({ schedule: null }); });
$('#tmCloseTicket').addEventListener('click', () => {
  const t = latest.tickets.find(x => x.id === tmId);
  if (t.status === 'Closed') return saveTicket({ status: 'Open' });
  const n = prompt('What fixed it? (saved as a knowledge base article)'); if (n !== null) saveTicket({ status: 'Closed', note: n });
});
$('#tmClose').addEventListener('click', () => $('#ticketModal').classList.add('hidden'));
document.addEventListener('click', e => { const t = e.target.closest('[data-topen]'); if (t) openTicket(t.dataset.topen); });
setInterval(() => { if (latest.tickets.length) renderTickets(); }, 30000);
$('#ticketForm').addEventListener('submit', e => { e.preventDefault(); socket.emit('ticket:add', { channel: current, title: $('#tkTitle').value }); $('#tkTitle').value = ''; });
document.querySelectorAll('[data-tfilter]').forEach(b => b.addEventListener('click', () => {
  ticketFilter = b.dataset.tfilter;
  document.querySelectorAll('[data-tfilter]').forEach(x => x.classList.toggle('active', x === b));
  renderTickets();
}));
$('#summaryBtn').addEventListener('click', () => { socket.emit('summary', { channel: current, hours: 24 }); $('#summaryBtn').disabled = true; setTimeout(() => { $('#summaryBtn').disabled = false; }, 5000); });

// ---------- knowledge base ----------
function renderKb() {
  const q = $('#kbFilter').value.trim().toLowerCase();
  const list = (latest.kb || []).filter(k => !q || `${k.title} ${k.problem} ${k.solution} ${(k.tags || []).join(' ')}`.toLowerCase().includes(q)).slice().reverse();
  $('#kbList').innerHTML = list.length ? list.map(k => `<div class="kbitem" data-kb="${k.id}"><strong>${esc(k.title)}</strong>
      <div class="muted">${esc((k.problem || k.solution).slice(0, 110))}</div>
      <div class="tags">${(k.tags || []).map(t => `<span class="pill">${esc(t)}</span>`).join('')}${k.source === 'ai' ? '<span class="pill">AI</span>' : ''}${k.ticketId ? `<span class="pill">ticket #${k.ticketId}</span>` : ''}</div></div>`).join('')
    : `<p class="muted">${q ? 'No matching articles.' : 'No articles yet. Close a ticket with a note, or click New article.'}</p>`;
}
window.openKb = id => {
  const k = (latest.kb || []).find(x => x.id === Number(id));
  if (!k) return;
  const canEdit = k.author === me.username || me.role === 'admin';
  $('#kbModalTitle').textContent = `KB #${k.id}`;
  $('#kbView').innerHTML = `<h3 style="margin:4px 0">${esc(k.title)}</h3><div class="muted">by ${esc(userName(k.author))} · ${new Date(k.updatedAt || k.createdAt).toLocaleString()}${k.ticketId ? ` · from ticket #${k.ticketId}` : ''}</div>
    ${k.problem ? `<h4>Problem</h4><div>${render(k.problem)}</div>` : ''}<h4>Solution</h4><div class="sol">${render(k.solution)}</div>
    ${(k.tags || []).length ? `<div class="tags" style="margin-top:8px;display:flex;gap:4px">${k.tags.map(t => `<span class="pill">${esc(t)}</span>`).join('')}</div>` : ''}
    ${canEdit ? `<div class="actions" style="position:static"><button class="ghost" type="button" id="kbDel">Delete</button><button type="button" id="kbEdit">Edit</button></div>` : ''}`;
  $('#kbView').classList.remove('hidden'); $('#kbForm').classList.add('hidden');
  $('#kbModal').classList.remove('hidden');
  if (canEdit) {
    $('#kbEdit').onclick = () => kbEditForm(k);
    $('#kbDel').onclick = () => { if (confirm('Delete this article?')) { socket.emit('kb:delete', k.id); $('#kbModal').classList.add('hidden'); } };
  }
};
function kbEditForm(k = {}) {
  $('#kbModalTitle').textContent = k.id ? `Edit KB #${k.id}` : 'New article';
  $('#kbId').value = k.id || ''; $('#kbTitle').value = k.title || ''; $('#kbProblem').value = k.problem || ''; $('#kbSolution').value = k.solution || ''; $('#kbTags').value = (k.tags || []).join(', ');
  $('#kbView').classList.add('hidden'); $('#kbForm').classList.remove('hidden');
  $('#kbModal').classList.remove('hidden'); $('#kbTitle').focus();
}
$('#kbList').addEventListener('click', e => { const it = e.target.closest('[data-kb]'); if (it) window.openKb(it.dataset.kb); });
$('#kbFilter').addEventListener('input', renderKb);
$('#kbNew').addEventListener('click', () => kbEditForm());
$('#kbForm').addEventListener('submit', e => {
  e.preventDefault();
  socket.emit('kb:save', { id: $('#kbId').value || null, title: $('#kbTitle').value, problem: $('#kbProblem').value, solution: $('#kbSolution').value, tags: $('#kbTags').value }, r => {
    if (r.error) return alert(r.error);
    $('#kbModal').classList.add('hidden');
  });
});
$('#kbCancel').addEventListener('click', () => $('#kbModal').classList.add('hidden'));
$('#kbClose').addEventListener('click', () => $('#kbModal').classList.add('hidden'));

// ---------- admin ----------
async function loadAdmin() {
  if (me.role !== 'admin') return;
  try {
    const [users, net, bk] = await Promise.all([api('/api/admin/users'), api('/api/admin/network'), api('/api/admin/backups')]);
    $('#admUsers').innerHTML = users.map(u => `<div class="urow"><div><strong>${esc(u.name)}</strong> <span class="muted">@${esc(u.username)}</span> ${u.online ? '<span class="dot Available"></span>' : ''} ${u.disabled ? '<span class="dis">DISABLED</span>' : ''}
        <div class="muted">${u.email ? esc(u.email) : 'no email'} ${u.emailVerified ? '<span class="vbadge">✔ verified</span>' : '<span class="vbadge no">not verified</span>'}${u.twoFactor ? ' · 2-step on' : ''}</div>
        <div class="muted">${u.lastLogin ? 'last sign-in ' + new Date(u.lastLogin).toLocaleString() : 'never signed in'}</div></div>
      <div class="ubtns"><select data-urole="${esc(u.username)}"><option value="member" ${u.role === 'member' ? 'selected' : ''}>Member</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select>
        ${!u.emailVerified && u.email ? `<button class="small ghost" type="button" data-uact="verify" data-u="${esc(u.username)}">Verify</button>` : ''}
        <button class="small ghost" type="button" data-uact="reset" data-u="${esc(u.username)}">Reset pw</button>
        ${u.username === me.username ? '' : `<button class="small ghost" type="button" data-uact="${u.disabled ? 'enable' : 'disable'}" data-u="${esc(u.username)}">${u.disabled ? 'Enable' : 'Disable'}</button>`}</div></div>`).join('');
    $('#admNet').innerHTML = `<div class="muted">Other engineers on the same Wi-Fi/LAN open:</div>${net.urls.map(u => `<code class="copy">${esc(u)}</code>`).join('') || '<div class="muted">No network address found.</div>'}
      <div class="muted" style="margin-top:6px">Self sign-up: <strong>${net.signupOpen ? 'open' : 'off (admins add users)'}</strong> · HTTPS: <strong>${net.httpsRunning ? 'on, port ' + net.httpsPort : net.httpsOn ? 'set, restart TEKI to start it' : 'off'}</strong></div>
      <div class="muted" style="margin-top:6px">First time only: allow TEKI through Windows Firewall. Run in PowerShell <em>as Administrator</em>:</div><code class="copy">${esc(net.firewall)}</code>`;
    $('#admBackups').innerHTML = `<div class="muted">${bk.time ? `Automatic daily backup at ${esc(bk.time)}, keeping the last ${bk.keep}.` : 'Automatic backup is off (set a time in Settings).'} Folder: <code>${esc(bk.dir)}</code></div>` +
      (bk.list.length ? bk.list.slice(0, 6).map(b => `<div class="row"><div class="grow">${esc(b.name)}<div class="muted">${new Date(b.at).toLocaleString()}</div></div></div>`).join('') : '<p class="muted">No backups yet.</p>');
    loadAudit();
    const anns = await api('/api/announcements');
    $('#annList').innerHTML = anns.slice(0, 6).map(a => `<div class="annrow"><span>${a.sent ? '✅' : '🕒'} <strong>${esc(a.title)}</strong> <span class="muted">${a.sent ? 'posted ' + esc(whenStr(a.sentAt)) + (a.result && a.result !== 'posted' ? ' ' + esc(a.result.replace('posted ', '')) : '') : 'scheduled ' + esc(whenStr(a.at))}</span></span>${a.sent ? '' : `<button type="button" class="x" data-anndel="${a.id}" title="Cancel">&times;</button>`}</div>`).join('');
  } catch (e) { $('#admUsers').innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
async function loadAudit() {
  const log = await api('/api/audit?q=' + encodeURIComponent($('#admAuditQ').value.trim()));
  $('#admAudit').innerHTML = log.slice(0, 150).map(e => `<div><span class="muted">${new Date(e.at).toLocaleString()}</span> <b>${esc(e.user)}</b> ${esc(e.action)} <span class="muted">${esc(e.detail)}</span></div>`).join('') || '<div class="muted">No entries.</div>';
}
let auditT;
$('#admAuditQ').addEventListener('input', () => { clearTimeout(auditT); auditT = setTimeout(loadAudit, 300); });
$('#admRefresh').addEventListener('click', loadAdmin);
$('#admUsers').addEventListener('change', async e => {
  const sel = e.target.closest('[data-urole]'); if (!sel) return;
  try { await api(`/api/admin/users/${sel.dataset.urole}`, { action: 'role', role: sel.value }); toast('Role updated', `@${sel.dataset.urole} is now ${sel.value}`); } catch (err) { alert(err.message); }
  loadAdmin();
});
$('#admUsers').addEventListener('click', async e => {
  const b = e.target.closest('[data-uact]'); if (!b) return;
  const act = b.dataset.uact, u = b.dataset.u;
  if (act === 'disable' && !confirm(`Disable @${u}? They will be signed out right away.`)) return;
  if (act === 'reset' && !confirm(`Reset the password for @${u}? You'll get a temporary password to give them.`)) return;
  try {
    const r = await api(`/api/admin/users/${u}`, { action: act });
    if (r.tempPassword) prompt(`Temporary password for @${u} (copy it and give it to them; they can change it under Password):`, r.tempPassword);
  } catch (err) { alert(err.message); }
  loadAdmin();
});
$('#admAdd').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('/api/admin/users', { username: $('#auUser').value, name: $('#auName').value, password: $('#auPass').value, role: $('#auRole').value });
    toast('User created', `@${$('#auUser').value.toLowerCase()} can now sign in`);
    e.target.reset(); loadAdmin();
  } catch (err) { alert(err.message); }
});
$('#annForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const a = await api('/api/announcements', { title: $('#annTitle').value, text: $('#annText').value, at: $('#annAt').value || null, email: $('#annEmail').checked });
    toast(a.sent ? 'Announcement posted' : 'Announcement scheduled', a.sent ? (a.result && a.result !== 'posted' ? 'Now in #announcements ' + a.result.replace('posted ', '') : 'Now in #announcements for everyone.') : `It will be posted ${whenStr(a.at)}`);
    e.target.reset(); loadAdmin();
  } catch (err) { alert(err.message); }
});
$('#annList').addEventListener('click', async e => { const b = e.target.closest('[data-anndel]'); if (b && confirm('Cancel this scheduled announcement?')) { await api('/api/announcements/' + b.dataset.anndel, null, 'DELETE'); loadAdmin(); } });
$('#admBackup').addEventListener('click', async e => {
  e.target.disabled = true;
  try { const b = await api('/api/admin/backup', {}); toast('Backup created', `${b.name} (${Math.round(b.bytes / 1024)} KB)`); } catch (err) { alert(err.message); }
  e.target.disabled = false; loadAdmin();
});
async function createReport(btn) {
  btn.disabled = true; const old = btn.textContent; btn.textContent = 'Creating PDF...';
  try {
    const r = await api('/api/reports/tasks', {});
    await loadReports();
    window.open(`/api/reports/file/${encodeURIComponent(r.file)}?token=${encodeURIComponent(token)}`, '_blank');
  } catch (e) { alert(e.message); }
  btn.disabled = false; btn.textContent = old;
}
$('#taskReportBtn').addEventListener('click', e => createReport(e.target));
$('#taskReportBtn2').addEventListener('click', e => createReport(e.target));

// ---------- settings (admin) ----------
const PROVIDER_CHANNEL = () => Object.fromEntries(latest.agents.map(a => [a.provider, a.channel]));
async function openSettings(focus) {
  let view;
  try { view = await api('/api/settings'); } catch (e) { return alert(e.message); }
  const pc = PROVIDER_CHANNEL();
  $('#setGroups').innerHTML = Object.entries(view).map(([id, g]) => `<div class="group" id="grp-${id}">
    <h4>${esc(g.title)} ${pc[id] ? `<button class="small ghost" type="button" data-test="${pc[id]}">Test</button>` : ''}</h4>
    <div class="muted">${esc(g.help)}</div>
    <div class="fields">${g.fields.map(f => `<label>${esc(f.label)} ${f.secret && f.set ? '<span class="isset">saved</span>' : ''}
      ${f.options ? `<select data-key="${f.key}">${f.options.map(o => `<option value="${o}" ${o === f.value ? 'selected' : ''}>${o || f.emptyLabel || 'none'}</option>`).join('')}</select>`
        : `<input data-key="${f.key}" ${f.secret ? 'type="password" autocomplete="new-password"' : ''} value="${esc(f.value)}" placeholder="${esc(f.secret && f.set ? '******** (leave blank to keep)' : f.placeholder || '')}">`}
      </label>`).join('')}</div>
    <div class="testres" id="test-${pc[id] || id}"></div>
  </div>`).join('');
  $('#setMsg').textContent = '';
  $('#settingsModal').classList.remove('hidden');
  const el = focus && focus !== 'all' && $('#grp-' + focus);
  if (el) { el.scrollIntoView({ block: 'start' }); const i = el.querySelector('input'); if (i) i.focus(); }
}
function collectSettings() {
  const values = {};
  document.querySelectorAll('#setGroups [data-key]').forEach(i => { values[i.dataset.key] = i.value; });
  return values;
}
async function saveSettings() {
  $('#setSave').disabled = true;
  try {
    const r = await api('/api/settings', { values: collectSettings() });
    $('#setMsg').textContent = `Saved ${r.changed.length} setting${r.changed.length === 1 ? '' : 's'}.`;
    document.querySelectorAll('#setGroups input[type=password]').forEach(i => { if (i.value) { i.value = ''; i.placeholder = '******** (leave blank to keep)'; } });
    initSpotify();
  } catch (e) { $('#setMsg').textContent = e.message; }
  $('#setSave').disabled = false;
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-connect]');
  if (c) { e.preventDefault(); openSettings(c.dataset.connect); }
});
$('#setGroups').addEventListener('click', async e => {
  const b = e.target.closest('[data-test]');
  if (!b) return;
  const out = $('#test-' + b.dataset.test);
  out.className = 'testres'; out.textContent = 'Saving and testing...';
  try {
    await api('/api/settings', { values: collectSettings() });
    const r = await api(`/api/agents/${b.dataset.test}/test`, {});
    out.className = 'testres ' + (r.ok ? 'ok' : 'bad');
    out.textContent = r.ok ? `Works: "${r.reply}" (${r.via})` : `Failed: ${r.error}`;
  } catch (err) { out.className = 'testres bad'; out.textContent = err.message; }
});
$('#setSave').addEventListener('click', saveSettings);
$('#setCancel').addEventListener('click', () => $('#settingsModal').classList.add('hidden'));
$('#setClose').addEventListener('click', () => $('#settingsModal').classList.add('hidden'));

// ---------- security advisories (v5.4) ----------
const adv = { filter: { group: '', severity: '', q: '', watch: false }, info: null, editing: false };
const SEV_CLS = { Critical: 'crit', High: 'high', Medium: 'med', Low: 'low', Info: 'info' };
async function loadAdvisories() {
  const box = $('#advBox'); if (!box) return;
  try {
    const f = adv.filter, q = new URLSearchParams({ ...(f.group && { group: f.group }), ...(f.severity && { severity: f.severity }), ...(f.q && { q: f.q }), ...(f.watch && { watch: '1' }), limit: 120 });
    const [items, info] = await Promise.all([api('/api/advisories?' + q), api('/api/advisories/info')]);
    adv.info = info;
    const urgentN = items.filter(i => i.kev || i.severity === 'Critical').length;
    box.innerHTML = `<div class="advbar">
        <select id="advGroup"><option value="">All sources</option>${Object.entries(info.groups).map(([k, v]) => `<option value="${k}" ${f.group === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <select id="advSev"><option value="">Any severity</option><option value="urgent" ${f.severity === 'urgent' ? 'selected' : ''}>Urgent (Critical or KEV)</option>${info.severities.map(x => `<option ${f.severity === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
        <input id="advQ" placeholder="Search vendor, product, CVE" value="${esc(f.q)}">
        <label class="muted"><input type="checkbox" id="advWatch" ${f.watch ? 'checked' : ''}> Watchlist only</label>
      </div>
      <div class="muted" style="margin:4px 0 6px">${items.length} shown${urgentN ? ` · <b class="bad">${urgentN} urgent</b>` : ''} · checked every ${info.everyMinutes} min${info.enabled ? '' : ' · <b>watcher is off (Admin &gt; Settings)</b>'} · watchlist: ${info.watchlist.length ? info.watchlist.map(w => esc(w.product)).join(', ') : 'none yet'}</div>
      <div class="advlist">${items.map(i => `<div class="adv ${i.watch.length ? 'watched' : ''}">
          <div class="advh"><span class="sev ${i.kev ? 'kev' : SEV_CLS[i.severity] || 'none'}">${i.kev ? 'KEV' : i.kind === 'status' ? 'Status' : i.severity || '—'}</span><b>${esc(i.vendor)}</b><span class="muted">${esc(whenStr(i.published))}</span>${i.watch.length ? `<span class="wtag">👀 ${esc(i.watch.join(', '))}</span>` : ''}</div>
          <a href="${esc(i.url)}" target="_blank" rel="noopener" class="advt">${esc(i.title)}</a>
          ${i.summary ? `<div class="muted advs">${esc(i.summary.slice(0, 220))}${i.summary.length > 220 ? '…' : ''}</div>` : ''}
          ${i.kind !== 'status' ? `<button type="button" class="link" data-advticket="${esc(i.id)}">Open patch ticket</button>` : ''}
        </div>`).join('') || `<div class="muted">${info.seeded ? 'No advisories match.' : 'The first check runs about 20 seconds after the server starts' + (me.role === 'admin' ? ' - or click Check now.' : '.')}</div>`}</div>
      ${me.role === 'admin' ? advAdminHtml(info) : ''}`;
  } catch (e) { box.innerHTML = `<div class="bad">${esc(e.message)}</div>`; }
}
function advAdminHtml(info) {
  return `<details class="advadmin" ${adv.editing ? 'open' : ''}><summary><b>Admin: watchlist, sources, digest</b></summary>
    <p class="muted">Products your team supports. A matching advisory @mentions the owners, pops up an alert, and (if Critical or actively exploited) opens a patch ticket automatically.</p>
    <table class="wl"><tr><th>Product</th><th>Match words (comma separated)</th><th>Owners (@usernames)</th><th></th></tr>
      ${info.watchlist.map(w => `<tr data-wid="${esc(w.id)}"><td><input data-w="product" value="${esc(w.product)}"></td><td><input data-w="keywords" value="${esc(w.keywords)}"></td><td><input data-w="owners" value="${esc(w.owners.join(' '))}"></td><td><button type="button" class="link" data-wdel>remove</button></td></tr>`).join('')}
      <tr data-wid=""><td><input data-w="product" placeholder="e.g. FortiGate"></td><td><input data-w="keywords" placeholder="fortigate, fortios"></td><td><input data-w="owners" placeholder="${esc(me.username)}"></td><td></td></tr></table>
    <button type="button" class="small" id="wlSave">Save watchlist</button>
    <h4>Sources</h4><div class="srcs">${info.sources.map(x => `<label class="src"><input type="checkbox" data-src="${x.id}" ${x.enabled ? 'checked' : ''}> <b>${esc(x.vendor)}</b> <span class="muted">${esc(info.groups[x.group])}${x.note ? ' · ' + esc(x.note) : ''}</span>
      <span class="${x.ok === false ? 'bad' : 'muted'}" style="display:block;font-size:11px">${x.at ? (x.ok ? `✔ ${x.count} recent · checked ${esc(whenStr(x.at))}` : `✖ ${esc(x.error)} · ${esc(whenStr(x.at))}`) : 'not checked yet'}</span></label>`).join('')}</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"><button type="button" class="small" id="srcSave">Save sources</button><button type="button" class="small ghost" id="advCheck">Check now</button><button type="button" class="small ghost" id="advDigest">Send digest email now</button></div>
    <div id="advAdminMsg" class="hint"></div>
    <p class="muted">Digest time ${esc(info.digestTime)} · auto-tickets ${info.autoTicket ? 'on' : 'off'} · change in Admin &gt; Settings &gt; Security advisories.</p></details>`;
}
let advQTimer;
document.addEventListener('input', e => { if (e.target.id === 'advQ') { clearTimeout(advQTimer); advQTimer = setTimeout(() => { adv.filter.q = e.target.value.trim(); loadAdvisories().then(() => { const i = $('#advQ'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); }, 400); } });
document.addEventListener('change', e => {
  if (e.target.id === 'advGroup') { adv.filter.group = e.target.value; loadAdvisories(); }
  if (e.target.id === 'advSev') { adv.filter.severity = e.target.value; loadAdvisories(); }
  if (e.target.id === 'advWatch') { adv.filter.watch = e.target.checked; loadAdvisories(); }
});
document.addEventListener('toggle', e => { if (e.target.classList && e.target.classList.contains('advadmin')) adv.editing = e.target.open; }, true);
document.addEventListener('click', async e => {
  const say = (t, bad) => { const m = $('#advAdminMsg'); if (m) { m.textContent = t; m.style.color = bad ? 'var(--bad)' : 'var(--good)'; } };
  try {
    const tk = e.target.closest('[data-advticket]');
    if (tk) { const r = await api('/api/advisories/ticket', { id: tk.dataset.advticket }); toast('🎫 Patch ticket', r.existing ? `Ticket #${r.ticketId} already exists for this advisory.` : `Ticket #${r.ticketId} opened. See the Tickets tab.`); return; }
    if (e.target.closest('[data-wdel]')) { e.target.closest('tr').remove(); return; }
    if (e.target.id === 'wlSave') {
      const list = [...document.querySelectorAll('table.wl tr[data-wid]')].map(tr => ({ id: tr.dataset.wid || undefined, product: tr.querySelector('[data-w=product]').value, keywords: tr.querySelector('[data-w=keywords]').value, owners: tr.querySelector('[data-w=owners]').value })).filter(w => w.product.trim());
      await api('/api/advisories/watchlist', { watchlist: list }); adv.editing = true; await loadAdvisories(); say('Watchlist saved.');
    }
    if (e.target.id === 'srcSave') { const disabled = [...document.querySelectorAll('[data-src]')].filter(c => !c.checked).map(c => c.dataset.src); await api('/api/advisories/sources', { disabled }); adv.editing = true; await loadAdvisories(); say('Sources saved.'); }
    if (e.target.id === 'advCheck') { e.target.disabled = true; say('Checking all sources… (can take up to a minute)'); const r = await api('/api/advisories/check', {}); adv.editing = true; await loadAdvisories(); say(`Done: ${r.fresh} new, ${r.errors.length} source error${r.errors.length === 1 ? '' : 's'}${r.tickets ? `, ${r.tickets} ticket(s) opened` : ''}.`); }
    if (e.target.id === 'advDigest') { const r = await api('/api/advisories/digest', {}); say(r.sent ? `Digest emailed to ${r.sent} member(s) (${r.items} advisories).` : `Not sent: ${r.note}.`, !r.sent); }
  } catch (err) { say(err.message, true); if (!$('#advAdminMsg')) toast('Error', err.message); }
});

function renderVirusTotal() {
  $('#tab-virustotal').innerHTML = `<h3>🔬 VirusTotal</h3>
    <div class="vttabs"><button type="button" data-vt="lookup" class="active">Look up</button><button type="button" data-vt="scan">Scan URL</button><button type="button" data-vt="sender">Sender email</button><button type="button" data-vt="email">Analyze email</button></div>
    <div class="vtpane" data-vtp="lookup">
      <form class="vtform" id="vtForm"><input id="vtQ" placeholder="URL, domain, IP or file hash"><button class="small" type="submit">Check</button></form>
      <p class="muted">Looks up VirusTotal's existing report and posts it in the current channel. Chat: <code>/vt example.com</code></p></div>
    <div class="vtpane hidden" data-vtp="scan">
      <form class="vtform" id="vtScanForm"><input id="vtScanUrl" placeholder="https://suspicious.example/login"><button class="small" type="submit">Scan now</button></form>
      <p class="muted">Sends the URL to VirusTotal for a <b>fresh scan</b> by 90+ engines (takes up to a minute). The URL is shared with VirusTotal's community, so never scan links that contain passwords or private tokens. Chat: <code>/vtscan &lt;url&gt;</code></p></div>
    <div class="vtpane hidden" data-vtp="sender">
      <form class="vtform" id="vtSenderForm"><input id="vtSender" placeholder="name@company.com"><button class="small" type="submit">Check sender</button></form>
      <p class="muted">Checks the sender's domain: VirusTotal reputation, mail servers (MX), SPF and DMARC. Chat: <code>/vtmail name@domain.com</code></p></div>
    <div class="vtpane hidden" data-vtp="email">
      <textarea id="vtRaw" rows="6" placeholder="Paste the full email source here (with headers).&#10;Outlook: open the email > File > Properties (headers) or Save As .eml&#10;Gmail: ⋮ > Show original > Copy to clipboard"></textarea>
      <div class="vtrow"><label class="small ghost filebtn">📎 Upload .eml<input type="file" id="vtEml" accept=".eml,message/rfc822,.txt" hidden></label><button type="button" class="small" id="vtAnalyze">Analyze email</button></div>
      <p class="muted">TEKI reads the headers (SPF/DKIM/DMARC, sender, Reply-To, sending servers), finds every link and attachment, flags phishing tricks, and checks the most important items on VirusTotal (free keys: 4 per minute). Attachments are fingerprinted (SHA-256) only, never uploaded. Results stay private unless you post them.</p></div>
    <div class="vtopts"><label class="muted"><input type="checkbox" id="vtEmail"> Email me the report${me.emailVerified ? ` (${esc(me.email)})` : ' (verify your email in My settings)'}</label><label class="muted"><input type="checkbox" id="vtPost"> Post result to the current channel (or #security-ops)</label></div>
    <div id="vtResult"></div>
`;
}

function renderSecurity() {
  $('#tab-security').innerHTML = `<h3>🛡️ Security advisories</h3><div id="advBox" class="muted">Loading…</div>
    <h3>Security toolbox</h3>
    <p class="muted">In chat: <code>/cve CVE-2024-3094</code> · <code>/nmap scanme.nmap.org</code> (allow-listed targets only)</p>` +
    config.security.tools.map(t => `<div class="row"><div class="grow"><a href="${esc(t.url)}" target="_blank" rel="noopener"><strong>${esc(t.name)}</strong></a><div class="muted">${esc(t.use)}</div></div></div>`).join('');
}

// ---------- Spotify ----------
let sp = { player: null, deviceId: null, paused: true, sdkLoaded: false, mode: 'sdk', poll: null };
// In the TEKI desktop app Spotify's in-page player is blocked (Spotify does not license its Web Playback SDK for
// Electron), so TEKI remote-controls the member's Spotify app instead (Spotify Connect): same controls, smooth playback.
const IS_DESKTOP = /TEKI-Desktop/.test(navigator.userAgent);
const spUri = url => {
  const m = String(url).match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?(?:embed\/)?(playlist|album|track|artist|show|episode)\/([A-Za-z0-9]+)/) || String(url).match(/^spotify:(playlist|album|track|artist|show|episode):([A-Za-z0-9]+)$/);
  return m ? { type: m[1], id: m[2] } : null;
};
document.addEventListener('submit', e => {
  if (e.target.id !== 'vtForm') return;
  e.preventDefault();
  const q = $('#vtQ').value.trim();
  const ch = isDmId(current) || current === 'announcements' ? 'security-ops' : current;
  if (q) { socket.emit('message', { channel: ch, text: '/vt ' + q + ($('#vtEmail').checked ? ' email' : '') }); $('#vtQ').value = ''; if (ch !== current) openChannel(ch); }
});
function setEmbed(url) {
  const u = spUri(url);
  if (!u) return false;
  $('#spFrame').src = `https://open.spotify.com/embed/${u.type}/${u.id}?utm_source=generator`;
  store.set('teki-spotify', url);
  return true;
}
async function spToken() { return (await api('/api/spotify/token')).token; }
async function spApi(pathq, body, method = 'PUT') {
  const r = await fetch('https://api.spotify.com/v1' + pathq, { method, headers: { authorization: 'Bearer ' + await spToken(), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok && r.status !== 204) { const d = await r.json().catch(() => ({})); throw new Error((d.error && d.error.message) || 'Spotify error ' + r.status); }
}

async function initSpotify() {
  let st;
  try { st = await api('/api/spotify/status'); } catch { return; }
  const premium = st.connected && st.profile && st.profile.product === 'premium';
  $('#spConnect').classList.toggle('hidden', st.connected);
  $('#spLogin').classList.toggle('hidden', !st.configured);
  $('#spNote').textContent = st.configured ? 'Sign in with your Spotify email' : '';
  if (!st.configured) $('#spNote').innerHTML = `<a href="#" id="spOwnLink">Add your Spotify app in My settings</a>${me.role === 'admin' ? ' or <a href="#" data-connect="spotify">set up the team app</a>' : ''}`;
  $('#spLogout').classList.toggle('hidden', !st.connected);
  $('#spWho').textContent = st.connected ? `${st.profile.name}${st.profile.email ? ' · ' + st.profile.email : ''} · ${premium ? 'Premium' : 'Free'}` : '';
  $('#spPlayer').classList.toggle('hidden', !premium);
  $('#spFrame').classList.toggle('hidden', premium);
  $('#spEdit').classList.toggle('hidden', premium);
  if (!premium) setEmbed(store.get('teki-spotify') || config.spotify.defaultEmbed);
  if (st.connected && !premium) $('#spNote').textContent = '';
  if (premium) { if (IS_DESKTOP || sp.mode === 'connect') startConnectMode(); else loadSpotifySdk(); }
  else stopConnectMode();
}

// ---- Spotify Connect mode (desktop app, or when the in-page player fails) ----
async function spGet(pathq) {
  const r = await fetch('https://api.spotify.com/v1' + pathq, { headers: { authorization: 'Bearer ' + await spToken() } });
  if (r.status === 204) return null;
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error((d.error && d.error.message) || 'Spotify error ' + r.status); }
  return r.json();
}
function startConnectMode(reason) {
  sp.mode = 'connect';
  $('#spConnectBar').classList.remove('hidden');
  if (reason) $('#spTrack').textContent = reason;
  refreshDevices();
  clearInterval(sp.poll);
  sp.poll = setInterval(() => { if (!document.hidden) pollConnect(); }, 5000);
  pollConnect();
}
function stopConnectMode() { clearInterval(sp.poll); sp.poll = null; $('#spConnectBar').classList.add('hidden'); }
async function refreshDevices() {
  try {
    const d = await spGet('/me/player/devices');
    const list = (d && d.devices) || [];
    const sel = $('#spDevice'), keep = sel.value;
    sel.innerHTML = list.length ? list.map(x => `<option value="${esc(x.id)}" ${x.is_active ? 'selected' : ''}>${esc(x.name)} (${esc(x.type.toLowerCase())})</option>`).join('') : '<option value="">No Spotify device found</option>';
    if (keep && list.some(x => x.id === keep)) sel.value = keep;
    sp.deviceId = sel.value || null;
    if (!list.length) $('#spTrack').textContent = 'Open Spotify on this PC or your phone, then click ⟳';
  } catch (e) { $('#spTrack').textContent = e.message; }
}
async function pollConnect() {
  try {
    const s = await spGet('/me/player');
    if (!s || !s.item) { $('#spToggle').innerHTML = '&#9654;'; return; }
    sp.paused = !s.is_playing;
    $('#spToggle').innerHTML = sp.paused ? '&#9654;' : '&#10074;&#10074;';
    $('#spTrack').textContent = s.item.name;
    $('#spArtist').textContent = (s.item.artists || [s.item.show || {}]).map(a => a.name).join(', ') + (s.device ? ` · on ${s.device.name}` : '');
    $('#spArt').src = ((s.item.album || s.item).images || [])[0]?.url || '';
    if (s.device && s.device.id && $('#spDevice').value !== s.device.id) { if (![...$('#spDevice').options].some(o => o.value === s.device.id)) await refreshDevices(); $('#spDevice').value = s.device.id; sp.deviceId = s.device.id; }
    socket.emit('nowplaying', sp.paused ? null : `${s.item.name} - ${(s.item.artists || []).map(a => a.name).join(', ')}`);
  } catch { /* token refresh or network blip: try again next poll */ }
}
$('#spDevRefresh').addEventListener('click', refreshDevices);
$('#spDevice').addEventListener('change', async e => {
  sp.deviceId = e.target.value || null;
  if (sp.deviceId) { try { await spApi('/me/player', { device_ids: [sp.deviceId], play: !sp.paused }); setTimeout(pollConnect, 800); } catch (err) { $('#spTrack').textContent = err.message; } }
});
$('#spOpenApp').addEventListener('click', () => setTimeout(refreshDevices, 4000));

function loadSpotifySdk() {
  if (sp.sdkLoaded) return;
  sp.sdkLoaded = true;
  window.onSpotifyWebPlaybackSDKReady = () => {
    sp.player = new Spotify.Player({ name: 'TEKI SUPPORT', volume: 0.6, getOAuthToken: cb => spToken().then(cb).catch(() => {}) });
    sp.player.addListener('ready', ({ device_id }) => { sp.deviceId = device_id; $('#spTrack').textContent = 'Ready - paste a playlist link or press play'; });
    sp.player.addListener('not_ready', () => { sp.deviceId = null; });
    sp.player.addListener('player_state_changed', s => {
      if (!s) return;
      const t = s.track_window.current_track;
      sp.paused = s.paused;
      $('#spToggle').innerHTML = s.paused ? '&#9654;' : '&#10074;&#10074;';
      if (t) {
        $('#spTrack').textContent = t.name;
        $('#spArtist').textContent = t.artists.map(a => a.name).join(', ');
        $('#spArt').src = (t.album.images[0] || {}).url || '';
        socket.emit('nowplaying', s.paused ? null : `${t.name} - ${t.artists.map(a => a.name).join(', ')}`);
      }
    });
    ['authentication_error', 'account_error'].forEach(ev =>
      sp.player.addListener(ev, ({ message }) => { $('#spTrack').textContent = 'Spotify: ' + message; }));
    // the browser can't play Spotify here (e.g. no DRM support): control the Spotify app instead
    ['initialization_error', 'playback_error'].forEach(ev =>
      sp.player.addListener(ev, ({ message }) => { try { sp.player.disconnect(); } catch {} sp.player = null; startConnectMode('This browser can\'t play Spotify itself, so TEKI controls your Spotify app. (' + message + ')'); }));
    sp.player.connect();
  };
  const s = document.createElement('script');
  s.src = 'https://sdk.scdn.co/spotify-player.js';
  document.body.appendChild(s);
}
document.addEventListener('click', e => { if (e.target.id === 'spOwnLink') { e.preventDefault(); openMe('spotify'); } });
$('#spLogin').addEventListener('click', () => { location.href = '/api/spotify/login?token=' + encodeURIComponent(token); });
$('#spLogout').addEventListener('click', async () => {
  stopConnectMode();
  if (sp.player) { sp.player.disconnect(); sp = { player: null, deviceId: null, paused: true, sdkLoaded: true, mode: sp.mode, poll: null }; }
  await api('/api/spotify/disconnect', {});
  initSpotify();
});
$('#spToggle').addEventListener('click', async () => {
  if (sp.mode === 'connect') {
    try { await spApi(sp.paused ? `/me/player/play${sp.deviceId ? '?device_id=' + sp.deviceId : ''}` : '/me/player/pause'); sp.paused = !sp.paused; $('#spToggle').innerHTML = sp.paused ? '&#9654;' : '&#10074;&#10074;'; setTimeout(pollConnect, 700); }
    catch (e) { $('#spTrack').textContent = /no active device|NO_ACTIVE_DEVICE|not found/i.test(e.message) ? 'Pick a device above (open Spotify first), then press play.' : e.message; }
    return;
  }
  if (!sp.player) return;
  sp.player.activateElement && sp.player.activateElement();
  const state = await sp.player.getCurrentState();
  if (!state && sp.deviceId) {
    try { await spApi('/me/player', { device_ids: [sp.deviceId], play: true }); } catch (e) { $('#spTrack').textContent = e.message; }
  } else sp.player.togglePlay();
});
$('#spPrev').addEventListener('click', () => sp.mode === 'connect' ? spApi('/me/player/previous', null, 'POST').then(() => setTimeout(pollConnect, 700)).catch(e => { $('#spTrack').textContent = e.message; }) : sp.player && sp.player.previousTrack());
$('#spNext').addEventListener('click', () => sp.mode === 'connect' ? spApi('/me/player/next', null, 'POST').then(() => setTimeout(pollConnect, 700)).catch(e => { $('#spTrack').textContent = e.message; }) : sp.player && sp.player.nextTrack());
$('#spPlayForm').addEventListener('submit', async e => {
  e.preventDefault();
  const u = spUri($('#spUrl').value);
  if (!u) return alert('Paste a Spotify playlist, album, artist or track link.');
  if (!sp.deviceId) return alert(sp.mode === 'connect' ? 'Open Spotify on this PC or your phone, click ⟳ and pick it, then press Play.' : 'The TEKI player is still starting. Try again in a few seconds.');
  if (sp.player) sp.player.activateElement && sp.player.activateElement();
  const body = u.type === 'track' || u.type === 'episode' ? { uris: [`spotify:${u.type}:${u.id}`] } : { context_uri: `spotify:${u.type}:${u.id}` };
  try { await spApi('/me/player/play?device_id=' + sp.deviceId, body); store.set('teki-spotify', $('#spUrl').value); $('#spUrl').value = ''; if (sp.mode === 'connect') setTimeout(pollConnect, 900); }
  catch (err) { $('#spTrack').textContent = err.message; }
});
$('#spEdit').addEventListener('click', () => {
  const url = prompt('Paste a Spotify playlist, album or track link:');
  if (url && !setEmbed(url)) alert('That does not look like a Spotify link.');
});

// ---------- my settings ----------
const meMsg = (t, bad) => { $('#meMsg').textContent = t || ''; $('#meMsg').style.color = bad ? 'var(--bad)' : 'var(--good)'; };
async function openMe(tab = 'profile') {
  const fresh = (await api('/api/me')).user; Object.assign(me, fresh);
  $('#mePhoto').innerHTML = avatarHtml(me.username, me.name, 64);
  $('#mName').value = me.name; $('#mNick').value = me.nickname || ''; $('#mUser').value = me.username; $('#mUserPw').value = '';
  $('#mEmailNow').innerHTML = me.email ? `<strong>${esc(me.email)}</strong> ${me.emailVerified ? '<span class="vbadge">✔ verified</span>' : '<span class="vbadge no">not verified</span>'}${me.pendingEmail && me.pendingEmail !== me.email ? `<div class="muted">Waiting for the code sent to ${esc(me.pendingEmail)}</div>` : ''}` : '<span class="muted">No email yet. Add one below.</span>';
  ['mEmail', 'mEmailPw', 'mEmailCode', 'mPwOld', 'mPwNew', 'mPwNew2', 'm2faPw'].forEach(i => { $('#' + i).value = ''; });
  meMsg('');
  showMeTab(tab);
  $('#meModal').classList.remove('hidden');
}
async function showMeTab(tab) {
  document.querySelectorAll('[data-mt]').forEach(b => b.classList.toggle('active', b.dataset.mt === tab));
  document.querySelectorAll('.mt').forEach(x => x.classList.toggle('hidden', x.id !== 'mt-' + tab));
  if (tab === 'security') {
    const sec = await api('/api/me/security');
    $('#m2faBtn').textContent = me.twoFactor ? 'Turn off' : 'Turn on';
    $('#m2faState').textContent = me.twoFactor ? '✔ 2-step sign-in is ON' : sec.emailReady ? (me.emailVerified ? '2-step sign-in is off.' : 'Verify your email first.') : 'Not available until the admin sets up email.';
    $('#mSessions').innerHTML = sec.sessions.map(x => `<div class="row"><div class="grow">${x.current ? '<strong>This device</strong>' : 'Other device'} <span class="muted">${esc((x.agent.match(/(Edg|Chrome|Firefox|Safari)\/[\d.]+/) || [x.agent.slice(0, 40)])[0])} · ${esc(x.ip)} · since ${x.createdAt ? esc(whenStr(x.createdAt)) : '?'}</span></div></div>`).join('');
    $('#mActivity').innerHTML = sec.activity.map(e => `<div><span class="muted">${esc(whenStr(e.at))}</span> ${esc(e.action.replace('user.', '').replace(/_/g, ' '))} <span class="muted">${esc(e.detail)}</span></div>`).join('') || '<div class="muted">No activity yet.</div>';
  }
  if (tab === 'security') {
    api('/api/advisories/info').then(i => { $('#mAdvDigest').checked = !i.digestOptOut; }).catch(() => {});
  }
  if (tab === 'ai') renderAiKeys();
  if (tab === 'spotify') renderSpApp();
  if (tab === 'spotify') {
    const st = await api('/api/spotify/status');
    const p = st.profile;
    $('#mSpotify').innerHTML = !st.configured ? '<strong>Spotify</strong><div class="muted">The team Spotify app is not set up. Add your own Spotify app keys below, then connect.</div>'
      : st.connected ? `<strong>Connected to Spotify</strong><div style="margin:6px 0">${esc(p.name)} · ${esc(p.email || 'no email shared')} · ${p.product === 'premium' ? 'Premium (full playback and controls in TEKI)' : 'Free (embedded player)'} · ${st.usingApp === 'own' ? 'using <b>your own</b> Spotify app' : 'using the team Spotify app'}</div>
        ${p.email && me.email && p.email.toLowerCase() !== me.email.toLowerCase() ? `<div class="muted">Note: your Spotify email (${esc(p.email)}) is different from your TEKI email (${esc(me.email)}). That's fine, it just means a different account.</div>` : p.email ? '<div class="vbadge">✔ Same email as your TEKI account</div>' : ''}
        <button type="button" class="small ghost" id="mSpOff" style="margin-top:8px">Disconnect Spotify</button>`
      : `<strong>Connect your own Spotify account</strong><div class="muted" style="margin:6px 0">Sign in with your Spotify email${me.email ? ` (ideally ${esc(me.email)})` : ''}. Premium gets full playback and controls inside TEKI.</div><button type="button" class="sp-btn" id="mSpOn">Connect Spotify</button>`;
  }
}
// --- personal AI vendor keys ---
async function renderAiKeys() {
  const r = await api('/api/me/aikeys');
  $('#mAi').innerHTML = r.vendors.map(v => `<div class="card aikey" data-prov="${v.id}">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><strong>${esc(v.label)}</strong>${v.connected ? '<span class="vbadge">✔ your key</span>' : '<span class="muted">team setup</span>'}</div>
    ${v.connected ? `<div class="muted" style="margin:4px 0">Key ${esc(v.hint)}${v.model ? ' · ' + esc(v.model) : ''} · added ${esc(whenStr(v.addedAt))}${v.lastUsed ? ' · last used ' + esc(whenStr(v.lastUsed)) : ''}</div>
      ${v.lastError ? `<div class="bad" style="font-size:12px">Last error: ${esc(v.lastError)}</div>` : ''}
      <button type="button" class="small ghost" data-ai="remove">Remove my key</button> <button type="button" class="small ghost" data-ai="replace">Replace</button>` : ''}
    <div class="aiform ${v.connected ? 'hidden' : ''}">
      ${v.fields.map(f => `<input data-f="${f.key}" ${f.secret ? 'type="password" autocomplete="off"' : ''} placeholder="${esc(f.label)}">`).join('')}
      <div class="hint">Get it: ${esc(v.help)}</div>
      <button type="button" class="small" data-ai="send">Test key &amp; email me a code</button>
      <div class="aicode ${v.waiting ? '' : 'hidden'}"><input data-f="code" inputmode="numeric" maxlength="6" placeholder="6-digit code"><button type="button" class="small" data-ai="confirm">Confirm</button></div>
      <div class="aimsg hint"></div>
    </div></div>`).join('');
}
$('#mAi').addEventListener('click', async e => {
  const b = e.target.closest('[data-ai]'); if (!b) return;
  const card = b.closest('[data-prov]'), prov = card.dataset.prov, msg = card.querySelector('.aimsg');
  const say = (t, bad) => { if (msg) { msg.textContent = t; msg.style.color = bad ? 'var(--bad)' : 'var(--good)'; } };
  try {
    if (b.dataset.ai === 'replace') { card.querySelector('.aiform').classList.remove('hidden'); return; }
    if (b.dataset.ai === 'remove') { if (!confirm('Remove your personal key? The team setup will answer your questions again.')) return; await api('/api/me/aikeys/' + prov, null, 'DELETE'); return renderAiKeys(); }
    if (b.dataset.ai === 'send') {
      const values = {}; card.querySelectorAll('.aiform input[data-f]').forEach(i => { if (i.dataset.f !== 'code') values[i.dataset.f] = i.value.trim(); });
      b.disabled = true; say('Testing your key with the vendor…');
      const r = await api('/api/me/aikeys', { provider: prov, values });
      card.querySelector('.aicode').classList.remove('hidden');
      say(`✔ The vendor accepted the key${r.test && r.test.model ? ` (${r.test.model})` : ''}. ` + (r.sent ? `Code sent to ${r.to}. Enter it to finish.` : r.note));
    }
    if (b.dataset.ai === 'confirm') { await api('/api/me/aikeys/confirm', { provider: prov, code: card.querySelector('[data-f=code]').value }); await renderAiKeys(); meMsg('Personal key saved. It will answer your questions in that vendor channel.'); }
  } catch (err) { say(err.message, true); } finally { b.disabled = false; }
});

// --- own Spotify app keys ---
async function renderSpApp() {
  const st = await api('/api/spotify/status');
  $('#mSpApp').innerHTML = `<strong>Your own Spotify app <span class="opt">(optional)</span></strong>
    <div class="muted" style="margin:4px 0">Use this if the team app is full (Spotify allows 25 users per app) or not set up. It's free:</div>
    <ol class="steps"><li>Go to <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a>, sign in with your Spotify account and click <b>Create app</b>.</li>
    <li>Redirect URI: <code id="spRedir">${esc(st.redirectUri)}</code> <button type="button" class="link" data-sp="copy">copy</button>. Tick <b>Web API</b> and <b>Web Playback SDK</b>, then Save.</li>
    <li>In the app's <b>User Management</b>, add your Spotify email.</li>
    <li>Open <b>Settings</b>, copy the Client ID and Client secret here.</li></ol>
    ${st.ownApp ? `<div class="vbadge">✔ Your app ${esc(st.ownApp.clientId)} added ${esc(whenStr(st.ownApp.addedAt))}</div> <button type="button" class="small ghost" data-sp="remove">Remove my app</button>` : ''}
    <div class="aiform" ${st.ownApp ? 'style="display:none"' : ''}>
      <input id="spCid" placeholder="Client ID" autocomplete="off"><input id="spCsec" type="password" placeholder="Client secret" autocomplete="off">
      <button type="button" class="small" data-sp="send">Check keys &amp; email me a code</button>
      <div class="aicode ${st.ownAppWaiting ? '' : 'hidden'}" id="spCodeRow"><input id="spCode" inputmode="numeric" maxlength="6" placeholder="6-digit code"><button type="button" class="small" data-sp="confirm">Confirm</button></div>
    </div><div id="spAppMsg" class="hint"></div>`;
}
$('#mSpApp').addEventListener('click', async e => {
  const b = e.target.closest('[data-sp]'); if (!b) return;
  const say = (t, bad) => { $('#spAppMsg').textContent = t; $('#spAppMsg').style.color = bad ? 'var(--bad)' : 'var(--good)'; };
  try {
    if (b.dataset.sp === 'copy') { await navigator.clipboard.writeText($('#spRedir').textContent); say('Redirect URI copied.'); }
    if (b.dataset.sp === 'send') { b.disabled = true; say('Checking with Spotify…'); const r = await api('/api/me/spotify-app', { clientId: $('#spCid').value, clientSecret: $('#spCsec').value }); $('#spCodeRow').classList.remove('hidden'); say('✔ Spotify accepted the keys. ' + (r.sent ? `Code sent to ${r.to}.` : r.note)); }
    if (b.dataset.sp === 'confirm') { await api('/api/me/spotify-app/confirm', { code: $('#spCode').value }); meMsg('Your Spotify app is saved. Click Connect Spotify to sign in with it.'); showMeTab('spotify'); initSpotify(); }
    if (b.dataset.sp === 'remove') { if (!confirm('Remove your own Spotify app? You will be disconnected from Spotify.')) return; await api('/api/me/spotify-app', null, 'DELETE'); showMeTab('spotify'); initSpotify(); }
  } catch (err) { say(err.message, true); } finally { b.disabled = false; }
});
$('#mAdvDigest').addEventListener('change', async e => { try { const r = await api('/api/me/advisory-digest', { on: e.target.checked }); meMsg(r.on ? 'Daily security digest is on.' : 'Daily security digest is off.'); } catch (err) { meMsg(err.message, true); } });

document.querySelectorAll('[data-mt]').forEach(b => b.addEventListener('click', () => showMeTab(b.dataset.mt)));
$('#settingsBtn').addEventListener('click', () => openMe());
$('#meClose').addEventListener('click', () => $('#meModal').classList.add('hidden'));
$('#meModal').addEventListener('click', async e => {
  const id = e.target.id;
  try {
    if (id === 'mePhotoBtn') $('#avatarInput').click();
    if (id === 'mePhotoDel') { await fetch('/api/me/avatar', { method: 'POST', headers: { authorization: 'Bearer ' + token } }); me.avatar = null; meMsg('Photo removed.'); }
    if (id === 'mSaveProfile') { await api('/api/me/profile', { name: $('#mName').value, nickname: $('#mNick').value }); meMsg('Saved. Refreshing…'); }
    if (id === 'mSaveUser') { const r = await api('/api/me/username', { username: $('#mUser').value, password: $('#mUserPw').value }); meMsg(`Username is now @${r.user.username}. Sign in with it next time. Refreshing…`); }
    if (id === 'mSendEmail') { const r = await api('/api/me/email', { email: $('#mEmail').value, password: $('#mEmailPw').value }); meMsg(r.sent ? `Code sent to ${r.email}. Enter it below.` : r.error, !r.sent); }
    if (id === 'mConfirmEmail') { const r = await api('/api/verify/confirm', { code: $('#mEmailCode').value }); Object.assign(me, r.user); meMsg(`Email ${r.user.email} verified.`); openMe('account'); }
    if (id === 'mSavePw') {
      if ($('#mPwNew').value !== $('#mPwNew2').value) return meMsg('New passwords do not match.', true);
      await api('/api/me/password', { current: $('#mPwOld').value, next: $('#mPwNew').value }); meMsg('Password changed.');
    }
    if (id === 'm2faBtn') { const r = await api('/api/me/2fa', { enabled: !me.twoFactor, password: $('#m2faPw').value }); Object.assign(me, r.user); meMsg(me.twoFactor ? '2-step sign-in turned on.' : '2-step sign-in turned off.'); showMeTab('security'); }
    if (id === 'mRevoke') { const r = await api('/api/me/sessions/revoke', {}); meMsg(`Signed out ${r.revoked} other device${r.revoked === 1 ? '' : 's'}.`); showMeTab('security'); }
    if (id === 'mSpOn') location.href = '/api/spotify/login?token=' + encodeURIComponent(token);
    if (id === 'mSpOff') { await api('/api/spotify/disconnect', {}); initSpotify(); showMeTab('spotify'); }
  } catch (err) { meMsg(err.message, true); }
});

// ---------- profile photo prompt after sign-in ----------
function showPhotoPrompt() {
  if (me.avatar) return;
  $('#photoPreview').innerHTML = avatarHtml(me.username, me.name, 80);
  $('#photoModal').classList.remove('hidden');
}
$('#photoUpload').addEventListener('click', () => $('#avatarInput').click());
$('#photoLater').addEventListener('click', () => { try { sessionStorage.setItem('teki-photo-later', '1'); } catch {} $('#photoModal').classList.add('hidden'); });

// ---------- events ----------
$('#channels').addEventListener('click', e => { const el = e.target.closest('.ch'); if (el) openChannel(el.dataset.id); });
$('#composer').addEventListener('submit', e => {
  e.preventDefault();
  const text = shortcodes($('#msgInput').value.trim());
  if (!text && !pendingFiles.length) return;
  socket.emit('message', { channel: current, text, fileIds: pendingFiles.map(f => f.id) });
  $('#msgInput').value = '';
  pendingFiles = []; renderPending();
});

// ---------- file & screenshot sharing ----------
function renderPending() {
  const el = $('#pending');
  el.classList.toggle('hidden', !pendingFiles.length);
  el.innerHTML = pendingFiles.map((f, i) => `<span class="chip">${f.image ? `<img src="/api/files/${f.id}?token=${encodeURIComponent(token)}" alt="">` : '&#128196;'}<span>${esc(f.name)}</span><button class="x" type="button" data-unpend="${i}">&times;</button></span>`).join('');
}
async function uploadFiles(list) {
  for (const file of list) {
    if (file.size > 15 * 1024 * 1024) { alert(`${file.name} is larger than 15 MB.`); continue; }
    try {
      const r = await fetch(`/api/upload?channel=${encodeURIComponent(current)}&name=${encodeURIComponent(file.name || 'screenshot.png')}`, {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' }, body: file });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      pendingFiles.push(d); renderPending();
    } catch (err) { alert('Upload failed: ' + err.message); }
  }
  $('#msgInput').focus();
}
$('#fileInput').addEventListener('change', e => { uploadFiles([...e.target.files]); e.target.value = ''; });
$('#pending').addEventListener('click', e => { const b = e.target.closest('[data-unpend]'); if (b) { pendingFiles.splice(+b.dataset.unpend, 1); renderPending(); } });
$('#msgInput').addEventListener('paste', e => {
  const imgs = [...(e.clipboardData || {}).items || []].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  if (imgs.length) { e.preventDefault(); uploadFiles(imgs.map((f, i) => new File([f], f.name && f.name !== 'image.png' ? f.name : `screenshot-${Date.now()}${i ? '-' + i : ''}.png`, { type: f.type }))); }
});
let dragDepth = 0;
document.addEventListener('dragenter', e => { if ([...(e.dataTransfer || {}).types || []].includes('Files') && !$('#app').classList.contains('hidden')) { dragDepth++; $('#dropHint').classList.remove('hidden'); } });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropHint').classList.add('hidden'); } });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); dragDepth = 0; $('#dropHint').classList.add('hidden'); if (e.dataTransfer.files.length && current) uploadFiles([...e.dataTransfer.files]); });

// ---------- threads ----------
function openThread(id) {
  threadParent = (cache[current] || []).find(m => m.id === id);
  if (!threadParent) return;
  $('#threadCh').textContent = '#' + threadParent.channel;
  renderThread();
  $('#threadModal').classList.remove('hidden');
  $('#threadInput').focus();
}
function renderThread() {
  const all = cache[threadParent.channel] || [];
  const p = all.find(m => m.id === threadParent.id) || threadParent;
  $('#threadMsgs').innerHTML = msgHtml(p, { inThread: true, parent: true }) + all.filter(m => m.parentId === p.id).map(m => msgHtml(m, { inThread: true })).join('');
  $('#threadMsgs').scrollTop = $('#threadMsgs').scrollHeight;
}
document.addEventListener('click', e => { const b = e.target.closest('[data-reply]'); if (b) openThread(b.dataset.reply); });
$('#threadForm').addEventListener('submit', e => {
  e.preventDefault();
  const text = shortcodes($('#threadInput').value.trim());
  if (!text || !threadParent) return;
  socket.emit('message', { channel: threadParent.channel, text, parentId: threadParent.id });
  $('#threadInput').value = '';
});
$('#threadClose').addEventListener('click', () => { $('#threadModal').classList.add('hidden'); threadParent = null; });

// ---------- search ----------
const hl = (text, q) => {
  let h = esc(String(text).slice(0, 220));
  q.split(/\s+/).filter(t => t.length > 1).forEach(t => { h = h.replace(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), x => `<mark>${x}</mark>`); });
  return h;
};
$('#searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#searchInput').value.trim();
  if (q.length < 2) return;
  const r = await api('/api/search?q=' + encodeURIComponent(q));
  const sec = (title, items, fn) => items.length ? `<h4>${title} (${items.length})</h4>` + items.map(fn).join('') : '';
  $('#searchQ').textContent = `for "${q}"`;
  $('#searchResults').innerHTML = `<div class="res">` +
    sec('Knowledge base', r.kb, k => `<div class="row" data-kb="${k.id}"><div class="grow"><strong>${hl(k.title, q)}</strong><div class="muted">${hl(k.solution, q)}</div></div></div>`) +
    sec('Messages', r.messages, m => `<div class="row" data-goto-ch="${m.channel}" data-goto-msg="${m.parentId || m.id}"><div class="grow"><strong>${esc(m.user)}</strong> <span class="muted">#${esc(m.channel)} · ${new Date(m.ts).toLocaleString()}</span><div>${hl(m.text || (m.files || []).map(f => f.name).join(', '), q)}</div></div></div>`) +
    sec('Tickets', r.tickets, t => `<div class="row"><div class="grow"><strong>#${t.id}</strong> ${hl(t.title, q)} <span class="pill ${t.status}">${t.status}</span><div class="muted">#${esc(t.channel)} · ${esc(t.assignee)}</div></div></div>`) +
    sec('Tasks', r.tasks, t => `<div class="row"><div class="grow">#${t.id} ${hl(t.title, q)} <span class="pill ${t.status}">${t.status}</span></div></div>`) +
    (r.kb.length + r.messages.length + r.tickets.length + r.tasks.length ? '' : '<p class="muted">Nothing found.</p>') + '</div>';
  $('#searchModal').classList.remove('hidden');
});
$('#searchResults').addEventListener('click', e => {
  const m = e.target.closest('[data-goto-ch]');
  if (m) {
    $('#searchModal').classList.add('hidden');
    openChannel(m.dataset.gotoCh);
    setTimeout(() => { const el = document.querySelector(`#messages .msg[data-id="${CSS.escape(m.dataset.gotoMsg)}"]`); if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('mentioned'); } }, 400);
  }
  const k = e.target.closest('[data-kb]');
  if (k && window.openKb) { $('#searchModal').classList.add('hidden'); window.openKb(k.dataset.kb); }
});
$('#searchClose').addEventListener('click', () => $('#searchModal').classList.add('hidden'));

// ---------- @mention alerts ----------
const mentionCount = {};
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
    o.start(); o.frequency.setValueAtTime(1175, ctx.currentTime + 0.12); o.stop(ctx.currentTime + 0.25);
  } catch {}
}
function toast(title, text, onClick) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<strong>${esc(title)}</strong>${esc(text)}`;
  el.onclick = () => { el.remove(); onClick && onClick(); };
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 8000);
}
document.addEventListener('click', () => {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}, { once: true });
$('#statusSelect').addEventListener('change', e => socket.emit('status', e.target.value));
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('hidden', t.id !== 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'reports') loadReports();
  if (b.dataset.tab === 'security') loadAdvisories();
  if (b.dataset.tab === 'admin') loadAdmin();
}));

socket.on('message', m => {
  if (cache[m.channel]) cache[m.channel].push(m);
  stopTyping(m);
  if (m.channel === current) { if (m.parentId) refreshMessage(m.parentId); else addMessage(m); }
  if (threadParent && m.parentId === threadParent.id) renderThread();
});
socket.on('mention', n => {
  beep();
  const go = n.topicId ? () => openForum(n.topicId) : () => { openChannel(n.channel); if (n.parentId) setTimeout(() => openThread(n.parentId), 400); };
  toast(n.topicId ? `${n.from} in the Forum` : `${n.from} mentioned you in #${n.channel}`, n.text, go);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const nt = new Notification(`${n.from} in #${n.channel}`, { body: n.text });
    nt.onclick = () => { window.focus(); go(); };
  }
  if (n.channel !== current) { mentionCount[n.channel] = (mentionCount[n.channel] || 0) + 1; renderChannels(); }
  document.title = '(@) TEKI SUPPORT';
});
window.addEventListener('focus', () => { document.title = 'TEKI SUPPORT'; });
socket.on('activity', ({ channel }) => { if (channel !== current) { unread[channel] = (unread[channel] || 0) + 1; renderChannels(); } });
const typingTimers = {};
socket.on('typing', ({ channel, name, on, human }) => {
  typingNow[channel] = typingNow[channel] || {};
  if (on) typingNow[channel][name] = true; else delete typingNow[channel][name];
  if (human) {
    clearTimeout(typingTimers[channel + name]);
    typingTimers[channel + name] = setTimeout(() => { delete typingNow[channel][name]; if (channel === current) renderTyping(); }, 4000);
  }
  if (channel === current) renderTyping();
});
let lastTyping = 0;
$('#msgInput').addEventListener('input', () => {
  if (!current || $('#msgInput').value.startsWith('/') || Date.now() - lastTyping < 2500) return;
  lastTyping = Date.now(); socket.emit('typing', current);
});
// a real message ends that person's typing indicator
function stopTyping(m) { if (typingNow[m.channel] && typingNow[m.channel][m.user]) { delete typingNow[m.channel][m.user]; if (m.channel === current) renderTyping(); } }

// ---------- direct messages ----------
socket.on('dm', m => {
  const other = dmOther(m.channel);
  if (cache[m.channel]) cache[m.channel].push(m);
  stopTyping(m);
  if (m.kind !== 'bot') dmMeta[other] = { with: other, lastAt: m.ts, lastText: m.text };
  if (m.channel === current) { if (m.parentId) refreshMessage(m.parentId); else addMessage(m); }
  else if (m.username && m.username !== me.username) {
    unread[m.channel] = (unread[m.channel] || 0) + 1;
    beep();
    toast(`${m.user} sent you a private message`, m.text || 'sent a file', () => openChannel(m.channel));
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      const nt = new Notification(`${m.user} (private)`, { body: m.text || 'sent a file' }); nt.onclick = () => { window.focus(); openChannel(m.channel); };
    }
  }
  if (threadParent && m.parentId === threadParent.id) renderThread();
  renderChannels();
});

// ---------- reactions & emoji ----------
const QUICK = ['👍', '✅', '😂', '🔥'];
const EMOJI = {
  Smileys: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 😘 😋 😜 🤪 🤓 😎 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 😱 😨 😰 😥 😓 🤗 🤔 🫡 🤭 🤫 😶 😐 😑 😬 🙄 😯 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕',
  Gestures: '👍 👎 👌 ✌️ 🤞 🤝 🙏 👏 🙌 💪 👀 👋 ✋ 🫶 👉 👈 👆 👇 🤙 ✍️',
  Tech: '💻 🖥️ ⌨️ 🖱️ 🖨️ 📱 📡 🛜 🔌 🔋 💾 💿 🧰 🛠️ 🔧 🔨 ⚙️ 🔒 🔓 🔑 🛡️ 🐞 🚨 ⚠️ 🌐 ☁️ 🗄️ 📶',
  Status: '✅ ❌ ❓ ❗ 🔥 ⭐ 💡 📌 📎 📝 📊 📈 📉 🕒 ⏳ ☕ 🎧 🎵 🚀 🎉 💯 ❤️ 💙 🟢 🟡 🔴'
};
const SHORT = { ':)': '🙂', ':-)': '🙂', ':D': '😄', ';)': '😉', ':(': '🙁', ':P': '😜', '<3': '❤️', ':smile:': '😄', ':laugh:': '😂', ':joy:': '😂', ':thumbsup:': '👍', ':+1:': '👍', ':-1:': '👎', ':ok:': '👌',
  ':fire:': '🔥', ':check:': '✅', ':x:': '❌', ':warning:': '⚠️', ':bug:': '🐞', ':rocket:': '🚀', ':tada:': '🎉', ':heart:': '❤️', ':coffee:': '☕', ':pray:': '🙏', ':clap:': '👏',
  ':eyes:': '👀', ':100:': '💯', ':thinking:': '🤔', ':cry:': '😢', ':wave:': '👋', ':cool:': '😎', ':party:': '🥳', ':salute:': '🫡', ':lock:': '🔒', ':wifi:': '🛜', ':laptop:': '💻', ':server:': '🗄️' };
const shortcodes = t => t.replace(/(^|\s)(:\)|:-\)|:D|;\)|:\(|:P|<3)(?=\s|$)/g, (m, a, c) => a + SHORT[c]).replace(/:[a-z0-9+_-]+:/g, c => SHORT[c] || c);
let pickTarget = null; // { mode: 'insert', input } | { mode: 'react', mid }
function openPicker(anchor, target) {
  pickTarget = target;
  const p = $('#emojiPicker');
  p.innerHTML = Object.entries(EMOJI).map(([g, list]) => `<div class="eg">${g}</div><div class="eset">${list.split(' ').map(e => `<button type="button" data-emo="${e}">${e}</button>`).join('')}</div>`).join('');
  p.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  p.style.left = Math.max(8, Math.min(window.innerWidth - 330, r.left - 150)) + 'px';
  p.style.top = (r.top > 360 ? r.top - 350 : r.bottom + 6) + 'px';
}
document.addEventListener('click', e => {
  const emo = e.target.closest('[data-emo]');
  if (emo && pickTarget) {
    if (pickTarget.mode === 'insert') {
      const i = pickTarget.input, pos = i.selectionStart ?? i.value.length;
      i.value = i.value.slice(0, pos) + emo.dataset.emo + i.value.slice(i.selectionEnd ?? pos);
      i.focus(); i.selectionStart = i.selectionEnd = pos + emo.dataset.emo.length;
    } else if (pickTarget.mode === 'forumReact') forumReact(pickTarget.topicId, emo.dataset.emo);
    else socket.emit('react', { channel: pickTarget.channel, id: pickTarget.mid, emoji: emo.dataset.emo });
    $('#emojiPicker').classList.add('hidden'); pickTarget = null; return;
  }
  const rb = e.target.closest('[data-react]');
  if (rb) { const ch = rb.closest('#threadMsgs') && threadParent ? threadParent.channel : current; socket.emit('react', { channel: ch, id: rb.dataset.mid, emoji: rb.dataset.react }); return; }
  const pk = e.target.closest('[data-react-pick]');
  if (pk) { e.stopPropagation(); openPicker(pk, { mode: 'react', mid: pk.dataset.reactPick, channel: pk.closest('#threadMsgs') && threadParent ? threadParent.channel : current }); return; }
  if (e.target.closest('#emojiBtn')) { openPicker($('#emojiBtn'), { mode: 'insert', input: $('#msgInput') }); return; }
  if (!e.target.closest('#emojiPicker')) $('#emojiPicker').classList.add('hidden');
});
socket.on('reaction', ({ channel, id, reactions }) => {
  const m = (cache[channel] || []).find(x => x.id === id);
  if (m) m.reactions = reactions;
  if (channel === current) refreshMessage(id);
  if (threadParent && threadParent.channel === channel) renderThread();
});

// ---------- my profile picture ----------
$('#meAvatar').addEventListener('click', () => $('#avatarInput').click());
$('#avatarInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (f.size > 3 * 1024 * 1024) return alert('Please choose a picture under 3 MB.');
  try {
    const r = await fetch('/api/me/avatar', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' }, body: f });
    const d = await r.json(); if (!r.ok) throw new Error(d.error);
    toast('Profile picture updated', 'Your teammates will see it next to your messages.');
    me.avatar = d.avatar; $('#photoModal').classList.add('hidden');
    if (!$('#meModal').classList.contains('hidden')) setTimeout(() => { $('#mePhoto').innerHTML = avatarHtml(me.username, me.name, 64); }, 400);
  } catch (err) { alert(err.message); }
});
socket.on('state', renderState);
socket.on('reports', renderReports);
socket.on('connect', () => { if (current) openChannel(current); });
socket.on('connect_error', err => { if (err.message === 'unauthorized') { store.del('teki-token'); location.href = '/'; } if (err.message === 'verify') location.reload(); });
socket.on('refresh', reason => {
  if (reason && reason !== 'refresh') { try { sessionStorage.setItem('teki-kicked', reason); } catch {} store.del('teki-token'); }
  setTimeout(() => location.reload(), 600);
});
socket.on('announcement', a => { beep(); toast(`📢 ${a.title}`, a.text, () => openChannel('announcements')); });
socket.on('advisories:new', () => { if (!$('#tab-security').classList.contains('hidden')) loadAdvisories(); });
socket.on('advisory:alert', a => {
  beep(); if (a.urgent) setTimeout(beep, 350);
  toast(`${a.kev ? '🚨 Actively exploited' : a.urgent ? '🔴 Critical' : '🛡️ Advisory'}: ${a.products.join(', ')}`, a.title, () => openChannel('security-advisories'));
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) { try { const nt = new Notification(`🛡️ ${a.products.join(', ')}${a.urgent ? ' (urgent)' : ''}`, { body: a.title }); nt.onclick = () => { window.focus(); openChannel('security-advisories'); }; } catch {} }
});

// auto sign-in with a saved session; tidy the URL after Spotify sign-in
(async () => {
  const q = new URLSearchParams(location.search);
  if (q.has('spotify')) history.replaceState(null, '', '/');
  if (!token) return;
  try { const d = await api('/api/me'); await startSession({ token, user: d.user }); }
  catch { store.del('teki-token'); token = null; }
})();

// =====================================================================
// v5.5: Forum (lobby + topics + members), profiles, moderation, dashboard
// =====================================================================
try { const k = sessionStorage.getItem('teki-kicked'); if (k) { sessionStorage.removeItem('teki-kicked'); showAuthError(k); } } catch {}

// ---------- forum side panel ----------
let membersOpen = false, forumState = { view: null, topicId: null, topics: [], q: '' }, topicSeen = {};
try { topicSeen = JSON.parse(localStorage.getItem('teki-topic-seen') || '{}'); } catch {}
function renderForumSide() {
  if (!latest || !latest.users) return;
  const users = latest.users.slice().sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
  const online = users.filter(u => u.online).length;
  $('#memCount').textContent = `${online} online · ${users.length}`;
  document.querySelectorAll('[data-forum]').forEach(el => el.classList.toggle('active', (el.dataset.forum === 'lobby' && current === 'lobby' && !forumState.view) || (el.dataset.forum === 'topics' && !!forumState.view)));
  const lb = $('#lobbyBadge'); lb.textContent = unread.lobby || ''; lb.classList.toggle('hidden', !unread.lobby || current === 'lobby');
  $('#memToggle').textContent = membersOpen ? 'hide' : 'show';
  const ml = $('#memberList');
  ml.classList.toggle('hidden', !membersOpen);
  if (membersOpen) ml.innerHTML = users.map(u => `<div class="mem" data-profile="${esc(u.username)}" title="${esc(u.online ? u.status : 'Offline')}">
      <span class="avwrap">${avatarHtml(u.username, u.name, 22)}<span class="sdot dot ${esc(u.status)} ${u.online ? '' : 'off'}"></span></span>
      <span class="memtxt"><span class="mn">${esc(u.display || u.name)}${u.role === 'admin' ? ' <span class="adm">admin</span>' : ''}${u.muted ? ' 🔇' : ''}</span><span class="mt">${esc(u.title || (u.online ? u.status : 'Offline'))}</span></span></div>`).join('');
}
document.addEventListener('click', e => {
  const f = e.target.closest('[data-forum]');
  if (f) {
    if (f.dataset.forum === 'lobby') openChannel('lobby');
    if (f.dataset.forum === 'topics') openForum();
    if (f.dataset.forum === 'members') { membersOpen = !membersOpen; renderForumSide(); }
    return;
  }
  const pf = e.target.closest('[data-profile]');
  if (pf && !e.target.closest('.pcard')) { openProfile(pf.dataset.profile); }
});

// ---------- forum topics view ----------
function closeForumView() {
  if (!forumState.view) return;
  forumState.view = null;
  $('#forumView').classList.add('hidden');
  ['#messages', '#typing', '#composer'].forEach(sel => $(sel).classList.remove('hidden'));
  $('.hdrbtns').classList.remove('hidden');
}
async function openForum(topicId) {
  current = null;
  forumState.view = topicId ? 'topic' : 'list'; forumState.topicId = topicId || null;
  ['#messages', '#typing', '#pending', '#composer', '#roNote'].forEach(sel => { const el = $(sel); if (el) el.classList.add('hidden'); });
  $('.hdrbtns').classList.add('hidden');
  $('#forumView').classList.remove('hidden');
  $('#chTitle').textContent = '📌 Forum';
  $('#chTopic').textContent = 'Topics and discussions for all TEKI SUPPORT members';
  $('#chAgent').innerHTML = '';
  renderChannels();
  if (topicId) renderTopic(topicId); else renderTopicList();
}
const reactBar = (r, tid) => `<div class="reacts">${Object.entries(r || {}).map(([e, l]) => `<button type="button" class="react ${l.includes(me.username) ? 'mine' : ''}" data-freact="${esc(e)}" data-tid="${tid}" title="${esc(l.map(userName).join(', '))}">${e} <b>${l.length}</b></button>`).join('')}<button type="button" class="react add" data-freact-pick="${tid}" title="React">&#128512;+</button></div>`;
async function renderTopicList() {
  const v = $('#forumView');
  try {
    const list = await api('/api/forum' + (forumState.q ? '?q=' + encodeURIComponent(forumState.q) : ''));
    forumState.topics = list;
    v.innerHTML = `<div class="fbar"><input id="fSearch" type="search" placeholder="Search topics" value="${esc(forumState.q)}"><button type="button" id="fNew">+ New topic</button><button type="button" class="ghost" data-forum="lobby">🗣️ Go to Lobby</button></div>
      <form id="fNewForm" class="fnew card hidden">
        <input id="fTitle" maxlength="120" placeholder="Topic title, e.g. Best practice for FortiGate HA upgrades?">
        <div class="fta"><textarea id="fBody" rows="5" maxlength="5000" placeholder="Write your post… (:) :fire: and emoji work, @name alerts someone)"></textarea><button type="button" class="emo-in" data-emo-for="#fBody" title="Emoji">&#128512;</button></div>
        <div style="display:flex;gap:6px;justify-content:flex-end"><button type="button" class="ghost" id="fCancel">Cancel</button><button type="submit">Post topic</button></div>
      </form>
      <div class="flist">${list.map(t => {
        const isNew = (topicSeen[t.id] || '') < t.lastAt && t.lastBy !== (me.display || me.name);
        return `<div class="ftopic ${t.pinned ? 'pinned' : ''}" data-topic="${t.id}">
          ${avatarHtml(t.by, t.byName, 34)}
          <div class="ftmain"><div class="ftt">${t.pinned ? '📌 ' : ''}${t.locked ? '🔒 ' : ''}${esc(t.title)}${isNew ? ' <span class="newtag">new</span>' : ''}</div>
          <div class="muted ftx">${esc(t.excerpt)}</div>
          <div class="muted ftm">by ${esc(t.byName)} · ${esc(whenStr(t.at))} · last reply ${esc(whenStr(t.lastAt))} by ${esc(t.lastBy)}</div></div>
          <div class="ftc"><b>${t.replies}</b><span class="muted">repl${t.replies === 1 ? 'y' : 'ies'}</span>${Object.keys(t.reactions || {}).length ? `<span>${Object.entries(t.reactions).slice(0, 3).map(([e, l]) => e + l.length).join(' ')}</span>` : ''}</div></div>`;
      }).join('') || `<div class="muted fempty">No topics${forumState.q ? ' match your search' : ' yet. Start the first one!'}</div>`}</div>`;
    const unseen = list.filter(t => (topicSeen[t.id] || '') < t.lastAt && t.lastBy !== (me.display || me.name)).length;
    $('#topicBadge').textContent = unseen || ''; $('#topicBadge').classList.toggle('hidden', !unseen);
  } catch (e) { v.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
async function renderTopic(id) {
  const v = $('#forumView');
  let t;
  try { t = await api('/api/forum/' + id); } catch (e) { v.innerHTML = `<p class="error">${esc(e.message)}</p><button type="button" class="ghost" id="fBack">← All topics</button>`; return; }
  topicSeen[t.id] = (t.replies.at(-1) || t).at; try { localStorage.setItem('teki-topic-seen', JSON.stringify(topicSeen)); } catch {}
  const isAdmin = me.role === 'admin', canDel = x => x.by === me.username || isAdmin;
  v.innerHTML = `<div class="fbar"><button type="button" class="ghost" id="fBack">← All topics</button>
      ${isAdmin ? `<button type="button" class="ghost" data-fmod="pin">${t.pinned ? 'Unpin' : '📌 Pin'}</button><button type="button" class="ghost" data-fmod="lock">${t.locked ? 'Unlock' : '🔒 Lock'}</button>` : ''}
      ${canDel(t) ? '<button type="button" class="ghost danger" data-fdel="topic">Delete topic</button>' : ''}</div>
    <article class="fpost first">
      <div class="fph">${avatarHtml(t.by, t.byName, 38)}<div><span class="who link-user" data-profile="${esc(t.by)}">${esc(t.byName)}</span> <span class="muted">${esc(whenStr(t.at))}</span>
        <h2>${t.pinned ? '📌 ' : ''}${t.locked ? '🔒 ' : ''}${esc(t.title)}</h2></div>
        ${t.by !== me.username ? `<button type="button" class="link" data-freport="" title="Report to admins">🚩 Report</button>` : ''}</div>
      <div class="body">${render(t.body)}</div>${reactBar(t.reactions, t.id)}
    </article>
    <div class="freplies">${t.replies.map(r => `<div class="fpost" data-rid="${r.id}">
      <div class="fph">${avatarHtml(r.by, r.byName, 30)}<div><span class="who link-user" data-profile="${esc(r.by)}">${esc(r.byName)}</span> <span class="muted">${esc(whenStr(r.at))}</span></div>
        <span class="fpa">${r.by !== me.username ? `<button type="button" class="link" data-freport="${r.id}" title="Report">🚩</button>` : ''}${canDel(r) ? `<button type="button" class="link" data-fdel="${r.id}" title="Delete">🗑</button>` : ''}</span></div>
      <div class="body">${render(r.text)}</div></div>`).join('') || '<div class="muted" style="padding:8px 0">No replies yet.</div>'}</div>
    ${t.locked && !isAdmin ? '<div class="ro-note">🔒 This topic is locked by an admin.</div>' : `<form id="fReplyForm" class="freply"><div class="fta"><textarea id="fReply" rows="3" maxlength="4000" placeholder="Write a reply… (emoji and @name work)"></textarea><button type="button" class="emo-in" data-emo-for="#fReply" title="Emoji">&#128512;</button></div><button type="submit">Reply</button></form>`}`;
  v.scrollTop = 0;
}
async function forumReact(tid, emoji) { try { await api(`/api/forum/${tid}/react`, { emoji }); } catch (e) { toast('Forum', e.message); } }
document.addEventListener('click', async e => {
  if (!e.target.closest('#forumView') && !e.target.closest('[data-emo-for]')) return;
  const tid = forumState.topicId;
  try {
    const emoFor = e.target.closest('[data-emo-for]');
    if (emoFor) { e.stopPropagation(); openPicker(emoFor, { mode: 'insert', input: $(emoFor.dataset.emoFor) }); return; }
    const row = e.target.closest('[data-topic]'); if (row && !e.target.closest('[data-profile]')) return openForum(+row.dataset.topic);
    if (e.target.id === 'fBack') return openForum();
    if (e.target.id === 'fNew') { $('#fNewForm').classList.remove('hidden'); $('#fTitle').focus(); return; }
    if (e.target.id === 'fCancel') { $('#fNewForm').classList.add('hidden'); return; }
    const fr = e.target.closest('[data-freact]'); if (fr) return forumReact(+fr.dataset.tid, fr.dataset.freact);
    const fp = e.target.closest('[data-freact-pick]'); if (fp) { e.stopPropagation(); openPicker(fp, { mode: 'forumReact', topicId: +fp.dataset.freactPick }); return; }
    const fm = e.target.closest('[data-fmod]');
    if (fm) { const t = await api('/api/forum/' + tid); await api('/api/forum/' + tid, fm.dataset.fmod === 'pin' ? { pinned: !t.pinned } : { locked: !t.locked }); return; }
    const fd = e.target.closest('[data-fdel]');
    if (fd) {
      if (fd.dataset.fdel === 'topic') { if (!confirm('Delete this whole topic and its replies?')) return; await api('/api/forum/' + tid, null, 'DELETE'); return openForum(); }
      if (!confirm('Delete this reply?')) return; await api(`/api/forum/${tid}/replies/${fd.dataset.fdel}`, null, 'DELETE'); return;
    }
    const rp = e.target.closest('[data-freport]');
    if (rp) { const reason = prompt('Why are you reporting this? (the admins will see it)'); if (!reason) return; await api('/api/reports', { kind: 'forum', topicId: tid, replyId: rp.dataset.freport ? +rp.dataset.freport : null, reason }); toast('🚩 Reported', 'Thanks. An admin will review it.'); }
  } catch (err) { toast('Forum', err.message); }
});
document.addEventListener('submit', async e => {
  if (e.target.id === 'fNewForm') {
    e.preventDefault();
    try { const t = await api('/api/forum', { title: $('#fTitle').value, body: shortcodes($('#fBody').value.trim()) }); openForum(t.id); } catch (err) { toast('Forum', err.message); }
  }
  if (e.target.id === 'fReplyForm') {
    e.preventDefault();
    const text = shortcodes($('#fReply').value.trim()); if (!text) return;
    try { await api(`/api/forum/${forumState.topicId}/replies`, { text }); $('#fReply').value = ''; } catch (err) { toast('Forum', err.message); }
  }
});
let fsT; document.addEventListener('input', e => { if (e.target.id === 'fSearch') { clearTimeout(fsT); fsT = setTimeout(() => { forumState.q = e.target.value.trim(); renderTopicList().then(() => { const i = $('#fSearch'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 350); } });
socket.on('forum:update', ({ id, kind }) => {
  if (forumState.view === 'list') renderTopicList();
  else if (forumState.view === 'topic' && forumState.topicId === id) { if (kind === 'delete') openForum(); else { const box = $('#fReply'), keep = box ? box.value : ''; renderTopic(id).then(() => { if (keep && $('#fReply')) $('#fReply').value = keep; }); } }
  else if (kind === 'topic' || kind === 'reply') api('/api/forum').then(l => { const n = l.filter(t => (topicSeen[t.id] || '') < t.lastAt && t.lastBy !== (me.display || me.name)).length; $('#topicBadge').textContent = n || ''; $('#topicBadge').classList.toggle('hidden', !n); }).catch(() => {});
});

// ---------- delete / report chat messages ----------
document.addEventListener('click', async e => {
  const d = e.target.closest('[data-mdel]');
  const rp = e.target.closest('[data-mreport]');
  if (!d && !rp) return;
  const ch = e.target.closest('#threadMsgs') && threadParent ? threadParent.channel : current;
  if (d) {
    const m = (cache[ch] || []).find(x => x.id === d.dataset.mdel);
    if (!confirm(m && m.username !== me.username ? `Delete this message by ${m.user}? (logged in the moderation log)` : 'Delete your message?')) return;
    socket.emit('message:delete', { channel: ch, id: d.dataset.mdel }, r => { if (r && r.error) toast('Delete', r.error); });
  }
  if (rp) {
    const reason = prompt('Why are you reporting this message? (only admins see reports)');
    if (!reason) return;
    socket.emit('report', { kind: 'message', channel: ch, id: rp.dataset.mreport, reason }, r => toast(r && r.error ? 'Report' : '🚩 Reported', r && r.error ? r.error : 'Thanks. An admin will review it.'));
  }
});
socket.on('message:deleted', ({ channel, ids }) => {
  if (cache[channel]) cache[channel] = cache[channel].filter(m => !ids.includes(m.id));
  if (channel === current) ids.forEach(id => { const el = document.querySelector(`#messages .msg[data-id="${CSS.escape(id)}"]`); if (el) el.remove(); });
  if (threadParent && threadParent.channel === channel) { if (ids.includes(threadParent.id)) { const x = $('#threadClose'); if (x) x.click(); } else renderThread(); }
});

// ---------- moderation notices for the member ----------
socket.on('moderation', n => {
  if (n.type === 'warn') {
    beep();
    const w = n.warnings.at(-1);
    $('#mmTitle').textContent = '⚠️ Warning from the TEKI admins';
    $('#mmBody').innerHTML = `${n.warnings.map(x => `<div class="card"><div class="muted">${esc(whenStr(x.at))}</div>${esc(x.reason)}</div>`).join('')}
      <p class="muted">This is warning <b>${w.total}</b> on your account. Please follow the team guidelines. Repeated warnings can lead to a timeout or a ban.</p><button type="button" id="mmOk">I understand</button>`;
    $('#modModal').classList.remove('hidden');
  }
  if (n.type === 'mute') { beep(); toast('🔇 You are timed out', `You can read but not post until ${new Date(n.until).toLocaleString()}${n.reason ? ' — ' + n.reason : ''}.`); me.mutedUntil = n.until; }
  if (n.type === 'unmute') { toast('🔊 Timeout ended', 'You can post again.'); me.mutedUntil = null; }
});
document.addEventListener('click', e => { if (e.target.id === 'mmOk' || e.target.id === 'mmClose') $('#modModal').classList.add('hidden'); });

// ---------- profile card ----------
async function openProfile(username) {
  try {
    const p = await api(`/api/users/${encodeURIComponent(username)}/profile`);
    const pr = p.profile, L = pr.links;
    const chips = (l, cls) => l.map(x => `<span class="chip ${cls}">${esc(x)}</span>`).join('');
    $('#pcBody').innerHTML = `<div class="pchead">${avatarHtml(p.username, p.name, 72)}<div><div class="pcname">${esc(p.display)}${p.role === 'admin' ? ' <span class="adm">admin</span>' : ''}</div>
        <div class="muted">@${esc(p.username)}${p.nickname ? ' · ' + esc(p.name) : ''}</div>${pr.title ? `<div class="pctitle">${esc(pr.title)}</div>` : ''}
        <div class="muted"><span class="dot ${esc(p.status)} ${p.online ? '' : 'off'}"></span> ${p.online ? esc(p.status) : 'Offline'}${p.nowPlaying ? ' · ♫ ' + esc(p.nowPlaying) : ''}</div></div></div>
      ${pr.bio ? `<p class="pcbio">${esc(pr.bio)}</p>` : '<p class="muted">No bio yet.</p>'}
      ${pr.skills.length ? `<div class="pcsec"><b>Skills</b><div>${chips(pr.skills, '')}</div></div>` : ''}
      ${pr.certs.length ? `<div class="pcsec"><b>Certifications</b><div>${chips(pr.certs, 'cert')}</div></div>` : ''}
      <div class="pcgrid">${pr.location ? `<div>📍 ${esc(pr.location)}</div>` : ''}${pr.phone ? `<div>📞 ${esc(pr.phone)}</div>` : ''}${pr.hours ? `<div>🕗 ${esc(pr.hours)}</div>` : ''}${pr.timezone ? `<div>🌐 ${esc(pr.timezone)}</div>` : ''}</div>
      <div class="pclinks">${L.linkedin ? `<a href="${esc(L.linkedin)}" target="_blank" rel="noopener noreferrer">LinkedIn</a>` : ''}${L.github ? `<a href="${esc(L.github)}" target="_blank" rel="noopener noreferrer">GitHub</a>` : ''}${L.website ? `<a href="${esc(L.website)}" target="_blank" rel="noopener noreferrer">Website</a>` : ''}</div>
      <div class="muted pcstats">Member since ${p.createdAt ? esc(new Date(p.createdAt).toLocaleDateString()) : '?'} · ${p.stats.messages7d} messages this week · ${p.stats.ticketsClosed} tickets closed · ${p.stats.kb} KB articles</div>
      <div class="pcact">${p.username !== me.username ? `<button type="button" id="pcDm" data-u="${esc(p.username)}">💬 Message</button>` : '<button type="button" id="pcEdit">Edit my profile</button>'}
        ${me.role === 'admin' && p.username !== me.username ? `<button type="button" class="ghost" id="pcMod" data-u="${esc(p.username)}">🛡️ Moderate</button>` : ''}</div>`;
    $('#profileModal').classList.remove('hidden');
  } catch (e) { toast('Profile', e.message); }
}
document.addEventListener('click', e => {
  if (e.target.id === 'pcClose' || e.target.id === 'profileModal') $('#profileModal').classList.add('hidden');
  if (e.target.id === 'pcDm') { $('#profileModal').classList.add('hidden'); openChannel(dmIdWith(e.target.dataset.u)); }
  if (e.target.id === 'pcEdit') { $('#profileModal').classList.add('hidden'); openMe('profile'); }
  if (e.target.id === 'pcMod') { $('#profileModal').classList.add('hidden'); openDashboard(e.target.dataset.u); }
});

// ---------- my profile (About me) ----------
function fillAbout() {
  const p = me.profile || { skills: [], certs: [], links: {} };
  $('#pTitle').value = p.title || ''; $('#pBio').value = p.bio || ''; $('#pSkills').value = (p.skills || []).join(', '); $('#pCerts').value = (p.certs || []).join(', ');
  $('#pPhone').value = p.phone || ''; $('#pLocation').value = p.location || ''; $('#pHours').value = p.hours || ''; $('#pTz').value = p.timezone || (Intl.DateTimeFormat().resolvedOptions().timeZone || '');
  $('#pLinkedin').value = (p.links || {}).linkedin || ''; $('#pGithub').value = (p.links || {}).github || ''; $('#pWebsite').value = (p.links || {}).website || '';
  $('#pBioCount').textContent = `${$('#pBio').value.length}/300`;
}
$('#pBio').addEventListener('input', () => { $('#pBioCount').textContent = `${$('#pBio').value.length}/300`; });
$('#settingsBtn').addEventListener('click', () => setTimeout(fillAbout, 300));
$('#mSaveAbout').addEventListener('click', async () => {
  try {
    const r = await api('/api/me/profile-info', { title: $('#pTitle').value, bio: $('#pBio').value, skills: $('#pSkills').value, certs: $('#pCerts').value, phone: $('#pPhone').value,
      location: $('#pLocation').value, hours: $('#pHours').value, timezone: $('#pTz').value, links: { linkedin: $('#pLinkedin').value, github: $('#pGithub').value, website: $('#pWebsite').value } });
    Object.assign(me, r.user); fillAbout(); meMsg('Profile saved. Teammates see it when they click your name.');
  } catch (e) { meMsg(e.message, true); }
});
$('#mViewCard').addEventListener('click', () => openProfile(me.username));

// ---------- server dashboard (admins) ----------
let dashMembers = [];
async function openDashboard(focusUser) {
  if (me.role !== 'admin') return;
  $('#dashModal').classList.remove('hidden');
  await loadDashboard();
  if (focusUser) openModeration(focusUser);
}
const fmtUp = s => s > 86400 ? `${Math.floor(s / 86400)}d ${Math.floor(s % 86400 / 3600)}h` : s > 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : `${Math.floor(s / 60)}m`;
async function loadDashboard() {
  try {
    const [d, users, reps] = await Promise.all([api('/api/admin/dashboard'), api('/api/admin/users'), api('/api/admin/reports?status=' + $('#repFilter').value)]);
    dashMembers = users;
    const card = (n, l, cls = '') => `<div class="dstat ${cls}"><b>${n}</b><span>${l}</span></div>`;
    $('#dashStats').innerHTML = card(d.members.online + ' / ' + d.members.total, 'online / members') + card(d.reports.open, 'open reports', d.reports.open ? 'warn' : '') +
      card(d.members.banned, 'banned', d.members.banned ? 'bad' : '') + card(d.members.muted, 'timed out') + card(d.activity.messages24h, 'messages (24h)') +
      card(d.activity.forumTopics, 'forum topics') + card(d.work.ticketsOpen, 'open tickets') + card(fmtUp(d.uptimeSec), `uptime · v${esc(d.version)}`) +
      card(`${(d.storage.dataMB + d.storage.uploadsMB + d.storage.reportsMB).toFixed(1)} MB`, 'storage');
    $('#dashLog').innerHTML = d.moderation.map(e => `<div><span class="muted">${esc(new Date(e.at).toLocaleString())}</span> <b>${esc(e.user)}</b> ${esc(e.action)} <span class="muted">${esc(e.detail)}</span></div>`).join('') || '<div class="muted">No moderation actions yet.</div>';
    renderDashReports(reps); renderDashMembers();
    const b = $('#dashReports'); b.textContent = d.reports.open || ''; b.classList.toggle('hidden', !d.reports.open);
  } catch (e) { $('#dashStats').innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
function renderDashReports(reps) {
  $('#dashReportsList').innerHTML = reps.map(r => `<div class="drep ${r.status}" data-rep="${r.id}">
    <div><b>#${r.id}</b> <span class="muted">${esc(whenStr(r.at))}</span> · <b class="link-user" data-mod="${esc(r.author)}">${esc(r.authorName)}</b> <span class="muted">(${r.authorWarnings} warning${r.authorWarnings === 1 ? '' : 's'})</span> reported by ${esc(r.reporterName)}</div>
    <div class="drq">“${esc(r.text.slice(0, 220))}”</div>
    <div class="muted">Reason: ${esc(r.reason)} · in ${r.target.kind === 'forum' ? 'Forum topic #' + r.target.topicId : '#' + esc(r.target.channel)}${r.status !== 'open' ? ` · <b>${esc(r.status)}</b>${r.resolution ? ' (' + esc(r.resolution) + ')' : ''}` : ''}</div>
    ${r.status === 'open' ? `<div class="dbtns"><button type="button" class="small danger" data-ract="delete">Delete content</button><button type="button" class="small ghost" data-ract="warn">Warn</button><button type="button" class="small ghost" data-ract="mute">Timeout</button><button type="button" class="small ghost" data-ract="ban">Ban</button><button type="button" class="small ghost" data-ract="resolve">Mark resolved</button><button type="button" class="small ghost" data-ract="dismiss">Dismiss</button></div>` : `<div class="dbtns"><button type="button" class="small ghost" data-ract="reopen">Reopen</button></div>`}
  </div>`).join('') || '<div class="muted">No reports here. 🎉</div>';
  $('#dashReportsList')._reps = reps;
}
function renderDashMembers() {
  const q = $('#memSearch').value.trim().toLowerCase();
  const list = dashMembers.filter(u => !q || `${u.name} ${u.username} ${u.email} ${u.title}`.toLowerCase().includes(q));
  $('#dashMembers').innerHTML = `<table class="dtable"><tr><th>Member</th><th>Status</th><th>Actions</th></tr>${list.map(u => `<tr>
    <td><span class="link-user" data-mod="${esc(u.username)}"><b>${esc(u.name)}</b></span> <span class="muted">@${esc(u.username)}${u.role === 'admin' ? ' · admin' : ''}</span><div class="muted">${esc(u.email || 'no email')} · ${u.lastLogin ? 'last sign-in ' + esc(whenStr(u.lastLogin)) : 'never signed in'}</div></td>
    <td>${u.ban ? `<span class="pill bad" title="${esc(u.ban.reason || '')}">BANNED</span>` : u.disabled ? '<span class="pill bad">disabled</span>' : u.online ? '<span class="pill good">online</span>' : '<span class="pill">offline</span>'}${u.mutedUntil ? ` <span class="pill warn" title="until ${esc(new Date(u.mutedUntil).toLocaleString())}">🔇 timeout</span>` : ''}${u.warnings ? ` <span class="pill warn">⚠️ ${u.warnings}</span>` : ''}</td>
    <td class="dbtns">${u.username === me.username ? '<span class="muted">you</span>' : `${u.online ? `<button type="button" class="small ghost" data-mact="kick" data-u="${esc(u.username)}">Kick</button>` : ''}
      ${u.mutedUntil ? `<button type="button" class="small ghost" data-mact="unmute" data-u="${esc(u.username)}">End timeout</button>` : u.role !== 'admin' && !u.disabled ? `<button type="button" class="small ghost" data-mact="mute" data-u="${esc(u.username)}">Timeout</button>` : ''}
      ${!u.disabled ? `<button type="button" class="small ghost" data-mact="warn" data-u="${esc(u.username)}">Warn</button>` : ''}
      ${u.ban ? `<button type="button" class="small ghost" data-mact="unban" data-u="${esc(u.username)}">Unban</button>` : u.role !== 'admin' ? `<button type="button" class="small danger" data-mact="ban" data-u="${esc(u.username)}">Ban</button>` : ''}
      <button type="button" class="small ghost" data-mod="${esc(u.username)}">Details</button>`}</td></tr>`).join('')}</table>`;
}
async function askMod(action, u) {
  const name = (dashMembers.find(x => x.username === u) || {}).name || u;
  const body = {};
  if (action === 'mute') {
    const m = prompt(`Timeout ${name}: they can read but not post.\nHow long? Type 10m, 1h, 1d or 7d`, '1h'); if (!m) return null;
    const mm = String(m).trim().match(/^(\d+)\s*([mhd])$/i); if (!mm) { alert('Use a number with m, h or d, e.g. 30m, 2h, 1d.'); return null; }
    body.minutes = +mm[1] * { m: 1, h: 60, d: 1440 }[mm[2].toLowerCase()];
  }
  if (['mute', 'ban', 'kick', 'warn'].includes(action)) {
    const r = prompt(action === 'warn' ? `Warning for ${name} (they will see this message):` : `Reason for ${action === 'mute' ? 'the timeout' : action === 'ban' ? 'the ban' : 'kicking'} ${name}${action === 'warn' ? '' : ' (optional)'}:`, '');
    if (r === null) return null;
    if (action === 'warn' && !r.trim()) { alert('A warning needs a reason.'); return null; }
    body.reason = r;
  }
  if (action === 'ban' && !confirm(`Ban ${name}? They are signed out everywhere and cannot sign in until you unban them.`)) return null;
  if (action === 'kick' && !confirm(`Kick ${name}? They are signed out of every device now (they can sign in again).`)) return null;
  return api(`/api/admin/users/${u}`, { action, ...body });
}
async function openModeration(u) {
  try {
    const [info, card] = await Promise.all([api(`/api/admin/users/${u}/moderation`), api(`/api/users/${u}/profile`)]);
    $('#mmTitle').textContent = `🛡️ ${card.display} (@${card.username})`;
    $('#mmBody').innerHTML = `<div class="muted">${info.sessions} active session(s) · ${info.reports} report(s) against · ${info.warnings.length} warning(s)</div>
      ${info.ban ? `<div class="card bad">Banned ${esc(whenStr(info.ban.at))} by @${esc(info.ban.by)}${info.ban.reason ? ': ' + esc(info.ban.reason) : ''}</div>` : ''}
      ${info.mute ? `<div class="card">🔇 Timed out until ${esc(new Date(info.mute.until).toLocaleString())}${info.mute.reason ? ': ' + esc(info.mute.reason) : ''}</div>` : ''}
      <h4>Warnings</h4>${info.warnings.map(w => `<div class="muted">${esc(whenStr(w.at))} by @${esc(w.by)}: ${esc(w.reason)}</div>`).join('') || '<div class="muted">None.</div>'}
      <h4>Recent public messages</h4><div class="audit" style="max-height:200px">${info.recent.map(m => `<div class="mrow"><span class="muted">${esc(whenStr(m.ts))} #${esc(m.channel)}</span> ${esc(m.text)} <button type="button" class="link" data-mdeladmin="${esc(m.channel)}|${esc(m.id)}" data-u="${esc(u)}">delete</button></div>`).join('') || '<div class="muted">No messages.</div>'}</div>
      <h4>Moderation history</h4>${info.actions.map(e => `<div class="muted">${esc(whenStr(e.at))} @${esc(e.user)} ${esc(e.action)} ${esc(e.detail)}</div>`).join('') || '<div class="muted">None.</div>'}`;
    $('#modModal').classList.remove('hidden');
  } catch (e) { toast('Moderation', e.message); }
}
$('#openDash').addEventListener('click', () => openDashboard());
$('#dashClose').addEventListener('click', () => $('#dashModal').classList.add('hidden'));
$('#dashRefresh').addEventListener('click', loadDashboard);
$('#repFilter').addEventListener('change', async () => renderDashReports(await api('/api/admin/reports?status=' + $('#repFilter').value)));
$('#memSearch').addEventListener('input', renderDashMembers);
document.addEventListener('click', async e => {
  const mod = e.target.closest('[data-mod]'); if (mod) return openModeration(mod.dataset.mod);
  const ma = e.target.closest('[data-mact]');
  if (ma) { try { const r = await askMod(ma.dataset.mact, ma.dataset.u); if (r) { toast('Done', `${ma.dataset.mact} @${ma.dataset.u}${r.warnings ? ` (warning #${r.warnings})` : ''}`); loadDashboard(); } } catch (err) { alert(err.message); } return; }
  const md = e.target.closest('[data-mdeladmin]');
  if (md) { const [channel, id] = md.dataset.mdeladmin.split('|'); if (!confirm('Delete this message?')) return; try { await api('/api/admin/messages/delete', { channel, id }); openModeration(md.dataset.u); } catch (err) { alert(err.message); } return; }
  const ra = e.target.closest('[data-ract]');
  if (ra) {
    const id = +ra.closest('[data-rep]').dataset.rep, rep = ($('#dashReportsList')._reps || []).find(x => x.id === id);
    try {
      const a = ra.dataset.ract;
      if (a === 'delete') { if (!confirm('Delete the reported content?')) return; await api('/api/admin/messages/delete', rep.target.kind === 'forum' ? { topicId: rep.target.topicId, replyId: rep.target.replyId, reason: 'report #' + id } : { channel: rep.target.channel, id: rep.target.id, reason: 'report #' + id }); }
      else if (['warn', 'mute', 'ban'].includes(a)) { const r = await askMod(a, rep.author); if (!r) return; await api('/api/admin/reports/' + id, { action: 'resolve', note: a }); }
      else await api('/api/admin/reports/' + id, { action: a });
      loadDashboard();
    } catch (err) { alert(err.message); }
  }
});
socket.on('report:new', r => { beep(); toast(`🚩 New report against ${r.author}`, `${r.reporter}: ${r.reason}`, () => openDashboard()); const b = $('#dashReports'); b.textContent = (+b.textContent || 0) + 1; b.classList.remove('hidden'); });

// ---------- VirusTotal tools (v5.5) ----------
document.addEventListener('click', e => {
  const t = e.target.closest('[data-vt]'); if (!t) return;
  document.querySelectorAll('[data-vt]').forEach(b => b.classList.toggle('active', b === t));
  document.querySelectorAll('[data-vtp]').forEach(p => p.classList.toggle('hidden', p.dataset.vtp !== t.dataset.vt));
  $('#vtPost').closest('label').classList.toggle('hidden', t.dataset.vt === 'lookup');
});
const vtOpts = () => ({ email: $('#vtEmail').checked, post: $('#vtPost').checked, channel: isDmId(current) || !current ? 'security-ops' : current });
function vtShow(r, title) {
  const out = $('#vtResult');
  const extra = [r.postedTo ? `Posted to #${r.postedTo}.` : '', r.emailed ? `Emailed to ${r.emailed}.` : '', r.emailError || ''].filter(Boolean).join(' ');
  if (title === 'email') {
    const x = r.result, cls = x.score >= 60 ? 'bad' : x.score >= 30 ? 'warn' : x.score >= 10 ? 'warn' : 'good';
    const vtc = c => c.result.error ? `<span class="muted">${esc(c.result.error)}</span>` : c.result.notFound ? '<span class="muted">no report</span>' : `<b class="${c.result.stats.malicious ? 'bad' : c.result.stats.suspicious ? 'warn' : 'good'}">${c.result.stats.malicious} malicious</b> · ${c.result.stats.suspicious} suspicious <a href="${esc(c.result.link)}" target="_blank" rel="noopener">report</a>`;
    out.innerHTML = `<div class="card vtres"><div class="vtverdict ${cls}">${esc(x.verdict)} <span>risk ${x.score}/100</span></div>
      <div><b>Subject:</b> ${esc(x.subject || '(none)')}</div><div><b>From:</b> ${esc(x.from || '?')}${x.replyTo ? ` · <b>Reply-To:</b> ${esc(x.replyTo)}` : ''}</div>
      <div class="authrow">${['spf', 'dkim', 'dmarc'].map(k => `<span class="pill ${x.auth[k] === 'pass' ? 'good' : x.auth[k] && /fail/.test(x.auth[k]) ? 'bad' : 'warn'}">${k.toUpperCase()}: ${esc(x.auth[k] || 'none')}</span>`).join(' ')}</div>
      ${x.flags.length ? `<ul class="vtflags">${x.flags.map(f => `<li class="${f.sev}">${esc(f.text)}</li>`).join('')}</ul>` : '<p class="good">No phishing tricks found in the headers or links.</p>'}
      ${x.checks.length ? `<h4>VirusTotal checks</h4>${x.checks.map(c => `<div class="vtc"><span class="muted">${esc(c.kind)}</span> <code>${esc(c.label.slice(0, 70))}</code> ${vtc(c)}</div>`).join('')}` : `<p class="muted">${esc(x.vtError || '')}</p>`}
      ${x.notChecked ? `<p class="muted">${x.notChecked} more item(s) not checked (VirusTotal free limit). Check them in Look up.</p>` : ''}
      <details><summary>${x.urls.length} link(s) · ${x.attachments.length} attachment(s) · ${x.ips.length} sending IP(s)</summary>
        ${x.urls.map(u => `<div><code>${esc(u.slice(0, 140))}</code></div>`).join('')}${x.attachments.map(a => `<div>📎 ${esc(a.name)} <span class="muted">${esc(a.type)} · ${Math.ceil(a.size / 1024)} KB · ${esc(a.sha256.slice(0, 16))}…</span></div>`).join('')}${x.ips.map(ip => `<div>🖧 ${esc(ip)}</div>`).join('')}</details>
      ${extra ? `<p class="muted">${esc(extra)}</p>` : ''}</div>`;
    return;
  }
  out.innerHTML = `<div class="card vtres"><div class="body">${render(r.text)}</div>${extra ? `<p class="muted">${esc(extra)}</p>` : ''}</div>`;
}
async function vtRun(btn, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'Working…';
  $('#vtResult').innerHTML = '<div class="muted">Checking… this can take up to a minute.</div>';
  try { await fn(); } catch (e) { $('#vtResult').innerHTML = `<div class="card bad">${esc(e.message)}</div>`; } finally { btn.disabled = false; btn.textContent = old; }
}
document.addEventListener('submit', e => {
  if (e.target.id === 'vtScanForm') { e.preventDefault(); const b = e.target.querySelector('button'); vtRun(b, async () => vtShow(await api('/api/vt/scan-url', { url: $('#vtScanUrl').value.trim(), ...vtOpts() }))); }
  if (e.target.id === 'vtSenderForm') { e.preventDefault(); const b = e.target.querySelector('button'); vtRun(b, async () => vtShow(await api('/api/vt/email-domain', { email: $('#vtSender').value.trim(), ...vtOpts() }))); }
});
document.addEventListener('click', e => {
  if (e.target.id === 'vtAnalyze') vtRun(e.target, async () => { const raw = $('#vtRaw').value; if (!raw.trim()) throw new Error('Paste the email source or upload a .eml file first.'); vtShow(await api('/api/vt/analyze-email', { raw, ...vtOpts() }), 'email'); });
});
document.addEventListener('change', e => {
  if (e.target.id !== 'vtEml' || !e.target.files[0]) return;
  const f = e.target.files[0];
  if (f.size > 10 * 1024 * 1024) { alert('That file is larger than 10 MB.'); return; }
  const rd = new FileReader();
  rd.onload = () => { $('#vtRaw').value = rd.result; $('#vtAnalyze').click(); };
  rd.readAsText(f, 'latin1');
  e.target.value = '';
});

// private AI chats: the answer is only yours until you share it to the channel
document.addEventListener('click', e => {
  const b = e.target.closest('[data-share]'); if (!b) return;
  b.disabled = true;
  socket.emit('ai:share', { channel: b.dataset.shareCh, id: b.dataset.share }, r => {
    if (r && r.error) { b.disabled = false; return alert(r.error); }
    b.textContent = 'Shared ✓';
  });
});
