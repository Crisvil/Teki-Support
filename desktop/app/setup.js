const $ = id => document.getElementById(id);
const api = window.tekiDesktop;
let info;
const mode = () => document.querySelector('input[name=mode]:checked').value;
function show() { $('join').hidden = mode() !== 'join'; $('host').hidden = mode() !== 'host'; $('err').textContent = ''; }
document.querySelectorAll('input[name=mode]').forEach(r => r.addEventListener('change', show));

function normUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  if (!/:\d+(\/|$)/.test(u.replace(/^https?:\/\//i, '')) && /^http:/i.test(u)) u = u.replace(/\/*$/, '') + ':3000';
  return u.replace(/\/+$/, '');
}

(async () => {
  info = await api.info();
  const c = info.cfg || {};
  if (c.mode) document.querySelector(`input[value=${c.mode}]`).checked = true;
  $('url').value = c.url || '';
  $('port').value = c.port || 3000;
  $('dataDir').value = c.dataDir || info.defaultData;
  $('ver').textContent = `TEKI SUPPORT desktop ${info.version}`;
  show();
})();

$('pick').onclick = async () => { const d = await api.pickFolder(); if (d) $('dataDir').value = d; };
$('test').onclick = async () => {
  const u = normUrl($('url').value); if (!u) return;
  $('url').value = u; $('testMsg').className = 'msg'; $('testMsg').textContent = 'Testing...';
  const r = await api.test(u);
  $('testMsg').className = 'msg ' + (r.ok ? 'good' : 'bad');
  $('testMsg').textContent = r.ok ? 'Connected - this is a TEKI server.' : r.error;
};
$('go').onclick = async () => {
  $('err').textContent = '';
  if (mode() === 'join') {
    const u = normUrl($('url').value);
    if (!u) { $('err').textContent = 'Enter the server address.'; return; }
    $('url').value = u; $('go').disabled = true; $('go').textContent = 'Connecting...';
    const r = await api.test(u);
    if (!r.ok) { $('err').textContent = r.error; $('go').disabled = false; $('go').textContent = 'Continue'; return; }
    await api.save({ mode: 'join', url: u });
  } else {
    const port = Number($('port').value);
    if (!(port >= 1024 && port <= 65535)) { $('err').textContent = 'Port must be between 1024 and 65535.'; return; }
    $('go').disabled = true; $('go').textContent = 'Starting server...';
    await api.save({ mode: 'host', port, dataDir: $('dataDir').value });
  }
};
