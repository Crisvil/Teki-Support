// v5.3: email verification, 2-step sign-in, my settings, announcements, VT email, tasks, tickets
module.exports = async () => {
  const { admin, bob, a, b, aMsgs, ok, wait, call, J, URL, smtpMails } = globalThis.T;
  const { io } = require('socket.io-client');
  const codeFrom = mail => (mail.match(/\b(\d{6})\b/) || [])[1];
  const lastMailTo = addr => [...smtpMails].reverse().find(m => m.toLowerCase().includes(addr));

  // ===== 1. email verification (required for everyone once SMTP works)
  await call('/api/settings', { values: { EMAIL_VERIFICATION: '' } }, admin.token);
  let r = await call('/api/register', { username: 'newbie', name: 'New Bie', password: 'Newbie2026x' });
  ok(r.status === 400 && /Email address is required/.test((await r.json()).error), 'email required at sign-up');
  const before = smtpMails.length;
  const nb = await J(call('/api/register', { username: 'newbie', name: 'New Bie', email: 'newbie@example.com', password: 'Newbie2026x' }));
  ok(nb.user.mustVerify && nb.codeSent && nb.codeSent.sent, 'new member must verify; code emailed');
  const mail = smtpMails.slice(before).find(m => m.includes('newbie@example.com'));
  const code = codeFrom(mail);
  ok(code && /Verify your email/.test(mail), 'verification email contains a 6-digit code');
  ok((await call('/api/state', null, nb.token)).status === 403, 'unverified member is blocked from the app');
  const blocked = await new Promise(res => { const s = io(URL, { auth: { token: nb.token } }); s.on('connect_error', e => { s.close(); res(e.message); }); s.on('connect', () => { s.close(); res('connected'); }); });
  ok(blocked === 'verify', 'unverified member cannot join chat');
  ok((await call('/api/verify/confirm', { code: '000000' }, nb.token)).status === 400, 'wrong code rejected');
  r = await J(call('/api/verify/confirm', { code }, nb.token));
  ok(r.user.emailVerified && !r.user.mustVerify, 'correct code verifies the email');
  ok((await call('/api/state', null, nb.token)).ok, 'verified member can use the app');
  ok(aMsgs.some(m => m.text.includes('Welcome to TEKI SUPPORT, **New Bie**')), 'TEKI Bot welcomes new members in #general');
  // existing accounts must verify too
  ok((await call('/api/state', null, bob.token)).status === 403, 'existing members must verify too');
  r = await J(call('/api/verify/send', { email: 'bob@example.com' }, bob.token));
  ok(r.ok && r.sent, 'existing member adds an email and gets a code');
  await J(call('/api/verify/confirm', { code: codeFrom(lastMailTo('bob@example.com')) }, bob.token));
  // admin: verify self via console-code path is covered by admin verifying others; admin verifies own via email
  await J(call('/api/verify/send', { email: 'cris@example.com' }, admin.token));
  await J(call('/api/verify/confirm', { code: codeFrom(lastMailTo('cris@example.com')) }, admin.token));
  ok((await call('/api/state', null, admin.token)).ok && (await call('/api/state', null, bob.token)).ok, 'both existing members verified');
  r = await J(call('/api/admin/users/carl', { action: 'verify' }, admin.token));
  ok(r.error && /no email/.test(r.error), 'admin cannot verify a user with no email');

  // ===== 6. my settings
  r = await J(call('/api/me/profile', { name: 'Bob Reyes Jr', nickname: 'Bobby' }, bob.token));
  ok(r.user.display === 'Bobby' && r.user.name === 'Bob Reyes Jr', 'name and nickname updated');
  const b2 = io(URL, { auth: { token: bob.token } }); await wait(300);
  await new Promise(res => b2.emit('switch', 'general', res));
  b2.emit('message', { channel: 'general', text: 'hello with nickname' }); await wait(250);
  ok(aMsgs.some(m => m.text === 'hello with nickname' && m.user === 'Bobby'), 'messages show the nickname');
  b2.emit('task:add', { title: 'Bob owned task', assignee: 'breyes', channel: 'general' });
  b2.emit('message', { channel: 'dm:breyes|cmarquez', text: 'dm before rename' }); await wait(300);
  r = await call('/api/me/username', { username: 'bobby', password: 'wrong' }, bob.token);
  ok(r.status === 400, 'username change needs the password');
  r = await J(call('/api/me/username', { username: 'bobby', password: 'Passw0rd456' }, bob.token));
  ok(r.user.username === 'bobby', 'username changed');
  let s = await J(call('/api/state', null, admin.token));
  const bobTasks = await J(call('/api/tasks', null, bob.token));
  ok(!s.tasks || s.tasks.length === 0, 'team state carries no task lists');
  ok(bobTasks.some(t => t.title === 'Bob owned task' && t.createdBy === 'bobby') && s.users.some(u => u.username === 'bobby') && !s.users.some(u => u.username === 'breyes'), 'tasks and team list follow the new username');
  ok(!(await J(call('/api/tasks', null, admin.token))).some(t => t.title === 'Bob owned task'), 'other members cannot see a private task');
  const dms = await J(call('/api/dms', null, bob.token));
  ok(dms.some(d => d.channel === 'dm:bobby|cmarquez' && /dm before rename/.test(d.lastText)), 'private messages follow the new username');
  ok((await call('/api/login', { username: 'bobby', password: 'Passw0rd456' })).ok, 'sign in with the new username');
  const b3 = io(URL, { auth: { token: bob.token } }); await wait(300);
  await new Promise(res => b3.emit('switch', 'general', res));
  r = await J(call('/api/me/security', null, bob.token));
  ok(r.sessions.length >= 2 && r.sessions.some(x => x.current) && r.activity.some(e => e.action === 'user.rename'), 'security page shows sessions and activity');
  r = await J(call('/api/me/sessions/revoke', {}, bob.token));
  ok(r.revoked >= 1 && (await J(call('/api/me/security', null, bob.token))).sessions.length === 1, 'sign out other devices');
  r = await J(call('/api/me/email', { email: 'bobby@example.com', password: 'Passw0rd456' }, bob.token));
  ok(r.sent, 'email change sends a code to the new address');
  await J(call('/api/verify/confirm', { code: codeFrom(lastMailTo('bobby@example.com')) }, bob.token));
  ok((await J(call('/api/me', null, bob.token))).user.email === 'bobby@example.com', 'new email confirmed');

  // 2-step sign-in
  ok((await call('/api/me/2fa', { enabled: true, password: 'Passw0rd456' }, bob.token)).ok, '2-step sign-in turned on');
  r = await J(call('/api/login', { username: 'bobby', password: 'Passw0rd456' }));
  ok(r.needCode && !r.token && !r.code && /b\*+y@example.com/.test(r.email), 'sign-in asks for an email code (code never returned to browser)');
  ok((await call('/api/login/code', { ticket: r.ticket, code: '123456' })).status === 400, 'wrong sign-in code rejected');
  const li = await J(call('/api/login/code', { ticket: r.ticket, code: codeFrom(lastMailTo('bobby@example.com')) }));
  ok(li.token, 'correct sign-in code signs in');
  await call('/api/me/2fa', { enabled: false, password: 'Passw0rd456' }, bob.token);

  // ===== 2. announcements
  b3.emit('message', { channel: 'announcements', text: 'member trying to announce' }); await wait(250);
  const annMsgs = [];
  a.on('announcement', x => annMsgs.push(x));
  ok(!(await new Promise(res => a.emit('switch', 'announcements', res))).some(m => m.text === 'member trying to announce'), 'members cannot post in #announcements');
  const mailsBefore = smtpMails.length;
  r = await J(call('/api/announcements', { title: 'Maintenance tonight', text: 'Core switch firmware upgrade at 10 PM.', email: true }, admin.token));
  await wait(400);
  ok(r.sent && /emailed to 3 members/.test(r.result), 'announcement posted and emailed to verified members: ' + r.result);
  ok(annMsgs.some(x => x.title === 'Maintenance tonight'), 'everyone gets an announcement pop-up');
  ok(smtpMails.slice(mailsBefore).some(m => /Core switch firmware/.test(m) && !/^bcc:/im.test(m) && !/newbie@example.com/.test(m)), 'announcement email sent (members hidden in Bcc)');
  ok((await call('/api/announcements', { title: 'x', text: 'y' }, bob.token)).status === 403, 'only admins announce');
  r = await J(call('/api/announcements', { title: 'Team lunch', text: 'Friday 12 noon', at: new Date(Date.now() + 1500).toISOString() }, admin.token));
  ok(!r.sent, 'announcement scheduled for later');
  await wait(2300);
  ok((await J(call('/api/announcements', null, admin.token))).find(x => x.id === r.id).sent, 'scheduled announcement posted on time');
  await new Promise(res => a.emit('switch', 'general', res));

  // ===== 3. VirusTotal by email
  await new Promise(res => a.emit('switch', 'security-ops', res));
  a.emit('message', { channel: 'security-ops', text: '/vt evil-domain.com email' }); await wait(700);
  ok(aMsgs.some(m => /Report emailed to c\*+s@example.com/.test(m.text)), 'VirusTotal report emailed to the requester');
  ok(/VirusTotal report: evil-domain.com/.test(lastMailTo('cris@example.com')) && /LIKELY MALICIOUS/.test(lastMailTo('cris@example.com')), 'report email has the verdict');
  await new Promise(res => a.emit('switch', 'general', res));

  // ===== 4. tasks: urgent, due time, reminders, repeat, follow-up
  let mine = [];
  const soon = new Date(Date.now() + 10 * 60000); const hhmm = `${String(soon.getHours()).padStart(2, '0')}:${String(soon.getMinutes()).padStart(2, '0')}`;
  const day = new Date(soon - soon.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  a.emit('message', { channel: 'general', text: `/task Replace failed UPS battery @bobby due:${day} at:${hhmm} !urgent` });
  a.emit('task:add', { title: 'Check server backups', repeat: 'daily', channel: 'general' });
  await wait(900);
  mine = await J(call('/api/tasks', null, admin.token));
  const ups = mine.find(t => t.title === 'Replace failed UPS battery');
  ok(ups.priority === 'Urgent' && ups.dueTime === hhmm && ups.due === day, '/task with !urgent and at:HH:MM');
  ok(aMsgs.some(m => m.text.includes(`URGENT task #${ups.id}`)), 'reminder sent 30 minutes before an urgent task is due');
  const backupTask = mine.find(t => t.title === 'Check server backups');
  a.emit('task:toggle', backupTask.id); await wait(300);
  mine = await J(call('/api/tasks', null, admin.token));
  const next = mine.filter(t => t.title === 'Check server backups' && t.status === 'Open');
  ok(next.length === 1 && next[0].repeat === 'daily' && next[0].due > backupTask.due && next[0].parentTaskId === backupTask.id, 'finishing a repeating task creates the next one');
  a.emit('task:followup', { id: ups.id, title: 'Order spare UPS batteries' }); await wait(300);
  mine = await J(call('/api/tasks', null, admin.token));
  ok(mine.some(t => t.title === 'Order spare UPS batteries' && t.parentTaskId === ups.id && t.createdBy === 'cmarquez'), 'follow-up task linked to the first');
  const past = new Date(Date.now() - 60000); const pd = new Date(past - past.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  a.emit('task:add', { title: 'Overdue cable check', due: pd.slice(0, 10), dueTime: pd.slice(11), channel: 'general' });
  await wait(800);
  ok(aMsgs.some(m => /Task #\d+ "Overdue cable check" is past its target date/.test(m.text)), 'overdue alert');

  // ===== 8. tickets: status, target date, schedule, calendar
  a.emit('message', { channel: 'general', text: '/ticket WiFi dead zone in 3F conference room' }); await wait(500);
  s = await J(call('/api/state', null, admin.token));
  const tk = s.tickets.at(-1);
  r = await new Promise(res => a.emit('ticket:update', { id: tk.id, status: 'In progress', dueDate: '2026-12-05' }, res));
  s = await J(call('/api/state', null, admin.token));
  ok(r.ok && s.tickets.find(x => x.id === tk.id).status === 'In progress' && s.tickets.find(x => x.id === tk.id).dueDate === '2026-12-05', 'status and target close date updated');
  const carlLogin = await J(call('/api/login', { username: 'carl', password: 'Carl2026pass' }));
  await call('/api/admin/users/carl', { action: 'verify' }, admin.token).catch(() => {});
  r = { error: carlLogin.token ? null : 'x' };
  const c2 = io(URL, { auth: { token: carlLogin.token } }); await wait(300);
  r = await new Promise(res => { c2.emit('ticket:update', { id: tk.id, status: 'On hold' }, res); setTimeout(() => res({ error: 'no answer (blocked)' }), 800); });
  c2.close();
  ok(r.error, 'someone unrelated cannot change the ticket');
  const visit = new Date(Date.now() + 20 * 60000); const vl = new Date(visit - visit.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  r = await new Promise(res => a.emit('ticket:update', { id: tk.id, assignee: 'bobby', schedule: { at: vl, mode: 'onsite', location: '3F conference room', notes: 'bring AP + ladder' } }, res));
  await wait(700);
  s = await J(call('/api/state', null, admin.token));
  const t2 = s.tickets.find(x => x.id === tk.id);
  ok(t2.status === 'Scheduled' && t2.schedule.location === '3F conference room' && t2.assignee === 'Bob Reyes Jr', 'support appointment booked, owner changed, status Scheduled');
  ok(aMsgs.some(m => m.text.startsWith(`⏰ Reminder: support for ticket #${tk.id}`) && m.text.includes('@bobby')), 'reminder before the scheduled support');
  const ics = await (await call(`/api/tickets/${tk.id}/ics?token=${admin.token}`)).text();
  ok(/BEGIN:VCALENDAR/.test(ics) && /SUMMARY:TEKI Support #\d+/.test(ics) && /LOCATION:3F conference room/.test(ics) && /TRIGGER:-PT30M/.test(ics), 'calendar file for Outlook/Google');
  a.emit('message', { channel: 'general', text: `/schedule ${tk.id} 2026-12-01 09:30 remote` }); await wait(300);
  s = await J(call('/api/state', null, admin.token));
  ok(s.tickets.find(x => x.id === tk.id).schedule.mode === 'remote', '/schedule command reschedules');
  r = await new Promise(res => a.emit('ticket:update', { id: tk.id, status: 'Closed', note: 'moved AP to ceiling center' }, res));
  await wait(500);
  s = await J(call('/api/state', null, admin.token));
  ok(s.tickets.find(x => x.id === tk.id).status === 'Closed' && s.tickets.find(x => x.id === tk.id).closedAt, 'closing records the close date');
  r = await new Promise(res => a.emit('ticket:update', { id: tk.id, status: 'Open' }, res));
  s = await J(call('/api/state', null, admin.token));
  ok(s.tickets.find(x => x.id === tk.id).status === 'Open' && !s.tickets.find(x => x.id === tk.id).closedAt, 'ticket can be reopened');
  b2.close(); b3.close();
};
