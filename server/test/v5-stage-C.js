// Stage C: VirusTotal lookups, audit log
module.exports = async () => {
  const { admin, bob, a, aMsgs, ok, wait, call, J } = globalThis.T;
  await new Promise(r => a.emit('switch', 'security-ops', r));
  a.emit('message', { channel: 'security-ops', text: '/vt example.com' });
  await wait(300);
  ok(aMsgs.some(m => /VirusTotal is not connected/.test(m.text)), '/vt explains setup when no key');
  await call('/api/settings', { values: { VIRUSTOTAL_API_KEY: 'vt-key' } }, admin.token);
  for (const q of ['evil-domain.com', 'hxxps://bad[.]example/login', '8.8.8.8', 'd41d8cd98f00b204e9800998ecf8427e', 'notfound.com']) a.emit('message', { channel: 'security-ops', text: '/vt ' + q });
  await wait(700);
  const vtMsgs = aMsgs.filter(m => m.text.startsWith('VirusTotal'));
  ok(vtMsgs.some(m => m.text.includes('domain: **evil-domain.com**') && m.text.includes('LIKELY MALICIOUS') && m.text.includes('phishing')), 'domain lookup with verdict');
  ok(vtMsgs.some(m => m.text.includes('url: **https://bad.example/login**')), 'defanged URL is understood');
  ok(vtMsgs.some(m => m.text.includes('ip: **8.8.8.8**')) && vtMsgs.some(m => m.text.includes('file: **d41d8cd98f00b204e9800998ecf8427e**')), 'IP and hash lookups');
  ok(aMsgs.some(m => /has no report for this domain/.test(m.text) && /does not mean it is safe/.test(m.text)), 'not-found is not reported as safe');
  a.emit('message', { channel: 'security-ops', text: '/vt not a thing' }); await wait(200);
  ok(aMsgs.some(m => /Give a URL, domain/.test(m.text)), 'invalid lookup explained');
  await new Promise(r => a.emit('switch', 'general', r));

  ok((await call('/api/audit', null, bob.token)).status === 403, 'audit log is admin only');
  await call('/api/login', { username: 'breyes', password: 'wrong-pass1' });
  const log = await J(call('/api/audit', null, admin.token));
  const has = (act, txt) => log.some(e => e.action === act && (!txt || e.detail.includes(txt)));
  ok(has('settings.save', 'VIRUSTOTAL_API_KEY') && !JSON.stringify(log).includes('vt-key'), 'settings change logged without the secret');
  ok(has('user.login_failed') && has('user.register') && has('ticket.close') && has('kb.add') && has('vt.lookup', 'domain'), 'logins, tickets, KB and lookups are logged');
  const f = await J(call('/api/audit?q=login_failed', null, admin.token));
  ok(f.length >= 1 && f.every(e => e.action === 'user.login_failed'), 'audit log filter');
};
