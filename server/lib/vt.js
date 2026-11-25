// VirusTotal: reputation lookups, URL scans (v5.5), sender-domain checks and suspicious-email analysis (v5.5).
// Files are never uploaded. A URL scan sends that URL to VirusTotal (shared with their community).
const env = k => (process.env[k] || '').trim();
const base = () => (env('VT_BASE_URL') || 'https://www.virustotal.com/api/v3').replace(/\/$/, '');
const gui = 'https://www.virustotal.com/gui';

function classify(q) {
  q = String(q || '').trim().replace(/^hxxps?/i, m => m.replace(/xx/i, 'tt')).replace(/\[\.\]/g, '.');
  if (/^[a-f0-9]{32}$|^[a-f0-9]{40}$|^[a-f0-9]{64}$/i.test(q)) return { type: 'file', id: q.toLowerCase(), path: `/files/${q.toLowerCase()}`, link: `${gui}/file/${q.toLowerCase()}` };
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(q) && q.split('.').every(n => +n <= 255)) return { type: 'ip', id: q, path: `/ip_addresses/${q}`, link: `${gui}/ip-address/${q}` };
  if (/^https?:\/\//i.test(q)) {
    const id = Buffer.from(q).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    return { type: 'url', id: q, path: `/urls/${id}`, link: `${gui}/url/${id}` };
  }
  if (/^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i.test(q)) return { type: 'domain', id: q.toLowerCase(), path: `/domains/${q.toLowerCase()}`, link: `${gui}/domain/${q.toLowerCase()}` };
  return null;
}

