// Security advisories watcher (v5.4): vendor PSIRT feeds, Microsoft/OS notices, CISA KEV, NVD critical CVEs,
// and cloud / AI vendor security bulletins and status pages. Items are normalised and kept in data/advisories.json.
// The server (server.js) decides what to post, who to alert, which tickets to open and what to email.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FILE = require('./paths').at('data', 'advisories.json');
const UA = 'Mozilla/5.0 (TEKI-SUPPORT advisory watcher)';
const MAX_ITEMS = 1500;
const LOOKBACK_DAYS = 14;

// Vendors that the Canadian Centre for Cyber Security republishes (used where a vendor has no public feed)
const CCCS_NETWORK = ['Juniper', 'HPE', 'Aruba', 'Check Point', 'MikroTik', 'Ubiquiti', 'Zyxel', 'WatchGuard', 'F5', 'Citrix', 'SonicWall', 'TP-Link', 'D-Link', 'Netgear', 'Extreme', 'Arista', 'Huawei', 'Ruckus', 'Cambium', 'Synology', 'QNAP'];
const CCCS_SERVER = ['VMware', 'Broadcom', 'Dell', 'Veeam', 'Nutanix', 'Citrix'];

const SOURCES = [
  // ---- network infrastructure ----
  { id: 'cisco', vendor: 'Cisco', group: 'network', type: 'rss', url: 'https://sec.cloudapps.cisco.com/security/center/psirtrss20/CiscoSecurityAdvisory.xml' },
  { id: 'fortinet', vendor: 'Fortinet', group: 'network', type: 'rss', url: 'https://filestore.fortinet.com/fortiguard/rss/ir.xml' },
  { id: 'paloalto', vendor: 'Palo Alto Networks', group: 'network', type: 'rss', url: 'https://security.paloaltonetworks.com/rss.xml' },
  { id: 'sophos', vendor: 'Sophos', group: 'network', type: 'rss', url: 'https://www.sophos.com/en-us/security-advisories/feed' },
  { id: 'cccs-network', vendor: 'Juniper, HPE Aruba, Check Point, MikroTik, Ubiquiti and more', group: 'network', type: 'cccs', vendors: CCCS_NETWORK, url: 'https://www.cyber.gc.ca/api/cccs/rss/v1/get?feed=alerts_advisories&lang=en', note: 'via Canadian Centre for Cyber Security (these vendors have no public feed)' },
  // ---- Microsoft + OS / server ----
  { id: 'msrc', vendor: 'Microsoft', group: 'microsoft-os', type: 'msrc', url: 'https://api.msrc.microsoft.com/update-guide/rss' },
  { id: 'ubuntu', vendor: 'Ubuntu', group: 'microsoft-os', type: 'rss', url: 'https://ubuntu.com/security/notices/rss.xml' },
  { id: 'redhat', vendor: 'Red Hat', group: 'microsoft-os', type: 'redhat', url: 'https://access.redhat.com/hydra/rest/securitydata/csaf.json?severity=critical&per_page=50' },
  { id: 'cccs-server', vendor: 'VMware/Broadcom, Dell, Veeam, Nutanix', group: 'microsoft-os', type: 'cccs', vendors: CCCS_SERVER, url: 'https://www.cyber.gc.ca/api/cccs/rss/v1/get?feed=alerts_advisories&lang=en', note: 'via Canadian Centre for Cyber Security' },
  // ---- CISA KEV + NVD ----
  { id: 'cisa-kev', vendor: 'CISA KEV (actively exploited)', group: 'kev-nvd', type: 'kev', url: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json' },
  { id: 'nvd-critical', vendor: 'NVD critical CVEs', group: 'kev-nvd', type: 'nvd', url: 'https://services.nvd.nist.gov/rest/json/cves/2.0?cvssV3Severity=CRITICAL' },
  // ---- cloud & AI vendors ----
  { id: 'aws', vendor: 'AWS', group: 'cloud-ai', type: 'rss', url: 'https://aws.amazon.com/security/security-bulletins/rss/feed/' },
  { id: 'gcp', vendor: 'Google Cloud', group: 'cloud-ai', type: 'rss', url: 'https://cloud.google.com/feeds/google-cloud-security-bulletins.xml' },
  { id: 'azure-status', vendor: 'Azure', group: 'cloud-ai', type: 'rss', kind: 'status', url: 'https://azure.status.microsoft/en-us/status/feed/' },
  { id: 'openai-status', vendor: 'OpenAI', group: 'cloud-ai', type: 'rss', kind: 'status', url: 'https://status.openai.com/history.rss' },
  { id: 'anthropic-status', vendor: 'Anthropic', group: 'cloud-ai', type: 'rss', kind: 'status', url: 'https://status.anthropic.com/history.rss' }
];
const GROUPS = { network: 'Network infrastructure', 'microsoft-os': 'Microsoft + OS/Server', 'kev-nvd': 'CISA KEV + NVD critical', 'cloud-ai': 'Cloud & AI vendors' };
const SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Info'];

// ---------- storage ----------
let db = { items: [], seen: {}, sources: {}, disabled: [], watchlist: [], ticketed: {}, seeded: false, lastDigest: null };
try { db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first run */ }
function save() { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(db)); }

