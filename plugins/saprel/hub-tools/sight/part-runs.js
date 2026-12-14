'use strict';
// Did a part run, and what went wrong in it: Saprel's sight, the automatic paths' replacement for Skill Forge's
// scripts/debug-part.js (same engine, same output; parity proved by test_parity.js).
// Usage: node part-runs.js <project folder> <plan> [<part> | --all] [--json out.json] [--skill-dir <dir>]
//   [--speed]: the plan's speed record instead (engine/speed.js: wall clock, sessions, work vs bookkeeping calls,
//   gate wait, hook context, refusals per part); with --json it writes the record
//   [--ledger <file.jsonl>]: upsert one ledger row per try of each done or blocked part (engine/ledger.js)
// The one deliberate change from debug-part.js: problems anchor into the project's own installed workflow skill
// (skillDir below), not a Skill Forge workshop draft; --skill-dir names another folder.
// Prints one line per part ("<plan>/<part>: window .., workflow .., runs N"), then its tries and problems.
// Exit 0; 2 on a usage error or an unknown plan or part.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ST = require('./engine/studio');
const DB = require('./engine/debug');
const LG = require('./engine/ledger');
const SP = require('./engine/speed');

/** The project's installed workflow skill: a .claude/skills/<name> with a skill-version.json, the one carrying the plan
 * rules (references/plain-plan.md or stage-rules.md) first. Returns { name, dir } or null. */
function projectSkill(cwd) {
  const dir = cwd && path.join(cwd, '.claude', 'skills');
  if (!dir || !fs.existsSync(dir)) return null;
  const found = fs.readdirSync(dir).sort().filter(e => fs.existsSync(path.join(dir, e, 'skill-version.json')));
  const workflow = n => ['stage-rules.md', 'plain-plan.md'].some(f => fs.existsSync(path.join(dir, n, 'references', f)));
  const name = found.find(workflow) || found[0];
  return name ? { name: skillName(path.join(dir, name)), dir: path.join(dir, name) } : null;
}

/** A skill folder's name from its SKILL.md frontmatter (a workshop draft's folder is named `skill`), else the folder's. */
function skillName(dir) {
  let t = ''; try { t = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch { /* no SKILL.md */ }
  const m = t.match(/^---\r?\n[\s\S]*?^name:\s*["']?([\w.-]+)/m);
  return m ? m[1] : path.basename(dir);
}

async function main(argvIn) {
  const argv = [...argvIn], opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv.splice(i, 2)[1] : null; };
  const jsonOut = opt('--json'), skillArg = opt('--skill-dir'), ledgerOut = opt('--ledger');
  const si = argv.indexOf('--speed'), speed = si >= 0;
  if (speed) argv.splice(si, 1);
  const [cwd, planName, partArg] = argv;
  if (!cwd || !planName) { console.error('usage: node part-runs.js <project folder> <plan> [<part> | --all] [--json out.json] [--skill-dir <dir>] [--ledger <file>]'); return 2; }
  const PROJECTS = process.env.SIGHT_PROJECTS || process.env.SKILLFORGE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
  const plan = ST.plans(cwd, { hours: 24 * 3650 }).find(p => p.name === planName);
  if (!plan) { console.error(`no plan ${planName} in ${cwd}`); return 2; }
  const parts = !partArg || partArg === '--all' ? plan.jobs : plan.jobs.filter(j => j.id === partArg);
  if (!parts.length) { console.error(`plan ${planName} has no part ${partArg}`); return 2; }
  const dir = ST.claudeProjectDir(PROJECTS, cwd) || ST.claudeProjectDir(PROJECTS, plan.folder);
  if (speed) {
    if (plan.kind !== 'plain') { console.error(`--speed reads plain plans only; ${planName} is not one`); return 2; }
    const runsByPart = {};
    for (const part of parts) runsByPart[part.id] = dir ? await DB.plainRuns({ projects: PROJECTS, dir, cwd, plan, part }) : [];
    // the whole plan as one window, so the paperwork between parts is counted too
    const ends = plan.jobs.map(j => j.ended).filter(Boolean);
    const whole = { id: '*plan', started: plan.created, ended: plan.finished || (ends.length ? Math.max(...ends) : null), status: 'done', gate: plan.jobs.map(j => j.gate || '').filter(Boolean).join(' && ') };
    const planRuns = dir && whole.started && (!partArg || partArg === '--all') ? await DB.plainRuns({ projects: PROJECTS, dir, cwd, plan, part: whole }) : null;
    const s = SP.planSpeed({ ...plan, jobs: parts }, runsByPart, planRuns);
    for (const l of SP.speedLines(planName, s)) console.log(l);
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ plan: planName, ...s }, null, 1));
    return 0;
  }
  const rules = ST.liveRules(cwd);
  const skill = skillArg ? { name: skillName(path.resolve(skillArg)), dir: path.resolve(skillArg) } : projectSkill(cwd);
  const draft = skill ? skill.name : null;
  const skillDir = skill && rules.workflow !== false ? skill.dir : null;
  const all = [];
  for (const part of parts) {
    const plain = plan.kind === 'plain';
    const runs = !dir ? [] : plain ? await DB.plainRuns({ projects: PROJECTS, dir, cwd, plan, part, timeline: true })
      : await DB.titledRuns({ dir, title: part.session, since: (plan.created || 0) - 60000 });
    const d = DB.dossier({ cwd, plan, part, runs, rules, par: null, skillDir });
    const w = plain ? ST.plainWindow(part, Date.now()) : null;
    all.push({ part: part.id, window: w, workflow: rules.workflow, draft, runs: runs.length, ...d });
    console.log(`${planName}/${part.id}: window ${w ? new Date(w.from).toISOString() : '-'}..${w && w.to ? new Date(w.to).toISOString() : '-'}, workflow ${rules.workflow}, draft ${draft || 'none'}, runs ${runs.length}`);
    for (const t of d.tries) console.log(`  try ${t.n}: ${t.run ? `${t.run.minutes} min, peak ${t.run.peak}, calls ${t.run.calls}, ${t.run.model}, gates ${(t.run.gates || []).length}` : 'no run'}; flags ${t.flags.map(f => f.id).join(', ') || 'none'}`);
    for (const p of d.problems) console.log(`  [${p.fam}/${p.level}] ${p.id}: ${String(p.text).slice(0, 160)}\n     target ${JSON.stringify(p.target)} anchors ${JSON.stringify((p.anchors || []).map(a => `${a.file}:${a.start}-${a.end}`))}`);
  }
  if (ledgerOut) {
    const { added, replaced } = LG.upsert(ledgerOut, all.flatMap(d => LG.rowsFor(d)));
    console.log(`ledger ${ledgerOut}: ${added} added, ${replaced} replaced`);
  }
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(parts.length === 1 ? all[0] : all, null, 1));
  return 0;
}

if (require.main === module) main(process.argv.slice(2)).then(c => process.exit(c), e => { console.error('ERR', e.stack); process.exit(1); });
module.exports = { main, projectSkill, skillName };
