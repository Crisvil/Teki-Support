// v5.6: private tasks, forgot password, VirusTotal tab, private AI chats (+ share), Grok, SuperAGI and TEKI Manager
const fs = require('fs');
const path = require('path');

module.exports = async () => {
  const { admin, a, aMsgs, ok, wait, call, J, URL, smtpMails, ROOT } = globalThis.T;
  const { io } = require('socket.io-client');
  const codeFrom = mail => (mail.match(/\b(\d{6})\b/) || [])[1];
  const lastMailTo = addr => [...smtpMails].reverse().find(m => m.toLowerCase().includes(addr));
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

  // ===== 1. forgot password
  let r = await J(call('/api/password/forgot', { identifier: 'nobody-here' }));
  ok(r.ok && /verified email/.test(r.message), 'forgot password gives the same answer for unknown accounts');
  const before = smtpMails.length;
  r = await J(call('/api/password/forgot', { identifier: 'bobby@example.com' }));
  ok(r.ok, 'forgot password accepted for a verified email');
  await wait(300);
  ok(smtpMails.length === before + 1 && /reset/i.test(lastMailTo('bobby@example.com') || ''), 'reset code emailed to the account');
  const code = codeFrom(lastMailTo('bobby@example.com'));
  r = await call('/api/password/reset', { identifier: 'bobby', code: '000000', password: 'Newpass2026x' }, null);
  ok(r.status === 400, 'wrong reset code refused');
  r = await J(call('/api/password/reset', { identifier: 'bobby', code, password: 'weak' }));
  ok(r.error && /8 characters/.test(r.error), 'new password must be strong');
  r = await J(call('/api/password/reset', { identifier: 'bobby', code, password: 'Newpass2026x' }));
  ok(r.ok, 'password reset with the emailed code');
  ok((await call('/api/login', { username: 'bobby', password: 'Passw0rd456' })).status === 400, 'old password no longer works');
  const lg = await J(call('/api/login', { username: 'bobby', password: 'Newpass2026x' }));
  ok(lg.needCode || lg.token, 'new password is accepted (2-step sign-in still asks for its code)');

  // ===== 2. VirusTotal is its own tab; task form has no member list
  ok(/data-tab="virustotal"/.test(html) && /id="tab-virustotal"/.test(html), 'VirusTotal is a tab in the right pane');
  ok(/function renderVirusTotal\(\)/.test(js) && /tab-virustotal'\)\.innerHTML = `<h3>🔬 VirusTotal/.test(js), 'VirusTotal tools render in their own tab');
  ok(!/id="tAssignee"/.test(html) && /id="tDesc"/.test(html) && /id="tGoal"/.test(html) && /id="tRec"/.test(html), 'task form: no member list; description, target and recommendation');

  // ===== 3. private AI chats
  async function member(username, name) {
    const reg = await J(call('/api/register', { username, name, email: `${username}@example.com`, password: 'Member2026x' }));
    await J(call('/api/verify/confirm', { code: codeFrom(lastMailTo(`${username}@example.com`)) }, reg.token));
    const s = io(URL, { auth: { token: reg.token } });
    const got = { msgs: [] };
    s.on('message', m => got.msgs.push(m));
    await wait(300);
    return { token: reg.token, s, got };
  }
  const jun = await member('jun', 'Jun Santos');
  await new Promise(res => jun.s.emit('switch', 'openai-chatgpt', res));
  jun.s.emit('message', { channel: 'openai-chatgpt', text: 'Private question: how do I rotate the VPN certificate?' });
  await wait(900);
  const junAnswer = jun.got.msgs.find(m => m.channel === 'openai-chatgpt' && m.kind === 'agent' && m.privateTo === 'jun');
  ok(junAnswer, 'AI answer comes back privately to the member who asked');
  ok(!aMsgs.some(m => m.text && m.text.includes('Private question: how do I rotate')) && !aMsgs.some(m => junAnswer && m.id === junAnswer.id),
    'other members cannot see the private AI chat');
  let r2 = await new Promise(res => a.emit('ai:share', { channel: 'openai-chatgpt', id: junAnswer && junAnswer.id }, res));
  ok(r2.error, "other members cannot share someone else's AI answer");
  await new Promise(res => a.emit('switch', 'openai-chatgpt', res));
  r2 = await new Promise(res => jun.s.emit('ai:share', { channel: 'openai-chatgpt', id: junAnswer.id }, res));
  ok(r2.ok, 'member can share their AI answer to the channel');
  await wait(300);
  ok(aMsgs.some(m => m.kind === 'agent' && /Shared to the channel by Jun Santos/.test(m.text)), 'shared answer is posted to the channel for everyone');

  // ===== 4. Grok (xAI) over its OpenAI-compatible API
  await call('/api/settings', { values: { XAI_API_KEY: 'xai-test-key', XAI_BASE_URL: 'http://localhost:4995/v1' } }, admin.token);
  await new Promise(res => jun.s.emit('switch', 'xai-grok', res));
  jun.s.emit('message', { channel: 'xai-grok', text: 'What is trending about CVE-2026 today?' });
  await wait(900);
  ok(jun.got.msgs.some(m => m.channel === 'xai-grok' && m.user === 'Grok' && m.kind === 'agent' && m.privateTo === 'jun'), 'Grok answers privately through xAI');
  ok(!aMsgs.some(m => m.channel === 'xai-grok'), 'Grok answers are not shown to other members');

  // ===== 5. TEKI Manager recommends priorities from the member's own tasks
  jun.s.emit('task:add', { title: 'Fix Wi-Fi AP in 3F', priority: 'Urgent', channel: 'general' });
  await wait(300);
  await new Promise(res => jun.s.emit('switch', 'teki-manager', res));
  jun.s.emit('message', { channel: 'teki-manager', text: 'what should I do first?' });
  await wait(600);
  const mgr = jun.got.msgs.find(m => m.channel === 'teki-manager' && m.user === 'TEKI Manager' && m.privateTo === 'jun');
  ok(mgr && /Fix Wi-Fi AP in 3F/.test(mgr.text) && /Urgent/.test(mgr.text), 'TEKI Manager recommends the urgent task from private tasks');
  ok(!aMsgs.some(m => m.channel === 'teki-manager'), 'TEKI Manager advice stays private');

  // ===== 6. agents list includes the new vendors
  r = await J(call('/api/state', null, jun.token));
  ok(['Grok', 'SuperAGI', 'TEKI Manager'].every(n => (r.agents || []).some(x => x.name === n)), 'Grok, SuperAGI and TEKI Manager appear in Agents');
  jun.s.close();
};
