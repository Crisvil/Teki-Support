const q = new URLSearchParams(location.search);
document.getElementById('where').textContent = `Address: ${q.get('url') || '(not set)'}${q.get('err') ? ' - ' + q.get('err') : ''}`;
document.getElementById('retry').onclick = () => window.tekiDesktop.retry();
document.getElementById('setup').onclick = () => window.tekiDesktop.setup();
let n = 0; const t = setInterval(() => { if (++n > 20) return clearInterval(t); window.tekiDesktop.retry(); }, 15000);
