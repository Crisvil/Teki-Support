// v5 tests (stages A-E). Uses a mock OpenAI-compatible AI and mock VirusTotal + SMTP + Teams.
const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const ROOT = path.join(__dirname, '..');
const ENV = path.join(ROOT, '.env');
const envBackup = fs.existsSync(ENV) ? fs.readFileSync(ENV) : null;
for (const d of ['data', 'reports', 'uploads', 'backups']) fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });

// ---- mock AI (OpenAI-compatible) ----
const aiCalls = [];
const mockAI = http.createServer((req, res) => {
  let b = ''; req.on('data', c => (b += c)); req.on('end', () => {
    const body = JSON.parse(b); const sys = body.messages[0].content; const last = body.messages.at(-1).content;
    aiCalls.push({ sys, last });
    let content = 'MOCK ANSWER';
    if (sys.includes('extract actionable tasks')) content = '[]';
    else if (sys.includes('handover summary')) content = '**Summary**\n- MCP timeout on client X fixed by raising timeout\n**Open items**\n- Bob to confirm with client';
    else if (sys.includes('knowledge base article')) content = '{"title":"Fix MCP server timeout","problem":"MCP tools time out after 30s","solution":"1. Raise the tool timeout to 120s\\n2. Restart the client","tags":["mcp","timeout"]}';
    else if (sys.includes('triage')) content = '{"priority":"High","category":"Integration","assignee":"breyes","reason":"Production MCP outage"}';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
}).listen(4995);

// ---- mock VirusTotal ----
const mockVT = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.headers['x-apikey'] !== 'vt-key') { res.statusCode = 401; return res.end('{"error":{"message":"Wrong API key"}}'); }
  if (req.url.includes('notfound')) { res.statusCode = 404; return res.end('{"error":{"code":"NotFoundError","message":"not found"}}'); }
  res.end(JSON.stringify({ data: { id: 'x', type: 'domain', attributes: { last_analysis_stats: { malicious: 3, suspicious: 1, harmless: 60, undetected: 20 }, reputation: -12, last_analysis_date: 1763856000, categories: { a: 'phishing' } } } }));
}).listen(4994);

// ---- mock Teams webhook + SMTP ----
const teamsPosts = [];
const mockTeams = http.createServer((req, res) => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => { teamsPosts.push(JSON.parse(b)); res.end('1'); }); }).listen(4993);
const smtpMails = [];
const mockSMTP = net.createServer(sock => {
  let data = false, buf = '';
  sock.write('220 mock ESMTP\r\n');
  sock.on('data', d => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0 || (data && buf.includes('\r\n.\r\n'))) {
      if (data) { const end = buf.indexOf('\r\n.\r\n'); if (end < 0) break; smtpMails.push(buf.slice(0, end)); buf = buf.slice(end + 5); data = false; sock.write('250 OK queued\r\n'); continue; }
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (/^(EHLO|HELO)/i.test(line)) sock.write('250-mock\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (/^AUTH/i.test(line)) sock.write('235 ok\r\n');
      else if (/^DATA/i.test(line)) { data = true; sock.write('354 go\r\n'); }
      else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('250 OK\r\n');
    }
  });
}).listen(4992);

process.env.PORT = '3996';
process.env.ADVISORIES = 'off';
process.env.SLA_CHECK_MS = '300';
process.env.ANN_CHECK_MS = '300';
process.env.REMIND_CHECK_MS = '300';
process.env.VT_BASE_URL = 'http://localhost:4994/api/v3';
for (const k of ['FALLBACK_PROVIDER', 'COMPAT_BASE_URL', 'REPORT_TIME', 'SMTP_HOST', 'TEAMS_WEBHOOK_URL', 'VIRUSTOTAL_API_KEY', 'HTTPS', 'BACKUP_TIME']) delete process.env[k];
const { server } = require('../server');
const { io } = require('socket.io-client');
const URL = 'http://localhost:3996';
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const call = (p, body, token, method) => fetch(URL + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (token || '') }, body: body ? JSON.stringify(body) : undefined });
const J = async r => (await r).json();
function cleanup(code) {
  if (envBackup) fs.writeFileSync(ENV, envBackup); else fs.rmSync(ENV, { force: true });
  for (const d of ['reports', 'uploads', 'backups']) fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });
  server.close(); [mockAI, mockVT, mockTeams, mockSMTP].forEach(s => s.close()); process.exit(code);
}
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1a8b1c90000000049454e44ae426082', 'hex');

