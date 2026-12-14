'use strict';
// testall's history for gate rot (Saprel, plugins/saprel/hooks/rot.ts gateRot):
//   node redruns.js <root> [--suites <manifest>] [--logs <dir>]
// prints JSON { runs: { <suite>: [{ at, exit }] oldest first }, touched: { <suite>: <ms of its code's newest commit> } }
// for the manifest's suites only. A run is one rundigest log `testall-<suite>-<yyyymmdd-hhmmss>.log` whose last line is
// `# rundigest exit <n>`; a suite's code is its app (`apps/<app>`, which may be its own git repo) or the folder of its
// test file. A suite whose code git cannot date has no `touched` entry (gateRot never calls it rot).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function stampMs(s) {
  const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)$/.exec(s);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN;
}

/** { suite: [{at, exit}] } from the log folder, for the names given, oldest first. */
function runsOf(logDir, names) {
  const want = new Set(names), by = {};
  let files = [];
  try { files = fs.readdirSync(logDir); } catch { return by; }
  // the longest name first, so `filatune_slice` never claims `filatune_slice_big`'s logs
  const sorted = [...want].sort((a, b) => b.length - a.length);
  for (const f of files) {
    if (!f.startsWith('testall-') || !f.endsWith('.log')) continue;
    const m = /-(\d{8}-\d{6})\.log$/.exec(f);
    if (!m) continue;
    const name = sorted.find(n => f === `testall-${n}-${m[1]}.log`);
    if (!name) continue;
    let tail = '';
    try {
      const fd = fs.openSync(path.join(logDir, f), 'r'), size = fs.fstatSync(fd).size, n = Math.min(size, 400);
      const buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, size - n);
      fs.closeSync(fd);
      tail = buf.toString('utf8');
    } catch { continue; }
    const e = /# rundigest exit (-?\d+)/.exec(tail);
    const at = stampMs(m[1]);
    if (!e || !Number.isFinite(at)) continue;
    (by[name] = by[name] || []).push({ at, exit: +e[1] });
  }
  for (const r of Object.values(by)) r.sort((a, b) => a.at - b.at);
  return by;
}

/** The folder whose newest commit dates a suite's code, or null. */
function codeDir(root, command) {
  for (const a of command.slice(1)) {
    const p = String(a).replace(/\\/g, '/');
    const app = /^apps\/([\w.-]+)\//.exec(p);
    if (app) return path.join(root, 'apps', app[1]);
    if (p.includes('/') && !p.startsWith('-')) return path.join(root, path.dirname(p));
  }
  return null;
}

function newestCommitMs(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const r = spawnSync('git', ['-C', dir, 'log', '-1', '--format=%ct', '--', '.'], { encoding: 'utf8', windowsHide: true });
  const s = +(r.stdout || '').trim();
  return r.status === 0 && s > 0 ? s * 1000 : null;
}

function history(root, manifestPath, logDir) {
  const suites = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).suites || [];
  const runs = runsOf(logDir, suites.map(s => s.name));
  const touched = {};
  for (const s of suites) {
    if (!runs[s.name]) continue;   // no history: never rot, no git call
    const t = newestCommitMs(codeDir(root, s.command || []));
    if (t !== null) touched[s.name] = t;
  }
  return { runs, touched };
}

if (require.main === module) {
  const a = process.argv.slice(2), opt = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a.splice(i, 2)[1] : d; };
  const suitesArg = opt('--suites', null), logsArg = opt('--logs', null);
  const root = a[0];
  if (!root) { console.error('usage: redruns.js <root> [--suites <manifest>] [--logs <dir>]'); process.exit(2); }
  const out = history(root, suitesArg || path.join(root, 'hub-tools', 'testall', 'suites.json'), logsArg || path.join(root, '.work', 'rundigest'));
  process.stdout.write(JSON.stringify(out));
}

module.exports = { stampMs, runsOf, codeDir, newestCommitMs, history };