// ---------- tiny RSS / Atom parser (no dependencies) ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e.toLowerCase()] ?? m));
const stripHtml = s => decode(decode(s)).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}
function parseFeed(xml) {
  xml = String(xml || '').replace(/^﻿/, '');
  const out = [];
  const re = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[2];
    let link = decode(tag(b, 'link')).trim();
    if (!link) { const l = b.match(/<link[^>]*href="([^"]+)"/i); link = l ? decode(l[1]) : ''; }
    out.push({
      title: stripHtml(tag(b, 'title')),
      link,
      guid: stripHtml(tag(b, 'guid') || tag(b, 'id')) || link,
      date: stripHtml(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date')),
      desc: tag(b, 'description') || tag(b, 'content') || tag(b, 'summary') || tag(b, 'content:encoded')
    });
  }
  return out;
}

// ---------- normalising ----------
const CVE_RE = /CVE-\d{4}-\d{4,7}/gi;
const cvesIn = t => [...new Set((String(t).match(CVE_RE) || []).map(c => c.toUpperCase()))].slice(0, 20);
function severityIn(text) {
  const t = String(text);
  let m = t.match(/(?:severity|impact rating)\s*(?:\(sir\))?\s*[:\-]?\s*(critical|high|important|medium|moderate|low|informational|info)\b/i)
    || t.match(/\((critical|high|medium|low)\)/i);
  if (m) return normSev(m[1]);
  m = t.match(/CVSS(?:v?3(?:\.\d)?)?\s*(?:base)?\s*score\s*[:\-]?\s*(\d{1,2}(?:\.\d)?)/i);
  if (m) return scoreSev(+m[1]);
  return null;
}
function normSev(s) {
  s = String(s || '').toLowerCase();
  if (s === 'critical') return 'Critical';
  if (s === 'high' || s === 'important') return 'High';
  if (s === 'medium' || s === 'moderate') return 'Medium';
  if (s === 'low') return 'Low';
  if (s.startsWith('info')) return 'Info';
  return null;
}
const scoreSev = n => (n >= 9 ? 'Critical' : n >= 7 ? 'High' : n >= 4 ? 'Medium' : n > 0 ? 'Low' : null);
const idOf = (src, key) => src + ':' + crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 16);
const toIso = d => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString(); };

function item(src, o) {
  const text = stripHtml(o.desc || '');
  return {
    id: idOf(src.id, o.key || o.link || o.title), source: src.id, group: src.group, vendor: o.vendor || src.vendor.split(',')[0].split(' (')[0],
    title: String(o.title || '').slice(0, 300), url: o.link || '', published: toIso(o.date), kind: src.kind || 'advisory',
    severity: o.severity !== undefined ? o.severity : (src.kind === 'status' ? null : severityIn(o.title + ' ' + text)),
    cves: o.cves || cvesIn(o.title + ' ' + text), kev: !!o.kev,
    summary: text.replace(CVE_RE, '').replace(/[\s,;()]+/g, '').length < 20 ? '' : text.slice(0, 400) // drop summaries that are only a CVE list
  };
}