(async () => {
  await wait(300);
  const admin = await J(call('/api/register', { username: 'cmarquez', name: 'Cris Marquez', password: 'Teki2026pass' }));
  const bob = await J(call('/api/register', { username: 'breyes', name: 'Bob Reyes', password: 'Passw0rd456' }));
  await call('/api/settings', { values: { FALLBACK_PROVIDER: 'compatible', COMPAT_BASE_URL: 'http://localhost:4995/v1' } }, admin.token);
  const a = io(URL, { auth: { token: admin.token } }), b = io(URL, { auth: { token: bob.token } });
  const aMsgs = [], bMsgs = [], bMentions = [];
  a.on('message', m => aMsgs.push(m)); b.on('message', m => bMsgs.push(m)); b.on('mention', m => bMentions.push(m));
  await wait(300);
  for (const s of [a, b]) await new Promise(r => s.emit('switch', 'general', r));

  // ===== Stage A =====
  let r = await fetch(URL + '/api/upload?channel=general&name=screen%20shot.png', { method: 'POST', headers: { authorization: 'Bearer ' + admin.token, 'content-type': 'application/octet-stream' }, body: PNG });
  const img = await r.json();
  ok(r.ok && img.image && img.type === 'image/png' && img.name === 'screen shot.png', 'upload screenshot (type detected from bytes)');
  r = await fetch(URL + '/api/upload?channel=general&name=evil.html', { method: 'POST', headers: { authorization: 'Bearer ' + admin.token }, body: '<script>alert(1)</script>' });
  const html = await r.json();
  ok(!html.image && html.type === 'application/octet-stream', 'HTML upload is treated as a plain download, never rendered');
  const fr = await fetch(URL + `/api/files/${html.id}?token=${admin.token}`);
  ok(/attachment/.test(fr.headers.get('content-disposition')) && fr.headers.get('x-content-type-options') === 'nosniff', 'non-image files download as attachments');
  ok((await fetch(URL + `/api/files/${img.id}`)).status === 401, 'files need sign-in');
  a.emit('message', { channel: 'general', text: 'Error screenshot attached, @breyes can you check?', fileIds: [img.id] });
  await wait(300);
  const withFile = bMsgs.find(m => m.files && m.files[0].id === img.id);
  ok(withFile && withFile.mentions.includes('breyes'), 'message with attachment delivered');
  ok(bMentions.length === 1 && bMentions[0].from === 'Cris Marquez', '@mention alert sent to Bob only');
  b.emit('message', { channel: 'general', text: 'Looking at it now', fileIds: [img.id] });
  await wait(200);
  ok(!bMsgs.find(m => m.text === 'Looking at it now').files, 'cannot attach someone else\'s upload');
  b.emit('message', { channel: 'general', text: 'Raised the MCP timeout to 120s, fixed', parentId: withFile.id });
  await wait(300);
  const reply = aMsgs.find(m => m.parentId === withFile.id);
  ok(reply && reply.text.includes('120s'), 'thread reply linked to its parent');
  b.emit('message', { channel: 'general', text: '@claude anything else to check?', parentId: withFile.id });
  await wait(500);
  ok(bMsgs.some(m => m.kind === 'agent' && m.parentId === withFile.id && m.privateTo === 'breyes'), 'agent answers inside the thread when mentioned (private to the asker)');
  ok(!aMsgs.some(m => m.kind === 'agent' && m.parentId === withFile.id) && !aMsgs.some(m => m.text === '@claude anything else to check?'), 'other members do not see the private AI chat');
  let sr = await J(call('/api/search?q=mcp%20timeout', null, bob.token));
  ok(sr.messages.some(m => m.id === reply.id), 'search finds the thread reply');
  sr = await J(call('/api/search?q=screen%20shot', null, bob.token));
  ok(sr.messages.some(m => m.id === withFile.id), 'search finds messages by attachment name');

  globalThis.T = { admin, bob, a, b, aMsgs, bMsgs, bMentions, ok, wait, call, J, URL, aiCalls, teamsPosts, smtpMails, cleanup, ROOT };
  for (const stage of ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']) {
    const f = path.join(__dirname, `v5-stage-${stage}.js`);
    if (fs.existsSync(f)) await require(f)();
  }
  a.close(); b.close();
  console.log('All v5 tests passed.');
  cleanup(0);
})().catch(e => { console.error(e); cleanup(1); });
