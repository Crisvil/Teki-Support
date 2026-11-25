// AI helpers for v5: shift-handover summary, knowledge base articles, ticket triage.
// Each has a no-AI fallback so TEKI still works without any agent connected.

const SUMMARY_SYSTEM = 'You write a shift handover summary for a technical support team chat. ' +
  'Use short markdown: a "**Summary**" section (3-6 bullets: issues worked on, fixes found, decisions) and an "**Open items**" section ' +
  '(who still needs to do what). Mention people by name. Do not invent facts. Max 180 words.';

const KB_SYSTEM = 'You turn a resolved support ticket conversation into a knowledge base article. ' +
  'Return ONLY JSON: {"title": short how-to title, "problem": 1-2 sentences, "solution": numbered steps separated by \\n, "tags": [3-5 lowercase keywords]}. ' +
  'Use only facts from the conversation. Never include passwords, keys or personal data.';

const TRIAGE_SYSTEM = 'You triage a new IT support ticket. Return ONLY JSON: ' +
  '{"priority": "High"|"Normal"|"Low", "category": one of ["Integration","Security","Network","Access","Hardware","Software","Other"], ' +
  '"assignee": username from the list or null, "reason": max 15 words}. High = outage, security incident, production down or many users affected.';

const CATEGORIES = ['Integration', 'Security', 'Network', 'Access', 'Hardware', 'Software', 'Other'];
const json = text => { const m = String(text || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
const line = m => `${m.user}${m.kind === 'agent' ? ' (AI)' : ''}: ${m.text}${m.files && m.files.length ? ' [attached: ' + m.files.map(f => f.name).join(', ') + ']' : ''}`;

function fallbackSummary(msgs, ctx) {
  const people = [...new Set(msgs.filter(m => m.kind === 'user').map(m => m.user))];
  const last = msgs.filter(m => m.kind === 'user').slice(-5).map(m => `- ${m.user}: ${m.text.slice(0, 120)}`);
  return `**Summary** (no AI agent connected - basic summary)\n- ${msgs.filter(m => m.kind === 'user').length} messages from ${people.join(', ') || 'nobody'}\n` +
    `- Tickets opened: ${ctx.opened.length}, closed: ${ctx.closed.length}\n- Tasks added: ${ctx.tasksAdded.length}, done: ${ctx.tasksDone.length}\n` +
    (ctx.openTasks.length ? `**Open items**\n${ctx.openTasks.slice(0, 8).map(t => `- #${t.id} ${t.title}${t.assignee ? ' (@' + t.assignee + ')' : ''}`).join('\n')}\n` : '') +
    (last.length ? `**Latest messages**\n${last.join('\n')}` : '');
}

function fallbackKb(ticket, msgs) {
  const userMsgs = msgs.filter(m => m.kind === 'user' && !m.text.startsWith('/'));
  const steps = userMsgs.slice(-4).map((m, i) => `${i + 1}. ${m.text.slice(0, 200)}`).join('\n');
  return {
    title: ticket.title, problem: ticket.title,
    solution: (ticket.note ? `${ticket.note}\n` : '') + (steps || `See the conversation in #${ticket.channel}.`),
    tags: [...new Set(ticket.title.toLowerCase().split(/\W+/).filter(w => w.length > 3))].slice(0, 5)
  };
}

const HIGH_RE = /\b(down|outage|urgent|asap|production|prod|security|breach|ransomware|phishing|critical|all users|cannot work|data loss)\b/i;
const LOW_RE = /\b(question|how to|minor|cosmetic|whenever|request|nice to have)\b/i;
const CAT_RULES = [
  ['Security', /\b(security|malware|virus|phishing|breach|cve|ransom|firewall rule|suspicious)\b/i],
  ['Integration', /\b(api|mcp|agent|integration|webhook|sdk|bedrock|gpt|claude|gemini|copilot|agentforce|servicenow|llm)\b/i],
  ['Network', /\b(network|wifi|wi-fi|vpn|dns|dhcp|switch|router|fiber|latency|packet|ap\b|access point)/i],
  ['Access', /\b(password|login|log in|account|access|permission|mfa|2fa|locked)\b/i],
  ['Hardware', /\b(laptop|printer|monitor|keyboard|hardware|disk|battery|ups)\b/i],
  ['Software', /\b(install|update|crash|error|bug|office|windows|software|license)\b/i]
];
function fallbackTriage(title) {
  const cat = (CAT_RULES.find(([, re]) => re.test(title)) || ['Other'])[0];
  return { priority: HIGH_RE.test(title) ? 'High' : LOW_RE.test(title) ? 'Low' : 'Normal', category: cat, assignee: null, reason: 'keyword rules (no AI agent connected)' };
}

// Simple keyword scoring to pull relevant KB articles into agent prompts
function relevantKb(kb, text, max = 2) {
  const words = [...new Set(String(text || '').toLowerCase().split(/\W+/).filter(w => w.length > 3))];
  if (!words.length) return [];
  return kb.map(k => {
    const hay = `${k.title} ${k.problem} ${(k.tags || []).join(' ')}`.toLowerCase();
    return { k, score: words.filter(w => hay.includes(w)).length };
  }).filter(x => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, max).map(x => x.k);
}

module.exports = { SUMMARY_SYSTEM, KB_SYSTEM, TRIAGE_SYSTEM, CATEGORIES, json, line, fallbackSummary, fallbackKb, fallbackTriage, relevantKb };