async function lookup(q) {
  if (!env('VIRUSTOTAL_API_KEY')) return { error: 'VirusTotal is not connected. An admin can add the API key in Agents > Settings > VirusTotal (free key at virustotal.com).' };
  const c = classify(q);
  if (!c) return { error: 'Give a URL, domain, IPv4 address, or file hash (MD5/SHA-1/SHA-256).' };
  const r = await fetch(base() + c.path, { headers: { 'x-apikey': env('VIRUSTOTAL_API_KEY'), accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  const d = await r.json().catch(() => ({}));
  if (r.status === 404) return { ...c, notFound: true };
  if (r.status === 429) return { error: 'VirusTotal rate limit reached (free keys allow 4 lookups per minute). Try again shortly.' };
  if (!r.ok) return { error: `VirusTotal error: ${(d.error && d.error.message) || r.status}` };
  const at = d.data.attributes || {};
  const st = at.last_analysis_stats || {};
  return {
    ...c, stats: { malicious: st.malicious || 0, suspicious: st.suspicious || 0, harmless: st.harmless || 0, undetected: st.undetected || 0 },
    reputation: at.reputation, analyzedAt: at.last_analysis_date ? new Date(at.last_analysis_date * 1000).toISOString() : null,
    name: at.meaningful_name || null, categories: [...new Set(Object.values(at.categories || {}))].slice(0, 4), country: at.country || null, owner: at.as_owner || null
  };
}

function format(r) {
  if (r.error) return r.error;
  if (r.notFound) return `VirusTotal has no report for this ${r.type} (${r.id}). No report does not mean it is safe.\n${r.link}`;
  const s = r.stats, engines = s.malicious + s.suspicious + s.harmless + s.undetected;
  const verdict = s.malicious >= 3 ? 'LIKELY MALICIOUS' : s.malicious > 0 || s.suspicious > 0 ? 'SUSPICIOUS - review' : 'No engines flagged it';
  return `VirusTotal ${r.type}: **${r.id}**${r.name ? ` (${r.name})` : ''}\n` +
    `Verdict: **${verdict}** - ${s.malicious} malicious, ${s.suspicious} suspicious, ${s.harmless} harmless, ${s.undetected} undetected (${engines} engines)\n` +
    `${r.reputation !== undefined ? `Community reputation: ${r.reputation}. ` : ''}${r.categories.length ? `Categories: ${r.categories.join(', ')}. ` : ''}${r.owner ? `Network: ${r.owner}${r.country ? ' (' + r.country + ')' : ''}. ` : ''}` +
    `${r.analyzedAt ? `Last analysed ${new Date(r.analyzedAt).toLocaleString()}.` : ''}\n${r.link}`;
}

const dnsMod = require('dns').promises;
let dns = dnsMod;
const setDns = d => { dns = d || dnsMod; };
const key = () => env('VIRUSTOTAL_API_KEY');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const NOKEY = 'VirusTotal is not connected. An admin can add the API key in Admin > Settings > VirusTotal (free key at virustotal.com).';

// ---------- 1. submit a URL for a fresh scan, then wait for the result ----------
async function scanUrl(url, { waitMs = 60000, pollMs = 5000 } = {}) {
  if (!key()) return { error: NOKEY };
  url = String(url || '').trim().replace(/^hxxp/i, 'http').replace(/\[\.\]/g, '.');
  if (!/^https?:\/\/[^\s]{3,2000}$/i.test(url)) return { error: 'Give a full URL starting with http:// or https://' };
  const r = await fetch(base() + '/urls', { method: 'POST', headers: { 'x-apikey': key(), accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ url }), signal: AbortSignal.timeout(20000) });
  const d = await r.json().catch(() => ({}));
  if (r.status === 429) return { error: 'VirusTotal rate limit reached (free keys allow 4 requests per minute). Try again shortly.' };
  if (!r.ok) return { error: `VirusTotal error: ${(d.error && d.error.message) || r.status}` };
  const analysisId = d.data && d.data.id;
  const c = classify(url);
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await sleep(pollMs);
    const a = await fetch(`${base()}/analyses/${encodeURIComponent(analysisId)}`, { headers: { 'x-apikey': key(), accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    const ad = await a.json().catch(() => ({}));
    if (a.status === 429) continue;
    const at = (ad.data && ad.data.attributes) || {};
    if (at.status === 'completed') {
      const st = at.stats || {};
      return { ...c, scanned: true, analysisId, stats: { malicious: st.malicious || 0, suspicious: st.suspicious || 0, harmless: st.harmless || 0, undetected: st.undetected || 0 },
        analyzedAt: at.date ? new Date(at.date * 1000).toISOString() : new Date().toISOString(), categories: [], reputation: undefined };
    }
  }
  return { ...c, pending: true, analysisId, note: 'VirusTotal is still scanning. Open the link in a minute for the result.' };
}

// ---------- 2. sender email address: domain reputation + mail records ----------
const FREEMAIL = ['gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yandex.com', 'qq.com'];
async function dnsTxt(name) { try { return (await dns.resolveTxt(name)).map(x => x.join('')); } catch (e) { return e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? [] : null; } }
async function emailDomain(address) {
  const m = String(address || '').trim().toLowerCase().match(/^[^\s@<>]+@((?:[a-z0-9-]{1,63}\.)+[a-z]{2,63})$/);
  if (!m) return { error: 'Type an email address like name@company.com' };
  const domain = m[1];
  const out = { address: address.trim(), domain, freemail: FREEMAIL.includes(domain), flags: [] };
  try { out.mx = (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map(x => x.exchange).slice(0, 5); }
  catch (e) { out.mx = e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? [] : null; }
  const txt = await dnsTxt(domain), dm = await dnsTxt('_dmarc.' + domain);
  out.spf = txt === null ? null : (txt.find(t => /^v=spf1/i.test(t)) || '');
  out.dmarc = dm === null ? null : (dm.find(t => /^v=DMARC1/i.test(t)) || '');
  out.dmarcPolicy = out.dmarc ? ((out.dmarc.match(/;\s*p=(\w+)/i) || [])[1] || 'none').toLowerCase() : null;
  if (out.mx && !out.mx.length) out.flags.push('Domain has no mail servers (MX) - it cannot receive replies; often seen with spoofed or throw-away senders.');
  if (out.spf === '') out.flags.push('No SPF record - anyone can send email pretending to be this domain.');
  if (out.dmarc === '') out.flags.push('No DMARC record - spoofed mail from this domain is not blocked.');
  else if (out.dmarcPolicy === 'none') out.flags.push('DMARC policy is "none" (monitor only) - spoofed mail is not blocked.');
  if (out.mx === null || out.spf === null) out.dnsError = 'DNS lookup failed on the server (check its internet/DNS).';
  out.vt = key() ? await lookup(domain) : { error: NOKEY };
  if (out.vt.stats && out.vt.stats.malicious) out.flags.unshift(`VirusTotal: ${out.vt.stats.malicious} engines flag this domain as malicious.`);
  out.verdict = out.vt.stats && out.vt.stats.malicious >= 3 ? 'Dangerous' : out.flags.length >= 2 || (out.vt.stats && (out.vt.stats.malicious || out.vt.stats.suspicious)) ? 'Suspicious' : out.flags.length ? 'Caution' : 'No problems found';
  return out;
}
function formatDomain(r) {
  if (r.error) return r.error;
  return `📧 Sender check: **${r.address}** → domain **${r.domain}**${r.freemail ? ' (free email provider)' : ''}\nVerdict: **${r.verdict}**\n` +
    `- Mail servers (MX): ${r.mx === null ? 'lookup failed' : r.mx.length ? r.mx.join(', ') : 'none'}\n- SPF: ${r.spf === null ? 'lookup failed' : r.spf ? 'yes' : 'missing'} · DMARC: ${r.dmarc === null ? 'lookup failed' : r.dmarc ? 'p=' + r.dmarcPolicy : 'missing'}\n` +
    `- VirusTotal: ${r.vt.error ? r.vt.error : r.vt.notFound ? 'no report' : `${r.vt.stats.malicious} malicious, ${r.vt.stats.suspicious} suspicious`}` +
    (r.flags.length ? '\n' + r.flags.map(f => '⚠️ ' + f).join('\n') : '') + (r.vt.link ? `\n${r.vt.link}` : '');
}

// ---------- 3. suspicious email analyzer (.eml / pasted "show original") ----------
const crypto = require('crypto');
function unfold(h) { return h.replace(/\r?\n[ \t]+/g, ' '); }
function parseHeaders(block) {
  const out = [];
  for (const line of unfold(block).split(/\r?\n/)) { const m = line.match(/^([\w-]+):\s*(.*)$/); if (m) out.push([m[1].toLowerCase(), m[2]]); }
  return out;
}
const hget = (hs, k) => (hs.find(h => h[0] === k) || [])[1] || '';
const hall = (hs, k) => hs.filter(h => h[0] === k).map(h => h[1]);
function decodeWords(s) {
  return String(s || '').replace(/=\?([\w-]+)\?([bq])\?([^?]*)\?=/gi, (_, cs, enc, txt) => {
    try { const b = enc.toLowerCase() === 'b' ? Buffer.from(txt, 'base64') : Buffer.from(txt.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'binary'); return b.toString(/utf-?8/i.test(cs) ? 'utf8' : 'latin1'); } catch { return txt; }
  });
}
function decodeBody(body, enc) {
  enc = String(enc || '').toLowerCase();
  if (enc.includes('base64')) { try { return Buffer.from(body.replace(/\s+/g, ''), 'base64'); } catch { return Buffer.from(body); } }
  if (enc.includes('quoted-printable')) return Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'binary');
  return Buffer.from(body, 'binary');
}
function splitPart(raw) {
  const i = raw.search(/\r?\n\r?\n/);
  return i < 0 ? { head: raw, body: '' } : { head: raw.slice(0, i), body: raw.slice(i).replace(/^\r?\n\r?\n/, '') };
}
function walk(raw, acc, depth = 0) {
  const { head, body } = splitPart(raw);
  const hs = parseHeaders(head);
  const ct = hget(hs, 'content-type') || 'text/plain';
  const disp = hget(hs, 'content-disposition');
  const enc = hget(hs, 'content-transfer-encoding');
  const bnd = (ct.match(/boundary="?([^";]+)"?/i) || [])[1];
  if (/^multipart\//i.test(ct) && bnd && depth < 8) {
    const parts = body.split(new RegExp(`\\r?\\n?--${bnd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?\\r?\\n?`)).slice(1);
    for (const p of parts) if (p.trim() && p.trim() !== '--') walk(p, acc, depth + 1);
    return acc;
  }
  const name = decodeWords((disp.match(/filename\*?="?([^";]+)"?/i) || ct.match(/name="?([^";]+)"?/i) || [])[1] || '');
  const buf = decodeBody(body, enc);
  if (name || /attachment/i.test(disp) || (!/^text\//i.test(ct) && !/^message\//i.test(ct))) {
    if (buf.length) acc.attachments.push({ name: name || '(unnamed)', type: ct.split(';')[0].trim(), size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
  } else if (/^text\/html/i.test(ct)) acc.html += buf.toString('utf8') + '\n';
  else acc.text += buf.toString('utf8') + '\n';
  return acc;
}
const domainOf = addr => ((String(addr).match(/@([a-z0-9.-]+\.[a-z]{2,})/i) || [])[1] || '').toLowerCase();
const RISKY_EXT = /\.(exe|scr|com|bat|cmd|ps1|vbs|vbe|js|jse|wsf|hta|msi|iso|img|lnk|jar|html?|svg|docm|xlsm|pptm|one|zip|rar|7z|cab)$/i;
const isPrivateIp = ip => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(ip);
const URGENT = /\b(urgent|immediately|verify your account|password (?:will )?expire|suspend(?:ed)?|unusual (?:sign-?in|activity)|invoice|payment (?:failed|overdue)|wire transfer|gift ?card|click (?:here|below)|confirm your (?:identity|details))\b/i;

function parseEmail(raw) {
  raw = String(raw || '').replace(/^﻿/, '');
  if (raw.length < 20 || !/^[\w-]+:\s/m.test(raw)) throw new Error('Paste the full email source with headers (Outlook: File > Properties > Internet headers + body, or save as .eml; Gmail: ⋮ > Show original).');
  const { head } = splitPart(raw);
  const hs = parseHeaders(head);
  const acc = walk(raw, { text: '', html: '', attachments: [] });
  const from = decodeWords(hget(hs, 'from')), replyTo = decodeWords(hget(hs, 'reply-to')), returnPath = hget(hs, 'return-path');
  const auth = hall(hs, 'authentication-results').join(' ; ') + ' ' + hall(hs, 'arc-authentication-results').join(' ; ');
  const res = k => ((auth.match(new RegExp(`\\b${k}=(\\w+)`, 'i')) || [])[1] || '').toLowerCase() || null;
  const received = hall(hs, 'received');
  const ips = [...new Set(received.flatMap(r => r.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []).filter(ip => !isPrivateIp(ip) && ip.split('.').every(n => +n <= 255)))].slice(0, 10);
  const urlRe = /https?:\/\/[^\s"'<>()\]]+/gi;
  const urls = [...new Set([...(acc.text.match(urlRe) || []), ...(acc.html.match(urlRe) || [])].map(u => u.replace(/[.,;:!?]+$/, '').replace(/&amp;/g, '&')))]
    .filter(u => !/w3\.org|schemas\.microsoft\.com|purl\.org/i.test(u)).slice(0, 40);
  // links whose visible text shows a different domain than where they really go
  const mismatched = [];
  for (const m of acc.html.matchAll(/<a\b[^>]*href=["']?(https?:\/\/[^"'\s>]+)[^>]*>([\s\S]*?)<\/a>/gi)) {
    const shown = m[2].replace(/<[^>]+>/g, '').trim(), real = (m[1].match(/^https?:\/\/([^/:?#]+)/i) || [])[1] || '';
    const sd = (shown.match(/(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})/i) || [])[1];
    if (sd && real && !real.toLowerCase().endsWith(sd.toLowerCase().replace(/^www\./, ''))) mismatched.push({ shown: shown.slice(0, 80), real: m[1].slice(0, 120) });
  }
  const addrOf = h => { const m = String(h).match(/<([^<>]+@[^<>]+)>\s*$/); return m ? m[1] : h; }; // the real address is the one in <...>
  const fromDomain = domainOf(addrOf(from)), replyDomain = domainOf(addrOf(replyTo)), returnDomain = domainOf(addrOf(returnPath));
  const r = {
    subject: decodeWords(hget(hs, 'subject')), from, replyTo, returnPath, date: hget(hs, 'date'), messageId: hget(hs, 'message-id'),
    fromDomain, auth: { spf: res('spf'), dkim: res('dkim'), dmarc: res('dmarc') }, ips, urls, attachments: acc.attachments, mismatched: mismatched.slice(0, 10), flags: []
  };
  const F = (sev, t) => r.flags.push({ sev, text: t });
  for (const [k, v] of Object.entries(r.auth)) {
    if (v && /fail|softfail|permerror/.test(v)) F('high', `${k.toUpperCase()} = ${v}: the sender could not prove the email really comes from ${fromDomain || 'that domain'}.`);
    else if (!v || v === 'none') F('med', `${k.toUpperCase()} result missing (${v || 'no header'}).`);
  }
  if (replyDomain && fromDomain && replyDomain !== fromDomain) F('high', `Reply-To (${replyDomain}) is different from From (${fromDomain}) - replies go somewhere else.`);
  if (returnDomain && fromDomain && returnDomain !== fromDomain && !returnDomain.endsWith('.' + fromDomain)) F('med', `Return-Path domain (${returnDomain}) differs from From (${fromDomain}).`);
  const disp = (from.match(/^\s*"([^"]*)"/) || from.match(/^([^<]*)</) || [])[1] || '';
  const dispDomain = domainOf(disp);
  if (dispDomain && dispDomain !== fromDomain) F('high', `The display name shows "${disp.trim()}" but the real sender is ${fromDomain}.`);
  if (mismatched.length) F('high', `${mismatched.length} link(s) show one address but go to another (e.g. "${mismatched[0].shown}" → ${mismatched[0].real.slice(0, 60)}).`);
  const risky = acc.attachments.filter(a => RISKY_EXT.test(a.name));
  if (risky.length) F('high', `Risky attachment type: ${risky.map(a => a.name).join(', ')}.`);
  if (URGENT.test(r.subject + ' ' + acc.text.slice(0, 4000))) F('med', 'Pressure / urgency wording typical of phishing (urgent, verify your account, payment, gift card...).');
  if (FREEMAIL.includes(fromDomain) && /invoice|payment|account|bank|it support|helpdesk|microsoft|office ?365/i.test(r.subject + ' ' + from)) F('med', `Business-looking email sent from a free mailbox (${fromDomain}).`);
  return r;
}

async function analyzeEmail(raw, { maxLookups } = {}) {
  const r = parseEmail(raw);
  maxLookups = Math.max(0, +(maxLookups ?? (env('VT_EMAIL_MAX_LOOKUPS') || 4)));
  // what to check on VirusTotal, most useful first: attachments, links, sender domain, sending IPs
  const urlDomains = [...new Set(r.urls.map(u => (u.match(/^https?:\/\/([^/:?#]+)/i) || [])[1]).filter(Boolean).map(d => d.toLowerCase()))];
  const queue = [
    ...r.attachments.map(a => ({ kind: 'attachment', q: a.sha256, label: a.name })),
    ...r.urls.slice(0, 6).map(u => ({ kind: 'url', q: u, label: u })),
    ...(r.fromDomain ? [{ kind: 'sender domain', q: r.fromDomain, label: r.fromDomain }] : []),
    ...urlDomains.filter(d => d !== r.fromDomain).slice(0, 4).map(d => ({ kind: 'link domain', q: d, label: d })),
    ...r.ips.slice(0, 3).map(ip => ({ kind: 'sending IP', q: ip, label: ip }))
  ];
  r.checks = [];
  r.notChecked = 0;
  if (!key()) { r.vtError = NOKEY; r.notChecked = queue.length; }
  else for (const item of queue) {
    if (r.checks.length >= maxLookups) { r.notChecked++; continue; }
    let v; try { v = await lookup(item.q); } catch (e) { v = { error: e.message }; }
    r.checks.push({ ...item, result: v });
    if (v.error && /rate limit/i.test(v.error)) { r.notChecked += queue.length - r.checks.length; break; }
  }
  const bad = r.checks.filter(c => c.result.stats && c.result.stats.malicious > 0);
  for (const c of bad) r.flags.unshift({ sev: 'high', text: `VirusTotal: ${c.kind} ${c.label.slice(0, 80)} flagged by ${c.result.stats.malicious} engine(s).` });
  const high = r.flags.filter(f => f.sev === 'high').length, med = r.flags.filter(f => f.sev === 'med').length;
  r.score = Math.min(100, high * 30 + med * 10 + bad.length * 20);
  r.verdict = bad.some(c => c.result.stats.malicious >= 3) || r.score >= 60 ? 'Likely phishing / malicious' : r.score >= 30 ? 'Suspicious' : r.score >= 10 ? 'Some warning signs' : 'No strong warning signs';
  return r;
}
function formatEmail(r) {
  const vt = c => c.result.error ? c.result.error : c.result.notFound ? 'no VT report' : `${c.result.stats.malicious} malicious / ${c.result.stats.suspicious} suspicious`;
  return `📨 Email analysis: **${r.verdict}** (risk ${r.score}/100)\nSubject: ${r.subject || '(none)'}\nFrom: ${r.from || '?'}${r.replyTo ? ` · Reply-To: ${r.replyTo}` : ''}\n` +
    `SPF ${r.auth.spf || '-'} · DKIM ${r.auth.dkim || '-'} · DMARC ${r.auth.dmarc || '-'} · ${r.urls.length} link(s) · ${r.attachments.length} attachment(s)\n` +
    (r.flags.length ? r.flags.map(f => `${f.sev === 'high' ? '🔴' : '🟡'} ${f.text}`).join('\n') + '\n' : '') +
    (r.checks.length ? 'VirusTotal: ' + r.checks.map(c => `${c.kind} ${c.label.slice(0, 50)}: ${vt(c)}`).join(' | ') : (r.vtError || '')) +
    (r.notChecked ? `\n(${r.notChecked} more item(s) not checked to stay within the VirusTotal free limit)` : '');
}

module.exports = { lookup, format, classify, scanUrl, emailDomain, formatDomain, parseEmail, analyzeEmail, formatEmail, setDns };
