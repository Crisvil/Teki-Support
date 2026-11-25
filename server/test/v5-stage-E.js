// Stage E: user admin, sign-up control, network info, HTTPS, backups
const fs = require('fs');
const path = require('path');
module.exports = async () => {
  const { admin, bob, ok, wait, call, J, URL, ROOT } = globalThis.T;
  ok((await call('/api/admin/users', null, bob.token)).status === 403, 'user list is admin only');
  let users = await J(call('/api/admin/users', null, admin.token));
  ok(users.length === 2 && users.find(u => u.username === 'breyes').online, 'admin sees users with online state');
  let r = await J(call('/api/admin/users', { username: 'jdelacruz', name: 'Juan Dela Cruz', password: 'Juan2026pass', role: 'member' }, admin.token));
  ok(r.user && r.user.username === 'jdelacruz' && !r.token, 'admin creates a user');
  await call('/api/settings', { values: { ALLOW_SIGNUP: 'off' } }, admin.token);
  r = await call('/api/register', { username: 'stranger', name: 'Some One', password: 'Stranger123' });
  ok(r.status === 400 && /Sign-up is closed/.test((await r.json()).error), 'self sign-up can be turned off');
  await call('/api/settings', { values: { ALLOW_SIGNUP: '' } }, admin.token);
  r = await J(call('/api/admin/users/jdelacruz', { action: 'reset' }, admin.token));
  ok(/^Teki-[a-f0-9]{8}9$/.test(r.tempPassword), 'password reset gives a temporary password');
  ok((await call('/api/login', { username: 'jdelacruz', password: r.tempPassword })).ok, 'user can sign in with the temporary password');
  const juan = await J(call('/api/login', { username: 'jdelacruz', password: r.tempPassword }));
  ok((await call('/api/me/password', { current: r.tempPassword, next: 'MyNewPass2026' }, juan.token)).ok, 'user changes own password');
  await call('/api/admin/users/jdelacruz', { action: 'disable' }, admin.token);
  ok((await call('/api/me', null, juan.token)).status === 401, 'disabling signs the user out');
  r = await call('/api/login', { username: 'jdelacruz', password: 'MyNewPass2026' });
  ok(r.status === 400 && /disabled/.test((await r.json()).error), 'disabled user cannot sign in');
  r = await call('/api/admin/users/cmarquez', { action: 'role', role: 'member' }, admin.token);
  ok(r.status === 400, 'cannot remove the last admin');
  r = await call('/api/admin/users/cmarquez', { action: 'disable' }, admin.token);
  ok(r.status === 400, 'admin cannot disable own account');

  const net = await J(call('/api/admin/network', null, admin.token));
  ok(net.port === 3996 && Array.isArray(net.urls) && /New-NetFirewallRule/.test(net.firewall), 'network info with LAN URLs and firewall command');

  // backups
  r = await J(call('/api/admin/backup', {}, admin.token));
  const bdir = path.join(ROOT, 'backups', r.name);
  ok(fs.existsSync(path.join(bdir, 'data', 'auth.json')) && fs.existsSync(path.join(bdir, 'RESTORE.txt')) && fs.existsSync(path.join(bdir, 'reports')), 'backup copies data, reports and restore notes');
  await call('/api/settings', { values: { BACKUP_KEEP: '2' } }, admin.token);
  for (let i = 0; i < 3; i++) { await wait(1100); await call('/api/admin/backup', {}, admin.token); }
  const bl = await J(call('/api/admin/backups', null, admin.token));
  ok(bl.list.length === 2 && bl.keep === 2, 'old backups pruned to BACKUP_KEEP');

  const log = await J(call('/api/audit', null, admin.token));
  ok(['user.create', 'user.reset_password', 'user.disable', 'backup.create'].every(a => log.some(e => e.action === a)), 'user admin and backups are audited');
};
