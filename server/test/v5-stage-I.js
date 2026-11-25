// v5.5: profiles, forum (lobby + topics), reports & moderation (kick/ban/timeout/warn/delete), dashboard, VirusTotal tools
const http = require('http');

module.exports = async () => {
  const { admin, a, ok, wait, call, J, URL, smtpMails } = globalThis.T;
  const { io } = require('socket.io-client');
  const codeFrom = mail => (mail.match(/\b(\d{6})\b/) || [])[1];
  const lastMailTo = addr => [...smtpMails].reverse().find(m => m.toLowerCase().includes(addr));
  async function member(username, name) {
    const r = await J(call('/api/register', { username, name, email: `${username}@example.com`, password: 'Member2026x' }));
    await J(call('/api/verify/confirm', { code: codeFrom(lastMailTo(`${username}@example.com`)) }, r.token));
    const s = io(URL, { auth: { token: r.token } });
    const got = { msgs: [], mod: [], refresh: [], deleted: [], forum: [], mention: [] };
    s.on('message', m => got.msgs.push(m)); s.on('moderation', m => got.mod.push(m)); s.on('refresh', m => got.refresh.push(m));
    s.on('message:deleted', m => got.deleted.push(m)); s.on('forum:update', m => got.forum.push(m)); s.on('mention', m => got.mention.push(m));
    await wait(300);
    return { token: r.token, s, got, username };
  }
  const troll = await member('troll', 'Trouble Maker');
  const helper = await member('helper', 'Helpful Hana');
  const adminEv = { reports: [], deleted: [] };
  a.on('report:new', r => adminEv.reports.push(r)); a.on('message:deleted', d => adminEv.deleted.push(d));

  // ===== 1. profiles
  let r = await call('/api/me/profile-info', { links: { linkedin: 'javascript:alert(1)' } }, helper.token);
  ok(r.status === 400 && /https/.test((await r.json()).error), 'profile links must be https');
  r = await call('/api/me/profile-info', { bio: 'x'.repeat(301) }, helper.token);
  ok(r.status === 400, 'bio limited to 300 characters');
  r = await J(call('/api/me/profile-info', { title: 'Network Engineer', bio: 'FortiGate and Cisco person.\nAsk me about VPNs.', skills: 'Fortinet, Cisco, Fortinet, Linux', certs: ['NSE4', 'CCNA'],
    phone: '+63 917 123 4567', location: 'Cebu City', hours: 'Mon-Fri 8-5', timezone: 'Asia/Manila', links: { linkedin: 'https://www.linkedin.com/in/hana', github: '', website: 'https://hana.dev' } }, helper.token));
  ok(r.user.profile.title === 'Network Engineer' && r.user.profile.skills.length === 3 && r.user.profile.certs[1] === 'CCNA', 'profile saved (duplicates removed)');
  r = await J(call('/api/users/helper/profile', null, admin.token));
  ok(r.profile.bio.includes('VPNs') && r.profile.links.website === 'https://hana.dev' && r.online === true && r.stats, 'teammates see the profile card');
  let st = await J(call('/api/state', null, admin.token));
  ok(st.users.find(u => u.username === 'helper').title === 'Network Engineer', 'job title shown in the member list');

  // ===== 2. forum lobby + topics
  await new Promise(res => a.emit('switch', 'lobby', res));
  await new Promise(res => helper.s.emit('switch', 'lobby', res));
  helper.s.emit('message', { channel: 'lobby', text: 'Hello everyone 👋 :fire:' }); await wait(300);
  const cfg = await J(call('/api/config', null, admin.token));
  ok(cfg.categories.find(c => c.id === 'forum').hidden && T_msgs(a).some(m => m.channel === 'lobby' && m.text.startsWith('Hello everyone')), 'lobby is a live chat for all members (hidden from channel list)');
  r = await call('/api/forum', { title: 'Hi', body: 'x' }, helper.token);
  ok(r.status === 400, 'topic needs a proper title');
  const topic = await J(call('/api/forum', { title: 'FortiGate HA firmware upgrade order?', body: 'Do you upgrade the secondary first? @cmarquez what do you do?' }, helper.token));
  ok(topic.id && topic.by === 'helper', 'topic created');
  await wait(200);
  r = await J(call('/api/forum/' + topic.id + '/replies', { text: 'Secondary first, then fail over. 👍' }, admin.token));
  ok(r.id === 1, 'reply posted');
  await wait(200);
  ok(helper.got.mention.some(m => m.topicId === topic.id && /replied to your topic/.test(m.text)), 'topic author is alerted about replies');
  ok(helper.got.forum.some(f => f.id === topic.id && f.kind === 'reply'), 'everyone gets live forum updates');
  await J(call(`/api/forum/${topic.id}/react`, { emoji: '🔥' }, troll.token));
  let list = await J(call('/api/forum', null, helper.token));
  ok(list[0].id === topic.id && list[0].replies === 1 && list[0].reactions['🔥'].length === 1, 'topic list shows replies and reactions');
  ok((await call('/api/forum/' + topic.id, { pinned: true }, helper.token)).status === 403, 'members cannot pin');
  await J(call('/api/forum/' + topic.id, { pinned: true, locked: true }, admin.token));
  ok((await call(`/api/forum/${topic.id}/replies`, { text: 'me too' }, troll.token)).status === 400, 'locked topic: members cannot reply');
  ok((await call(`/api/forum/${topic.id}/replies`, { text: 'Locking this, answered.' }, admin.token)).ok, 'admins can still reply to a locked topic');
  await J(call('/api/forum/' + topic.id, { locked: false }, admin.token));
  ok((await call(`/api/forum/${topic.id}/replies/1`, null, troll.token, 'DELETE')).status === 403, 'cannot delete someone else\'s reply');
  list = await J(call('/api/forum?q=secondary', null, helper.token));
  ok(list.length === 1, 'forum search looks inside replies');

  // ===== 3. reports
  await new Promise(res => troll.s.emit('switch', 'general', res));
  await new Promise(res => helper.s.emit('switch', 'general', res));
  await new Promise(res => a.emit('switch', 'general', res));
  troll.s.emit('message', { channel: 'general', text: 'BUY CHEAP STUFF NOW spam spam' }); await wait(300);
  const spam = T_msgs(a).find(m => m.text.startsWith('BUY CHEAP'));
  r = await call('/api/reports', { channel: 'general', id: spam.id, reason: '' }, helper.token);
  ok(r.status === 400, 'report needs a reason');
  ok((await call('/api/reports', { channel: 'general', id: spam.id, reason: 'spam' }, troll.token)).status === 400, 'cannot report your own message');
  const rep = await new Promise(res => helper.s.emit('report', { channel: 'general', id: spam.id, reason: 'Spam advertising' }, res));
  ok(rep.ok && rep.id, 'member reports a message');
  ok((await call('/api/reports', { channel: 'general', id: spam.id, reason: 'again' }, helper.token)).status === 400, 'no duplicate reports');
  await wait(200);
  ok(adminEv.reports.some(x => x.author === 'troll' && /Spam/.test(x.reason)), 'admins get a live report alert');
  ok((await call('/api/admin/reports', null, helper.token)).status === 403, 'members cannot see reports');
  let reps = await J(call('/api/admin/reports', null, admin.token));
  ok(reps.length === 1 && reps[0].authorName === 'Trouble Maker' && reps[0].text.includes('BUY CHEAP'), 'report queue shows the content and who reported it');
  const frep = await J(call('/api/reports', { kind: 'forum', topicId: topic.id, replyId: 1, reason: 'test forum report' }, helper.token));
  ok(frep.ok, 'forum replies can be reported too');
  await J(call('/api/admin/reports/' + frep.id, { action: 'dismiss', note: 'fine' }, admin.token));

  // ===== 4. moderation: warn, timeout, delete, kick, ban
  r = await J(call('/api/admin/users/troll', { action: 'warn', reason: 'No advertising in #general please.' }, admin.token));
  await wait(200);
  ok(r.warnings === 1 && troll.got.mod.some(m => m.type === 'warn' && /advertising/.test(m.warnings[0].reason)), 'warning delivered to the member right away');
  ok((await call('/api/admin/users/troll', { action: 'warn', reason: '' }, admin.token)).status === 400, 'warning needs a reason');
  r = await J(call('/api/admin/users/troll', { action: 'mute', minutes: 10, reason: 'cool down' }, admin.token));
  await wait(200);
  ok(r.until && troll.got.mod.some(m => m.type === 'mute'), 'timeout applied and member told');
  troll.got.msgs.length = 0;
  troll.s.emit('message', { channel: 'general', text: 'still spamming' }); await wait(300);
  ok(troll.got.msgs.some(m => m.user === 'TEKI Bot' && /timed out/.test(m.text)) && !T_msgs(a).some(m => m.text === 'still spamming'), 'timed-out member cannot post (can still read)');
  ok((await call('/api/forum', { title: 'Spam topic here', body: 'spam' }, troll.token)).status === 400, 'timed-out member cannot post in the forum');
  st = await J(call('/api/state', null, admin.token));
  ok(st.users.find(u => u.username === 'troll').muted, 'member list shows the timeout');
  await J(call('/api/admin/users/troll', { action: 'unmute' }, admin.token));
  troll.s.emit('message', { channel: 'general', text: 'sorry everyone' }); await wait(300);
  ok(T_msgs(a).some(m => m.text === 'sorry everyone'), 'after the timeout ends they can post again');
  const sorry = T_msgs(a).find(m => m.text === 'sorry everyone');
  r = await new Promise(res => helper.s.emit('message:delete', { channel: 'general', id: sorry.id }, res));
  ok(r.error, 'members cannot delete other people\'s messages');
  r = await J(call('/api/admin/messages/delete', { channel: 'general', id: spam.id, reason: 'spam' }, admin.token));
  await wait(200);
  ok(r.ok && helper.got.deleted.some(d => d.ids.includes(spam.id)), 'admin deletes a message; it disappears for everyone');
  reps = await J(call('/api/admin/reports?status=resolved', null, admin.token));
  ok(reps.some(x => x.id === rep.id && x.resolution === 'message deleted'), 'deleting reported content resolves the report');
  r = await new Promise(res => troll.s.emit('message:delete', { channel: 'general', id: sorry.id }, res));
  ok(r.ok, 'members can delete their own messages');
  const info = await J(call('/api/admin/users/troll/moderation', null, admin.token));
  ok(info.warnings.length === 1 && info.actions.some(x => x.action === 'mod.timeout') && info.reports === 1, 'member moderation history');
  ok((await call('/api/admin/users/cmarquez', { action: 'ban' }, admin.token)).status === 400, 'admin cannot ban themself');
  r = await J(call('/api/admin/users/troll', { action: 'kick', reason: 'take a break' }, admin.token));
  await wait(300);
  ok(r.ok && troll.got.refresh.some(x => /removed from TEKI SUPPORT/.test(x)), 'kick signs the member out with a message');
  ok((await call('/api/me', null, troll.token)).status === 401, 'kicked session no longer works');
  const login = await J(call('/api/login', { username: 'troll', password: 'Member2026x' }));
  ok(login.token, 'kicked member can sign in again');
  const t2 = io(URL, { auth: { token: login.token } }); const t2ref = []; t2.on('refresh', x => t2ref.push(x)); await wait(300);
  await J(call('/api/admin/users/troll', { action: 'ban', reason: 'Repeated spam' }, admin.token));
  await wait(300);
  ok(t2ref.some(x => /banned/.test(x)), 'ban signs them out immediately');
  r = await call('/api/login', { username: 'troll', password: 'Member2026x' });
  ok(r.status === 400 && /banned: Repeated spam/.test((await r.json()).error), 'banned member cannot sign in and sees the reason');
  let d = await J(call('/api/admin/dashboard', null, admin.token));
  ok(d.members.banned === 1 && d.members.total >= 4 && d.activity.forumTopics === 1 && d.moderation.some(e => e.action === 'mod.ban') && d.storage.dataMB >= 0, 'dashboard shows members, activity, storage and moderation log');
  ok((await call('/api/admin/dashboard', null, helper.token)).status === 403, 'dashboard is admin-only');
  await J(call('/api/admin/users/troll', { action: 'unban' }, admin.token));
  ok((await call('/api/login', { username: 'troll', password: 'Member2026x' })).ok, 'unban lets them sign in again');
  t2.close(); troll.s.close();

  // ===== 5. VirusTotal tools
  const vtCalls = [];
  const mockVT = http.createServer((req, res) => {
    let b = ''; req.on('data', c => (b += c)); req.on('end', () => {
      vtCalls.push(req.method + ' ' + req.url);
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/v3/urls') return res.end(JSON.stringify({ data: { type: 'analysis', id: 'u-abc123' } }));
      if (req.url.startsWith('/api/v3/analyses/')) {
        const n = vtCalls.filter(c => c.includes('/analyses/')).length;
        return res.end(JSON.stringify({ data: { attributes: n < 2 ? { status: 'queued' } : { status: 'completed', date: 1795400000, stats: { malicious: 5, suspicious: 1, harmless: 60, undetected: 10 } } } }));
      }
      const bad = /evil|paypa1/.test(req.url);
      res.end(JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious: bad ? 7 : 0, suspicious: 0, harmless: 70, undetected: 5 }, reputation: bad ? -50 : 0 } } }));
    });
  }).listen(4990);
  const oldBase = process.env.VT_BASE_URL, oldKey = process.env.VIRUSTOTAL_API_KEY;
  process.env.VT_BASE_URL = 'http://localhost:4990/api/v3'; process.env.VIRUSTOTAL_API_KEY = 'vt-key';
  process.env.VT_SCAN_POLL_MS = '50'; process.env.VT_SCAN_WAIT_MS = '3000';
  const vt = require('../lib/vt');
  vt.setDns({
    resolveMx: async dom => { if (dom === 'evil-pay.ru') return []; return [{ exchange: 'mx1.' + dom, priority: 10 }]; },
    resolveTxt: async name => name === 'company.com' ? [['v=spf1 include:_spf.google.com ~all']] : name === '_dmarc.company.com' ? [['v=DMARC1; p=reject; rua=mailto:d@company.com']] : []
  });
  r = await call('/api/vt/scan-url', { url: 'not a url' }, admin.token);
  ok(r.status === 400, 'scan needs a full URL');
  r = await J(call('/api/vt/scan-url', { url: 'https://evil.example/login', post: true, channel: 'general' }, admin.token));
  await wait(200);
  ok(r.result.scanned && r.result.stats.malicious === 5 && vtCalls.includes('POST /api/v3/urls'), 'URL submitted for a fresh scan and the result awaited');
  ok(T_msgs(a).some(m => m.user === 'TEKI Bot' && /fresh scan/.test(m.text) && /requested by/.test(m.text)), 'scan result posted to the channel when asked');
  r = await J(call('/api/vt/email-domain', { email: 'ceo@company.com' }, admin.token));
  ok(r.result.mx[0] === 'mx1.company.com' && r.result.spf && r.result.dmarcPolicy === 'reject' && r.result.verdict === 'No problems found', 'sender domain check: MX, SPF, DMARC, VirusTotal');
  r = await J(call('/api/vt/email-domain', { email: 'alert@evil-pay.ru' }, admin.token));
  ok(r.result.verdict === 'Dangerous' && r.result.flags.length >= 3, 'bad sender domain flagged (no MX/SPF/DMARC + VT detections)');
  const raw = [
    'From: "PayPal Service <service@paypal.com>" <alert@evil-pay.ru>', 'Reply-To: refunds.team@gmail.com', 'Return-Path: <bounce@mailer.ru>',
    'Subject: =?UTF-8?B?VXJnZW50OiB2ZXJpZnkgeW91ciBhY2NvdW50?=', 'Authentication-Results: mx.example.com; spf=fail smtp.mailfrom=mailer.ru; dkim=none; dmarc=fail',
    'Received: from mail.evil (unknown [185.220.101.4]) by mx (10.0.0.5)', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="XX"', '',
    '--XX', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '',
    '<p>Click <a href=3D"http://login-paypa1.ru/x?id=3D1">https://www.paypal.com/signin</a> immediately</p>',
    '--XX', 'Content-Type: application/octet-stream; name="invoice.pdf.exe"', 'Content-Disposition: attachment; filename="invoice.pdf.exe"', 'Content-Transfer-Encoding: base64', '',
    'TVqQAAMAAAAEAAAA//8AALgAAAAAAAAAQAAAAAAAAAA=', '--XX--', ''].join('\r\n');
  r = await call('/api/vt/analyze-email', { raw: 'hello' }, admin.token);
  ok(r.status === 400, 'analyzer asks for the full source with headers');
  const before = vtCalls.length;
  r = await J(call('/api/vt/analyze-email', { raw, email: true }, admin.token));
  const x = r.result;
  ok(x.subject === 'Urgent: verify your account' && x.fromDomain === 'evil-pay.ru' && x.auth.spf === 'fail' && x.auth.dmarc === 'fail', 'headers decoded: subject, real sender, SPF/DMARC');
  ok(x.urls.includes('http://login-paypa1.ru/x?id=1') && x.mismatched.length === 1 && x.attachments[0].name === 'invoice.pdf.exe' && x.attachments[0].sha256.length === 64 && x.ips[0] === '185.220.101.4', 'links, disguised link, attachment hash and sending IP found');
  ok(['Reply-To', 'display name', 'Risky attachment', 'show one address'].every(k => x.flags.some(f => f.text.includes(k))), 'phishing tricks flagged');
  ok(x.checks.length === 4 && x.notChecked > 0 && vtCalls.length - before === 4, 'VirusTotal checks capped at 4 (free limit), rest reported');
  ok(x.verdict === 'Likely phishing / malicious' && x.score >= 60, 'overall verdict: likely phishing');
  ok(r.emailed === 'cris@example.com' && /Email analysis/.test(lastMailTo('cris@example.com')), 'analysis emailed when asked');
  const up = await fetch(URL + '/api/vt/analyze-email', { method: 'POST', headers: { authorization: 'Bearer ' + admin.token, 'content-type': 'message/rfc822' }, body: raw });
  ok(up.ok && (await up.json()).result.attachments.length === 1, '.eml upload works');
  const big = 'From: a@b.com\r\nSubject: big\r\n\r\n' + 'x'.repeat(200000);
  ok((await call('/api/vt/analyze-email', { raw: big }, admin.token)).ok, 'large pasted emails accepted (beyond the normal 20 KB limit)');
  a.emit('message', { channel: 'general', text: '/vtmail ceo@company.com' }); await wait(400);
  ok(T_msgs(a).some(m => /Sender check: \*\*ceo@company.com\*\*/.test(m.text)), '/vtmail command');
  vt.setDns(null); mockVT.close();
  process.env.VT_BASE_URL = oldBase; if (oldKey === undefined) delete process.env.VIRUSTOTAL_API_KEY; else process.env.VIRUSTOTAL_API_KEY = oldKey;
  helper.s.close();
};
// all 'message' events the admin socket has seen (collected by v5.js)
function T_msgs() { return globalThis.T.aMsgs; }
