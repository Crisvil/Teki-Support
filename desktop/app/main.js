// TEKI SUPPORT desktop app.
// Two modes, chosen on first start (changeable later from the menu):
//   host - runs the TEKI server inside this app (for the server PC) and opens it
//   join - opens a TEKI server that runs on another PC (for members)
const { app, BrowserWindow, Menu, Tray, dialog, shell, ipcMain, nativeImage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_NAME = 'TEKI SUPPORT';
const ICON = path.join(__dirname, 'icon.png');
const CFG_FILE = () => path.join(app.getPath('userData'), 'teki-desktop.json');
const DEFAULT_DATA = () => path.join(app.getPath('documents'), 'TEKI SUPPORT');

let cfg = {};
let win = null, tray = null, logWin = null;
let quitting = false;
let serverUrl = null;      // the URL the main window shows
let hostServer = null;     // http.Server when hosting
const logLines = [];       // last server log lines (verification codes are printed here)

// ---------- config ----------
function loadCfg() { try { cfg = JSON.parse(fs.readFileSync(CFG_FILE(), 'utf8')); } catch { cfg = {}; } }
function saveCfg() { fs.mkdirSync(path.dirname(CFG_FILE()), { recursive: true }); fs.writeFileSync(CFG_FILE(), JSON.stringify(cfg, null, 2)); }

// ---------- single instance ----------
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => showMain());
if (process.platform === 'win32') app.setAppUserModelId('com.teki.support');

// ---------- server log capture ----------
function startLogCapture(dir) {
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  const file = path.join(dir, 'logs', 'server.log');
  try { if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, file + '.old'); } catch { /* none */ }
  const out = fs.createWriteStream(file, { flags: 'a' });
  const wrap = (orig, level) => (...args) => {
    const line = `[${new Date().toLocaleString()}] ${level === 'error' ? 'ERROR ' : ''}` + args.map(a => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    logLines.push(line); if (logLines.length > 2000) logLines.shift();
    out.write(line + os.EOL);
    if (logWin && !logWin.isDestroyed()) logWin.webContents.send('log', line);
    try { orig(...args); } catch { /* no console */ }
  };
  console.log = wrap(console.log.bind(console), 'log');
  console.warn = wrap(console.warn.bind(console), 'warn');
  console.error = wrap(console.error.bind(console), 'error');
  return file;
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
}

