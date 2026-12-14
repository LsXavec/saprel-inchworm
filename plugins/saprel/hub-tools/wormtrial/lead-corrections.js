'use strict';
// user corrections as evidence (spec docs/superpowers/specs/2026-12-06-everydev-integrations.md S3b, Kiro Crew's idea).
// Usage: node lead-corrections.js <project folder> [--since YYYY-MM-DD]
// Prints one JSON array: [{ line, date, parts, sessions: [{ session, file }] }] for each dated LESSONS.md line
// (`- YYYY-MM-DD <plan> <PART>: ...`) on or after --since. A line's sessions: the session that wrote it into LESSONS.md,
// and every session that, on the line's date (local time), made a tool call naming one of its parts (EI3, WS2...).
// Exit 0; 2 on a usage error or no transcripts.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SIGHT = process.env.SIGHT_DIR || path.join(__dirname, '..', 'sight');  // Saprel's sight (hub-tools/sight)
const PROJECTS = process.env.SKILLFORGE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
const LESSON = /^- (\d{4}-\d{2}-\d{2}) ([^:]*):/;
/** A plan part's id: 1-4 capitals and a number (EI3, WS2, IW4). */
const PART = /\b[A-Z]{1,4}\d{1,2}\b/g;
/** The head of a lesson a writing call must hold: its first 60 characters. */
const HEAD = 60;

/** Every dated lesson line, with its date and the part ids its head (before the first colon) names. */
function lessons(text, since = '') {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = LESSON.exec(raw);
    if (!m || m[1] < since) continue;
    out.push({ line: raw.trim(), date: m[1], parts: [...new Set(m[2].match(PART) || [])] });
  }
  return out;
}

const localDate = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Which of `ls` one transcript matches: { wrote, named }: the indexes of the lessons it wrote, and of those whose part it named on their date. */
function scan(text, ls) {
  const wrote = new Set(), named = new Set();
  const byDate = new Map();
  ls.forEach((l, i) => { if (!byDate.has(l.date)) byDate.set(l.date, []); byDate.get(l.date).push(i); });
  for (const row of text.split('\n')) {
    if (!row.includes('"tool_use"')) continue;
    let rec;
    try { rec = JSON.parse(row); } catch { continue; }
    const content = rec && rec.message && Array.isArray(rec.message.content) ? rec.message.content : [];
    const t = Date.parse(rec.timestamp);
    const day = Number.isFinite(t) ? byDate.get(localDate(t)) || [] : [];
    for (const c of content) {
      if (c.type !== 'tool_use' || !c.input) continue;
      const input = JSON.stringify(c.input);
      const target = String(c.input.file_path || '');
      // Wrote = an Edit that added the line: in its new text, not its old. A whole-file Write or a section rewrite
      // carries every older line along (live: 2 sessions "wrote" 70 lessons each that way), so neither counts.
      if (c.name === 'Edit' && /(^|[\\/])LESSONS\.md$/.test(target)) {
        const added = String(c.input.new_string || ''), had = String(c.input.old_string || '');
        ls.forEach((l, i) => { const h = l.line.slice(0, HEAD); if (added.includes(h) && !had.includes(h)) wrote.add(i); });
      }
      for (const i of day) if (ls[i].parts.some(p => new RegExp(`\\b${p}\\b`).test(input))) named.add(i);
    }
  }
  return { wrote, named };
}

/**
 * Each lesson with its sessions (oldest first): the session(s) that wrote it; only when none did, those that named
 * its part on its date. A part is named by every reload and handoff of that day (live: up to 22 sessions for one
 * line), so a written line is matched by its writer alone, and one correction cannot fill the 2-session bar by itself.
 */
function match(ls, transcripts) {
  const wrote = ls.map(() => []), named = ls.map(() => []);
  for (const tr of transcripts) {
    const s = scan(tr.text, ls), who = { session: tr.session, file: tr.file };
    for (const i of s.wrote) wrote[i].push(who);
    for (const i of s.named) named[i].push(who);
  }
  return ls.map((l, i) => ({ ...l, sessions: wrote[i].length ? wrote[i] : named[i] }));
}

if (require.main === module) {
  const a = process.argv.slice(2);
  const si = a.indexOf('--since');
  const since = si >= 0 ? a.splice(si, 2)[1] || '' : '';
  const [cwd] = a;
  if (!cwd) { console.error('usage: node lead-corrections.js <project folder> [--since YYYY-MM-DD]'); process.exit(2); }
  const ST = require(path.join(SIGHT, 'engine', 'studio'));
  const dir = ST.claudeProjectDir(PROJECTS, cwd);
  if (!dir || !fs.existsSync(dir)) { console.error(`no transcripts for ${cwd}`); process.exit(2); }
  const lessonsFile = path.join(cwd, 'LESSONS.md');
  const ls = fs.existsSync(lessonsFile) ? lessons(fs.readFileSync(lessonsFile, 'utf8'), since) : [];
  // a transcript last written before the oldest lesson's day can neither name its part that day nor write it
  const oldest = ls.length ? Date.parse(`${ls.map(l => l.date).sort()[0]}T00:00:00`) : Infinity;
  const files = ls.length ? fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => path.join(dir, f))
    .map(f => ({ f, t: fs.statSync(f).mtimeMs })).filter(x => x.t >= oldest).sort((x, y) => x.t - y.t) : [];
  // one transcript in memory at a time: match() reads each one's text once
  const trs = files.map(({ f }) => ({ session: path.basename(f, '.jsonl'), file: f.replace(/\\/g, '/'), get text() { return fs.readFileSync(f, 'utf8'); } }));
  console.log(JSON.stringify(match(ls, trs)));
}

module.exports = { lessons, scan, match, localDate, PART };
