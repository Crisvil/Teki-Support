// v4 tests: admin role, in-app key settings + agent test, themes, tasks (manual, /task, AI extract), task PDF report, Spotify status.
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ENV = path.join(ROOT, '.env');
const envBackup = fs.existsSync(ENV) ? fs.readFileSync(ENV) : null;
fs.rmSync(path.join(ROOT, 'data'), { recursive: true, force: true });
fs.rmSync(path.join(ROOT, 'reports'), { recursive: true, force: true });

// mock OpenAI-compatible endpoint: returns tasks JSON for extraction prompts, else a test reply
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', c => (b += c)); req.on('end', () => {
    const body = JSON.parse(b);
    const sys = body.messages[0].content;
    const content = sys.includes('extract actionable tasks')
      ? 'Here you go:\n[{"title":"Renew SSL certificate for client X","assignee":"breyes","due":"2026-12-01","priority":"High"},{"title":"Send MCP config to vendor","assignee":null,"due":null,"priority":"Normal"}]'
      : 'TEKI test OK';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
}).listen(4996);

process.env.PORT = '3997';
process.env.ADVISORIES = 'off';
for (const k of ['FALLBACK_PROVIDER', 'COMPAT_BASE_URL', 'ANTHROPIC_API_KEY', 'REPORT_TIME', 'SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET']) delete process.env[k];
const { server } = require('../server');
const { io } = require('socket.io-client');
const URL = 'http://localhost:3997';
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const call = (p, body, token, method) => fetch(URL + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (token || '') }, body: body ? JSON.stringify(body) : undefined });
function cleanup(code) {
  if (envBackup) fs.writeFileSync(ENV, envBackup); else fs.rmSync(ENV, { force: true });
  fs.rmSync(path.join(ROOT, 'reports'), { recursive: true, force: true });
  server.close(); mock.close(); process.exit(code);
}

