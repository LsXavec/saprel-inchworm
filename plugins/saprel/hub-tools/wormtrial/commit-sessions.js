'use strict';
// The origin map's scan (spec docs/superpowers/specs/2026-12-05-worm-saprel-loop.md, Seams: origin map).
// Usage: node commit-sessions.js <project folder> <regex source>
// Prints one JSON array, oldest session first: [{ session, file, commits, times }] for each transcript that ran
// `git ... commit` in a Bash or PowerShell call. `commits`: every hit of the regex (git's `[branch sha]` result line,
// given by the mod's origin.ts so the pattern has one owner) in those calls' results only, never in other text.
// `times`: when each such call's result came back, epoch seconds (`git commit -q` prints no result line, so the mod
// matches a commit's own time against these).
// Exit 0; 2 on a usage error or no transcripts.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SIGHT = process.env.SIGHT_DIR || path.join(__dirname, '..', 'sight');  // Saprel's sight (hub-tools/sight)
const PROJECTS = process.env.SKILLFORGE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
/** A shell command that runs git's commit subcommand (git's own -C/-c options may come first). */
const GIT_COMMIT = /\bgit\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)\s+)*commit\b/;

const textOf = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x && typeof x.text === 'string' ? x.text : '')).join('\n') : '');

/** One transcript's commit calls: the result-line hits and the result times. */
function scan(text, re) {
  const calls = new Set();
  const commits = [];
  const times = [];
  for (const line of text.split('\n')) {
    // A call's line names commit; its result line need not (`git commit -q && git log --oneline -1`).
    if (!line.includes('"tool_use')) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const content = rec && rec.message && Array.isArray(rec.message.content) ? rec.message.content : [];
    for (const c of content) {
      if (c.type === 'tool_use' && (c.name === 'Bash' || c.name === 'PowerShell') && GIT_COMMIT.test(String(c.input && c.input.command))) calls.add(c.id);
      if (c.type === 'tool_result' && calls.has(c.tool_use_id)) {
        commits.push(...(textOf(c.content).match(re) || []));
        const t = Date.parse(rec.timestamp);
        if (Number.isFinite(t)) times.push(Math.round(t / 1000));
      }
    }
  }
  return { commits, times };
}

if (require.main === module) {
  const [cwd, source] = process.argv.slice(2);
  if (!cwd || !source) { console.error('usage: node commit-sessions.js <project folder> <regex source>'); process.exit(2); }
  const ST = require(path.join(SIGHT, 'engine', 'studio'));
  const dir = ST.claudeProjectDir(PROJECTS, cwd);
  if (!dir || !fs.existsSync(dir)) { console.error(`no transcripts for ${cwd}`); process.exit(2); }
  const re = new RegExp(source, 'g');
  const out = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => path.join(dir, f))
    .map(f => ({ f, t: fs.statSync(f).mtimeMs })).sort((a, b) => a.t - b.t)
    .map(({ f }) => ({ session: path.basename(f, '.jsonl'), file: f.replace(/\\/g, '/'), ...scan(fs.readFileSync(f, 'utf8'), re) }))
    .filter(s => s.times.length > 0);
  console.log(JSON.stringify(out));
}

module.exports = { scan, GIT_COMMIT };
