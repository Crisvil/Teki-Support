// Smoke test: accounts, live chat, tickets, secret redaction, AI agents (mock provider), reports.
const http = require('http');
const fs = require('fs');
const path = require('path');

// mock OpenAI-compatible AI endpoint
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const b = JSON.parse(body);
    const last = b.messages.at(-1).content;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: `MOCK ANSWER to: ${last.split('\n').at(-1)}` } }] }));
  });
}).listen(4999);

process.env.PORT = '3999';
process.env.ADVISORIES = 'off';
process.env.FALLBACK_PROVIDER = 'compatible';
process.env.COMPAT_BASE_URL = 'http://localhost:4999/v1';
process.env.COMPAT_MODEL = 'mock-model';
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) process.env[k] = '';
fs.rmSync(path.join(__dirname, '..', 'data'), { recursive: true, force: true });

const { server } = require('../server');
const { io } = require('socket.io-client');
const URL = 'http://localhost:3999';
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const post = (p, body, token) => fetch(URL + p, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (token || '') }, body: JSON.stringify(body) });

(async () => {
  await wait(300);
  // ---- accounts
  let r = await post('/api/register', { username: 'a', name: 'Al', password: 'x' });
  assert(r.status === 400, 'register rejects bad input');
  r = await post('/api/register', { username: 'ASantos', name: 'Alice Santos', password: 'Passw0rd123' });
  const alice = await r.json();
  assert(r.ok && alice.token && alice.user.username === 'asantos', 'register with username only, no email (lower-cased)');
  r = await post('/api/register', { username: 'asantos', name: 'Alice Again', password: 'Passw0rd123' });
  assert(r.status === 400, 'duplicate username rejected');
  r = await post('/api/login', { username: 'asantos', password: 'wrongpass1' });
  assert(r.status === 400, 'wrong password rejected');
  r = await post('/api/register', { username: 'breyes', name: 'Bob Reyes', email: 'bob@teki.ph', password: 'Passw0rd456' });
  const bob = await r.json();
  r = await post('/api/login', { username: 'breyes', password: 'Passw0rd456' });
  assert(r.ok, 'login with username works');
  assert((await fetch(URL + '/api/state')).status === 401, 'API needs sign-in');
  const db = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'auth.json'), 'utf8'));
  assert(!JSON.stringify(db).includes('Passw0rd123'), 'password stored hashed, not plain');

  const bad = io(URL, { auth: { token: 'nope' } });
  const rejected = await new Promise(res => bad.on('connect_error', e => res(e.message)));
  assert(rejected === 'unauthorized', 'socket rejects invalid token');
  bad.close();

  // ---- chat
  const a = io(URL, { auth: { token: alice.token } }), b = io(URL, { auth: { token: bob.token } });
  const got = [];
  b.on('message', m => got.push(m));
  await wait(300);
  await new Promise(res => a.emit('switch', 'anthropic-claude', res));
  await new Promise(res => b.emit('switch', 'anthropic-claude', res));

  const aGot = []; a.on('message', m => aGot.push(m));
  a.emit('message', { channel: 'anthropic-claude', text: 'MCP server not connecting for client X' });
  await wait(500);
  // v5.6: messages sent to an AI agent channel are private to the member who asked, so Bob does not get them
  assert(!got.some(m => m.user === 'Alice Santos' && m.text.includes('MCP server')), 'AI chat in an agent channel is private to the asker');
  const ans = aGot.find(m => m.kind === 'agent');
  assert(ans && ans.text.includes('MOCK ANSWER') && ans.user.startsWith('Claude'), `vendor agent auto-replied as "${ans && ans.user}"`);

  got.length = 0;
  await new Promise(res => b.emit('switch', 'general', res));
  await new Promise(res => a.emit('switch', 'general', res));
  b.emit('message', { channel: 'general', text: 'hello team' });
  await wait(400);
  assert(!got.some(m => m.kind === 'agent'), 'no agent reply in #general without mention');
  b.emit('message', { channel: 'general', text: '@chatgpt what is an assistant thread?' });
  await wait(500);
  assert(got.some(m => m.kind === 'agent' && m.user.startsWith('ChatGPT')), '@chatgpt mention works in #general');

  a.emit('message', { channel: 'general', text: 'key is sk-ant-api03-abcdefghijklmnop' });
  await wait(200);
  assert(got.some(m => m.text.includes('[REDACTED]')) && got.some(m => m.text.startsWith('Warning')), 'secret redacted + warning');

  a.emit('message', { channel: 'general', text: '/ticket Client X MCP connection' });
  await wait(200);
  let s = await (await fetch(URL + '/api/state', { headers: { authorization: 'Bearer ' + alice.token } })).json();
  assert(s.tickets.length === 1 && s.users.find(u => u.username === 'asantos').status === 'On ticket', 'ticket opened, status On ticket');
  assert(s.agents.length === 10 && s.agents.filter(x => x.provider !== 'teki').every(x => x.state === 'fallback'), 'agent status list (fallback; TEKI Manager built in)');

  b.emit('message', { channel: 'general', text: '/assign 1 breyes' });
  b.emit('message', { channel: 'general', text: '/close 1 fixed config path' });
  b.emit('status', 'Researching');
  await wait(300);
  s = await (await fetch(URL + '/api/state', { headers: { authorization: 'Bearer ' + bob.token } })).json();
  assert(s.tickets[0].assignee === 'Bob Reyes' && s.tickets[0].status === 'Closed', 'assign by username + close');
  assert(s.users.find(u => u.username === 'breyes').status === 'Researching', 'status change');

  const docx = await fetch(`${URL}/api/report?format=docx&token=${alice.token}`);
  const dbuf = Buffer.from(await docx.arrayBuffer());
  assert(docx.ok && dbuf.slice(0, 2).toString() === 'PK', `docx report (${dbuf.length} bytes)`);
  const pdf = await fetch(`${URL}/api/report?format=pdf&token=${alice.token}`);
  const pbuf = Buffer.from(await pdf.arrayBuffer());
  assert(pdf.ok && pbuf.slice(0, 4).toString() === '%PDF', `pdf report (${pbuf.length} bytes)`);
  assert((await fetch(`${URL}/api/report?format=pdf`)).status === 401, 'report needs sign-in');

  a.close(); b.close();
  await wait(300);
  s = await (await fetch(URL + '/api/state', { headers: { authorization: 'Bearer ' + bob.token } })).json();
  assert(s.users.every(u => u.status === 'Offline'), 'disconnect sets Offline');
  console.log('All smoke tests passed.');
  server.close(); mock.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
