'use strict';
// The inchworm's trial (spec docs/superpowers/specs/2026-12-04-inchworm-design.md, "Evolve" 2):
//   node worm-trial.js <vN dir> <draft dir> <out.json> [--runs 3] [--usd 0.75] [--bench v1|v2] [--budget <chars>]
//        [--cache <dir>] [--forge <sight dir, default hub-tools/sight>] [--flag <mistake id>]
// Runs Skill Forge's replay bench on the shipped skill (vN) and, sized (sizing.js: the flag's tasks first, a stop only
// on a certain NOSHIP), on the open draft. It prints the verdict of Forge's decide() and nothing else:
// `TRIAL ship=<bool> savings <pct> passes <a>/<b>`, then one line per reason; or, stopped early,
// `TRIAL ship=false stopped at <n>/<full> runs: <why>`. This file never judges a ship; the verdict line is built only
// from decide()'s return. vN's results are cached by its SKILL.md blob id
// (plus the bench, runs, budget and CLI), so a shipped version pays for its runs once.
// The char budget is vN's: <vN>/budget.json, else --budget, else the newest one Forge's workshop keeps for the skill.
// Exit 0 with a verdict (ship or not), 2 when no verdict could be made.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('./sizing.js');
const AL = require('./align.js');

const FORGE = path.join(__dirname, '..', 'sight');  // Saprel's sight: Forge's engine, workshop budgets and fixtures, copied

/** git's blob id of a file's bytes (what `git rev-parse HEAD:<path>` names it by). */
function blobId(file) {
  const b = fs.readFileSync(file);
  return crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
}

/** The newest budget Forge's workshop keeps for this skill (workshop/<name>/v<N>/budget.json), or null. */
function workshopBudget(forge, name) {
  const dir = path.join(forge, 'workshop', name);
  if (!fs.existsSync(dir)) return null;
  const vers = fs.readdirSync(dir).filter(v => /^v\d+$/.test(v) && fs.existsSync(path.join(dir, v, 'budget.json')))
    .sort((a, b) => +b.slice(1) - +a.slice(1));
  for (const v of vers) {
    try {
      const n = JSON.parse(fs.readFileSync(path.join(dir, v, 'budget.json'), 'utf8')).chars;
      if (Number.isFinite(n) && n > 0) return n;
    } catch { /* next */ }
  }
  return null;
}

function parseArgs(argv) {
  const a = [...argv], opt = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a.splice(i, 2)[1] : d; };
  // --runs defaults to sizing.js RUNS (3): the replay over the stored bench results held 99 of 99 verdicts at 3
  // (.work/WS5/sizing-replay.json); the sized trial stops early only on a certain NOSHIP.
  const o = { runs: +opt('--runs', S.RUNS), bench: opt('--bench', 'v1'), budget: opt('--budget', null),
    cache: opt('--cache', null), forge: opt('--forge', FORGE), flag: opt('--flag', null) };
  // measured: .work/inchworm/evidence/worm-usd.json: 184 stored runs, max 0.4553764 usd per run, 0 over 0.75, 0 errors
  o.usd = +opt('--usd', 0.75);
  [o.vN, o.draft, o.out] = a;
  if (!o.vN || !o.draft || !o.out) throw new Error('usage: worm-trial.js <vN dir> <draft dir> <out.json> [--runs n] [--usd x] [--bench v1|v2] [--budget chars] [--cache dir] [--flag id]');
  o.cache = o.cache || path.join(path.dirname(path.resolve(o.out)), 'baseline');
  return o;
}

/** vN copied whole (no .forge) into the cache, with its char budget; decide() reads the budget from there. */
function stageBaseline(R, o, dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(o.vN, dir, { recursive: true, filter: s => !/(^|[\\/])\.forge([\\/]|$)/.test(path.relative(o.vN, s)) });
  if (!fs.existsSync(path.join(dir, 'budget.json'))) {
    const n = o.budget !== null ? +o.budget : workshopBudget(o.forge, R.skillName(o.vN));
    if (Number.isFinite(n) && n > 0) fs.writeFileSync(path.join(dir, 'budget.json'), JSON.stringify({ chars: n }));
  }
  return dir;
}

/** The verdict line, from decide()'s return only. */
function verdictLine(d) {
  return `TRIAL ship=${d.ship} savings ${(d.savings * 100).toFixed(1)} % passes ${d.passes[0]}/${d.passes[1]}`;
}

/** An early stop's line (a certain NOSHIP before decide could run): it says stopped and why, never a savings figure. */
function stoppedLine(s) {
  return `TRIAL ship=false stopped at ${s.draftRuns}/${s.fullRuns} runs: ${s.why}`;
}

/** Why the draft can never ship on its char budget (vN's), or '' when it fits. */
function budgetMiss(R, vNDir, draftDir) {
  const budget = R.budgetOf(vNDir);
  if (budget === null) return 'vN has no char budget (budget.json)';
  const chars = fs.readFileSync(path.join(draftDir, 'SKILL.md'), 'utf8').length;
  return chars > budget ? `SKILL.md is ${chars} chars, over its budget of ${budget}` : '';
}

/**
 * The frozen held-out set (spec 2026-12-06-everydev-integrations.md S4a, RELAI's frozen suite): the held-out tasks'
 * definitions (task.json, not where it lies) and vN's pass set on them, hashed. Sorted, so only content counts.
 */
