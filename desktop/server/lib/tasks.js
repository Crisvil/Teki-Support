// Actionable tasks: parsing "/task" commands and pulling action items out of chat.
const PRIORITIES = ['Urgent', 'High', 'Normal', 'Low'];
const REPEATS = ['', 'daily', 'weekdays', 'weekly', 'monthly'];

// "/task Renew SSL cert @breyes due:2026-11-30 !high"
function parseTaskText(text) {
  let title = String(text || '');
  let assignee = null, due = null, priority = 'Normal';
  title = title.replace(/(^|\s)@([a-z0-9._-]{3,20})\b/i, (_, s, u) => { assignee = u.toLowerCase(); return s; });
  title = title.replace(/(^|\s)due:(\d{4}-\d{2}-\d{2})\b/i, (_, s, d) => { due = d; return s; });
  title = title.replace(/(^|\s)!(urgent|high|normal|low)\b/i, (_, s, p) => { priority = p[0].toUpperCase() + p.slice(1).toLowerCase(); return s; });
  let dueTime = null, repeat = '';
  title = title.replace(/(^|\s)at:(\d{1,2}:\d{2})\b/i, (_, s, t) => { dueTime = t.padStart(5, '0'); return s; });
  title = title.replace(/(^|\s)repeat:(daily|weekdays|weekly|monthly)\b/i, (_, s, r) => { repeat = r.toLowerCase(); return s; });
  return { title: title.replace(/\s+/g, ' ').trim(), assignee, due, priority, dueTime, repeat };
}

// Fallback when no AI agent is connected: pick lines that read like action items.
const ACTION_RE = /\b(need to|needs to|have to|has to|must|should|please|todo|to do|to-do|action( item)?:|follow up|follow-up|remind|will (check|send|fix|update|call|prepare|create|configure|install|review|test)|let's|lets|kindly|assign)\b/i;
function heuristicExtract(messages) {
  const seen = new Set();
  const out = [];
  for (const m of messages) {
    if (m.kind !== 'user' || m.text.startsWith('/')) continue;
    for (const line of m.text.split(/\n|(?<=[.!?])\s+/)) {
      const t = line.trim();
      if (t.length < 8 || t.length > 200 || !ACTION_RE.test(t)) continue;
      const key = t.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ title: t.replace(/^(todo|action( item)?)\s*:\s*/i, ''), assignee: null, due: null, from: m.user });
    }
  }
  return out.slice(0, 15);
}

const EXTRACT_SYSTEM = 'You extract actionable tasks from a technical support team chat. ' +
  'Return ONLY a JSON array, no prose. Each item: {"title": short imperative task (max 100 chars), ' +
  '"assignee": username or null, "due": "YYYY-MM-DD" or null, "priority": "High"|"Normal"|"Low"}. ' +
  'Include only concrete follow-ups someone must do. Return [] if there are none.';

function parseAiTasks(text, usernames = []) {
  const m = String(text || '').match(/\[[\s\S]*\]/);
  if (!m) return [];
  let arr;
  try { arr = JSON.parse(m[0]); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  return arr.filter(x => x && typeof x.title === 'string' && x.title.trim()).slice(0, 15).map(x => ({
    title: x.title.trim().slice(0, 140),
    assignee: usernames.includes(String(x.assignee || '').toLowerCase().replace(/^@/, '')) ? String(x.assignee).toLowerCase().replace(/^@/, '') : null,
    due: /^\d{4}-\d{2}-\d{2}$/.test(x.due || '') ? x.due : null,
    priority: PRIORITIES.includes(x.priority) ? x.priority : 'Normal'
  }));
}

// next due date for a repeating task (YYYY-MM-DD in, YYYY-MM-DD out)
function nextDue(from, repeat) {
  const d = new Date((from || new Date().toISOString().slice(0, 10)) + 'T12:00:00');
  if (repeat === 'daily') d.setDate(d.getDate() + 1);
  else if (repeat === 'weekdays') { do d.setDate(d.getDate() + 1); while ([0, 6].includes(d.getDay())); }
  else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
  else if (repeat === 'monthly') d.setMonth(d.getMonth() + 1);
  return d.toISOString().slice(0, 10);
}

module.exports = { REPEATS, nextDue, parseTaskText, heuristicExtract, parseAiTasks, EXTRACT_SYSTEM, PRIORITIES };