(async () => {
  await wait(300);
  const admin = await (await call('/api/register', { username: 'cmarquez', name: 'Cris Marquez', password: 'Teki2026pass' })).json();
  const bob = await (await call('/api/register', { username: 'breyes', name: 'Bob Reyes', password: 'Passw0rd456' })).json();
  ok(admin.user.role === 'admin' && bob.user.role === 'member', 'first account is admin, next is member');
  ok((await call('/api/settings', null, bob.token)).status === 403, 'members cannot open settings');

  // themes
  ok((await call('/api/me/theme', { theme: 'skyblue' }, bob.token)).ok, 'save theme');
  ok((await (await call('/api/me', null, bob.token)).json()).user.theme === 'skyblue', 'theme remembered on account');
  ok((await call('/api/me/theme', { theme: 'purple' }, bob.token)).status === 400, 'unknown theme rejected');

  // connect keys in-app (fallback to mock compatible endpoint) and test
  let r = await (await call('/api/agents/anthropic-claude/test', {}, admin.token)).json();
  ok(!r.ok && /Not connected/.test(r.error), 'test says not connected before keys');
  r = await (await call('/api/settings', { values: { FALLBACK_PROVIDER: 'compatible', COMPAT_BASE_URL: 'http://localhost:4996/v1', COMPAT_API_KEY: 'secret-123', ANTHROPIC_API_KEY: '' } }, admin.token)).json();
  ok(r.ok && fs.readFileSync(ENV, 'utf8').includes('COMPAT_BASE_URL=http://localhost:4996/v1'), 'settings saved to .env');
  ok(!JSON.stringify(r.view).includes('secret-123') && r.view.fallback.fields.find(f => f.key === 'COMPAT_API_KEY').set, 'secret never sent back, shown as saved');
  r = await (await call('/api/agents/anthropic-claude/test', {}, admin.token)).json();
  ok(r.ok && r.reply === 'TEKI test OK', 'agent test works right after saving (no restart)');
  let s = await (await call('/api/state', null, admin.token)).json();
  ok(s.agents.filter(a => a.provider !== 'teki').every(a => a.state === 'fallback'), 'all AI vendor agents answering via fallback (TEKI Manager is built in)');
  await call('/api/settings', { values: { COMPAT_API_KEY: '' } }, admin.token);
  ok(fs.readFileSync(ENV, 'utf8').includes('COMPAT_API_KEY=secret-123'), 'blank secret keeps the saved value');

  // tasks
  const a = io(URL, { auth: { token: admin.token } }), b = io(URL, { auth: { token: bob.token } });
  const got = []; a.on('message', m => got.push(m));
  await wait(300);
  await new Promise(res => a.emit('switch', 'general', res));
  await new Promise(res => b.emit('switch', 'general', res));
  a.emit('message', { channel: 'general', text: '/task Update Bedrock model access @breyes due:2026-11-20 !high' });
  b.emit('task:add', { title: 'Check Wazuh alerts', assignee: 'cmarquez', due: '2099-01-01', priority: 'Low', channel: 'security-ops' });
  await wait(300);
  const mine = await (await call('/api/tasks', null, admin.token)).json(); // v5.6: tasks are private to their creator
  const t1 = mine.find(t => t.title === 'Update Bedrock model access');
  ok(t1 && t1.createdBy === 'cmarquez' && t1.due === '2026-11-20' && t1.priority === 'High', '/task sets due and priority (private to its creator)');
  const bobTasks = await (await call('/api/tasks', null, bob.token)).json();
  ok(bobTasks.find(t => t.title === 'Check Wazuh alerts' && t.channel === 'security-ops'), 'task added from Tasks tab (visible to its creator)');
  a.emit('message', { channel: 'general', text: '/task Plain task with no owner' }); await wait(200);
  ok((await (await call('/api/tasks', null, admin.token)).json()).some(t => t.title === 'Plain task with no owner'), 'task without @user is still created for its author');
  b.emit('message', { channel: 'general', text: 'We need to renew the SSL cert for client X, Bob please handle it by Dec 1' });
  await wait(200);
  a.emit('task:extract', 'general');
  await wait(600);
  s = await (await call('/api/state', null, admin.token)).json();
  const mineNow = await (await call('/api/tasks', null, admin.token)).json();
  const ai = mineNow.filter(t => t.source === 'ai');
  ok(ai.length === 2 && ai[0].createdBy === 'cmarquez' && ai[0].priority === 'High', 'AI extraction creates private tasks for the member who ran it');
  ok(got.some(m => /Added 2 action items to your private task list/.test(m.text)), 'bot announced extracted tasks (privately to the member who ran it)');
  a.emit('message', { channel: 'general', text: `/done ${t1.id}` });
  await wait(200);
  const afterDone = await (await call('/api/tasks', null, admin.token)).json();
  ok(afterDone.find(t => t.id === t1.id).status === 'Done', '/done marks task done');
  b.emit('task:delete', t1.id); await wait(150);
  ok((await (await call('/api/tasks', null, admin.token)).json()).some(t => t.id === t1.id), 'member cannot delete someone else\'s task');

  // task report PDF
  r = await (await call('/api/reports/tasks', {}, bob.token)).json();
  ok(/^teki-task-report-.*\.pdf$/.test(r.file), 'task report created: ' + r.file);
  const pdf = await call('/api/reports/file/' + r.file + '?token=' + bob.token);
  const buf = Buffer.from(await pdf.arrayBuffer());
  ok(pdf.ok && buf.slice(0, 4).toString() === '%PDF' && buf.length > 1500, `PDF downloads (${buf.length} bytes)`);
  if (process.env.SAVE_REPORT) fs.writeFileSync(process.env.SAVE_REPORT, buf);
  ok((await call('/api/reports/file/' + r.file)).status === 401, 'report download needs sign-in');
  ok((await call('/api/reports/file/..%2F.env?token=' + bob.token)).status === 404, 'path tricks blocked');
  const list = await (await call('/api/reports', null, bob.token)).json();
  ok(list.length === 1, 'reports listed');
  a.emit('message', { channel: 'general', text: '/report' }); await wait(1200);
  ok(got.some(m => /Task report created/.test(m.text)), '/report command creates a PDF');

  // spotify
  const st = await (await call('/api/spotify/status', null, bob.token)).json();
  ok(st.configured === false && st.connected === false, 'spotify status: not configured yet');
  ok((await call('/api/spotify/login?token=' + bob.token)).status === 400, 'spotify login explains setup needed');
  await call('/api/settings', { values: { SPOTIFY_CLIENT_ID: 'abc123', SPOTIFY_CLIENT_SECRET: 'shh' } }, admin.token);
  const lr = await fetch(URL + '/api/spotify/login?token=' + bob.token, { redirect: 'manual' });
  const loc = lr.headers.get('location') || '';
  ok(lr.status === 302 && loc.startsWith('https://accounts.spotify.com/authorize') && loc.includes('client_id=abc123') && loc.includes('streaming'), 'spotify sign-in redirects to Spotify with right scopes');
  ok(decodeURIComponent(loc).includes('redirect_uri=http://127.0.0.1:3997/api/spotify/callback'), 'redirect URI uses 127.0.0.1');
  const cb = await fetch(URL + '/api/spotify/callback?code=x&state=bogus', { redirect: 'manual' });
  ok(cb.status === 400, 'callback rejects unknown state');

  a.close(); b.close();
  console.log('All v4 tests passed.');
  cleanup(0);
})().catch(e => { console.error(e); cleanup(1); });