function frozenSet(heldOut, byId, vNResults) {
  const ids = [...heldOut].sort();
  const tasks = ids.map(id => { const { dir, ...def } = byId[id] || {}; return [id, def]; });
  const passes = vNResults.filter(r => ids.includes(r.task)).map(r => [r.task, r.run, !!r.gatePassed])
    .sort((a, b) => String(a).localeCompare(String(b)));
  const hash = crypto.createHash('sha1').update(JSON.stringify({ tasks, passes })).digest('hex');
  return { heldOut: ids, hash };
}

/** Where a draft's frozen set lives: one file per (vN, flag, bench), written at the draft's first trial. */
function frozenFile(cache, vHash, flag, bench) {
  const key = crypto.createHash('sha1').update(JSON.stringify([vHash, flag, bench])).digest('hex').slice(0, 16);
  return path.join(cache, 'frozen', `${key}.json`);
}

/** Freezes the set at the draft's start, or answers why a later trial is void ('' when the set is unchanged). */
function checkFrozen(file, now) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...now, at: new Date().toISOString() }, null, 1));
    return '';
  }
  let was = null;
  try { was = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* broken: void */ }
  if (!was || was.hash !== now.hash)
    return `held-out set changed since the draft's start (${was && was.hash ? was.hash.slice(0, 8) : 'unreadable'} -> ${now.hash.slice(0, 8)}): trial void`;
  return '';
}

async function trial(o, R) {
  const benchDir = o.bench === 'v2' ? R.BENCH2 : R.BENCH;
  const vHash = blobId(path.join(o.vN, 'SKILL.md')), dHash = blobId(path.join(o.draft, 'SKILL.md'));
  // The CLI is part of the key, so a fake run's baseline never stands in for a real one.
  const cli = process.env.SKILLFORGE_FAKE_CLAUDE || 'claude';
  const key = crypto.createHash('sha1').update(JSON.stringify([vHash, o.bench, o.runs, o.usd, o.budget, cli])).digest('hex').slice(0, 16);
  const base = path.join(o.cache, `${vHash.slice(0, 12)}-${key}`);
  const baseFile = path.join(base, 'results.json');
  const vN = { skillDir: path.join(base, 'skill') };
  let cached = false;
  if (fs.existsSync(baseFile) && fs.existsSync(path.join(vN.skillDir, 'SKILL.md'))) {
    vN.results = JSON.parse(fs.readFileSync(baseFile, 'utf8')).results;
    cached = true;
  } else {
    fs.mkdirSync(base, { recursive: true });
    stageBaseline(R, o, vN.skillDir);
    vN.results = await R.replay({ skillDir: vN.skillDir, runs: o.runs, root: R.tmpRoot(), budgetUsd: o.usd, benchDir });
    fs.writeFileSync(baseFile, JSON.stringify({ hash: vHash, bench: o.bench, runs: o.runs, results: vN.results }, null, 1));
  }
  const draft = { skillDir: path.resolve(o.draft) };
  // The sized trial: draft runs one at a time, stopping only on a certain NOSHIP; a verdict that ran out is decide()'s.
  const byId = Object.fromEntries(R.tasks(benchDir).map(t => [t.id, t]));
  // A changed held-out set (a task edited, vN's passes on it different) voids the trial before any draft run is paid.
  const frozen = frozenSet(S.planTrial(vN.results, o.flag).heldOut, byId, vN.results);
  const voided = checkFrozen(frozenFile(o.cache, vHash, o.flag, o.bench), frozen);
  if (voided) throw new Error(voided);
  const root = R.tmpRoot();
  const s = await S.sizedTrial(R, vN.results, o.flag, {
    runs: o.runs,
    budgetFails: () => budgetMiss(R, vN.skillDir, draft.skillDir),
    runDraft: (t, r) => R.runOne({ task: byId[t], skillDir: draft.skillDir, project: path.join(root, `${t}-${r}`), budgetUsd: o.usd }),
    decide: (a, b) => R.decide({ skillDir: vN.skillDir, results: a }, { skillDir: draft.skillDir, results: b }),
  });
  draft.results = s.draft;
  const d = s.decide;
  const out = { at: new Date().toISOString(), vN: { dir: path.resolve(o.vN), hash: vHash, cached, baseline: base },
    draft: { dir: draft.skillDir, hash: dHash }, bench: o.bench, runs: o.runs, flag: o.flag, frozen, decide: d,
    sized: { ship: s.ship, why: s.why, plan: s.plan, draftRuns: s.draftRuns, fullRuns: s.fullRuns, stopped: !d },
    line: d ? verdictLine(d) : stoppedLine(s), wall: AL.wallFigure(vN.results, draft.results),
    results: { vN: vN.results, draft: draft.results } };
  fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
  fs.writeFileSync(o.out, JSON.stringify(out, null, 1));
  return out;
}

if (require.main === module) {
  (async () => {
    const o = parseArgs(process.argv.slice(2));
    const R = require(path.join(o.forge, 'engine', 'replay.js'));
    const out = await trial(o, R);
    console.log(out.line);
    for (const r of out.decide ? out.decide.reasons : []) console.log('  ' + r);
    console.log('  ' + out.wall.line);   // plan wall clock with gates held: the second target, reported next to calls
    console.log(`  draft ${out.draft.hash} vs vN ${out.vN.hash}${out.vN.cached ? ' (baseline cached)' : ''}`);
  })().catch(e => { console.error(`worm-trial: ${e && e.message || e}`); process.exit(2); });
}

module.exports = { blobId, workshopBudget, parseArgs, verdictLine, stoppedLine, budgetMiss, frozenSet, frozenFile, checkFrozen, trial, FORGE };
