#!/usr/bin/env node
'use strict';
// Connect (worm-release WR3, seam 3): the one owner of binding Saprel and the inchworm to a repo. It makes their
// worktrees (<repo>-caterpillar on branch caterpillar, <repo>-wormtend on branch worm-tend), their empty ledgers under
// <repo>/.work/, a test command when one is plain to see, keeps .work/ out of git (.git/info/exclude, never a tracked
// file), and writes the marker .work/saprel/connect.json the plugin starts by. Idempotent: a second run keeps what is
// there and makes only what is missing. Refuses (exit 2, one line) a folder that is not a git repo, has no commit,
// is one of the workers' own checkouts, or (on first connect) has uncommitted changes.
//   node connect.js <repo> [--test "<command>"]    prints one JSON line { ok, top, made, kept, line }
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const BRANCH = 'caterpillar';
const TEND_BRANCH = 'worm-tend';
const WORKER_SUFFIXES = ['-caterpillar-check', '-caterpillar', '-wormtend'];
const MARKER = '.work/saprel/connect.json';
// Empty ledgers, in the shapes their modules read (ledger.ts, land.ts, spare.ts, audit.ts, feed.ts, wormtend.ts, wormwarn.ts).
const LEDGERS = {
  '.work/saprel/ledger.json': () => ({ rows: [] }),
  '.work/saprel/landings.json': () => ({ rows: [] }),
  '.work/saprel/spared.json': () => ({ spared: [], rules: [] }),
  '.work/saprel/audit.json': now => ({ since: now, parts: {} }),
  '.work/saprel/silk.json': () => ({ lines: [] }),
  '.work/inchworm/tended.json': () => ({ rows: [] }),
  '.work/inchworm/unsized.json': () => ({ rows: [] }),
  '.work/inchworm/warnfixes.json': () => ({ rows: [] }),
  '.work/inchworm/landings.json': () => ({ rows: [] }),
};

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

const slash = p => p.split('\\').join('/');

/** The test command a repo shows plainly: an npm test script, else none (the user adds .work/saprel/test.json). */
function testArgv(top, given) {
  if (given) return given.trim().split(/\s+/);
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(top, 'package.json'), 'utf8'));
    if (pkg.scripts && pkg.scripts.test && !/no test specified/.test(pkg.scripts.test)) return ['npm', 'test'];
  } catch {}
  return null;
}

/** One worktree: kept when it is already there on its branch, made otherwise; a stranger folder in its place refuses. */
function worktree(top, wt, branch, made, kept) {
  if (fs.existsSync(wt)) {
    const on = git(wt, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const itsTop = git(wt, ['rev-parse', '--show-toplevel']);
    if (on.ok && on.out === branch && slash(itsTop.out) === slash(wt)) { kept.push(slash(wt)); return null; }
    return `${slash(wt)} is in the way: it exists and is not the ${branch} worktree. Move it, then connect again.`;
  }
  const has = git(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
  const r = has ? git(top, ['worktree', 'add', wt, branch]) : git(top, ['worktree', 'add', '-b', branch, wt, 'HEAD']);
  if (!r.ok) return `could not make the ${branch} worktree: ${r.err.split('\n')[0]}`;
  made.push(slash(wt));
  return null;
}

function connect(repo, opts = {}) {
  const refuse = line => ({ ok: false, top: null, made: [], kept: [], line });
  const at = path.resolve(repo || '.');
  if (!fs.existsSync(at) || !fs.statSync(at).isDirectory()) return refuse(`No such folder: ${slash(at)}.`);
  const t = git(at, ['rev-parse', '--show-toplevel']);
  if (!t.ok || !t.out) return refuse(`Not a git repo: ${slash(at)}. Run git init and commit once, then connect.`);
  const top = slash(t.out);
  if (WORKER_SUFFIXES.some(s => top.endsWith(s))) return refuse(`${top} is one of the workers' own checkouts; connect the repo it came from.`);
  if (!git(top, ['rev-parse', '--verify', '--quiet', 'HEAD']).ok) return refuse(`${top} has no commit yet: commit once, then connect.`);

  const marker = path.join(top, MARKER);
  const connected = fs.existsSync(marker);
  if (!connected) {
    const dirty = git(top, ['status', '--porcelain', '--untracked-files=all']).out.split('\n')
      .filter(Boolean).map(l => l.slice(3)).filter(f => !f.startsWith('.work/'));
    if (dirty.length) {
      const some = dirty.slice(0, 3).join(', ') + (dirty.length > 3 ? ', ...' : '');
      return refuse(`${top} has ${dirty.length} uncommitted change${dirty.length > 1 ? 's' : ''} (${some}): commit or stash them, then connect.`);
    }
  }

  const made = [];
  const kept = [];
  // .work/ stays out of git through the repo's own exclude file, never an edit of a tracked .gitignore.
  const ex = git(top, ['rev-parse', '--git-path', 'info/exclude']);
  const exclude = path.resolve(top, ex.out || '.git/info/exclude');
  const had = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  if (!had.split(/\r?\n/).some(l => l.trim() === '.work/' || l.trim() === '/.work/')) {
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.writeFileSync(exclude, had + (had && !had.endsWith('\n') ? '\n' : '') + '/.work/\n');
    made.push('.git/info/exclude: /.work/');
  } else kept.push('.git/info/exclude: /.work/');

  for (const [wt, branch] of [[`${top}-caterpillar`, BRANCH], [`${top}-wormtend`, TEND_BRANCH]]) {
    const why = worktree(top, wt, branch, made, kept);
    if (why) return { ok: false, top, made, kept, line: why };
  }

  const now = opts.now || new Date().toISOString();
  for (const [rel, empty] of Object.entries(LEDGERS)) {
    const p = path.join(top, rel);
    if (fs.existsSync(p)) { kept.push(rel); continue; }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(empty(now), null, 2) + '\n');
    made.push(rel);
  }

  const testRel = '.work/saprel/test.json';
  let test = 'kept';
  if (fs.existsSync(path.join(top, testRel))) kept.push(testRel);
  else {
    const argv = testArgv(top, opts.test);
    if (argv) { fs.writeFileSync(path.join(top, testRel), JSON.stringify({ argv }, null, 2) + '\n'); made.push(testRel); test = argv.join(' '); }
    else test = null;
  }

  if (connected) kept.push(MARKER);
  else {
    fs.writeFileSync(marker, JSON.stringify({ repo: top, at: now }, null, 2) + '\n');
    made.push(MARKER);
  }
  const testLine = test === null ? ' No test command found: add .work/saprel/test.json { "argv": [...] } so his fixes can land.' : '';
  const line = connected && made.length === 0
    ? `Already connected: ${top}.`
    : `Connected ${top}: ${made.length} made, ${kept.length} kept.${testLine}`;
  return { ok: true, top, made, kept, line };
}

module.exports = { connect, LEDGERS, MARKER };

if (require.main === module) {
  const a = process.argv.slice(2);
  const ti = a.indexOf('--test');
  const test = ti >= 0 ? a[ti + 1] : undefined;
  const repo = a.find((x, i) => !x.startsWith('--') && (ti < 0 || i !== ti + 1));
  const r = connect(repo, { test });
  process.stdout.write(JSON.stringify(r) + '\n');
  process.exit(r.ok ? 0 : 2);
}
