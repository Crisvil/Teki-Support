// Members' personal AI vendor keys (v5.4).
// Flow: member enters key -> TEKI tests it with the vendor -> emails a 6-digit code -> member confirms -> saved encrypted.
// Stored in data/userkeys.json; secret values are AES-256-GCM encrypted (lib/secrets.js) and never sent back to the browser.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const secrets = require('./secrets');
const { PERSONAL } = require('./agents');

const FILE = require('./paths').at('data', 'userkeys.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* none yet */ }
const pending = {}; // `${username}|${provider}` -> { values (encrypted), hash, at, tries }
const CODE_MS = 15 * 60000, MAX_TRIES = 5;

function save() { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(db, null, 2)); }
const hash = (code, salt) => crypto.scryptSync(String(code), salt, 32).toString('hex');

// keep only the fields this vendor uses; trim; reject obviously bad input
function clean(provider, values) {
  const spec = PERSONAL[provider];
  if (!spec) throw new Error('This vendor does not support personal keys.');
  const out = {};
  for (const [k, , secret] of spec.fields) {
    const v = String((values || {})[k] || '').trim();
    if (!v) continue;
    if (v.length > 400 || /\s/.test(v) && secret) throw new Error(`That ${k} does not look right.`);
    out[k] = v;
  }
  const keyField = spec.fields.find(f => f[2])[0];
  if (!out[keyField]) throw new Error('Enter your API key.');
  if (provider === 'azure' && (!out.AZURE_OPENAI_ENDPOINT || !out.AZURE_OPENAI_DEPLOYMENT)) throw new Error('Azure needs the endpoint and the deployment name too.');
  if (out.AZURE_OPENAI_ENDPOINT && !/^https:\/\//.test(out.AZURE_OPENAI_ENDPOINT)) throw new Error('The endpoint must start with https://');
  return out;
}

// step 1: remember the (tested) key until the email code is confirmed
function startPending(username, provider, values) {
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  const salt = crypto.randomBytes(8).toString('hex');
  pending[`${username}|${provider}`] = { values: secrets.encrypt(JSON.stringify(values)), salt, hash: hash(code, salt), at: Date.now(), tries: 0 };
  return code;
}
// step 2: check the code and save
function confirm(username, provider, code) {
  const k = `${username}|${provider}`, p = pending[k];
  if (!p) throw new Error('No key is waiting for confirmation. Add it again.');
  if (Date.now() - p.at > CODE_MS) { delete pending[k]; throw new Error('The code expired. Add the key again to get a new code.'); }
  if (++p.tries > MAX_TRIES) { delete pending[k]; throw new Error('Too many wrong codes. Add the key again.'); }
  if (hash(String(code || '').trim(), p.salt) !== p.hash) throw new Error(`Wrong code (${MAX_TRIES - p.tries} tries left).`);
  const values = JSON.parse(secrets.decrypt(p.values));
  delete pending[k];
  db[username] = db[username] || {};
  db[username][provider] = { values: secrets.encrypt(JSON.stringify(values)), hint: secrets.mask(values[PERSONAL[provider].fields.find(f => f[2])[0]]),
    model: values[PERSONAL[provider].fields.find(f => /MODEL|DEPLOYMENT/.test(f[0]))?.[0]] || '', addedAt: new Date().toISOString(), lastUsed: null, lastError: null };
  save();
  return list(username);
}

function overridesFor(username, provider) {
  const e = db[username] && db[username][provider];
  if (!e) return null;
  try { return JSON.parse(secrets.decrypt(e.values)); } catch { return null; }
}
function markUsed(username, provider, error) {
  const e = db[username] && db[username][provider];
  if (!e) return;
  e.lastUsed = new Date().toISOString(); e.lastError = error ? String(error).slice(0, 200) : null; save();
}
function list(username) {
  const mine = db[username] || {};
  return Object.entries(PERSONAL).map(([id, spec]) => {
    const e = mine[id];
    return { id, label: spec.label, help: spec.help, fields: spec.fields.map(([key, label, secret]) => ({ key, label, secret: !!secret })),
      connected: !!e, hint: e ? e.hint : null, model: e ? e.model : null, addedAt: e ? e.addedAt : null, lastUsed: e ? e.lastUsed : null, lastError: e ? e.lastError : null,
      waiting: !!pending[`${username}|${id}`] };
  });
}
function remove(username, provider) {
  if (db[username]) { delete db[username][provider]; if (!Object.keys(db[username]).length) delete db[username]; save(); }
  delete pending[`${username}|${provider}`];
}
function removeAll(username) { delete db[username]; save(); }
function rename(o, n) { if (db[o]) { db[n] = db[o]; delete db[o]; save(); } }
const countFor = username => Object.keys(db[username] || {}).length;

module.exports = { clean, startPending, confirm, overridesFor, markUsed, list, remove, removeAll, rename, countFor };
