// Local accounts and sessions for TEKI SUPPORT.
// Username + full name + email + password. Email verification (6-digit code) and optional
// 2-step sign-in (email code) when the server's email (SMTP) is set up.
// Passwords and codes are hashed with scrypt; sessions are random tokens. Stored in data/auth.json.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FILE = require('./paths').at('data', 'auth.json');
const SESSION_DAYS = 7;
const CODE_MINUTES = 15;
let db = { users: {}, sessions: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first run */ }

// migrate v2 accounts (keyed by email) to username keys
for (const [key, u] of Object.entries(db.users)) {
  if (u.username) continue;
  let base = (u.email || key).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 20) || 'user';
  let name = base, n = 1;
  while (db.users[name]) name = base + ++n;
  delete db.users[key];
  db.users[name] = { ...u, username: name };
  for (const s of Object.values(db.sessions)) if (s.email === key) { s.username = name; delete s.email; }
}

// first account becomes admin
if (Object.keys(db.users).length && !Object.values(db.users).some(u => u.role === 'admin')) {
  const first = Object.values(db.users).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))[0];
  first.role = 'admin';
}

function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}
save();

const hash = (secret, salt) => crypto.scryptSync(String(secret), salt, 64).toString('hex');
const same = (secret, salt, h) => { try { return crypto.timingSafeEqual(Buffer.from(hash(secret, salt), 'hex'), Buffer.from(h, 'hex')); } catch { return false; } };
const USER_RE = /^[a-z0-9][a-z0-9._-]{2,19}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const THEMES = ['light', 'dark', 'modern', 'skyblue', 'darkgray'];
const strongPw = p => String(p).length >= 8 && /[A-Za-z]/.test(p) && /\d/.test(p);
const maskEmail = e => String(e || '').replace(/^(.)(.*)(.@.*)$/, (_, a, b, c) => a + '*'.repeat(Math.min(6, b.length)) + c);

// set by the server: is email verification enforced right now? (SMTP set up and not turned off)
let verifyRequired = () => false;
const setVerifyCheck = fn => { verifyRequired = fn; };
const mustVerify = u => !!(u && verifyRequired() && !u.emailVerified);

const publicUser = u => ({
  username: u.username, name: u.name, nickname: u.nickname || '', display: u.nickname || u.name, email: u.email || '',
  emailVerified: !!u.emailVerified, pendingEmail: u.verify ? u.verify.email : null, twoFactor: !!u.twoFactor,
  role: u.role || 'member', theme: u.theme || 'modern', avatar: u.avatar || null, mustVerify: mustVerify(u),
  profile: profileOf(u), mutedUntil: u.mute && Date.parse(u.mute.until) > Date.now() ? u.mute.until : null
});

// ---------- member profile (v5.5): bio, title, skills, certifications, contact, links ----------
const PROFILE_LIMITS = { bio: 300, title: 60, phone: 30, location: 60, hours: 60, timezone: 40 };
const LINK_KEYS = ['linkedin', 'github', 'website'];
function profileOf(u) {
  const p = u.profile || {};
  return { bio: p.bio || '', title: p.title || '', skills: p.skills || [], certs: p.certs || [], phone: p.phone || '', location: p.location || '',
    hours: p.hours || '', timezone: p.timezone || '', links: { linkedin: '', github: '', website: '', ...(p.links || {}) } };
}
const tagList = (v, max) => [...new Set((Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim().replace(/\s+/g, ' ')).filter(Boolean))]
  .map(x => { if (x.length > 40) throw new Error(`"${x.slice(0, 20)}…" is too long (40 characters max per item).`); return x; }).slice(0, max);
