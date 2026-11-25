// Word (.docx) and PDF report builders for TEKI SUPPORT
const { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun, WidthType } = require('docx');
const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');
const LOGO = path.join(__dirname, '..', 'public', 'assets', 'teki-icon-192.png');
const logo = (doc, x, y, s) => { if (fs.existsSync(LOGO)) doc.image(LOGO, x, y, { width: s, height: s }); };

const fmt = d => (d ? new Date(d).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : '-');

function sections(data) {
  const open = data.tickets.filter(t => t.status !== 'Closed');
  const closed = data.tickets.filter(t => t.status === 'Closed');
  return {
    summary: [
      `Engineers online: ${data.users.filter(u => u.online).length} of ${data.users.length}`,
      `Tickets: ${open.length} open, ${closed.length} closed`,
      `Messages in all channels: ${data.activity.reduce((s, a) => s + a.messages, 0)}`
    ],
    engineers: {
      head: ['Engineer', 'Status', 'Since', 'Open tickets'],
      rows: data.users.map(u => [u.name, u.status, fmt(u.statusSince), String(open.filter(t => t.assignee === u.name).length)])
    },
    tickets: {
      head: ['#', 'Title', 'Channel', 'Assignee', 'Status', 'Opened', 'Closed'],
      rows: data.tickets.map(t => [String(t.id), t.title, '#' + t.channel, t.assignee, t.status, fmt(t.openedAt), fmt(t.closedAt)])
    },
    activity: {
      head: ['Channel', 'Messages', 'Last activity'],
      rows: data.activity.filter(a => a.messages).map(a => ['#' + a.channel, String(a.messages), fmt(a.lastAt)])
    }
  };
}

function docxTable({ head, rows }) {
  const cell = (text, bold) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text, bold, size: 18 })] })] });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [new TableRow({ tableHeader: true, children: head.map(h => cell(h, true)) }),
      ...(rows.length ? rows : [head.map(() => '-')]).map(r => new TableRow({ children: r.map(c => cell(c, false)) }))]
  });
}

async function buildDocx(data) {
  const s = sections(data);
  const doc = new Document({
    sections: [{
      children: [
        new Paragraph({ text: `${data.workspace} - Engineer Status Report`, heading: HeadingLevel.TITLE }),
        new Paragraph({ text: `Generated ${fmt(data.generatedAt)}` }),
        new Paragraph({ text: 'Summary', heading: HeadingLevel.HEADING_1 }),
        ...s.summary.map(t => new Paragraph({ text: t, bullet: { level: 0 } })),
        new Paragraph({ text: 'Engineer status', heading: HeadingLevel.HEADING_1 }),
        docxTable(s.engineers),
        new Paragraph({ text: 'Tickets', heading: HeadingLevel.HEADING_1 }),
        docxTable(s.tickets),
        new Paragraph({ text: 'Channel activity', heading: HeadingLevel.HEADING_1 }),
        docxTable(s.activity)
      ]
    }]
  });
  return Packer.toBuffer(doc);
}

function buildPdf(data, stream) {
  const s = sections(data);
  const doc = new PDFDocument({ margin: 40, size: 'A4' });
  doc.pipe(stream);
  logo(doc, 40, 36, 34);
  doc.fontSize(18).text(`${data.workspace} - Engineer Status Report`, 84, 40);
  doc.x = 40;
  doc.fontSize(9).fillColor('#555').text(`Generated ${fmt(data.generatedAt)}`).fillColor('#000').moveDown();
  doc.fontSize(13).text('Summary');
  doc.fontSize(10);
  s.summary.forEach(t => doc.text('- ' + t));
  const table = (title, { head, rows }) => {
    doc.moveDown().fontSize(13).text(title).fontSize(8.5);
    const w = (doc.page.width - 80) / head.length;
    const line = (cells, bold) => {
      if (doc.y > doc.page.height - 60) doc.addPage();
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica');
      let h = 0;
      cells.forEach((c, i) => { doc.text(c, 40 + i * w, y, { width: w - 4 }); h = Math.max(h, doc.y - y); });
      doc.y = y + h + 3; doc.x = 40;
    };
    line(head, true);
    (rows.length ? rows : [head.map(() => '-')]).forEach(r => line(r, false));
  };
  table('Engineer status', s.engineers);
  table('Tickets', s.tickets);
  table('Channel activity', s.activity);
  doc.end();
}

