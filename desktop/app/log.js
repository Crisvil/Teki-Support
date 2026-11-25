const out = document.getElementById('out');
const esc = t => t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function add(line) {
  const atBottom = out.scrollTop + out.clientHeight >= out.scrollHeight - 20;
  let h = esc(line);
  if (/code/i.test(line)) h = h.replace(/\b(\d{6})\b/g, '<span class="code">$1</span>');
  out.insertAdjacentHTML('beforeend', h + '\n');
  if (atBottom) out.scrollTop = out.scrollHeight;
}
window.tekiDesktop.logs().then(lines => { lines.forEach(add); out.scrollTop = out.scrollHeight; });
window.tekiDesktop.onLog(add);
document.getElementById('folder').onclick = () => window.tekiDesktop.openLogFolder();
