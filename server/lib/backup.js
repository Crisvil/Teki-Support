// Daily backups of accounts, chats, reports, uploads and settings into prototype/backups/
const fs = require('fs');
const path = require('path');
const { HOME: ROOT, APP } = require('./paths');
const DIR = path.join(ROOT, 'backups');
const ITEMS = ['data', 'reports', 'uploads', '.env'];

function backupNow() {
  const d = new Date();
  const name = 'teki-backup-' + new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '');
  const dest = path.join(DIR, name);
  fs.mkdirSync(dest, { recursive: true });
  let bytes = 0;
  for (const item of ITEMS) {
    const src = path.join(ROOT, item);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(dest, item), { recursive: true, filter: s => !s.startsWith(DIR) });
  }
  if (fs.existsSync(path.join(APP, 'config.json'))) fs.copyFileSync(path.join(APP, 'config.json'), path.join(dest, 'config.json'));
  const walk = p => fs.statSync(p).isDirectory() ? fs.readdirSync(p).reduce((s, f) => s + walk(path.join(p, f)), 0) : fs.statSync(p).size;
  bytes = walk(dest);
  fs.writeFileSync(path.join(dest, 'RESTORE.txt'),
    'To restore: stop TEKI (Ctrl+C), copy the folders/files in this backup back into the TEKI data folder (' + ROOT + ')\r\n' +
    '(data, reports, uploads, .env, config.json), replacing the existing ones, then start TEKI again.\r\n');
  prune();
  return { name, bytes, at: d.toISOString() };
}

function prune() {
  const keep = Math.max(1, +(process.env.BACKUP_KEEP || 14));
  const all = list();
  for (const b of all.slice(keep)) fs.rmSync(path.join(DIR, b.name), { recursive: true, force: true });
}

function list() {
  try {
    return fs.readdirSync(DIR).filter(n => /^teki-backup-[\w-]+$/.test(n)).map(n => ({ name: n, at: fs.statSync(path.join(DIR, n)).mtime }))
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch { return []; }
}

module.exports = { backupNow, list, DIR };