// ---------- host mode: run the bundled TEKI server ----------
function startHost() {
  const dataDir = cfg.dataDir || DEFAULT_DATA();
  const port = +cfg.port || 3000;
  process.env.TEKI_HOME = dataDir;
  process.env.PORT = String(port);
  startLogCapture(dataDir);
  console.log(`${APP_NAME} desktop ${app.getVersion()} - hosting the server. Data folder: ${dataDir}`);
  return new Promise(resolve => {
    let mod;
    try { mod = require(path.join(__dirname, '..', 'server', 'server.js')); }
    catch (e) { console.error('Server failed to start:', e); return resolve({ error: e.message }); }
    hostServer = mod.server;
    let settled = false;
    const onListen = () => done({ url: `http://localhost:${port}` });
    const onError = e => {
      console.error('Server could not listen:', e.message);
      done({ error: e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Another TEKI server (or another program) is running on this PC.` : e.message, code: e.code, port });
    };
    // remove only our own listeners - the server's own 'listening' callback must still run
    const done = r => { if (settled) return; settled = true; hostServer.off('listening', onListen); hostServer.off('error', onError); resolve(r); };
    hostServer.on('listening', onListen);
    hostServer.on('error', onError);
  });
}

// ---------- windows ----------
function createMain() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 600,
    title: APP_NAME, icon: ICON, show: false, backgroundColor: '#1d2433',
    autoHideMenuBar: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: true }
  });
  win.once('ready-to-show', () => win.show());
  if (process.env.TEKI_DESKTOP_SNAP) // test hook: save a screenshot after each page load
    win.webContents.on('did-finish-load', () => setTimeout(async () => { try { fs.writeFileSync(process.env.TEKI_DESKTOP_SNAP + '-' + Date.now() + '.png', (await win.webContents.capturePage()).toPNG()); console.log('[test] page UA:', await win.webContents.executeJavaScript('navigator.userAgent')); } catch (e) { console.error(e); } }, 2500));
  win.on('close', e => {
    if (quitting) return;
    // keep running in the tray so the server (host mode) and notifications keep working
    if (tray) { e.preventDefault(); win.hide(); trayHint(); }
  });
  // links: same server opens inside the app, everything else in the default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (serverUrl && url.startsWith(serverUrl) && !/\/api\/(files|reports)\//.test(url)) return { action: 'allow', overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true } };
    if (/^(https?|spotify):/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // spotify: links (Open Spotify) go to the installed Spotify app
  win.webContents.on('will-navigate', (e, url) => { if (/^spotify:/.test(url)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return; // -3 = aborted (normal on redirects)
    win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: serverUrl || '', err: desc } });
  });
  win.webContents.on('page-title-updated', (e, t) => { e.preventDefault(); win.setTitle(t && !/^TEKI/.test(t) ? `${t} - ${APP_NAME}` : APP_NAME); });
}

let hinted = false;
function trayHint() {
  if (hinted || !tray || process.platform !== 'win32') return;
  hinted = true;
  tray.displayBalloon({ title: APP_NAME, content: cfg.mode === 'host' ? 'TEKI is still running in the tray so your team stays connected. Right-click the icon to quit.' : 'TEKI is still running in the tray for notifications.' , iconType: 'info' });
}

function showMain() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

function openLog() {
  if (logWin && !logWin.isDestroyed()) return logWin.focus();
  logWin = new BrowserWindow({ width: 900, height: 560, title: 'TEKI server log', icon: ICON, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true } });
  logWin.loadFile(path.join(__dirname, 'log.html'));
}

function buildMenu() {
  const host = cfg.mode === 'host';
  const dataDir = cfg.dataDir || DEFAULT_DATA();
  const port = +cfg.port || 3000;
  const template = [
    { label: 'TEKI', submenu: [
      { label: 'Home', accelerator: 'CmdOrCtrl+H', click: () => serverUrl && win.loadURL(serverUrl) },
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win.webContents.reload() },
      { type: 'separator' },
      { label: 'Change mode or server...', click: () => { win.loadFile(path.join(__dirname, 'setup.html')); } },
      { type: 'separator' },
      { label: 'Quit TEKI', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } }
    ] },
    { label: 'Server', submenu: host ? [
      { label: 'Show server log (verification codes)', click: openLog },
      { label: 'Copy team address', click: () => {
        const ips = lanAddresses(); const text = ips.map(ip => `http://${ip}:${port}`).join('\n') || `http://localhost:${port}`;
        clipboard.writeText(text.split('\n')[0]);
        dialog.showMessageBox(win, { type: 'info', title: 'Team address', message: 'Teammates on the same Wi-Fi/LAN can join with:', detail: text + '\n\nThe first address was copied. If it does not work, try the others (some belong to VPN or VirtualBox adapters).' });
      } },
      { label: 'Open data folder', click: () => shell.openPath(dataDir) },
      { label: 'Import data from an old TEKI folder...', click: importData },
      { type: 'separator' },
      { label: `Running on port ${port} - data in ${dataDir}`, enabled: false }
    ] : [
      { label: `Connected to ${cfg.url || '(none)'}`, enabled: false },
      { label: 'Open in web browser', click: () => cfg.url && shell.openExternal(cfg.url) }
    ] },
    { label: 'View', submenu: [
      { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' },
      { type: 'separator' }, { role: 'toggleDevTools', label: 'Developer tools' }
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'Help', submenu: [
      { label: `About ${APP_NAME}`, click: () => dialog.showMessageBox(win, { type: 'info', title: APP_NAME, icon: ICON, message: `${APP_NAME} ${app.getVersion()}`, detail: `TEKI = "Technical" (Bisaya). SUPPORT = the engineers who keep everything running.\n\nMode: ${host ? 'Server PC (hosting)' : 'Member (joined ' + (cfg.url || '') + ')'}\nElectron ${process.versions.electron} - Node ${process.versions.node}` }) }
    ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  } catch { tray = null; return; }
  tray.setToolTip(cfg.mode === 'host' ? `${APP_NAME} - server running` : APP_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open TEKI', click: showMain },
    ...(cfg.mode === 'host' ? [{ label: 'Show server log', click: openLog }] : []),
    { type: 'separator' },
    { label: cfg.mode === 'host' ? 'Quit (stops the server for everyone)' : 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showMain);
}

// copy data, reports, uploads and .env from an existing TEKI install (e.g. the V5.3 prototype folder)
async function importData() {
  const dataDir = cfg.dataDir || DEFAULT_DATA();
  const r = await dialog.showOpenDialog(win, { title: 'Choose your old TEKI "prototype" folder', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return;
  const src = r.filePaths[0];
  if (!fs.existsSync(path.join(src, 'data', 'auth.json')) && !fs.existsSync(path.join(src, 'data', 'state.json'))) {
    return dialog.showMessageBox(win, { type: 'warning', title: 'Import', message: 'No TEKI data found there.', detail: 'Pick the folder that contains the "data" folder (for example ...\\V5.3\\teki-support-test-build-v5.3\\prototype).' });
  }
  const ok = await dialog.showMessageBox(win, { type: 'question', buttons: ['Import and restart', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Import',
    message: 'Replace this app\'s TEKI data with the data from that folder?', detail: `From: ${src}\nTo: ${dataDir}\n\nThe current data is kept as a backup in the same folder.` });
  if (ok.response !== 0) return;
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  for (const item of ['data', 'reports', 'uploads', '.env']) {
    const from = path.join(src, item), to = path.join(dataDir, item);
    if (!fs.existsSync(from)) continue;
    if (fs.existsSync(to)) fs.renameSync(to, `${to}-before-import-${stamp}`);
    fs.cpSync(from, to, { recursive: true });
  }
  app.relaunch(); quitting = true; app.exit(0);
}

// ---------- setup screen (first start / change mode) ----------
// Only the app's own local pages (setup, offline, log) may use these - never a server's web page.
const own = e => { try { return (e.senderFrame && e.senderFrame.url || '').startsWith('file://'); } catch { return false; } };
const handle = (name, fn) => ipcMain.handle(name, (e, ...a) => { if (!own(e)) throw new Error('not allowed'); return fn(e, ...a); });
handle('teki:info', () => ({ cfg, defaultData: DEFAULT_DATA(), lan: lanAddresses(), version: app.getVersion(), platform: process.platform }));
handle('teki:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Folder for TEKI data', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
handle('teki:test', async (_e, url) => {
  try {
    const r = await fetch(url.replace(/\/+$/, '') + '/api/public-info', { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return { ok: false, error: `The server answered HTTP ${r.status}. Is this a TEKI SUPPORT address?` };
    await r.json(); return { ok: true };
  } catch (e) { return { ok: false, error: 'Cannot reach that address. Check the IP and port, that the server PC is on, and that you are on the same network.' }; }
});
handle('teki:save', async (_e, next) => {
  const changedMode = next.mode !== cfg.mode || (next.mode === 'host' && (next.port !== cfg.port || next.dataDir !== cfg.dataDir));
  cfg = { ...cfg, ...next };
  if (cfg.mode === 'join') cfg.url = String(cfg.url || '').trim().replace(/\/+$/, '');
  saveCfg();
  if (changedMode && hostServer) { app.relaunch(); quitting = true; app.exit(0); return; }
  await openTeki();
});
handle('teki:retry', () => openTeki());
handle('teki:setup', () => win.loadFile(path.join(__dirname, 'setup.html')));
handle('teki:logs', () => logLines.slice(-500));
handle('teki:openLogFolder', () => shell.openPath(path.join(cfg.dataDir || DEFAULT_DATA(), 'logs')));

async function openTeki() {
  buildMenu();
  if (cfg.mode === 'host') {
    const r = hostServer ? { url: `http://localhost:${+cfg.port || 3000}` } : await startHost();
    if (r.error) {
      const b = await dialog.showMessageBox(win, { type: 'error', title: APP_NAME, message: 'The TEKI server could not start.', detail: r.error + (r.code === 'EADDRINUSE' ? '\n\nClose the other TEKI server window (npm start), or choose a different port.' : ''),
        buttons: r.code === 'EADDRINUSE' ? ['Open the server that is already running', 'Change port or mode', 'Quit'] : ['Change mode', 'Quit'], defaultId: 0 });
      const choice = r.code === 'EADDRINUSE' ? b.response : b.response + 1;
      if (choice === 0) { app.relaunch({ args: process.argv.slice(1).concat(`--join-local=${r.port}`) }); quitting = true; return app.exit(0); }
      if (choice === 1) return win.loadFile(path.join(__dirname, 'setup.html'));
      quitting = true; return app.quit();
    }
    serverUrl = r.url;
  } else {
    serverUrl = cfg.url;
  }
  if (tray) tray.destroy();
  buildTray();
  return win.loadURL(serverUrl);
}

// self-signed HTTPS is fine for TEKI servers on the local network
app.on('certificate-error', (e, _wc, url, _err, _cert, cb) => {
  try {
    const h = new URL(url).hostname;
    if (h === 'localhost' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) { e.preventDefault(); return cb(true); }
  } catch { /* ignore */ }
  cb(false);
});

app.whenReady().then(async () => {
  // lets the TEKI page know it runs in the desktop app (e.g. Spotify then uses remote control of the Spotify app)
  app.userAgentFallback = `${app.userAgentFallback} TEKI-Desktop/${app.getVersion()}`;
  loadCfg();
  createMain();
  buildMenu();
  if (process.env.TEKI_DESKTOP_MODE) { cfg.mode = process.env.TEKI_DESKTOP_MODE; cfg.url = process.env.TEKI_DESKTOP_URL || cfg.url; cfg.port = process.env.TEKI_DESKTOP_PORT || cfg.port; cfg.dataDir = process.env.TEKI_DESKTOP_DATA || cfg.dataDir; }
  const jl = process.argv.find(a => a.startsWith('--join-local='));
  if (jl) { cfg = { ...cfg, mode: 'join', url: `http://localhost:${jl.split('=')[1]}` }; } // this run only, not saved
  if (!cfg.mode) win.loadFile(path.join(__dirname, 'setup.html'));
  else await openTeki();
});

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!tray) app.quit(); });
process.on('uncaughtException', e => console.error('Unexpected error:', e));
