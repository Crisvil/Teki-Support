// File and screenshot sharing: files are stored in prototype/uploads/ with random ids.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DIR = require('./paths').at('uploads');
const META = require('./paths').at('data', 'files.json');
const MAX_BYTES = 15 * 1024 * 1024;
const INLINE_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
let meta = {};
try { meta = JSON.parse(fs.readFileSync(META, 'utf8')); } catch { /* none yet */ }

function saveMeta() {
  fs.mkdirSync(path.dirname(META), { recursive: true });
  fs.writeFileSync(META, JSON.stringify(meta, null, 2));
}
const cleanName = n => String(n || 'file').replace(/[\\/:*?"<>|\r\n]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';

// Detect real image type from the first bytes (never trust the browser's label)
function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 6 && buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return 'application/octet-stream';
}

function store(buf, name, user, channel) {
  if (!buf || !buf.length) throw new Error('Empty file');
  if (buf.length > MAX_BYTES) throw new Error('File is larger than 15 MB');
  fs.mkdirSync(DIR, { recursive: true });
  const id = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(path.join(DIR, id), buf);
  const type = sniff(buf);
  meta[id] = { id, name: cleanName(name), size: buf.length, type, image: INLINE_IMAGES.includes(type), by: user, channel, at: new Date().toISOString() };
  saveMeta();
  return meta[id];
}

const get = id => (/^[a-f0-9]{24}$/.test(String(id)) ? meta[id] || null : null);
const filePath = id => path.join(DIR, id);

function rename(o, n) { let c = false; for (const f of Object.values(meta)) if (f.by === o) { f.by = n; c = true; } if (c) saveMeta(); }

module.exports = { store, get, filePath, rename, MAX_BYTES, all: () => meta };
