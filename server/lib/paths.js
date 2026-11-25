// Where TEKI keeps its writable files. Default: the app folder (same as before).
// The desktop app sets TEKI_HOME to a folder in the user's profile, because the
// installed program folder is read-only.
const path = require('path');
const fs = require('fs');
const APP = path.join(__dirname, '..');
const HOME = process.env.TEKI_HOME ? path.resolve(process.env.TEKI_HOME) : APP;
try { fs.mkdirSync(HOME, { recursive: true }); } catch { /* ignore */ }
const at = (...p) => path.join(HOME, ...p);
module.exports = { APP, HOME, at };
