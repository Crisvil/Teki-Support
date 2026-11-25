// Spotify sign-in (OAuth authorization code flow). Each engineer connects their own account.
// Tokens are kept server-side in data/spotify.json; the browser only gets short-lived access tokens.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const secrets = require('./secrets');
const FILE = require('./paths').at('data', 'spotify.json');
const APPS_FILE = require('./paths').at('data', 'spotify-apps.json'); // members' own Spotify app keys (v5.4)
let apps = {};
try { apps = JSON.parse(fs.readFileSync(APPS_FILE, 'utf8')); } catch { /* none yet */ }
const pendingApps = {}; // username -> { clientId, secret (enc), salt, hash, at, tries }
const SCOPES = 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state user-read-currently-playing';
let db = {};
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* none yet */ }
const pending = {}; // state -> { username, returnTo, at }

const env = k => (process.env[k] || '').trim();
const teamConfigured = () => !!(env('SPOTIFY_CLIENT_ID') && env('SPOTIFY_CLIENT_SECRET'));
const configured = username => teamConfigured() || !!(username && apps[username]);
// which Spotify app signs this member in: their own (if added) or the team's
function creds(username) {
  const a = username && apps[username];
  if (a) { try { return { id: a.clientId, secret: secrets.decrypt(a.secret), own: true }; } catch { /* unreadable: fall back */ } }
  return { id: env('SPOTIFY_CLIENT_ID'), secret: env('SPOTIFY_CLIENT_SECRET'), own: false };
}
function saveApps() { fs.mkdirSync(path.dirname(APPS_FILE), { recursive: true }); fs.writeFileSync(APPS_FILE, JSON.stringify(apps, null, 2)); }
const redirectUri = () => env('SPOTIFY_REDIRECT_URI') || `http://127.0.0.1:${process.env.PORT || 3000}/api/spotify/callback`;
function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}

function loginUrl(username, returnTo) {
  const state = crypto.randomBytes(16).toString('hex');
  pending[state] = { username, returnTo, at: Date.now() };
  const q = new URLSearchParams({ response_type: 'code', client_id: creds(username).id, scope: SCOPES, redirect_uri: redirectUri(), state, show_dialog: 'true' });
  return 'https://accounts.spotify.com/authorize?' + q;
}

const ACCOUNTS = () => env('SPOTIFY_ACCOUNTS_URL') || 'https://accounts.spotify.com';
const API = () => env('SPOTIFY_API_URL') || 'https://api.spotify.com/v1';
async function tokenRequest(params, c) {
  const r = await fetch(ACCOUNTS() + '/api/token', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: 'Basic ' + Buffer.from(`${c.id}:${c.secret}`).toString('base64')
    },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(20000)
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error_description || d.error || `Spotify HTTP ${r.status}`);
  return d;
}

async function callback({ code, state, error }) {
  const p = pending[state];
  delete pending[state];
  if (!p || Date.now() - p.at > 10 * 60000) throw new Error('Sign-in expired. Please try Connect Spotify again.');
  if (error) return { returnTo: p.returnTo, error };
  const c = creds(p.username);
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() }, c);
  const me = await (await fetch(API() + '/me', { headers: { authorization: 'Bearer ' + t.access_token } })).json();
  db[p.username] = { app: c.own ? 'own' : 'team', appId: c.id,
    access: t.access_token, refresh: t.refresh_token, expires: Date.now() + (t.expires_in - 60) * 1000,
    profile: { name: me.display_name || me.id, email: me.email || '', product: me.product || 'unknown', id: me.id }
  };
  save();
  return { returnTo: p.returnTo };
}

async function accessToken(username) {
  const s = db[username];
  if (!s) return null;
  if (Date.now() > s.expires) {
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: s.refresh }, creds(username));
    s.access = t.access_token;
    if (t.refresh_token) s.refresh = t.refresh_token;
    s.expires = Date.now() + (t.expires_in - 60) * 1000;
    save();
  }
  return { token: s.access, expires: s.expires, profile: s.profile };
}

const status = username => {
  const a = apps[username];
  return { configured: configured(username), teamConfigured: teamConfigured(), connected: !!db[username], profile: db[username] ? db[username].profile : null, redirectUri: redirectUri(),
    usingApp: db[username] ? (db[username].app || 'team') : null,
    ownApp: a ? { clientId: secrets.mask(a.clientId), addedAt: a.addedAt } : null, ownAppWaiting: !!pendingApps[username] };
};
function disconnect(username) { delete db[username]; save(); }

// ---- members' own Spotify app keys: test -> email code -> save (encrypted) ----
async function startApp(username, clientId, secret) {
  clientId = String(clientId || '').trim(); secret = String(secret || '').trim();
  if (!/^[0-9a-f]{32}$/i.test(clientId) || !/^[0-9a-f]{32}$/i.test(secret)) throw new Error('Spotify Client ID and Client Secret are each 32 letters/numbers (developer.spotify.com > your app > Settings).');
  const r = await fetch(ACCOUNTS() + '/api/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ' + Buffer.from(`${clientId}:${secret}`).toString('base64') },
    body: new URLSearchParams({ grant_type: 'client_credentials' }), signal: AbortSignal.timeout(20000) });
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(`Spotify rejected these keys (${d.error_description || d.error || r.status}).`); }
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  const salt = crypto.randomBytes(8).toString('hex');
  pendingApps[username] = { clientId, secret: secrets.encrypt(secret), salt, hash: crypto.scryptSync(code, salt, 32).toString('hex'), at: Date.now(), tries: 0 };
  return code;
}
function confirmApp(username, code) {
  const p = pendingApps[username];
  if (!p) throw new Error('No Spotify keys are waiting for confirmation. Add them again.');
  if (Date.now() - p.at > 15 * 60000) { delete pendingApps[username]; throw new Error('The code expired. Add the keys again.'); }
  if (++p.tries > 5) { delete pendingApps[username]; throw new Error('Too many wrong codes. Add the keys again.'); }
  if (crypto.scryptSync(String(code || '').trim(), p.salt, 32).toString('hex') !== p.hash) throw new Error(`Wrong code (${5 - p.tries} tries left).`);
  delete pendingApps[username];
  apps[username] = { clientId: p.clientId, secret: p.secret, addedAt: new Date().toISOString() };
  saveApps();
  if (db[username] && db[username].appId !== p.clientId) disconnect(username); // old sign-in belonged to another app
  return status(username);
}
function removeApp(username) {
  delete pendingApps[username];
  if (apps[username]) { delete apps[username]; saveApps(); }
  if (db[username] && db[username].app === 'own') disconnect(username);
  return status(username);
}
const nowPlaying = {}; // username -> "Song - Artist" (shared in Team tab)

function rename(o, n) {
  if (db[o]) { db[n] = db[o]; delete db[o]; save(); }
  if (apps[o]) { apps[n] = apps[o]; delete apps[o]; saveApps(); }
  if (nowPlaying[o]) { nowPlaying[n] = nowPlaying[o]; delete nowPlaying[o]; }
}
const profileOf = u => (db[u] ? db[u].profile : null);

module.exports = { rename, profileOf, loginUrl, callback, accessToken, status, disconnect, configured, nowPlaying, startApp, confirmApp, removeApp };
