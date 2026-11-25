// Stage B: AI summary, knowledge base from closed tickets, ticket triage
module.exports = async () => {
  const { admin, bob, a, b, aMsgs, ok, wait, call, J, aiCalls } = globalThis.T;
  a.emit('message', { channel: 'general', text: '/ticket Client X production MCP agent down' });
  await wait(600);
  let s = await J(call('/api/state', null, admin.token));
  const t = s.tickets.at(-1);
  ok(t.priority === 'High' && t.category === 'Integration', 'AI triage set priority and category');
  ok(aMsgs.some(m => /Suggested owner: @breyes/.test(m.text)), 'triage suggests an owner');
  ok(t.slaDue && Date.parse(t.slaDue) - Date.parse(t.openedAt) === 4 * 3600e3, 'High priority gets a 4h SLA');

  b.emit('message', { channel: 'general', text: 'Raised the MCP tool timeout to 120 seconds and restarted the client, works now' });
  await wait(200);
  b.emit('message', { channel: 'general', text: `/close ${t.id} raised MCP timeout to 120s` });
  await wait(700);
  s = await J(call('/api/state', null, admin.token));
  const k = s.kb.at(-1);
  ok(s.tickets.find(x => x.id === t.id).status === 'Closed', 'ticket closed');
  ok(k && k.title === 'Fix MCP server timeout' && k.ticketId === t.id && k.source === 'ai', 'AI wrote a knowledge base article from the ticket');
  ok(aMsgs.some(m => /Knowledge base article #\d+ saved/.test(m.text)), 'bot announced the KB article');
  const sr = await J(call('/api/search?q=mcp', null, bob.token));
  ok(sr.kb.some(x => x.id === k.id), 'search finds the KB article');

  // agents get KB context
  aiCalls.length = 0;
  b.emit('message', { channel: 'general', text: '@claude our MCP server timeout is happening again, what should we try?' });
  await wait(600);
  ok(aiCalls.some(c => c.sys.includes('Fix MCP server timeout')), 'agent prompt includes the matching KB article');

  // manual KB add/edit permissions
  let ack = await new Promise(r => b.emit('kb:save', { title: 'Reset Wazuh agent', problem: 'Agent offline', solution: '1. Restart service', tags: 'wazuh, agent' }, r));
  ok(ack.ok, 'member adds a KB article');
  const adminKb = await new Promise(r => a.emit('kb:save', { title: 'VPN split tunnel setup', problem: 'x', solution: '1. y' }, r));
  ack = await new Promise(r => b.emit('kb:save', { id: adminKb.id, title: 'hijack', solution: 'x' }, r));
  ok(ack.error, 'member cannot edit someone else\'s article');
  ack = await new Promise(r => a.emit('kb:save', { id: ack && adminKb.id, title: 'VPN split tunnel setup (updated)', problem: 'x', solution: '1. y' }, r));
  ok(ack.ok, 'author can edit their article');

  // summary
  a.emit('summary', { channel: 'general', hours: 24 });
  await wait(600);
  ok(aMsgs.some(m => /^Shift handover summary - #general/.test(m.text) && m.text.includes('Open items')), 'AI shift handover summary posted');
  ok(aiCalls.some(c => c.sys.includes('handover summary') && c.last.includes('Tickets closed: #')), 'summary prompt includes ticket facts');
};
