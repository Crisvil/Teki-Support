// Encrypts members' personal secrets (AI API keys, Spotify app secrets) at rest with AES-256-GCM.
// The key lives in data/secret.key (created on first use) or TEKI_SECRET_KEY (64 hex chars) in .env.
// Keep backups of the data folder together: without secret.key the saved personal keys cannot be read.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

let KEY = null;
function key() {
  if (KEY) return KEY;
  const fromEnv = (process.env.TEKI_SECRET_KEY || '').trim();
  if (/^[0-9a-f]{64}$/i.test(fromEnv)) return (KEY = Buffer.from(fromEnv, 'hex'));
  const file = paths.at('data', 'secret.key');
  try { KEY = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex'); if (KEY.length === 32) return KEY; } catch { /* create */ }
  KEY = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, KEY.toString('hex'), { mode: 0o600 });
  return KEY;
}

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}
function decrypt(blob) {
  const [v, iv, tag, ct] = String(blob || '').split(':');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}
const mask = s => { s = String(s || ''); return s.length <= 8 ? '••••' : `${s.slice(0, 4)}…${s.slice(-4)}`; };
const reset = () => { KEY = null; };

module.exports = { encrypt, decrypt, mask, reset };
