'use strict';
// The inchworm's look back: flag-now over each of a project's past sessions, whole, oldest first.
// Usage: node past-flags.js <project folder> [n]   (n newest past sessions, default 10; the newest transcript,
// the session that is running, is left out). Prints one JSON array: [{ file, out }], `out` being flag-now's stdout.
// Exit 0; 2 on a usage error or no transcripts.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SIGHT = process.env.SIGHT_DIR || path.join(__dirname, '..', 'sight');  // Saprel's sight (hub-tools/sight)
const FLAG_NOW = path.join(SIGHT, 'flags.js');
const PROJECTS = process.env.SKILLFORGE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');

const [cwd, nArg] = process.argv.slice(2);
if (!cwd) { console.error('usage: node past-flags.js <project folder> [n]'); process.exit(2); }
const n = Math.max(1, Number(nArg || 10));
const ST = require(path.join(SIGHT, 'engine', 'studio'));
const dir = ST.claudeProjectDir(PROJECTS, cwd);
if (!dir || !fs.existsSync(dir)) { console.error(`no transcripts for ${cwd}`); process.exit(2); }
const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => path.join(dir, f))
  .map(f => ({ f, t: fs.statSync(f).mtimeMs })).sort((a, b) => a.t - b.t).map(x => x.f);
const past = files.slice(0, -1).slice(-n);
const out = [];
for (const file of past) {
  try {
    // A whole session: a step count bigger than any session has.
    const stdout = execFileSync('node', [FLAG_NOW, cwd, '--transcript', file, '--steps', '1000000'], { encoding: 'utf8', timeout: 120000, windowsHide: true });
    out.push({ file: path.basename(file), out: stdout });
  } catch (e) {
    out.push({ file: path.basename(file), out: '', error: String(e.message || e).split('\n')[0] });
  }
}
console.log(JSON.stringify(out));