function cleanProfile(input) {
  const out = {};
  for (const [k, max] of Object.entries(PROFILE_LIMITS)) {
    if (input[k] === undefined) continue;
    const v = String(input[k] || '').trim().replace(k === 'bio' ? /[ \t]+/g : /\s+/g, ' ');
    if (v.length > max) throw new Error(`${k === 'bio' ? 'Bio' : k[0].toUpperCase() + k.slice(1)} can be up to ${max} characters.`);
    if (k === 'phone' && v && !/^[+0-9 ()\-./]{5,30}$/.test(v)) throw new Error('Phone can only contain numbers, spaces and + ( ) - .');
    out[k] = v;
  }
  if (input.skills !== undefined) out.skills = tagList(input.skills, 20);
  if (input.certs !== undefined) out.certs = tagList(input.certs, 15);
  if (input.links !== undefined) {
    out.links = {};
    for (const k of LINK_KEYS) {
      const v = String((input.links || {})[k] || '').trim();
      if (v && (!/^https:\/\/[^\s<>"']{3,200}$/i.test(v))) throw new Error(`The ${k} link must start with https://`);
      out.links[k] = v;
    }
  }
  return out;
}
function setProfile(username, input) {
  const u = db.users[username];
  if (!u) throw new Error('No such user');
  u.profile = { ...(u.profile || {}), ...cleanProfile(input || {}) };
  save();
  return publicUser(u);
}
function profileCard(username) {
  const u = db.users[username];
  if (!u) return null;
  return { username: u.username, name: u.name, nickname: u.nickname || '', display: u.nickname || u.name, role: u.role || 'member', avatar: u.avatar || null,
    createdAt: u.createdAt || null, emailVerified: !!u.emailVerified, profile: profileOf(u), banned: !!u.ban };
}

// ---------- moderation (v5.5): ban, timeout (mute), warnings ----------
function ban(username, reason, by) {
  const u = db.users[username];
  if (!u) throw new Error('No such user');
  if (u.role === 'admin') throw new Error('Remove the admin role first before banning an admin.');
  u.disabled = true; u.ban = { reason: String(reason || '').trim().slice(0, 200), by, at: new Date().toISOString() };
  revokeSessions(username); save();
  return publicUser(u);
}
function unban(username) {
  const u = db.users[username];
  if (!u) throw new Error('No such user');
  u.disabled = false; delete u.ban; save();
  return publicUser(u);
}
function mute(username, minutes, reason, by) {
  const u = db.users[username];
  if (!u) throw new Error('No such user');
  if (u.role === 'admin') throw new Error('Admins cannot be timed out.');
  minutes = Math.round(+minutes);
  if (!(minutes >= 1 && minutes <= 60 * 24 * 30)) throw new Error('Timeout must be between 1 minute and 30 days.');
  u.mute = { until: new Date(Date.now() + minutes * 60000).toISOString(), reason: String(reason || '').trim().slice(0, 200), by, at: new Date().toISOString() };
  save();
  return u.mute;
}
function unmute(username) { const u = db.users[username]; if (!u) throw new Error('No such user'); delete u.mute; save(); }
const mutedUntil = username => { const u = db.users[username]; return u && u.mute && Date.parse(u.mute.until) > Date.now() ? u.mute : null; };
function warn(username, reason, by) {
  const u = db.users[username];
  if (!u) throw new Error('No such user');
  reason = String(reason || '').trim().slice(0, 300);
  if (!reason) throw new Error('Write the reason for the warning.');
  u.warnings = u.warnings || [];
  u.warnings.push({ at: new Date().toISOString(), by, reason, seen: false });
  save();
  return u.warnings.length;
}
function unseenWarnings(username) {
  const u = db.users[username];
  if (!u || !u.warnings) return [];
  const list = u.warnings.filter(w => !w.seen);
  if (list.length) { list.forEach(w => { w.seen = true; }); save(); }
  return list.map(w => ({ at: w.at, reason: w.reason, total: u.warnings.length }));
}
function modInfo(username) {
  const u = db.users[username];
  if (!u) return null;
  return { ban: u.ban || null, mute: mutedUntil(username), warnings: (u.warnings || []).map(w => ({ at: w.at, by: w.by, reason: w.reason })) };
}
const sessionCount = username => Object.values(db.sessions).filter(s => s.username === username && s.expires > Date.now()).length;
function kick(username) { const n = sessionCount(username); revokeSessions(username); save(); return n; }

function newSession(username, meta = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = { username, createdAt: new Date().toISOString(), expires: Date.now() + SESSION_DAYS * 864e5, ip: meta.ip || '', agent: String(meta.agent || '').slice(0, 160) };
  save();
  return token;
}
const emailTaken = (email, except) => Object.values(db.users).some(x => x.username !== except && x.email && x.email === email);

let signupOpen = () => true;
function register(input, { byAdmin = false, meta } = {}) {
  if (!byAdmin && Object.keys(db.users).length && !signupOpen()) throw new Error('Sign-up is closed. Ask your TEKI admin to create your account.');
  return createUser(input, byAdmin, meta);
}
function createUser({ username, name, email, password, role: wantRole }, byAdmin, meta) {
  username = String(username || '').trim().toLowerCase();
  name = String(name || '').trim().replace(/\s+/g, ' ');
  email = String(email || '').trim().toLowerCase();
  password = String(password || '');
  if (!USER_RE.test(username)) throw new Error('Username must be 3 to 20 characters: letters, numbers, dot, dash or underscore.');
  if (db.users[username]) throw new Error('That username is taken. Try another one.');
  if (name.length < 3 || name.length > 60) throw new Error('Full name must be 3 to 60 characters.');
  if (!email && verifyRequired() && !byAdmin) throw new Error('Email address is required. We send a code to verify it.');
  if (email && !EMAIL_RE.test(email)) throw new Error('Enter a valid email address.');
  if (email && emailTaken(email)) throw new Error('That email is already used by another account.');
  if (!strongPw(password)) throw new Error('Password must be at least 8 characters with letters and numbers.');
  const salt = crypto.randomBytes(16).toString('hex');
  const role = !Object.keys(db.users).length ? 'admin' : byAdmin && wantRole === 'admin' ? 'admin' : 'member';
  db.users[username] = { username, name, email, emailVerified: false, role, salt, hash: hash(password, salt), createdAt: new Date().toISOString(), lastLogin: byAdmin ? null : new Date().toISOString() };
  if (byAdmin) { save(); return { user: publicUser(db.users[username]) }; }
  return { user: publicUser(db.users[username]), token: newSession(username, meta) };
}

// ---------- verification codes (email verify + 2-step sign-in) ----------
function makeCode() { return String(crypto.randomInt(0, 1e6)).padStart(6, '0'); }

// Start (or restart) email verification. email = new address (optional); returns { code, email } for the server to send.
function startVerify(username, email) {
  const u = db.users[username];
  if (!u) throw new Error('No such user');
  const target = String(email || u.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(target)) throw new Error('Enter a valid email address.');
  if (emailTaken(target, username)) throw new Error('That email is already used by another account.');
  if (u.verify && Date.now() - Date.parse(u.verify.sentAt) < 45000) throw new Error('Please wait a moment before asking for another code.');
  const code = makeCode(), salt = crypto.randomBytes(8).toString('hex');
  u.verify = { email: target, salt, hash: hash(code, salt), expires: Date.now() + CODE_MINUTES * 60000, tries: 0, sentAt: new Date().toISOString() };
  save();
  return { code, email: target };
}
function confirmVerify(username, code) {
  const u = db.users[username];
  const v = u && u.verify;
  if (!v) throw new Error('No code was sent yet. Click "Send code".');
  if (Date.now() > v.expires) { delete u.verify; save(); throw new Error('That code expired. Send a new one.'); }
  if (v.tries >= 5) { delete u.verify; save(); throw new Error('Too many wrong codes. Send a new one.'); }
  if (!same(String(code || '').trim(), v.salt, v.hash)) { v.tries++; save(); throw new Error('Wrong code. Check the latest email from TEKI SUPPORT.'); }
  u.email = v.email; u.emailVerified = true; u.emailVerifiedAt = new Date().toISOString();
  delete u.verify;
  save();
  return publicUser(u);
}
function adminVerify(username) {
  const u = db.users[username];
  if (!u) return null;
  if (!u.email && !(u.verify && u.verify.email)) throw new Error('This user has no email address yet.');
  if (!u.email) u.email = u.verify.email;
  u.emailVerified = true; u.emailVerifiedAt = new Date().toISOString(); delete u.verify;
  save();
  return publicUser(u);
}

// ---------- sign in (with optional 2-step email code) ----------
const fails = {};
const tickets = {}; // 2-step sign-in tickets
let canEmail = () => false;
const setEmailCheck = fn => { canEmail = fn; };
function checkPassword(username, password) {
  username = String(username || '').trim().toLowerCase();
  const u = db.users[username] || Object.values(db.users).find(x => x.email && x.email === username);
  const key = u ? u.username : username;
  const f = fails[key];
  if (f && f.count >= 5 && Date.now() - f.at < 5 * 60000) throw new Error('Too many attempts. Try again in 5 minutes.');
  if (!u || !same(password || '', u.salt, u.hash)) {
    fails[key] = { count: (f && Date.now() - f.at < 5 * 60000 ? f.count : 0) + 1, at: Date.now() };
    throw new Error('Wrong username or password.');
  }
  delete fails[key];
  if (u.disabled) throw new Error(u.ban ? `This account is banned${u.ban.reason ? ': ' + u.ban.reason : ''}. Ask your TEKI admin.` : 'This account is disabled. Ask your TEKI admin.');
  return u;
}
function finishLogin(u, meta) {
  u.lastLogin = new Date().toISOString();
  return { user: publicUser(u), token: newSession(u.username, meta) };
}
function login({ username, password }, meta) {
  const u = checkPassword(username, password);
  if (u.twoFactor && u.emailVerified && canEmail()) {
    const ticket = crypto.randomBytes(18).toString('hex'), code = makeCode(), salt = crypto.randomBytes(8).toString('hex');
    tickets[ticket] = { username: u.username, salt, hash: hash(code, salt), expires: Date.now() + 10 * 60000, tries: 0 };
    return { needCode: true, ticket, email: maskEmail(u.email), code, to: u.email, user: { username: u.username, name: u.name } };
  }
  return finishLogin(u, meta);
}
function loginCode({ ticket, code }, meta) {
  const t = tickets[ticket];
  if (!t || Date.now() > t.expires) { delete tickets[ticket]; throw new Error('Sign-in expired. Enter your password again.'); }
  if (t.tries >= 5) { delete tickets[ticket]; throw new Error('Too many wrong codes. Enter your password again.'); }
  if (!same(String(code || '').trim(), t.salt, t.hash)) { t.tries++; throw new Error('Wrong code.'); }
  delete tickets[ticket];
  return finishLogin(db.users[t.username], meta);
}

function userFromToken(token) {
  const s = token && db.sessions[token];
  if (!s) return null;
  if (s.expires < Date.now()) { delete db.sessions[token]; save(); return null; }
  const u = db.users[s.username];
  return u && !u.disabled ? publicUser(u) : null;
}
function logout(token) { if (db.sessions[token]) { delete db.sessions[token]; save(); } }

const findUser = q => {
  q = String(q || '').trim().toLowerCase().replace(/^@/, '');
  if (!q) return null;
  const u = Object.values(db.users).find(x => x.username === q || x.email === q || x.name.toLowerCase() === q || (x.nickname && x.nickname.toLowerCase() === q));
  return u ? publicUser(u) : null;
};
function setTheme(username, theme) {
  if (!THEMES.includes(theme) || !db.users[username]) return false;
  db.users[username].theme = theme; save(); return true;
}
function setRole(username, role) {
  const u = db.users[String(username || '').toLowerCase().replace(/^@/, '')];
  if (!u || !['admin', 'member'].includes(role)) return null;
  u.role = role; save(); return publicUser(u);
}

// ---------- my settings ----------
function updateProfile(username, { name, nickname }) {
  const u = db.users[username];
  if (!u) throw new Error('No such user');
  if (name !== undefined) {
    name = String(name).trim().replace(/\s+/g, ' ');
    if (name.length < 3 || name.length > 60) throw new Error('Full name must be 3 to 60 characters.');
    u.name = name;
  }
  if (nickname !== undefined) {
    nickname = String(nickname).trim().replace(/\s+/g, ' ');
    if (nickname.length > 30) throw new Error('Nickname can be up to 30 characters.');
    u.nickname = nickname;
  }
  save();
  return publicUser(u);
}
function renameUser(oldName, newName, password) {
  const u = db.users[oldName];
  if (!u || !same(password || '', u.salt, u.hash)) throw new Error('Password is wrong.');
  newName = String(newName || '').trim().toLowerCase();
  if (newName === oldName) throw new Error('That is already your username.');
  if (!USER_RE.test(newName)) throw new Error('Username must be 3 to 20 characters: letters, numbers, dot, dash or underscore.');
  if (db.users[newName]) throw new Error('That username is taken.');
  delete db.users[oldName];
  u.username = newName;
  db.users[newName] = u;
  for (const s of Object.values(db.sessions)) if (s.username === oldName) s.username = newName;
  save();
  return publicUser(u);
}
function changeEmail(username, email, password) {
  const u = db.users[username];
  if (!u || !same(password || '', u.salt, u.hash)) throw new Error('Password is wrong.');
  return startVerify(username, email);
}
function setTwoFactor(username, enabled, password) {
  const u = db.users[username];
  if (!u || !same(password || '', u.salt, u.hash)) throw new Error('Password is wrong.');
  if (enabled && !u.emailVerified) throw new Error('Verify your email first, then turn on 2-step sign-in.');
  u.twoFactor = !!enabled; save();
  return publicUser(u);
}
function listSessions(username, current) {
  return Object.entries(db.sessions).filter(([, s]) => s.username === username && s.expires > Date.now())
    .map(([t, s]) => ({ id: crypto.createHash('sha256').update(t).digest('hex').slice(0, 10), createdAt: s.createdAt || null, ip: s.ip || '', agent: s.agent || '', current: t === current }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
function revokeOtherSessions(username, current) {
  let n = 0;
  for (const [t, s] of Object.entries(db.sessions)) if (s.username === username && t !== current) { delete db.sessions[t]; n++; }
  save();
  return n;
}

// ---------- admin: user management ----------
const listUsers = () => Object.values(db.users).map(u => ({ username: u.username, name: u.name, nickname: u.nickname || '', display: u.nickname || u.name, email: u.email || '',
  emailVerified: !!u.emailVerified, twoFactor: !!u.twoFactor, role: u.role || 'member', avatar: u.avatar || null,
  disabled: !!u.disabled, createdAt: u.createdAt || null, lastLogin: u.lastLogin || null,
  ban: u.ban || null, mutedUntil: u.mute && Date.parse(u.mute.until) > Date.now() ? u.mute.until : null, muteReason: u.mute ? u.mute.reason : '',
  warnings: (u.warnings || []).length, title: (u.profile || {}).title || '' })).sort((a, b) => a.name.localeCompare(b.name));
function revokeSessions(username) { for (const [t, s] of Object.entries(db.sessions)) if (s.username === username) delete db.sessions[t]; }
function setDisabled(username, disabled) {
  const u = db.users[username];
  if (!u) return null;
  if (disabled && u.role === 'admin' && Object.values(db.users).filter(x => x.role === 'admin' && !x.disabled).length <= 1) throw new Error('Cannot disable the last admin.');
  u.disabled = !!disabled; if (!disabled) delete u.ban;
  if (disabled) revokeSessions(username);
  save();
  return publicUser(u);
}
function resetPassword(username) {
  const u = db.users[username];
  if (!u) return null;
  const temp = 'Teki-' + crypto.randomBytes(4).toString('hex') + '9';
  u.salt = crypto.randomBytes(16).toString('hex');
  u.hash = hash(temp, u.salt);
  revokeSessions(username);
  save();
  return temp;
}
function changePassword(username, current, next) {
  const u = db.users[username];
  if (!u || !same(current || '', u.salt, u.hash)) throw new Error('Current password is wrong.');
  if (!strongPw(next)) throw new Error('New password must be at least 8 characters with letters and numbers.');
  u.salt = crypto.randomBytes(16).toString('hex'); u.hash = hash(String(next), u.salt); save();
}
// ---------- forgot password (email code, only for verified email addresses) ----------
// Always answers the same way whether or not the account exists, so the form cannot be used to find accounts.
function findForReset(identifier) {
  const q = String(identifier || '').trim().toLowerCase().replace(/^@/, '');
  if (!q) return null;
  return Object.values(db.users).find(x => x.username === q || (x.email && x.email === q)) || null;
}
function startPasswordReset(identifier) {
  const u = findForReset(identifier);
  if (!u || !u.email || !u.emailVerified || u.disabled) return null;
  if (u.reset && Date.now() - Date.parse(u.reset.sentAt) < 45000) return null;
  const code = makeCode(), salt = crypto.randomBytes(8).toString('hex');
  u.reset = { salt, hash: hash(code, salt), expires: Date.now() + CODE_MINUTES * 60000, tries: 0, sentAt: new Date().toISOString() };
  save();
  return { username: u.username, email: u.email, code };
}
function confirmPasswordReset(identifier, code, next) {
  const u = findForReset(identifier);
  const r = u && u.reset;
  if (!r) throw new Error('That code is not valid. Ask for a new one.');
  if (Date.now() > r.expires) { delete u.reset; save(); throw new Error('That code expired. Ask for a new one.'); }
  if (r.tries >= 5) { delete u.reset; save(); throw new Error('Too many wrong codes. Ask for a new one.'); }
  if (!same(String(code || '').trim(), r.salt, r.hash)) { r.tries++; save(); throw new Error('Wrong code. Check the latest email from TEKI SUPPORT.'); }
  if (!strongPw(next)) throw new Error('New password must be at least 8 characters with letters and numbers.');
  u.salt = crypto.randomBytes(16).toString('hex'); u.hash = hash(String(next), u.salt);
  delete u.reset;
  revokeSessions(u.username);
  save();
  return publicUser(u);
}
const guardLastAdmin = (username, role) => {
  if (role !== 'admin' && db.users[username] && db.users[username].role === 'admin' && Object.values(db.users).filter(x => x.role === 'admin' && !x.disabled).length <= 1) throw new Error('Cannot remove the last admin.');
};
const setSignupCheck = fn => { signupOpen = fn; };
function setAvatar(username, fileId) { if (!db.users[username]) return false; db.users[username].avatar = fileId || null; save(); return true; }
const emailOf = username => (db.users[username] && db.users[username].emailVerified ? db.users[username].email : null);
const verifiedEmails = () => Object.values(db.users).filter(u => u.emailVerified && u.email && !u.disabled).map(u => u.email);

module.exports = {
  register, login, loginCode, logout, userFromToken, findUser, setTheme, setRole, THEMES, listUsers, setDisabled, resetPassword, changePassword,
  guardLastAdmin, setSignupCheck, setAvatar, setProfile, profileCard, ban, unban, mute, unmute, mutedUntil, warn, unseenWarnings, modInfo, kick, sessionCount, isDisabled: u => !!(db.users[u] && db.users[u].disabled),
  setVerifyCheck, setEmailCheck, startVerify, confirmVerify, adminVerify, updateProfile, renameUser, changeEmail, setTwoFactor,
  listSessions, revokeOtherSessions, emailOf, verifiedEmails, maskEmail, startPasswordReset, confirmPasswordReset
};