// ---------- Actionable task report (PDF) ----------
// data: { workspace, generatedAt, by, tasks, tickets, names: {username: full name}, today: 'YYYY-MM-DD' }
function buildTaskPdf(data, stream) {
  const today = data.today;
  const name = u => (u ? data.names[u] || '@' + u : 'Unassigned');
  // tasks are private: a team report carries counts only, a personal report lists the owner's own tasks
  const owner = t => t.createdBy || t.assignee;
  const countsOnly = !!data.countsOnly;
  const open = data.tasks.filter(t => t.status === 'Open');
  const overdue = open.filter(t => t.due && t.due < today);
  const weekAhead = new Date(Date.parse(today) + 7 * 864e5).toISOString().slice(0, 10);
  const dueSoon = open.filter(t => t.due && t.due >= today && t.due <= weekAhead);
  const doneRecent = data.tasks.filter(t => t.status === 'Done' && t.doneAt && Date.now() - Date.parse(t.doneAt) < 7 * 864e5);
  const pr = { Urgent: -1, High: 0, Normal: 1, Low: 2 };
  open.sort((a, b) => (a.due || '9999') .localeCompare(b.due || '9999') || pr[a.priority] - pr[b.priority]);

  const doc = new PDFDocument({ margin: 40, size: 'A4', info: { Title: `${data.workspace} - Actionable Task Report` } });
  doc.pipe(stream);
  const W = doc.page.width - 80;
  const accent = '#3b6fd8';

  doc.rect(0, 0, doc.page.width, 70).fill(accent);
  logo(doc, 40, 15, 40);
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text(`${data.workspace} - Actionable Task Report`, 92, 20);
  doc.font('Helvetica').fontSize(9).text(`Generated ${fmt(data.generatedAt)}${data.by ? ' by ' + data.by : ''}`, 92, 44);
  doc.fillColor('#000').moveDown(3);
  doc.y = 90;

  // summary tiles
  const tiles = [['Open tasks', open.length, '#1c2230'], ['Overdue', overdue.length, overdue.length ? '#c8463d' : '#1c2230'],
    ['Due in 7 days', dueSoon.length, '#d39a1c'], ['Done this week', doneRecent.length, '#2e9d5b']];
  const tw = (W - 3 * 10) / 4;
  tiles.forEach(([label, n, color], i) => {
    const x = 40 + i * (tw + 10);
    doc.roundedRect(x, 90, tw, 52, 6).lineWidth(0.8).stroke('#d9dde5');
    doc.fillColor(color).font('Helvetica-Bold').fontSize(20).text(String(n), x + 10, 98, { width: tw - 20 });
    doc.fillColor('#6b7385').font('Helvetica').fontSize(8.5).text(label, x + 10, 124, { width: tw - 20 });
  });
  doc.fillColor('#000');
  doc.y = 160;

  const table = (title, head, widths, rows, rowColor) => {
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.x = 40;
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#1c2230').text(title, 40, doc.y);
    doc.moveDown(0.4);
    const xs = widths.reduce((a, w, i) => (a.push((a[i - 1] || 40) + (i ? widths[i - 1] : 0)), a), []);
    const line = (cells, bold, color) => {
      if (doc.y > doc.page.height - 60) doc.addPage();
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(color || '#1c2230');
      let h = 0;
      cells.forEach((c, i) => { doc.text(String(c), xs[i] + 2, y, { width: widths[i] - 6 }); h = Math.max(h, doc.y - y); });
      doc.y = y + h + 4;
      doc.moveTo(40, doc.y - 2).lineTo(40 + W, doc.y - 2).lineWidth(0.4).stroke('#e3e6ec');
    };
    line(head, true, '#6b7385');
    if (!rows.length) line(['None'].concat(head.slice(1).map(() => '')), false, '#6b7385');
    rows.forEach(r => line(r.cells, false, rowColor ? rowColor(r) : null));
    doc.moveDown(0.8);
  };

  const fracs = [0.06, 0.40, 0.18, 0.12, 0.10, 0.14].map(x => x * W);
  if (!countsOnly) {
    table('Open tasks (soonest due first)', ['#', 'Task', 'Due', 'Priority', 'Channel', 'Status'], [0.06, 0.44, 0.16, 0.12, 0.12, 0.10].map(x => x * W),
      open.map(t => ({ t, cells: [t.id, t.title, t.due ? t.due + (t.due < today ? ' (late)' : '') : '-', t.priority, '#' + t.channel, t.due && t.due < today ? 'Overdue' : 'Open'] })),
      r => (r.t.due && r.t.due < today ? '#c8463d' : null));
    // personal report: description, target and recommendation for each open task
    const detailed = open.filter(t => t.description || t.targetGoal || t.recommendation);
    if (detailed.length) {
      if (doc.y > doc.page.height - 120) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#1c2230').text('Task details', 40, doc.y);
      doc.moveDown(0.4);
      detailed.forEach(t => {
        if (doc.y > doc.page.height - 90) doc.addPage();
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#1c2230').text(`#${t.id} ${t.title}`, 40, doc.y, { width: W });
        const field = (label, v) => { if (!v) return; doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#6b7385').text(label + ': ', 40, doc.y, { continued: true, width: W }); doc.font('Helvetica').fillColor('#1c2230').text(String(v), { width: W }); };
        field('Description', t.description);
        field('Target', [t.targetGoal, t.due].filter(Boolean).join(' · '));
        field('Recommendation', t.recommendation);
        doc.moveDown(0.6);
      });
      doc.moveDown(0.4);
    }
  } else {
    const byPerson = {};
    const bump = (u, k) => { const n = name(u); byPerson[n] = byPerson[n] || { open: 0, overdue: 0, done: 0 }; byPerson[n][k]++; };
    open.forEach(t => { bump(owner(t), 'open'); if (t.due && t.due < today) bump(owner(t), 'overdue'); });
    doneRecent.forEach(t => bump(owner(t), 'done'));
    table('Workload by engineer (counts only, task details stay private)', ['Engineer', 'Open', 'Overdue', 'Done (7 days)'], [0.4, 0.2, 0.2, 0.2].map(x => x * W),
      Object.entries(byPerson).sort((a, b) => b[1].open - a[1].open).map(([k, v]) => ({ cells: [k, v.open, v.overdue, v.done] })));
  }

  const openTickets = data.tickets.filter(t => t.status !== 'Closed');
  if (countsOnly) table('Open tickets (count)', ['Open tickets'], [W], [{ cells: [openTickets.length] }]);
  else table('Open tickets', ['#', 'Ticket', 'Assignee', 'Opened'], [0.06, 0.54, 0.2, 0.2].map(x => x * W),
    openTickets.map(t => ({ cells: [t.id, t.title, t.assignee, fmt(t.openedAt)] })));

  doc.end();
}

// ---------- Weekly performance report (PDF with charts) ----------
// data: { workspace, generatedAt, from, to, kpis: {opened, closed, slaMet, avgRes, tasksDone, overdue},
//         engineers: [{ name, ticketsClosed, avgResolutionH, slaMetPct, tasksDone, tasksOverdue, messages }],
//         daily: [{ day: 'YYYY-MM-DD', opened, closed }] }
function buildPerfPdf(data, stream) {
  const doc = new PDFDocument({ margin: 40, size: 'A4', info: { Title: `${data.workspace} - Weekly Performance Report` } });
  doc.pipe(stream);
  const W = doc.page.width - 80, C1 = '#3b6fd8', C2 = '#2e9d5b', GRID = '#e3e6ec', INK = '#1c2230', MUTED = '#6b7385';
  const day = d => new Date(d + 'T00:00:00').toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' });

  doc.rect(0, 0, doc.page.width, 70).fill(C1);
  logo(doc, 40, 15, 40);
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text(`${data.workspace} - Weekly Performance Report`, 92, 20);
  doc.font('Helvetica').fontSize(9).text(`${day(data.from)} to ${day(data.to)}  ·  generated ${fmt(data.generatedAt)}`, 92, 44);

  // KPI tiles
  const k = data.kpis;
  const tiles = [['Tickets closed', k.closed, INK], ['Tickets opened', k.opened, INK], ['SLA met', k.slaMet == null ? '-' : k.slaMet + '%', k.slaMet != null && k.slaMet < 80 ? '#c8463d' : C2],
    ['Avg resolution', k.avgRes == null ? '-' : k.avgRes + ' h', INK], ['Tasks done', k.tasksDone, C2], ['Overdue tasks', k.overdue, k.overdue ? '#c8463d' : INK]];
  const tw = (W - 5 * 8) / 6;
  tiles.forEach(([label, n, color], i) => {
    const x = 40 + i * (tw + 8);
    doc.roundedRect(x, 88, tw, 50, 6).lineWidth(0.8).stroke('#d9dde5');
    doc.fillColor(color).font('Helvetica-Bold').fontSize(17).text(String(n), x + 8, 95, { width: tw - 16 });
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(label, x + 8, 120, { width: tw - 16 });
  });

  // Chart 1: tickets opened vs closed per day (grouped columns)
  let y = 160;
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(12).text('Tickets opened vs closed per day', 40, y);
  const lg = (x, c, t) => { doc.rect(x, y + 3, 8, 8).fill(c); doc.fillColor(INK).font('Helvetica').fontSize(8).text(t, x + 11, y + 3); };
  lg(40 + W - 130, C1, 'Opened'); lg(40 + W - 65, C2, 'Closed');
  y += 26;
  const ch = 130, max1 = Math.max(1, ...data.daily.flatMap(d => [d.opened, d.closed]));
  const step = Math.max(1, Math.ceil(max1 / 4));
  const top1 = Math.ceil((max1 * 1.2) / step) * step;
  for (let v = 0; v <= top1; v += step) {
    const yy = y + ch - (v / top1) * ch;
    doc.moveTo(70, yy).lineTo(40 + W, yy).lineWidth(0.4).stroke(GRID);
    doc.fillColor(MUTED).font('Helvetica').fontSize(7).text(String(v), 40, yy - 3, { width: 24, align: 'right' });
  }
  const gw = (W - 30) / data.daily.length, bw = Math.min(16, gw / 3);
  data.daily.forEach((d, i) => {
    const gx = 70 + i * gw + gw / 2;
    [[d.opened, C1, -bw - 1], [d.closed, C2, 1]].forEach(([v, c, off]) => {
      const h = (v / top1) * ch;
      if (h > 0) doc.rect(gx + off, y + ch - h, bw, h).fill(c);
      if (v) doc.fillColor(INK).fontSize(7).text(String(v), gx + off - 4, y + ch - h - 9, { width: bw + 8, align: 'center' });
    });
    doc.fillColor(MUTED).fontSize(7).text(day(d.day).replace(/,.*$/, ''), gx - gw / 2, y + ch + 4, { width: gw, align: 'center' });
  });
  y += ch + 26;

  // Chart 2: per engineer horizontal bars (tickets closed + tasks done)
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(12).text('Work completed per engineer', 40, y);
  y += 18;
  const engs = data.engineers.slice(0, 10);
  const max2 = Math.max(1, ...engs.flatMap(e => [e.ticketsClosed, e.tasksDone]));
  const labelW = 120, barMax = W - labelW - 40;
  if (!engs.length) { doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No activity this week.', 40, y); y += 16; }
  engs.forEach(e => {
    doc.fillColor(INK).font('Helvetica').fontSize(8.5).text(e.name, 40, y + 3, { width: labelW - 6, ellipsis: true });
    [[e.ticketsClosed, C1], [e.tasksDone, C2]].forEach(([v, c], j) => {
      const w = (v / max2) * barMax;
      const by = y + j * 9;
      if (w > 0) doc.rect(40 + labelW, by, w, 7).fill(c);
      doc.fillColor(MUTED).fontSize(7).text(String(v), 40 + labelW + w + 4, by, { width: 30 });
    });
    y += 24;
  });
  doc.rect(40 + labelW, y + 2, 8, 8).fill(C1); doc.fillColor(INK).fontSize(8).text('Tickets closed', 40 + labelW + 11, y + 2);
  doc.rect(40 + labelW + 90, y + 2, 8, 8).fill(C2); doc.fillColor(INK).fontSize(8).text('Tasks done', 40 + labelW + 101, y + 2);
  y += 24;

  // Table
  if (y > doc.page.height - 160) { doc.addPage(); y = 40; }
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(12).text('Engineer scorecard', 40, y);
  y += 18;
  const cols = [['Engineer', 0.24], ['Tickets closed', 0.13], ['Avg resolution', 0.14], ['SLA met', 0.11], ['Tasks done', 0.12], ['Overdue', 0.11], ['Messages', 0.15]];
  const row = (cells, bold, color) => {
    let x = 40;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(color || INK);
    cells.forEach((c, i) => { doc.text(String(c), x + 2, y, { width: cols[i][1] * W - 6 }); x += cols[i][1] * W; });
    y += 15;
    doc.moveTo(40, y - 3).lineTo(40 + W, y - 3).lineWidth(0.4).stroke(GRID);
  };
  row(cols.map(c => c[0]), true, MUTED);
  data.engineers.forEach(e => row([e.name, e.ticketsClosed, e.avgResolutionH == null ? '-' : e.avgResolutionH + ' h', e.slaMetPct == null ? '-' : e.slaMetPct + '%', e.tasksDone, e.tasksOverdue, e.messages]));
  if (!data.engineers.length) row(['None', '', '', '', '', '', '']);
  doc.end();
}

module.exports = { buildDocx, buildPdf, buildTaskPdf, buildPerfPdf };