const ADAPTERS = {
  rss: (src, body) => parseFeed(body).map(e => item(src, { title: e.title, link: e.link, key: e.guid, date: e.date, desc: e.desc })),
  msrc: (src, body) => parseFeed(body)
    .filter(e => /information published/i.test(stripHtml(e.desc)) && !/^chromium:/i.test(e.title))
    .map(e => item(src, { title: e.title, link: e.link, key: e.guid, date: e.date, desc: '' })),
  cccs: (src, body) => parseFeed(body).map(e => {
    const v = src.vendors.find(n => new RegExp(`^\\[?${n.replace(/[-]/g, '\\-')}\\b`, 'i').test(e.title));
    return v ? item(src, { vendor: v, title: e.title, link: e.link, key: e.guid, date: e.date, desc: e.desc }) : null;
  }).filter(Boolean),
  kev: (src, body) => {
    const d = JSON.parse(body);
    const since = Date.now() - LOOKBACK_DAYS * 864e5;
    return (d.vulnerabilities || []).filter(v => Date.parse(v.dateAdded) >= since).map(v => item(src, {
      vendor: v.vendorProject, title: `${v.cveID}: ${v.vulnerabilityName}`, key: v.cveID, date: v.dateAdded,
      link: `https://nvd.nist.gov/vuln/detail/${v.cveID}`, desc: `${v.shortDescription} Required action: ${v.requiredAction} Due: ${v.dueDate}.` +
        (v.knownRansomwareCampaignUse === 'Known' ? ' Used in ransomware campaigns.' : ''), severity: 'Critical', cves: [v.cveID], kev: true
    }));
  },
  nvd: (src, body) => (JSON.parse(body).vulnerabilities || []).map(({ cve }) => {
    const m = (cve.metrics && (cve.metrics.cvssMetricV31 || cve.metrics.cvssMetricV40 || cve.metrics.cvssMetricV30)) || [];
    const sev = m[0] ? normSev((m[0].cvssData || {}).baseSeverity) : 'Critical';
    const desc = ((cve.descriptions || []).find(d => d.lang === 'en') || {}).value || '';
    const vendor = ((cve.affected || [])[0] || {}).affectedData?.[0]?.vendor || (desc.match(/^([A-Z][\w.-]+)/) || [])[1] || 'NVD';
    return item(src, { vendor, title: `${cve.id}: ${desc.slice(0, 140)}`, key: cve.id, date: cve.published, link: `https://nvd.nist.gov/vuln/detail/${cve.id}`, desc, severity: sev, cves: [cve.id] });
  }),
  redhat: (src, body) => (JSON.parse(body) || []).map(a => item(src, {
    title: `${a.RHSA}: ${(a.released_packages || [])[0] ? String(a.released_packages[0]).split('-0:')[0] : 'Red Hat update'} (${(a.CVEs || []).slice(0, 3).join(', ')}${(a.CVEs || []).length > 3 ? ` +${a.CVEs.length - 3} more` : ''})`,
    key: a.RHSA, date: a.released_on, link: `https://access.redhat.com/errata/${a.RHSA}`, desc: '', severity: normSev(a.severity), cves: (a.CVEs || []).slice(0, 20)
  }))
};

// URL for this run (date windows for NVD / Red Hat); tests can point sources at local files
function urlFor(src) {
  const test = process.env.ADVISORY_TEST_FEEDS ? JSON.parse(process.env.ADVISORY_TEST_FEEDS) : null;
  if (test) return test[src.id] || null;
  if (src.type === 'nvd') {
    const end = new Date(), start = new Date(Date.now() - 3 * 864e5);
    const f = d => d.toISOString().slice(0, 23);
    return `${src.url}&pubStartDate=${f(start)}&pubEndDate=${f(end)}`;
  }
  if (src.type === 'redhat') return `${src.url}&after=${new Date(Date.now() - LOOKBACK_DAYS * 864e5).toISOString().slice(0, 10)}`;
  return src.url;
}

