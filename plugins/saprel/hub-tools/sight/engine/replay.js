'use strict';
// Replay bench (skill-evolve spec B4/B6): the same fixed tasks run with skill vN and vN+1 in an isolated sandbox, and
// decide() is the only place that says whether vN+1 ships. A task is fixtures/replay/<id>/: task.json (shape,
// prompt), files/ (copied into the sandbox project), gate.js (run from outside the project with the project path; exit
// 0 = pass) and solve.js (a reference solution, never copied, so the gate is proven passable and the fake CLI can act).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { resolveClaude, isolationSettings, ISOLATION_ENV } = require('./generate');

const BENCH = path.join(__dirname, '..', 'fixtures', 'replay');
// bench v2 (SE8): tasks of 20+ calls, each inviting one recurring mistake that its gate catches from the trace
const BENCH2 = path.join(__dirname, '..', 'fixtures', 'replay2');
const TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'Skill', 'Agent'];
const BAR = { minSavings: 0.10 };   // the one bar; passes may not fall at all and SKILL.md must fit its char budget

function tasks(dir = BENCH) {
  return fs.readdirSync(dir).filter(d => fs.existsSync(path.join(dir, d, 'task.json'))).sort()
    .map(id => ({ id, dir: path.join(dir, id), ...JSON.parse(fs.readFileSync(path.join(dir, id, 'task.json'), 'utf8')) }));
}

// a fresh sandbox project: the task's files plus the skill installed read-only-by-convention under .claude/skills
function prepare(task, skillDir, project) {
  fs.rmSync(project, { recursive: true, force: true });
  fs.cpSync(path.join(task.dir, 'files'), project, { recursive: true });
  const prep = path.join(task.dir, 'prepare.js');   // generated content (a big file) stays out of the repo
  if (fs.existsSync(prep)) require(prep)(project);
  const name = skillName(skillDir);
  // the filter sees paths below skillDir only: a version stored under <draft>/.forge/versions/ still copies
  fs.cpSync(skillDir, path.join(project, '.claude', 'skills', name), { recursive: true,
    filter: s => !/(^|[\\/])\.forge([\\/]|$)/.test(path.relative(skillDir, s)) });
  return name;
}

// the skill's name from its SKILL.md frontmatter (a stored version's folder is named v003 or skill, not the skill)
function skillName(skillDir) {
  const m = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8').match(/^---\r?\n[\s\S]*?^name:\s*["']?([\w.-]+)/m);
  return m ? m[1] : path.basename(skillDir);
}

