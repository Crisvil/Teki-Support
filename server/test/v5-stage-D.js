// Stage D: SLA timers, email + Teams delivery, weekly performance report
const fs = require('fs');
module.exports = async () => {
  const { admin, bob, a, b, aMsgs, ok, wait, call, J, teamsPosts, smtpMails } = globalThis.T;
  a.emit('message', { channel: 'general', text: '/ticket Printer offline on 3F' });
  await wait(500);
  let s = await J(call('/api/state', null, admin.token));
  const t = s.tickets.at(-1);
  ok(!t.firstResponseAt, 'no first response yet');
  b.emit('message', { channel: 'general', text: 'On my way to 3F' }); await wait(200);
  s = await J(call('/api/state', null, admin.token));
  ok(s.tickets.find(x => x.id === t.id).firstResponseAt, 'first response time recorded when a teammate replies');
  await call('/api/settings', { values: { SLA_HIGH_HOURS: '0.0001' } }, admin.token);
  a.emit('message', { channel: 'general', text: `/priority ${t.id} high` });
  await wait(900);
  ok(aMsgs.some(m => m.text.startsWith(`Ticket #${t.id} is now High priority`)), '/priority changes priority and SLA');
  ok(aMsgs.some(m => m.text.startsWith(`SLA breached: ticket #${t.id}`) && m.text.includes('@cmarquez')), 'SLA breach alert tags the assignee');
  s = await J(call('/api/state', null, admin.token));
  ok(s.tickets.find(x => x.id === t.id).slaBreached && s.sla.High === 0.0001, 'ticket marked as SLA breached');
  await call('/api/settings', { values: { SLA_HIGH_HOURS: '4' } }, admin.token);

  // weekly report
  const wr = await J(call('/api/reports/weekly', {}, bob.token));
  ok(/^teki-weekly-report-.*\.pdf$/.test(wr.file), 'weekly report created');
  const pdf = Buffer.from(await (await call(`/api/reports/file/${wr.file}?token=${bob.token}`)).arrayBuffer());
  ok(pdf.slice(0, 4).toString() === '%PDF' && pdf.length > 2500, `weekly PDF downloads (${pdf.length} bytes)`);
  if (process.env.SAVE_WEEKLY) fs.writeFileSync(process.env.SAVE_WEEKLY, pdf);

  // delivery
  let d = await J(call('/api/reports/send', { file: wr.file }, bob.token));
  ok(!d.sent && /no delivery set up/.test(d.summary), 'send explains when no email/Teams is set up');
  await call('/api/settings', { values: { SMTP_HOST: 'localhost', SMTP_PORT: '4992', SMTP_SECURE: 'off', REPORT_EMAIL_TO: 'boss@example.com', SMTP_FROM: 'TEKI <teki@example.com>', TEAMS_WEBHOOK_URL: 'http://localhost:4993/hook', EMAIL_VERIFICATION: 'off' } }, admin.token);
  s = await J(call('/api/state', null, admin.token));
  ok(s.delivery.email && s.delivery.teams, 'delivery shows as set up');
  const tr = await J(call('/api/reports/tasks', {}, bob.token));
  d = await J(call('/api/reports/send', { file: tr.file }, bob.token));
  ok(d.sent && /emailed to boss@example.com/.test(d.summary) && /posted to Teams/.test(d.summary), 'report emailed and posted to Teams: ' + d.summary);
  ok(smtpMails.length === 1 && smtpMails[0].includes('Actionable task report') && smtpMails[0].includes(tr.file) && smtpMails[0].includes('application/pdf'), 'email has the PDF attached');
  const card = teamsPosts.at(-1);
  ok(card.attachments[0].contentType === 'application/vnd.microsoft.card.adaptive' && JSON.stringify(card).includes('Open tasks'), 'Teams gets an Adaptive Card with facts');
  ok((await call('/api/reports/send', { file: '../data/auth.json' }, bob.token)).status === 404, 'send rejects path tricks');
};