async function download(src, url) {
  const headers = { 'user-agent': UA, accept: '*/*' };
  if (src.type === 'nvd' && process.env.NVD_API_KEY) headers.apiKey = process.env.NVD_API_KEY.trim();
  if (/^file:/.test(url)) return fs.readFileSync(new URL(url), 'utf8');
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
// cache: url -> Promise<body>, so sources sharing one feed (CCCS) download it once per check
async function fetchSource(src, cache = {}) {
  const url = urlFor(src);
  if (!url) return [];
  cache[url] = cache[url] || download(src, url);
  return ADAPTERS[src.type](src, await cache[url]);
}

// fetch everything enabled; returns { fresh: [new items], errors: [] }
let running = null;
function check() {
  if (running) return running;
  running = (async () => {
    const cache = {};
    const fresh = [], errors = [];
    const since = Date.now() - LOOKBACK_DAYS * 864e5;
    for (const src of SOURCES) {
      if (db.disabled.includes(src.id)) continue;
      const st = db.sources[src.id] = db.sources[src.id] || {};
      try {
        let list = await fetchSource(src, cache);
        list = list.filter(i => Date.parse(i.published) >= (src.kind === 'status' ? Date.now() - 3 * 864e5 : since));
        let n = 0;
        for (const i of list) {
          if (db.seen[i.id]) continue;
          db.seen[i.id] = Date.now(); n++;
          db.items.push(i);
          if (db.seeded) fresh.push(i);
        }
        Object.assign(st, { at: new Date().toISOString(), ok: true, error: null, count: list.length, added: n });
      } catch (e) {
        Object.assign(st, { at: new Date().toISOString(), ok: false, error: String(e.message || e).slice(0, 160) });
        errors.push({ source: src.id, error: st.error });
      }
    }
    // KEV marks matching CVEs in other items as actively exploited
    const kevCves = new Set(db.items.filter(i => i.kev).flatMap(i => i.cves));
    for (const i of db.items) if (!i.kev && i.cves.some(c => kevCves.has(c))) i.kev = true;
    db.items.sort((a, b) => b.published.localeCompare(a.published));
    if (db.items.length > MAX_ITEMS) db.items.length = MAX_ITEMS;
    const cut = Date.now() - 60 * 864e5;
    for (const [k, t] of Object.entries(db.seen)) if (t < cut) delete db.seen[k];
    const firstRun = !db.seeded;
    db.seeded = true;
    save();
    return { fresh, errors, firstRun, total: db.items.length };
  })().finally(() => { running = null; });
  return running;
}

// ---------- watchlist ----------
const words = s => String(s || '').toLowerCase().split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
function matches(i) {
  const hay = `${i.vendor} ${i.title} ${i.summary}`.toLowerCase();
  return db.watchlist.filter(w => words(w.keywords || w.product).some(k => {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, 'i').test(hay);
  }));
}
function setWatchlist(list) {
  db.watchlist = (Array.isArray(list) ? list : []).slice(0, 100).map((w, n) => ({
    id: w.id || crypto.randomBytes(4).toString('hex'),
    product: String(w.product || '').trim().slice(0, 80),
    keywords: String(w.keywords || '').trim().slice(0, 300),
    owners: (Array.isArray(w.owners) ? w.owners : String(w.owners || '').split(/[\s,]+/)).map(x => String(x).replace(/^@/, '').toLowerCase()).filter(Boolean).slice(0, 10)
  })).filter(w => w.product);
  save();
  return db.watchlist;
}
function setDisabled(ids) { db.disabled = (ids || []).filter(id => SOURCES.some(s => s.id === id)); save(); }
const urgent = i => i.kev || i.severity === 'Critical';

function list({ group, vendor, severity, q, watch, limit = 200 } = {}) {
  let out = db.items;
  if (group) out = out.filter(i => i.group === group);
  if (vendor) out = out.filter(i => i.vendor.toLowerCase() === String(vendor).toLowerCase());
  if (severity === 'urgent') out = out.filter(urgent);
  else if (severity) out = out.filter(i => i.severity === severity);
  if (q) { const t = String(q).toLowerCase(); out = out.filter(i => `${i.vendor} ${i.title} ${i.summary} ${i.cves.join(' ')}`.toLowerCase().includes(t)); }
  if (watch) out = out.filter(i => matches(i).length);
  return out.slice(0, Math.min(500, limit)).map(i => ({ ...i, watch: matches(i).map(w => w.product) }));
}
function info() {
  return {
    groups: GROUPS, severities: SEVERITIES,
    sources: SOURCES.map(s => ({ id: s.id, vendor: s.vendor, group: s.group, kind: s.kind || 'advisory', note: s.note || '', enabled: !db.disabled.includes(s.id), ...db.sources[s.id] })),
    watchlist: db.watchlist, total: db.items.length, seeded: db.seeded,
    vendors: [...new Set(db.items.map(i => i.vendor))].sort()
  };
}
const ticketed = id => db.ticketed[id];
function markTicketed(id, ticketId) { db.ticketed[id] = ticketId; save(); }
function digestItems(sinceIso) { return db.items.filter(i => i.published >= sinceIso || (db.seen[i.id] && db.seen[i.id] >= Date.parse(sinceIso))).filter(i => i.kind !== 'status'); }
const lastDigest = () => db.lastDigest;
function setLastDigest(d) { db.lastDigest = d; save(); }
function rename(o, n) { let c = false; for (const w of db.watchlist) w.owners = w.owners.map(x => (x === o ? (c = true, n) : x)); if (c) save(); }

module.exports = { SOURCES, GROUPS, check, list, info, matches, setWatchlist, setDisabled, urgent, ticketed, markTicketed, digestItems, lastDigest, setLastDigest, rename, parseFeed, ADAPTERS };
