// Report delivery: email (SMTP via nodemailer) and Microsoft Teams (Workflows webhook).
const nodemailer = require('nodemailer');
const env = k => (process.env[k] || '').trim();

const smtpReady = () => !!env('SMTP_HOST');
const emailReady = () => !!(env('SMTP_HOST') && env('REPORT_EMAIL_TO'));
const teamsReady = () => !!env('TEAMS_WEBHOOK_URL');

async function sendEmail({ subject, text, attachments = [], to, html, bcc }) {
  const port = +(env('SMTP_PORT') || 465);
  const secure = env('SMTP_SECURE') ? env('SMTP_SECURE') === 'on' : port === 465;
  const t = nodemailer.createTransport({
    host: env('SMTP_HOST'), port, secure,
    auth: env('SMTP_USER') ? { user: env('SMTP_USER'), pass: env('SMTP_PASS') } : undefined,
    tls: { minVersion: 'TLSv1.2' }, connectionTimeout: 20000
  });
  const info = await t.sendMail({
    from: env('SMTP_FROM') || env('SMTP_USER') || 'TEKI SUPPORT <teki@localhost>',
    to: to || env('REPORT_EMAIL_TO'), bcc, subject, text, html, attachments
  });
  return info.messageId;
}

async function sendTeams({ title, text, facts = [] }) {
  const card = {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
        body: [
          { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
          ...(facts.length ? [{ type: 'FactSet', facts: facts.map(([t, v]) => ({ title: t, value: String(v) })) }] : []),
          { type: 'TextBlock', text, wrap: true, spacing: 'Medium' }
        ]
      }
    }]
  };
  const r = await fetch(env('TEAMS_WEBHOOK_URL'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(card), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Teams webhook HTTP ${r.status}`);
  return true;
}

// Send to every configured channel; returns a short human summary.
async function deliver({ subject, text, facts, attachments }) {
  const out = [];
  if (emailReady()) {
    try { await sendEmail({ subject, text, attachments }); out.push(`emailed to ${env('REPORT_EMAIL_TO')}`); }
    catch (e) { out.push(`email failed: ${e.message}`); }
  }
  if (teamsReady()) {
    try { await sendTeams({ title: subject, text: text + (attachments && attachments.length ? '\n\nThe PDF is in TEKI > Reports.' : ''), facts }); out.push('posted to Teams'); }
    catch (e) { out.push(`Teams failed: ${e.message}`); }
  }
  return { sent: out.some(x => !/failed/.test(x)), summary: out.length ? out.join('; ') : 'no delivery set up (add email or Teams in Agents > Settings)' };
}

// Branded email to one or more people (verification codes, VirusTotal reports, announcements)
const htmlEsc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function brandHtml(title, bodyHtml) {
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #e3e6ec;border-radius:12px;overflow:hidden">
  <div style="background:#1d2433;color:#fff;padding:16px 20px;font-size:18px;font-weight:700">TEKI <span style="color:#8fb0ff;font-size:12px;letter-spacing:4px">SUPPORT</span></div>
  <div style="padding:20px;color:#1c2230;font-size:14px;line-height:1.5"><h2 style="margin:0 0 12px;font-size:17px">${htmlEsc(title)}</h2>${bodyHtml}</div>
  <div style="padding:12px 20px;background:#f6f7f9;color:#6b7385;font-size:12px">Sent by your TEKI SUPPORT chat server.</div></div>`;
}
async function sendMail({ to, bcc, subject, text, bodyHtml }) {
  if (!smtpReady()) throw new Error('Email is not set up on this TEKI server yet (Admin > Settings > Email).');
  return sendEmail({ to, bcc, subject, text, html: bodyHtml ? brandHtml(subject, bodyHtml) : undefined });
}

module.exports = { deliver, emailReady, teamsReady, smtpReady, sendMail, htmlEsc };
