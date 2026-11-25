// v5.2: direct messages (privacy), reactions, typing, avatars, channel icons
module.exports = async () => {
  const { admin, bob, a, b, ok, wait, call, J, URL } = globalThis.T;
  const { io } = require('socket.io-client');
  const carl = await J(call('/api/register', { username: 'carl', name: 'Carl Tan', password: 'Carl2026pass' }));
  const c = io(URL, { auth: { token: carl.token } });
  const aDm = [], bDm = [], cDm = [], bTyping = [], cReact = [];
  a.on('dm', m => aDm.push(m)); b.on('dm', m => bDm.push(m)); c.on('dm', m => cDm.push(m));
  b.on('typing', t => bTyping.push(t)); c.on('reaction', r => cReact.push(r));
  await wait(300);
  const dm = 'dm:breyes|cmarquez';
  a.emit('message', { channel: dm, text: 'Hi Bob, private: the client VPN password reset is done 👍' });
  await wait(300);
  ok(aDm.length === 1 && bDm.length === 1 && bDm[0].text.includes('private'), 'private message delivered to both people');
  ok(cDm.length === 0, 'third person does not receive it');
  const hist = await new Promise(r => { let done = false; c.emit('switch', dm, x => { done = true; r(x); }); setTimeout(() => !done && r(null), 400); });
  ok(hist === null, 'third person cannot open the private conversation');
  c.emit('message', { channel: dm, text: 'sneaky' }); await wait(200);
  ok(!aDm.some(m => m.text === 'sneaky'), 'third person cannot post into it');
  ok((await new Promise(r => b.emit('switch', dm, r))).length === 1, 'member can open DM history');
  let list = await J(call('/api/dms', null, bob.token));
  ok(list.length === 1 && list[0].with === 'cmarquez' && /private/.test(list[0].lastText), 'DM list shows the conversation');
  ok((await J(call('/api/dms', null, carl.token))).length === 0, 'DM list is per user');
  let sr = await J(call('/api/search?q=vpn%20password', null, carl.token));
  ok(!sr.messages.some(m => m.channel === dm), 'search never shows other people\'s DMs');
  sr = await J(call('/api/search?q=vpn%20password', null, bob.token));
  ok(sr.messages.some(m => m.channel === dm), 'search includes your own DMs');
  b.emit('message', { channel: dm, text: '/ticket test' }); await wait(200);
  ok(bDm.some(m => /Commands work in channels/.test(m.text)) && !aDm.some(m => m.text === '/ticket test'), 'commands blocked in DMs');
  ok(!(await J(call('/api/state', null, admin.token))).tickets.some(t => t.title === 'test'), 'no ticket created from DM');

  // typing
  a.emit('typing', dm); await wait(200);
  ok(bTyping.some(t => t.channel === dm && t.human && t.name === 'Cris Marquez'), 'typing indicator in DM');

  // reactions in a public channel
  for (const s of [a, c]) await new Promise(r => s.emit('switch', 'general', r));
  const g = (await new Promise(r => c.emit('switch', 'general', r))).filter(m => m.kind === 'user').at(-1);
  c.emit('react', { channel: 'general', id: g.id, emoji: '👍' }); a.emit('react', { channel: 'general', id: g.id, emoji: '👍' });
  await wait(250);
  ok(cReact.at(-1).reactions['👍'].length === 2, 'reactions counted from two people');
  c.emit('react', { channel: 'general', id: g.id, emoji: '👍' }); await wait(200);
  ok(cReact.at(-1).reactions['👍'].length === 1, 'reacting again removes it');
  c.emit('react', { channel: 'general', id: g.id, emoji: '<script>' }); await wait(150);
  ok(!cReact.at(-1).reactions['<script>'], 'non-emoji reactions rejected');

  // avatar
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1a8b1c90000000049454e44ae426082', 'hex');
  let r = await fetch(URL + '/api/me/avatar', { method: 'POST', headers: { authorization: 'Bearer ' + bob.token }, body: PNG });
  const av = await r.json();
  ok(r.ok && av.avatar, 'profile picture uploaded');
  r = await fetch(URL + '/api/me/avatar', { method: 'POST', headers: { authorization: 'Bearer ' + bob.token }, body: 'not an image' });
  ok(r.status === 400, 'non-image profile picture rejected');
  const st = await J(call('/api/state', null, carl.token));
  ok(st.users.find(u => u.username === 'breyes').avatar === av.avatar && st.users.some(u => u.username === 'carl'), 'everyone sees avatars and all teammates');
  const cfg = await J(call('/api/config', null, carl.token));
  ok(cfg.categories.find(c => c.name === 'General').channels[0].icon === '💬', 'channels have icons');
  c.close();
};
