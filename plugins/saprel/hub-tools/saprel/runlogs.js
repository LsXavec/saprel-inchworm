'use strict';
// A server's run-time history for Saprel's repeat-warning rot (plugins/saprel/hooks/rot.ts repeatWarnings):
//   node runlogs.js <root> [--logs <dir>] [--git <dir>]
// <root>/.work/saprel/runtime.json { "logs": <log folder>, "git": <repo whose plugins/ the warnings name> } gives the
// folders; the flags override it. With neither, prints { starts: [], touched: {} }.
// Prints JSON { starts: [{ at, file, lines }] oldest first, touched: { <plugin>: { at, commit } } }:
//   a start is one "Starting minecraft server" (a file without one continues the start before it, as the log rotates
//   at midnight); `lines` are its WARN/ERROR lines, `LEVEL message`, each once; `at` is ms.
//   touched: the newest commit under plugins/<plugin> (folder or <plugin>.jar) in the git repo, its import not counted.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const LINE_RE = /^\[(\d\d):(\d\d):(\d\d)\] \[[^\]]*\/(WARN|ERROR)\]: (.*)$/;
const START_RE = /Starting minecraft server/;

function opt(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function folders(argv) {
  let cfg = {};
  const root = argv[0] && !argv[0].startsWith('--') ? argv[0] : null;
  if (root) {
    try { cfg = JSON.parse(fs.readFileSync(path.join(root, '.work', 'saprel', 'runtime.json'), 'utf8')); } catch { cfg = {}; }
  }
  return { logs: opt(argv, '--logs') ?? cfg.logs ?? null, git: opt(argv, '--git') ?? cfg.git ?? null };
}

/** The file's text (gunzipped for .gz), or null. */
function textOf(file) {
  try {
    const raw = fs.readFileSync(file);
    return (file.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString('utf8');
  } catch { return null; }
}

/** ms of the file's first timestamped line: its date from the name (yyyy-mm-dd-n.log.gz) or, for latest.log, its mtime. */
function startMs(name, full, text) {
  const t = /^\[(\d\d):(\d\d):(\d\d)\]/m.exec(text);
  const [h, mi, s] = t ? [+t[1], +t[2], +t[3]] : [0, 0, 0];
  const d = /^(\d{4})-(\d\d)-(\d\d)-\d+\.log/.exec(name);
  if (d) return new Date(+d[1], +d[2] - 1, +d[3], h, mi, s).getTime();
  const m = new Date(fs.statSync(full).mtimeMs);
  const at = new Date(m.getFullYear(), m.getMonth(), m.getDate(), h, mi, s);
  if (at.getTime() > m.getTime()) at.setDate(at.getDate() - 1); // began before midnight
  return at.getTime();
}

function startsOf(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n === 'latest.log' || /\.log\.gz$/.test(n)); } catch { return []; }
  const files = [];
  for (const name of names) {
    const full = path.join(dir, name);
    const text = textOf(full);
    if (text === null) continue;
    const lines = new Set();
    for (const l of text.split(/\r?\n/)) {
      const m = LINE_RE.exec(l);
      if (m) lines.add(`${m[4]} ${m[5]}`);
    }
    files.push({ at: startMs(name, full, text), file: name, fresh: START_RE.test(text), lines });
  }
  files.sort((a, b) => a.at - b.at);
  const starts = [];
  for (const f of files) {
    const last = starts[starts.length - 1];
    if (!f.fresh && last) { for (const l of f.lines) last.lines.add(l); continue; }
    starts.push({ at: f.at, file: f.file, lines: f.lines });
  }
  return starts.map(s => ({ at: s.at, file: s.file, lines: [...s.lines] }));
}

/**
 * { plugin: { at, commit } }: the newest commit under plugins/<plugin> (its folder, or <plugin>.jar) other than the
 * plugin's first, which only brought it under git (live: one archive commit added every plugin folder at once) and
 * fixed nothing. A plugin with that one commit only has no entry.
 */
function touchedOf(repo) {
  const out = {};
  if (!repo) return out;
  const r = spawnSync('git', ['-C', repo, 'log', '--format=@%ct %h', '--name-only', '--', 'plugins'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) return out;
  const commits = {}; // plugin -> its commits, newest first
  let at = 0, commit = '';
  for (const l of r.stdout.split(/\r?\n/)) {
    const c = /^@(\d+) ([0-9a-f]+)$/.exec(l);
    if (c) { at = +c[1] * 1000; commit = c[2]; continue; }
    const p = /^plugins\/([^/]+?)(\/|\.jar$)/.exec(l);
    if (!p) continue;
    const list = (commits[p[1]] ??= []);
    if (list[list.length - 1]?.commit !== commit) list.push({ at, commit });
  }
  for (const [plugin, list] of Object.entries(commits)) if (list.length > 1) out[plugin] = list[0];
  return out;
}

function main(argv) {
  const f = folders(argv);
  return { starts: f.logs ? startsOf(f.logs) : [], touched: touchedOf(f.git) };
}

if (require.main === module) process.stdout.write(JSON.stringify(main(process.argv.slice(2))));
module.exports = { main, startsOf, touchedOf, LINE_RE };