// the gate gets the project and (bench v2) the run's tool trace, kept outside the project so the model cannot edit it;
// a gate line `MISTAKE <cause>` names a recurring mistake the run made (that gate also fails)
function gate(task, project, tracePath) {
  const r = spawnSync(process.execPath, [path.join(task.dir, 'gate.js'), project, ...(tracePath ? [tracePath] : [])], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  return { passed: r.status === 0, out: out.slice(-400), mistakes: [...new Set([...out.matchAll(/^MISTAKE (\S+)/gm)].map(m => m[1]))] };
}

// one trace entry per tool call: the tool, the few input fields a gate judges, and whether its result was an error
const brief = input => {
  const o = {};
  for (const k of ['file_path', 'path', 'command', 'pattern', 'subagent_type', 'skill', 'model', 'old_string'])
    if (input && typeof input[k] === 'string') o[k] = input[k].slice(0, k === 'command' ? 2000 : 300);
  return o;
};

// one run of one task with one skill version: calls = tool_use events in the stream, then the task's own gate
function runOne({ task, skillDir, project, model = 'opus', effort = 'medium', budgetUsd = 0.75, command, claudePath, timeoutMs = 20 * 60 * 1000 }) {
  if (!command && process.env.SKILLFORGE_FAKE_CLAUDE) command = JSON.parse(process.env.SKILLFORGE_FAKE_CLAUDE);
  const exe = command ? command[0] : resolveClaude(claudePath);
  if (!exe) return Promise.reject(new Error('claude CLI not found'));
  const name = prepare(task, skillDir, project);
  const settings = project + '.settings.json';
  fs.writeFileSync(settings, JSON.stringify(isolationSettings()));
  const args = [...(command ? command.slice(1) : []), '-p', '--model', model, '--effort', effort,
    '--output-format', 'stream-json', '--verbose', '--tools', TOOLS.join(','), '--allowedTools', TOOLS.join(','),
    '--permission-mode', 'acceptEdits', '--setting-sources', 'project', '--settings', settings, '--strict-mcp-config',
    '--max-turns', '120', '--max-budget-usd', budgetUsd.toFixed(2), '--no-session-persistence'];
  // a task with "hint": false measures whether the model reaches for the skill by itself
  const prompt = task.hint === false ? task.prompt : `Use the ${name} skill for this task.\n\n${task.prompt}`;
  // only the fake CLI learns where the task folder is: a real model could read solve.js or edit gate.js from it
  const env = { ...process.env, ...ISOLATION_ENV };
  delete env.SKILLFORGE_REPLAY_TASK;
  if (command) env.SKILLFORGE_REPLAY_TASK = task.dir;
  return new Promise(resolve => {
    const t0 = Date.now();   // the run's wall clock (worm-trial's second target, next to calls)
    const child = spawn(exe, args, { cwd: project, windowsHide: true, env });
    // child.kill() on Windows stops only claude itself and leaves the shells it started: stop the whole tree by PID
    const timer = setTimeout(() => {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill();
    }, timeoutMs);
    let buf = '', err = '', result = null, calls = 0;
    const trace = [], byId = {};
    const take = line => {
      let ev; try { ev = JSON.parse(line); } catch { return; }
      const parts = (ev.message && Array.isArray(ev.message.content) && ev.message.content) || [];
      if (ev.type === 'assistant') for (const p of parts) if (p.type === 'tool_use') {
        calls++;
        const e = { name: p.name, input: brief(p.input), error: false };
        trace.push(e);
        if (p.id) byId[p.id] = e;
      }
      if (ev.type === 'user') for (const p of parts) if (p.type === 'tool_result' && p.is_error && byId[p.tool_use_id]) byId[p.tool_use_id].error = true;
      if (ev.type === 'result') result = ev;
    };
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    child.stderr.on('data', d => { err += d; });
    child.stdin.on('error', e => { err += e.message; });   // the CLI may exit before it reads the prompt
    child.on('error', e => { err += e.message; });
    child.on('close', () => {
      clearTimeout(timer);
      if (buf.trim()) take(buf);   // a last line without a newline
      const tracePath = project + '.trace.json';
      fs.writeFileSync(tracePath, JSON.stringify(trace));
      const g = gate(task, project, tracePath);
      const skills = trace.filter(e => e.name === 'Skill').map(e => e.input.skill || '?');
      resolve({ task: task.id, calls, ms: Date.now() - t0, usd: (result && result.total_cost_usd) || 0, gatePassed: g.passed, gateOut: g.out,
        skills, skillCalled: skills.length > 0, mistakes: g.mistakes,
        error: result ? (result.is_error || result.subtype !== 'success' ? result.subtype || 'error' : null) : `no result: ${err.slice(0, 300)}` });
    });
    child.stdin.end(prompt);
  });
}

// every task, `runs` times, for one skill version; sequential (the PC is shared)
async function replay({ skillDir, runs = 3, root, only, ...opts }) {
  const out = [];
  for (const task of tasks(opts.benchDir).filter(t => !only || only.includes(t.id)))
    for (let r = 0; r < runs; r++)
      out.push({ run: r, ...(await runOne({ task, skillDir, project: path.join(root, `${task.id}-${r}`), ...opts })) });
  return out;
}

const median = xs => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

// median over tasks of each task's median calls, and gate passes out of runs
function summarize(results) {
  const by = {};
  for (const r of results) (by[r.task] = by[r.task] || []).push(r);
  const perTask = Object.fromEntries(Object.entries(by).map(([t, rs]) => [t, median(rs.map(r => r.calls))]));
  // the bench's shape: each task with its sorted run numbers, so 4+2 runs never match 3+3 and a repeated run shows
  const shape = JSON.stringify(Object.keys(by).sort().map(t => [t, by[t].map(r => r.run).sort((x, y) => x - y)]));
  // bench v2: how many runs called the Skill tool, and how many runs made each recurring mistake
  const mistakes = {};
  for (const r of results) for (const m of r.mistakes || []) mistakes[m] = (mistakes[m] || 0) + 1;
  return { perTask, shape, calls: median(Object.values(perTask)), passes: results.filter(r => r.gatePassed).length,
    runs: results.length, errors: results.filter(r => r.error).length,
    skillRuns: results.filter(r => r.skillCalled).length, mistakes };
}

// the skill's own char budget: <skillDir>/budget.json {"chars": n}; null when the skill has none (then nothing ships)
function budgetOf(skillDir) {
  try { const n = JSON.parse(fs.readFileSync(path.join(skillDir, 'budget.json'), 'utf8')).chars; return Number.isFinite(n) && n > 0 ? n : null; }
  catch { return null; }
}

// the ship decision. v = { skillDir, results }. Ships only when every condition holds; reasons name each that failed.
// The char budget is vN's (the shipped skill's), so the version under test cannot raise its own.
function decide(vN, vN1) {
  const a = summarize(vN.results), b = summarize(vN1.results);
  const chars = fs.readFileSync(path.join(vN1.skillDir, 'SKILL.md'), 'utf8').length;
  const budget = budgetOf(vN.skillDir);
  const savings = a.calls > 0 && b.calls !== null ? (a.calls - b.calls) / a.calls : 0;
  const reasons = [];
  if (!a.runs || a.shape !== b.shape) reasons.push(`not the same bench: ${a.runs} runs of ${Object.keys(a.perTask).length} tasks vs ${b.runs} of ${Object.keys(b.perTask).length}`);
  if (a.errors || b.errors) reasons.push(`runs ended in an error (${a.errors} vs ${b.errors}): their calls are not a measurement`);
  if (!a.passes) reasons.push('vN passed no gate: savings against a failing baseline mean nothing');
  if (!(savings >= BAR.minSavings)) reasons.push(`calls fell ${(savings * 100).toFixed(1)} %, the bar is ${BAR.minSavings * 100} %`);
  if (b.passes < a.passes) reasons.push(`gate passes fell ${a.passes} -> ${b.passes} of ${b.runs}`);
  if (budget === null) reasons.push('vN has no char budget (budget.json)');
  else if (chars > budget) reasons.push(`SKILL.md is ${chars} chars, over its budget of ${budget}`);
  return { ship: reasons.length === 0, reasons, savings, calls: [a.calls, b.calls], passes: [a.passes, b.passes], runs: b.runs, chars, budget };
}

module.exports = { BENCH, BENCH2, BAR, tasks, prepare, gate, runOne, replay, summarize, budgetOf, skillName, decide, median, tmpRoot: () => fs.mkdtempSync(path.join(os.tmpdir(), 'forge-replay-')) };
