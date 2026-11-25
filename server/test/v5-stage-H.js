// v5.4: personal AI keys, own Spotify app keys, security advisories (watchlist, alerts, tickets, digest)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

module.exports = async () => {
  const { admin, a, ok, wait, call, J, URL, smtpMails, ROOT } = globalThis.T;
  const codeFrom = mail => (mail.match(/\b(\d{6})\b/) || [])[1];
  const lastMailTo = addr => [...smtpMails].reverse().find(m => m.toLowerCase().includes(addr));
  const msgs = [];
  a.on('message', m => msgs.push(m));

  // ===== 1. personal AI vendor keys
  process.env.OPENAI_BASE_URL = 'http://localhost:4995/v1'; // mock OpenAI-compatible AI from v5.js
  let r = await J(call('/api/me/aikeys', null, admin.token));
  ok(r.vendors.some(v => v.id === 'openai' && !v.connected) && r.vendors.length === 6 && r.vendors.some(v => v.id === 'xai'), 'AI accounts lists 6 vendors (incl. Grok), none connected');
  r = await call('/api/me/aikeys', { provider: 'openai', values: {} }, admin.token);
  ok(r.status === 400 && /API key/.test((await r.json()).error), 'empty key rejected');
  r = await call('/api/me/aikeys', { provider: 'servicenow', values: { X: 'y' } }, admin.token);
  ok(r.status === 400, 'vendors without personal keys are rejected');
  const before = smtpMails.length;
  r = await J(call('/api/me/aikeys', { provider: 'openai', values: { OPENAI_API_KEY: 'sk-personal-test-1234567890', OPENAI_MODEL: 'gpt-test' } }, admin.token));
  ok(r.ok && r.sent && r.test && r.test.reply === 'MOCK ANSWER', 'key tested with the vendor, code emailed');
  const mail = smtpMails.slice(before).find(m => /Confirm your ChatGPT/.test(m));
  ok(mail && mail.includes('cris@example.com') && codeFrom(mail), 'confirmation email sent to the verified address');
  ok((await J(call('/api/me/aikeys', null, admin.token))).vendors.find(v => v.id === 'openai').connected === false, 'key not active before the code is confirmed');
  ok((await call('/api/me/aikeys/confirm', { provider: 'openai', code: '000000' }, admin.token)).status === 400, 'wrong code rejected');
  r = await J(call('/api/me/aikeys/confirm', { provider: 'openai', code: codeFrom(mail) }, admin.token));
  const ov = r.vendors.find(v => v.id === 'openai');
  ok(ov.connected && ov.hint === 'sk-p…7890' && ov.model === 'gpt-test', 'key saved and shown masked');
  const raw = fs.readFileSync(path.join(ROOT, 'data', 'userkeys.json'), 'utf8');
  ok(!raw.includes('sk-personal-test') && /v1:/.test(raw), 'key stored encrypted, never in plain text');
  await new Promise(res => a.emit('switch', 'openai-chatgpt', res));
  a.emit('message', { channel: 'openai-chatgpt', text: 'How do I set up function calling?' });
  await wait(700);
  const ans = msgs.find(m => m.channel === 'openai-chatgpt' && m.kind === 'agent' && /own ChatGPT \(OpenAI\) key/.test(m.text));
  ok(ans && ans.user === 'ChatGPT' && ans.text.startsWith('MOCK ANSWER'), 'my question answered with my own key (labelled)');
  ok((await J(call('/api/me/aikeys', null, admin.token))).vendors.find(v => v.id === 'openai').lastUsed, 'last-used time recorded');
  r = await J(call('/api/me/aikeys/openai', null, admin.token, 'DELETE'));
  ok(!r.vendors.find(v => v.id === 'openai').connected, 'key removed');
  msgs.length = 0;
  a.emit('message', { channel: 'openai-chatgpt', text: 'And streaming?' });
  await wait(700);
  ok(msgs.some(m => m.kind === 'agent' && !/own .* key/.test(m.text)), 'after removal the team setup answers');
  delete process.env.OPENAI_BASE_URL;

  // ===== 2. members' own Spotify app keys
  const CID = 'a'.repeat(32), SEC = 'b'.repeat(32);
  const mockSp = http.createServer((req, res) => {
    let b = ''; req.on('data', c => (b += c)); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      const okAuth = req.headers.authorization === 'Basic ' + Buffer.from(`${CID}:${SEC}`).toString('base64');
      if (!okAuth) { res.statusCode = 400; return res.end('{"error":"invalid_client","error_description":"Invalid client"}'); }
      res.end('{"access_token":"x","token_type":"bearer","expires_in":3600}');
    });
  }).listen(4991);
  process.env.SPOTIFY_ACCOUNTS_URL = 'http://localhost:4991';
  r = await call('/api/me/spotify-app', { clientId: 'short', clientSecret: 'x' }, admin.token);
  ok(r.status === 400 && /32/.test((await r.json()).error), 'badly formatted Spotify keys rejected');
  r = await call('/api/me/spotify-app', { clientId: CID, clientSecret: 'c'.repeat(32) }, admin.token);
  ok(r.status === 400 && /rejected/.test((await r.json()).error), 'Spotify rejects a wrong secret');
  r = await J(call('/api/me/spotify-app', { clientId: CID, clientSecret: SEC }, admin.token));
  ok(r.ok && r.sent, 'valid Spotify app keys: code emailed');
  const spMail = lastMailTo('cris@example.com');
  ok(/Spotify app keys/.test(spMail), 'Spotify confirmation email sent');
  r = await J(call('/api/me/spotify-app/confirm', { code: codeFrom(spMail) }, admin.token));
  ok(r.status.ownApp && r.status.configured, 'own Spotify app saved; Spotify available for this member');
  ok(!fs.readFileSync(path.join(ROOT, 'data', 'spotify-apps.json'), 'utf8').includes(SEC), 'Spotify secret stored encrypted');
  const loc = (await fetch(URL + '/api/spotify/login?token=' + admin.token, { redirect: 'manual' })).headers.get('location');
  ok(loc && loc.includes('client_id=' + CID), 'Spotify sign-in uses the member\'s own app');
  r = await J(call('/api/me/spotify-app', null, admin.token, 'DELETE'));
  ok(!r.status.ownApp, 'own Spotify app removed');
  mockSp.close(); delete process.env.SPOTIFY_ACCOUNTS_URL;

  // ===== 3. security advisories
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teki-adv-'));
  const now = Date.now(), day = 864e5;
  const rss = items => `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>${items.map(i => `<item><title><![CDATA[${i.t}]]></title><link>${i.l}</link><guid>${i.l}</guid><pubDate>${new Date(i.d || now).toUTCString()}</pubDate><description><![CDATA[${i.desc || ''}]]></description></item>`).join('')}</channel></rss>`;
  const write = (n, body) => { const f = path.join(dir, n); fs.writeFileSync(f, body); return 'file://' + f; };
  const cisco1 = [1, 2].map(n => ({ t: `Cisco IOS XE Web UI issue ${n}`, l: `https://sec.example/cisco-${n}`, desc: `Security Impact Rating: High CVE-2026-1000${n}` }));
  const old = { t: 'Very old advisory', l: 'https://sec.example/old', d: now - 40 * day };
  process.env.ADVISORY_TEST_FEEDS = JSON.stringify({ cisco: write('cisco1.xml', rss([...cisco1, old])) });
  r = await J(call('/api/advisories/check', {}, admin.token));
  ok(r.firstRun && r.fresh === 0 && r.total === 2, 'first check loads recent advisories quietly (old ones skipped)');
  await new Promise(res => a.emit('switch', 'security-advisories', res));
  let st = await J(call('/api/state', null, admin.token));
  r = await J(call('/api/advisories', null, admin.token));
  ok(r.length === 2 && r[0].severity === 'High' && r[0].cves.length === 1, 'advisories normalised (severity, CVE)');
  r = await J(call('/api/advisories/watchlist', { watchlist: [{ product: 'FortiGate', keywords: 'fortigate, fortios', owners: '@cmarquez' }, { product: '' }] }, admin.token));
  ok(r.watchlist.length === 1 && r.watchlist[0].owners[0] === 'cmarquez', 'watchlist saved');
  const alerts = []; a.on('advisory:alert', x => alerts.push(x));
  const cisco2 = [...cisco1, ...[3, 4, 5, 6, 7, 8, 9].map(n => ({ t: `Cisco ASA issue ${n}`, l: `https://sec.example/cisco-${n}`, desc: n === 3 ? 'Security Impact Rating: Critical' : 'Security Impact Rating: Medium' }))];
  const kev = { vulnerabilities: [{ cveID: 'CVE-2026-55555', vendorProject: 'Ivanti', product: 'Connect Secure', vulnerabilityName: 'Ivanti Connect Secure Auth Bypass', dateAdded: new Date(now).toISOString().slice(0, 10), shortDescription: 'Auth bypass.', requiredAction: 'Apply updates.', dueDate: new Date(now + 21 * day).toISOString().slice(0, 10), knownRansomwareCampaignUse: 'Known' },
    { cveID: 'CVE-2019-1', vendorProject: 'Old', product: 'x', vulnerabilityName: 'old', dateAdded: '2019-01-01', shortDescription: '', requiredAction: '', dueDate: '2019-02-01' }] };
  process.env.ADVISORY_TEST_FEEDS = JSON.stringify({
    cisco: write('cisco2.xml', rss(cisco2)),
    fortinet: write('forti.xml', rss([{ t: 'FortiOS SSL-VPN heap overflow', l: 'https://fortiguard.example/FG-IR-26-001', desc: 'CVSSv3 Score: 9.8 CVE-2026-77777 affects FortiGate' }])),
    'cisa-kev': write('kev.json', JSON.stringify(kev))
  });
  const tBefore = st.tickets.length;
  r = await J(call('/api/advisories/check', {}, admin.token));
  await wait(400);
  ok(r.fresh === 9 && r.tickets === 1 && r.alerts === 1, 'second check: 9 new, 1 watchlist alert, 1 auto-ticket');
  const fortiMsg = msgs.find(m => m.channel === 'security-advisories' && /FortiOS SSL-VPN/.test(m.text));
  ok(fortiMsg && /\[Critical\]/.test(fortiMsg.text) && /Watchlist: \*\*FortiGate\*\*/.test(fortiMsg.text) && /@cmarquez/.test(fortiMsg.text) && /Ticket #\d+ opened/.test(fortiMsg.text), 'watchlist hit posted with severity, @owner and ticket');
  ok(alerts.length === 1 && alerts[0].urgent && alerts[0].products[0] === 'FortiGate', 'owner gets an urgent pop-up alert');
  ok(msgs.some(m => /7 new from Cisco/.test(m.text) && /\[Critical\] Cisco ASA issue 3/.test(m.text)), 'many items from one source grouped into one message (most severe first)');
  ok(msgs.some(m => /Ivanti/.test(m.text) && /actively exploited \(CISA KEV\)/.test(m.text)), 'CISA KEV item flagged as actively exploited');
  st = await J(call('/api/state', null, admin.token));
  const tk = st.tickets.slice(tBefore).find(t => /^Patch: Fortinet/.test(t.title));
  ok(tk && tk.priority === 'High' && tk.category === 'Security' && /^\d{4}-\d{2}-\d{2}$/.test(tk.dueDate) && tk.advisory.cves.includes('CVE-2026-77777'), 'patch ticket has priority, category, target date and CVE');
  r = await J(call('/api/advisories/check', {}, admin.token));
  ok(r.fresh === 0 && r.tickets === 0, 'nothing is posted twice');
  r = await J(call('/api/advisories?severity=urgent', null, admin.token));
  ok(r.length === 3 && r.every(i => i.kev || i.severity === 'Critical'), 'urgent filter (Critical or KEV)');
  r = await J(call('/api/advisories?watch=1', null, admin.token));
  ok(r.length === 1 && r[0].watch[0] === 'FortiGate', 'watchlist filter');
  r = await J(call('/api/advisories?q=CVE-2026-10001', null, admin.token));
  ok(r.length === 1, 'search by CVE');
  msgs.length = 0;
  a.emit('message', { channel: 'security-advisories', text: '/advisories fortios' }); await wait(300);
  ok(msgs.some(m => m.user === 'TEKI Bot' && /FortiOS SSL-VPN/.test(m.text)), '/advisories command searches');
  const cItem = (await J(call('/api/advisories?q=issue%204', null, admin.token)))[0];
  r = await J(call('/api/advisories/ticket', { id: cItem.id }, admin.token));
  const r2 = await J(call('/api/advisories/ticket', { id: cItem.id }, admin.token));
  ok(r.ticketId && r2.existing && r2.ticketId === r.ticketId, 'manual patch ticket, no duplicates');
  const mb = smtpMails.length;
  r = await J(call('/api/advisories/digest', {}, admin.token));
  const dig = smtpMails.slice(mb).find(m => /FortiOS SSL-VPN/.test(m) && /Ivanti/.test(m));
  ok(r.sent >= 1 && dig && /FortiOS/.test(dig), 'daily digest email sent to verified members');
  r = await J(call('/api/me/advisory-digest', { on: false }, admin.token));
  ok(!r.on && (await J(call('/api/advisories/info', null, admin.token))).digestOptOut, 'member can turn the digest off');
  await J(call('/api/me/advisory-digest', { on: true }, admin.token));
  r = await J(call('/api/advisories/sources', { disabled: ['cisco', 'bogus'] }, admin.token));
  ok(r.sources.find(s => s.id === 'cisco').enabled === false && r.sources.filter(s => !s.enabled).length === 1, 'admin can switch sources off');
  await J(call('/api/advisories/sources', { disabled: [] }, admin.token));
  ok(r.sources.find(s => s.id === 'fortinet').ok === true && r.sources.find(s => s.id === 'cisco').count === 9, 'source health recorded');
  delete process.env.ADVISORY_TEST_FEEDS;
  fs.rmSync(dir, { recursive: true, force: true });
};
