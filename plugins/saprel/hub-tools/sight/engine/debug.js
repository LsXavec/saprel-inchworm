'use strict';
// Debug a part: one conductor part laid open for the person fixing the workflow (no model calls). For each try: the
// exact prompt the conductor sent (hub-tools/stage/conductor/prompts/<session>.run<N>.txt), what the conductor logged,
// and the transcript's steps. For each problem (a flag from engine/studio.js): what happened, step by step and with the
// tokens it cost, the skill lines that speak to it (the shared rules, SKILL.md, the job file), and a measurable target
// for the next run. Fixes are made in the skill draft and judged on the next runs of the same job after Ship.
const fs = require('fs');
const path = require('path');
const ST = require('./studio');
const J = require('./jobs');

const read = p => { try { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const fmt = n => n == null ? '–' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(Math.round(n));
const hm = t => { const d = new Date(t); return Number.isNaN(d.getTime()) ? '' : d.toTimeString().slice(0, 5); };
// conductor log times are local wall-clock times ("2026-10-14 23:42:02")
const logMs = s => { const t = new Date(String(s).replace(' ', 'T')).getTime(); return Number.isNaN(t) ? null : t; };

// ---------------------------------------------------------------- where the skill speaks to each problem
// key: a stage-rules paragraph ("EDITING: ..."); heading: a section; match: a line (inside the heading when both).
// "{job}" is the part's job file. Each anchor says how it bears on the problem, in the reader's words.
const RULES = 'references/stage-rules.md', SKILL = 'SKILL.md', JOB = '{job}';
const A = {
  caps: { file: RULES, key: 'CAPS', why: 'The shared rule every part gets: when to land and hand off' },
  ledger: { file: RULES, key: 'LEDGER', why: 'The shared rule for the handoff note a relaunch starts from' },
  readLess: { file: RULES, key: 'READ LESS', why: 'The shared rule for reading and for noisy output' },
  editing: { file: RULES, key: 'EDITING', why: 'The shared rule for how code is changed' },
  scripts: { file: RULES, key: 'THROWAWAY SCRIPTS', why: 'The shared rule for helper scripts' },
  status: { file: RULES, key: 'STATUS', why: 'The shared rule for waiting' },
  gates: { file: RULES, key: 'GATES', why: 'The shared rule for checks between edits' },
  briefCaps: { file: SKILL, heading: /Parts and handoff/, match: /^- Caps:/, why: 'What the coordinator writes into every brief about caps' },
  briefShape: { file: SKILL, heading: /Parts and handoff/, match: /Briefs are short/, why: 'How the coordinator writes a brief: line ranges, gate, files' },
  briefGate: { file: SKILL, heading: /Parts and handoff/, match: /Give the gate as the exact command/, why: 'How the coordinator hands each part its gate command' },
  briefPoll: { file: SKILL, heading: /Parts and handoff/, match: /No polling/, why: 'What the coordinator tells parts about waiting' },
  habitsRead: { file: SKILL, heading: /Habits that keep it cheap/, match: /Read ranges, not files/, why: 'The habit the skill teaches the coordinator' },
  habitsEdit: { file: SKILL, heading: /Habits that keep it cheap/, match: /sed -i/, why: 'The habit the skill teaches the coordinator' },
  jobRow: { file: SKILL, heading: /^##\s*6\.?\s*Jobs/, match: 'jobs/{job}.md', why: 'The model, effort and caps this job is planned with' },
  // a plain-plan skill (lsx-workflow) has no shared rules file or job files: its own habit lines carry these rules
  habitsPoll: { file: SKILL, heading: /Habits that keep it cheap/, match: /No polling/, why: 'The habit the skill teaches about waiting' },
  habitsVariants: { file: SKILL, heading: /Habits that keep it cheap/, match: /third variant/i, why: 'The habit the skill teaches about throwaway scripts' },
  skillGate: { file: SKILL, heading: /Checks/, match: /Done means a gate/, why: 'What the skill counts as done' },
  habitsDigest: { file: SKILL, heading: /Habits that keep it cheap/, match: /through rundigest/, why: 'The habit the skill teaches for running checks' },
  guardRepeat: { file: SKILL, heading: /Parts and handoff/, match: /failed twice/, why: 'What the skill says when the same command keeps failing' },
  skillEffort: { file: SKILL, match: /^effort:\s*\S/, why: 'The effort the skill loads at (frontmatter)' },
  skillModel: { file: SKILL, match: /\b(low|medium|high|xhigh|max) effort\b/i, why: 'The model and effort the skill asks the session to build at' },
  jobSteps: { file: JOB, heading: /^##\s*Workflow/, match: /\*\*Steps:\*\*/, steps: true, why: 'The steps this job follows' },
  jobInputs: { file: JOB, heading: /^##\s*Workflow/, match: /\*\*Inputs:\*\*/, why: 'What this job is told to read' },
  jobBudget: { file: JOB, heading: /^##\s*Workflow/, match: /\*\*Budget:\*\*/, why: 'This job\'s own time and token budget' },
  jobMeasured: { file: JOB, heading: /^##\s*Measured/, why: 'What this job usually costs' },
};
const ANCHORS = {
  tries: ['caps', 'ledger', 'jobSteps'], time: ['caps', 'jobBudget', 'jobSteps', 'briefCaps'], 'time-near': ['caps', 'jobBudget', 'briefCaps'],
  context: ['caps', 'briefCaps', 'readLess', 'jobBudget'], 'context-cap': ['caps', 'briefCaps', 'readLess', 'jobBudget'],
  // the first anchor is where a fix does most: the step a session follows, or the brief line the coordinator copies;
  // the plain-plan skill's own lines come last, so a conductor skill keeps its first anchors
  cost: ['jobBudget', 'jobRow'], 'cost-near': ['jobBudget', 'jobRow'], par: ['jobSteps', 'jobBudget', 'jobMeasured'],
  'big-output': ['briefGate', 'readLess', 'habitsRead'], 'big-read': ['readLess', 'briefShape', 'jobInputs', 'habitsRead'],
  'shell-read': ['readLess', 'briefShape', 'habitsRead'], explore: ['briefShape', 'readLess', 'jobInputs', 'habitsRead'],
  loop: ['jobSteps', 'scripts', 'gates', 'editing', 'guardRepeat', 'habitsVariants'], poll: ['status', 'briefPoll', 'habitsPoll'], sed: ['editing', 'habitsEdit'],
  variants: ['scripts', 'jobSteps', 'habitsVariants'], 'model-plan': ['jobRow', 'skillModel'], 'haiku-long': ['jobRow', 'caps', 'skillModel'],
  'haiku-build': ['jobRow', 'skillModel'], fable: ['jobRow', 'skillModel'], effort: ['jobRow', 'skillEffort', 'skillModel'],
  'no-gate': ['gates', 'jobSteps', 'skillGate'], 'gate-pipe': ['gates', 'briefGate', 'habitsDigest'],
};

// one anchor in one file's text -> { start, end (1-based, inclusive), text } or null
function locate(text, a, job) {
  const lines = String(text).split(/\r?\n/);
  const isHead = l => /^#{1,6}\s/.test(l), lvl = l => /^#+/.exec(l)[0].length;
  let s = -1, e = -1, lo = 0, hi = lines.length - 1;
  if (a.key) {
    s = lines.findIndex(l => l.startsWith(a.key + ':'));
    if (s >= 0) { e = s; while (e + 1 < lines.length && lines[e + 1].trim() && !/^[A-Z][A-Z ]+:/.test(lines[e + 1])) e++; }
  } else {
    if (a.heading) {
      const h = lines.findIndex(l => isHead(l) && a.heading.test(l));
      if (h < 0) return null;
      let end = lines.length - 1;
      for (let i = h + 1; i < lines.length; i++) if (isHead(lines[i]) && lvl(lines[i]) <= lvl(lines[h])) { end = i - 1; break; }
      lo = h; hi = end;
      if (!a.match) { s = h; e = end; }
    }
    if (a.match) {
      const re = typeof a.match === 'string' ? new RegExp(a.match.replace('{job}', job || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : a.match;
      for (let i = lo; i <= hi; i++) if (re.test(lines[i])) { s = i; e = i; break; }
      if (s >= 0) {
        const ind = /^\s*/.exec(lines[s])[0].length;
        // a bullet runs on over its indented lines; "Steps:" also takes its numbered list
        while (e + 1 <= hi && lines[e + 1].trim() && /^\s*/.exec(lines[e + 1])[0].length > ind) e++;
        if (a.steps) while (e + 1 <= hi && /^\s+\d+\.\s/.test(lines[e + 1])) e++;
      }
    }
  }
  if (s < 0) return null;
  while (e > s && !lines[e].trim()) e--;
  return { start: s + 1, end: e + 1, text: lines.slice(s, e + 1).join('\n') };
}

// the problem's anchors resolved against a skill folder (the Forge draft)
function anchorsFor(id, skillDir, job) {
  const out = [];
  for (const name of ANCHORS[id] || []) {
    const a = A[name], file = a.file === JOB ? (job ? `references/jobs/${job}.md` : null) : a.file;
    if (!file || !skillDir) continue;
    const text = read(path.join(skillDir, file));
    if (text == null) continue;
    const at = locate(text, a, job);
    if (at) out.push({ name, file, why: a.why, ...at });
  }
  return out;
}

// ---------------------------------------------------------------- what the run did, per problem
// steps folded into runs of the same kind (the kind scanRun's steps use, so a check run is still a script), keeping
// which timeline events each covers
function fold(timeline) {
  const out = [];
  (timeline || []).forEach((e, i) => { const k = e.k0 || e.k, last = out[out.length - 1]; if (last && last.k === k) last.to = i; else out.push({ k, from: i, to: i }); });
  return out;
}
const callsAfter = (run, t) => (run.ctxSeries || []).filter(p => p.t > t).length;
const CACHE_READ = { opus: 0.20, sonnet: 0.20, haiku: 0.01, fable: 0.25 };
const reReadUsd = (run, tokens, rules) => {
  const fam = ST.family(ST.mainModel(run)), p = rules && rules.prices && rules.prices[fam] ? rules.prices[fam][1] : CACHE_READ[fam];
  return p != null ? tokens * p / 1e6 : null;
};
// the next run's measurable sign that the fix worked
function targetFor(id, rules = {}) {
  const L = { context_warn: 150000, context_cap: 200000, ...(rules.limits || {}) }, W = { par_multiple: 2, loop_times: 5, explore_share: 0.5, read_lines_max: 80, ...(rules.extra_work || {}) };
  return ({
    tries: 'done on its first try', time: 'within its minute cap', 'time-near': 'under three quarters of its minute cap',
    context: `context stays under ${fmt(L.context_warn)}`, 'context-cap': `context stays under ${fmt(L.context_cap)}`,
    cost: 'within its dollar cap', 'cost-near': 'under three quarters of its dollar cap', par: `under ${W.par_multiple}x this job's usual tokens`,
    'big-output': 'no command output over about 8 KB outside rundigest', 'big-read': 'no whole read of a big file',
    'shell-read': `no shell read of file contents; ranges of at most ${W.read_lines_max} lines`, explore: `under ${Math.round(100 * W.explore_share)}% of its steps reading and searching`,
    loop: `no step loop repeated ${W.loop_times} or more times`, poll: 'no waiting or polling steps', sed: 'no edits from the shell (sed -i or a rewrite script)',
    variants: 'at most 2 variants of a throwaway script', 'model-plan': 'runs on the model the plan names', 'haiku-long': 'Haiku context stays under 100k',
    'haiku-build': 'no code editing on Haiku', fable: 'no Fable for routine parts', effort: 'runs at the effort its job file or skill sets',
    'no-gate': "its gate runs inside the part's window and passes before it is marked done", 'gate-pipe': 'every check through rundigest (its exit code read), none piped into a filter',
  })[id] || 'the flag does not come back';
}

// evidence for one problem in one run: items a person can check, the timeline events to light up, and what it cost
function evidence(id, run, { tries = [], rules = null, par = null } = {}) {
  const tl = run ? run.timeline || [] : [], items = [], marks = [];
  let cost = null;
  const say = i => ST.sayStep(tl[i]);
  const byB = (list, pred) => {
    const used = new Set();
    return list.map(x => { const i = tl.findIndex((e, j) => !used.has(j) && pred(e, x)); if (i >= 0) used.add(i); return { x, i }; });
  };
  const carried = (list, label) => {
    let total = 0;
    for (const { x, i } of list) {
      const t = i >= 0 ? tl[i].t : null, later = t ? callsAfter(run, t) : 0;
      total += x.tokens * later;
      if (i >= 0) marks.push(i);
      items.push({ t, text: `${label(x)}: about ${fmt(x.tokens)} tokens${later ? `, carried on ${later} later calls` : ''}`, tokens: x.tokens });
    }
    const usd = reReadUsd(run, total, rules);
    if (total) cost = { tokens: total, usd, note: `re-read about ${fmt(total)} tokens${usd != null ? ` (about $${usd.toFixed(2)} at the cache-read price)` : ''} because the output stayed in the conversation` };
  };
  switch (id) {
    case 'sed': case 'poll': {
      const k = id === 'sed' ? 'edit with sed' : 'wait/poll';
      tl.forEach((e, i) => { if (e.k === k) { marks.push(i); items.push({ t: e.t, text: clip(e.b, 220) }); } });
      break;
    }
    case 'big-output': carried(byB(run.bigOutputs || [], (e, x) => e.b === x.cmd), x => clip(x.cmd, 160)); break;
    case 'shell-read': carried(byB(run.bigShellReads || [], (e, x) => e.b === x.cmd), x => clip(x.cmd, 160)); break;
    case 'big-read': carried(byB(run.bigReads || [], (e, x) => e.k === 'read' && e.b === x.path), x => `Read ${path.basename(String(x.path).replace(/\\/g, '/'))} whole`); break;
    case 'loop': {
      const loop = run.loop || J.topLoop(run.steps || []);
      if (!loop) break;
      const seq = loop.loop.split(' → '), st = fold(tl);
      for (let i = 0; i + seq.length <= st.length; i++) {
        if (!seq.every((k, j) => st[i + j].k === k)) continue;
        const from = st[i].from, to = st[i + seq.length - 1].to;
        for (let m = from; m <= to; m++) marks.push(m);
        items.push({ t: tl[from].t, text: st.slice(i, i + seq.length).map(s => say(s.from)).join(', then ') });
        i += seq.length - 1;
      }
      items.unshift({ t: null, text: `"${loop.loop}" came round ${loop.times} times; each round re-sends everything read so far` });
      break;
    }
    case 'explore': {
      const counts = new Map();
      tl.forEach((e, i) => { if (['read', 'search', 'shell', 'clock'].includes(e.k)) { marks.push(i); const s = say(i); counts.set(s, (counts.get(s) || 0) + 1); } });
      items.push({ t: null, text: `${marks.length} of ${tl.length} steps were reading and searching` });
      for (const [s, n] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6)) items.push({ t: null, text: `${s}${n > 1 ? ` (${n} times)` : ''}` });
      break;
    }
    case 'context': case 'context-cap': {
      const lim = id === 'context' ? ((rules && rules.limits && rules.limits.context_warn) || 150000) : ((rules && rules.limits && rules.limits.context_cap) || 200000);
      const cross = tl.findIndex(e => (e.ctx || 0) >= lim);
      if (cross >= 0) { marks.push(cross); items.push({ t: tl[cross].t, text: `Passed ${fmt(lim)} here, at step ${cross + 1} of ${tl.length}; ${tl.length - cross - 1} steps came after` }); }
      // the biggest jumps in context: what came in between two calls, named by the step just before
      const pts = run.ctxSeries || [], jumps = [];
      for (let i = 1; i < pts.length; i++) jumps.push({ t: pts[i].t, d: pts[i].ctx - pts[i - 1].ctx });
      for (const j of jumps.sort((a, b) => b.d - a.d).slice(0, 4)) {
        if (j.d < 2000) break;
        let i = -1; for (let m = 0; m < tl.length && tl[m].t <= j.t; m++) i = m;
        if (i >= 0) marks.push(i);
        items.push({ t: j.t, text: `+${fmt(j.d)} context after: ${i >= 0 ? say(i) : 'its own writing'}`, tokens: j.d });
      }
      items.push({ t: null, text: `Peak ${fmt(run.peak)} context over ${run.calls} calls` });
      break;
    }
    case 'tries':
      for (const tr of tries) items.push({ t: tr.at, text: `Try ${tr.n}${tr.at ? ` (${hm(tr.at)})` : ''}: ${tr.end ? tr.end.say : 'no ending logged'}${tr.run ? `; ${tr.run.minutes} min, peak ${fmt(tr.run.peak)}` : ''}` });
      break;
    case 'par': {
      const total = J.total(run), sp = run.spend || {}, all = (sp.start + sp.results + sp.conversation) || 1;
      items.push({ t: null, text: `${fmt(total)} tokens in ${run.calls} calls${par ? ` against a usual ${fmt(par)}` : ''}` });
      items.push({ t: null, text: `${Math.round(100 * sp.start / all)}% re-reading its start context, ${Math.round(100 * sp.results / all)}% re-reading tool output, ${Math.round(100 * sp.conversation / all)}% its own conversation` });
      if (run.peak) items.push({ t: null, text: `Peak context ${fmt(run.peak)}; every call re-reads the whole conversation, so a long run pays for its early reads again and again` });
      break;
    }
    case 'time': case 'time-near': items.push({ t: null, text: `${run.minutes} min of work in this try` }); break;
    case 'cost': case 'cost-near': { const u = ST.usd(run); items.push({ t: null, text: `about $${u == null ? '–' : u.toFixed(2)} at list price` }); break; }
    case 'variants':
      tl.forEach((e, i) => { if (e.k === 'write' && /\.(py|ps1|js|sh)$/i.test(e.b)) { marks.push(i); items.push({ t: e.t, text: say(i) }); } });
      break;
    default: {
      const m = Object.entries(run.models || {}).filter(([x]) => x && x !== '<synthetic>' && x !== '?').sort((a, b) => b[1] - a[1]);
      items.push({ t: null, text: `Models: ${m.map(([x, n]) => `${x} ${fmt(n)}`).join(', ') || 'none recorded'}${run.effort ? `; effort ${run.effort}` : ''}` });
    }
  }
  return { items, marks: [...new Set(marks)].sort((a, b) => a - b), cost };
}

// ---------------------------------------------------------------- the part's tries
// conductor log lines for one part (and its unblock helpers), oldest first
function partLog(logFile, id) {
  const text = read(logFile) || '', out = [];
  for (const l of text.split(/\r?\n/)) {
    const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \| ([\w-]+) \| (\S+) \| (.*)$/.exec(l);
    if (!m || (m[3] !== id && !m[3].startsWith(id + '-unblock'))) continue;
    out.push({ at: logMs(m[1]), action: m[2], id: m[3], say: ST.sayLog(m[2], m[3], m[4]) || `${m[2]}: ${clip(m[4], 160)}`, raw: m[4] });
  }
  return out;
}
const ENDS = new Set(['interrupted', 'kill', 'blocked', 'done', 'escalate', 'stopped', 'failed', 'held', 'debug-verdict']);

// tries: one per conductor launch (run N), with its prompt file, the log lines until the next launch, and its transcript
function triesOf({ cwd, part, log, runs }) {
  // split by line order, not time: a try's "interrupted" line carries the same second as the next launch
  const at = log.map((e, i) => (e.action === 'launch' && e.id === part.id ? i : -1)).filter(i => i >= 0);
  const launches = at.map(i => log[i]);
  const tries = launches.map((L, i) => {
    const next = launches[i + 1] ? launches[i + 1].at : Infinity;
    const n = +((/run (\d+)/.exec(L.raw) || [])[1] || i + 1);
    const events = log.slice(at[i], i + 1 < at.length ? at[i + 1] : log.length);
    const end = [...events].reverse().find(e => e.id === part.id && ENDS.has(e.action)) || null;
    // the skill version the conductor stamped on this launch (", skill v<N>"); null for launches before stamping
    const sv = /\bskill v(\d+)\b/.exec(L.raw);
    return { n, at: L.at, next, events, end: end && { action: end.action, say: end.say }, skillVersion: sv ? +sv[1] : null };
  });
  // a plan from before launch lines were kept: one try per recorded run, no times
  if (!tries.length) for (let n = 1; n <= (part.runs || 0); n++) tries.push({ n, at: null, next: Infinity, events: [], end: null });
  const pool = [...runs].sort((a, b) => String(a.start).localeCompare(String(b.start))), used = new Set();
  for (const t of tries) {
    const r = t.at ? pool.find(x => !used.has(x.id) && new Date(x.start).getTime() >= t.at - 90000 && new Date(x.start).getTime() < t.next)
      : pool.find(x => !used.has(x.id));
    if (r) { used.add(r.id); t.run = r; }
    const pf = part.session && path.join(cwd, 'hub-tools', 'stage', 'conductor', 'prompts', `${part.session}.run${t.n}.txt`);
    t.prompt = pf ? read(pf) : null;
    t.promptFile = pf && t.prompt != null ? path.relative(cwd, pf).replace(/\\/g, '/') : null;
  }
  return tries;
}

// the plan folder (where stairs.json, briefs, ledgers and integrity/ live)
function planDir(cwd, part) {
  const b = String(part.brief || part.ledger || '').replace(/\\/g, '/');
  const m = /^(.*?)\/briefs\//.exec(b) || /^(.*)\/[^/]+$/.exec(b);
  return m ? path.join(cwd, m[1]) : null;
}

// what the integrity watcher wrote about the part: its line in flags.log.md (with the lessons sent to later parts)
// and its section of plan-flags.md
function watcherNotes(dir, id) {
  if (!dir) return { log: [], summary: '' };
  const log = (read(path.join(dir, 'integrity', 'flags.log.md')) || '').split(/\r?\n/).filter(l => new RegExp(`^- \\S+ \\S+ ${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`).test(l));
  const pf = read(path.join(dir, 'integrity', 'plan-flags.md')) || '';
  const m = new RegExp(`^## ${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\([^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(pf);
  return { log: log.map(l => clip(l.replace(/^- /, ''), 400)), summary: m ? m[0].trim() : '' };
}

// what the ledger row and the tendency matcher need from a scanRun record beyond the dossier's summary numbers
function factsOf(r) {
  return { entrypoint: r.entrypoint || '', seq: r.seq || [], kinds: r.kinds || {}, steps: r.steps || [], hookBlocks: r.hookBlocks || 0,
    hookRefusals: r.hookRefusals || 0, leadRejections: r.leadRejections || 0, corrections: r.corrections || 0,
    polls: r.polls || 0, sedEdits: r.sedEdits || 0, maxVariants: r.maxVariants || 0, prompts: r.prompts || 0,
    bigReads: (r.bigReads || []).length, bigShellReads: (r.bigShellReads || []).length, bigOutputs: (r.bigOutputs || []).length,
    filesEdited: Object.keys(r.files || {}).length, gates: (r.gates || []).map(g => ({ cmd: String(g.cmd || ''), ok: g.ok, own: !!g.own })) };
}

// one part, everything a person needs to see why it went the way it did.
//   runs: this part's transcripts (scanRun records with timeline), any order; skillDir: the Forge draft's skill folder
function dossier({ cwd, plan, part, runs = [], skillDir = null, rules = null, par = null }) {
  // a plain plan (the user's own session, hub-tools/stage/plain) has no conductor log: each session that worked on
  // the part is one try, its run the stretch of that transcript between the part's start and done
  const plain = plan.kind === 'plain';
  const log = plain ? [] : partLog(path.join(cwd, 'hub-tools', 'stage', 'conductor', plan.name + '.log'), part.id);
  const tries = plain ? [...runs].sort((a, b) => String(a.start).localeCompare(String(b.start))).map((r, i, all) => ({
    n: i + 1, at: Date.parse(r.start), next: Infinity, events: [], run: r, skillVersion: plan.skillVersion || null, prompt: null, promptFile: null,
    end: i === all.length - 1 && part.status === 'done' ? { action: 'done', say: `${part.id} finished${part.lastStep ? `: ${part.lastStep}` : ''}` } : null,
  })) : triesOf({ cwd, part, log, runs });
  const job = part.jobKey || J.JOB_FILE[(/^stage-([a-z0-9]+)-/i.exec(part.session || '') || [])[1]] || '';
  // problems: each try's flags merged by id; the tries flag once for the part
  const probs = new Map();
  const put = (f, n, ev) => {
    const p = probs.get(f.id) || { id: f.id, fam: f.fam, level: f.level, text: f.text, source: f.source, tries: [], evidence: {} };
    if (f.level === 'over') p.level = 'over';
    if (n != null) { p.tries.push(n); p.evidence[n] = ev; p.text = f.text; } else p.evidence.all = ev;
    probs.set(f.id, p);
  };
  for (const f of ST.flagsFor(part, null, { rules })) put(f, null, evidence(f.id, null, { tries }));
  for (const t of tries) {
    if (!t.run) continue;
    const r = t.run;
    if (!r.loop) r.loop = J.topLoop(r.steps || []);
    t.flags = ST.flagsFor({ ...part, runs: 1, status: 'done' }, r, { par, rules });
    for (const f of t.flags) put(f, t.n, evidence(f.id, r, { tries, rules, par }));
  }
  const rank = p => (p.fam === 'limit' ? (p.level === 'over' ? 0 : 1) : p.fam === 'work' ? 2 : 3);
  // outside the workflow (no hub-tools/stage/WORKFLOW) its skill was never in force, so no flag traces to its lines
  const sk = rules && rules.workflow === false ? null : skillDir;
  const problems = [...probs.values()].map(p => ({ ...p, target: targetFor(p.id, rules || {}), anchors: anchorsFor(p.id, sk, job) }))
    .sort((a, b) => rank(a) - rank(b) || b.tries.length - a.tries.length);
  const abs = p => p && (path.isAbsolute(p) ? p : path.join(cwd, p));
  const ledger = read(abs(part.ledger)) || '';
  return {
    plan: plan.name, plain, part, job, jobFile: job ? `references/jobs/${job}.md` : null,
    brief: plain ? [`PART ${part.id} of plain plan ${plan.name}${plan.folder ? ` (in ${plan.folder})` : ''}`, part.work && `WORK: ${part.work}`, part.gate && `GATE: ${part.gate}`,
      part.left && part.left.length && `LEFT: ${part.left.join('; ')}`].filter(Boolean).join('\n') : read(abs(part.brief)) || '',
    briefFile: plain ? plan.stairs : part.brief || '', ledger: ledger.length > 8000 ? '…\n' + ledger.slice(-8000) : ledger, ledgerFile: part.ledger || '',
    report: part.session ? (read(path.join(cwd, 'hub-tools', 'stage', 'roles', part.session + '.txt')) || '') : '',
    tries: tries.map(t => ({ n: t.n, at: t.at, end: t.end, skillVersion: t.skillVersion, prompt: t.prompt, promptFile: t.promptFile, events: t.events.map(e => ({ at: e.at, action: e.action, id: e.id, say: e.say })),
      flags: t.flags || [], run: t.run ? {
        id: t.run.id, start: t.run.start, minutes: t.run.minutes, peak: t.run.peak, calls: t.run.calls, total: J.total(t.run), usd: ST.usd(t.run), outcome: t.run.outcome,
        lastText: t.run.lastText, model: ST.mainModel(t.run), effort: t.run.effort || '',
        gates: (t.run.gates || []).map(g => ({ cmd: clip(g.cmd, 160), ok: g.ok })), pipedGates: t.run.pipedGates || 0,
        timeline: (t.run.timeline || []).map(e => ({ t: e.t, k: e.k, c: e.c, ok: e.ok, ctx: e.ctx, say: ST.sayStep(e), b: clip(e.b, 220) })),
        facts: factsOf(t.run),
      } : null })),
    problems, watcher: watcherNotes(planDir(cwd, part), part.id),
  };
}

// ---------------------------------------------------------------- the workflow's jobs and tools
// every job file of the skill, with its title, and the model and cap SKILL.md's jobs table plans for it
function jobFiles(skillDir) {
  const dir = skillDir && path.join(skillDir, 'references', 'jobs');
  if (!dir || !fs.existsSync(dir)) return [];
  const skill = (read(path.join(skillDir, 'SKILL.md')) || '').split(/\r?\n/);
  return fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort().map(f => {
    const key = f.replace(/\.md$/, ''), text = read(path.join(dir, f)) || '';
    const h = /^#\s*Job:\s*(.+)$/m.exec(text);
    const row = skill.find(l => l.startsWith('|') && l.includes(`jobs/${f}`));
    const cells = row ? row.split('|').map(s => s.trim()).filter(Boolean) : [];
    const steps = locate(text, { heading: /^##\s*Workflow/ }) || locate(text, { heading: /^#\s*Job/ });
    return { key, file: `references/jobs/${f}`, title: h ? h[1].trim() : key, name: cells[0] ? cells[0].replace(/\s*\(.*\)\s*$/, '') : (h ? h[1].replace(/\s*\(.*$/, '') : key),
      model: cells[2] || '', cap: cells[3] || '', workflow: steps ? { start: steps.start, end: steps.end, text: steps.text } : null, text };
  });
}

// the hub tools the skill tells sessions to use: how to spot one in a command, and the flags it is there to prevent
// (a part flagged for one of those did without the tool, or used it badly)
const TOOLS = [
  { key: 'rundigest', label: 'rundigest', does: 'runs a gate, build or noisy command and gives the conversation only the exit code, the gate lines and the tail', use: /rundigest/i, prevents: ['big-output'] },
  { key: 'rag', label: 'code index (rag/search.py)', does: 'finds code by words before any file is read', use: /rag[\\/]search\.py|hub-tools[\\/]rag/i, prevents: ['explore', 'shell-read', 'big-read'] },
  { key: 'quicktest', label: 'quicktest', does: 'runs single tests between edits', use: /quicktest/i, prevents: ['loop'] },
  { key: 'mutant', label: 'mutant', does: 'shows a gate fails on the old code (the KILLED line)', use: /mutant\.ps1|scriptmut/i, prevents: [] },
  { key: 'simstats', label: 'simstats', does: 'reports tuned numbers on held-out seeds', use: /simstats/i, prevents: [] },
  { key: 'partcopy', label: 'partcopy', does: 'gives a part its own copy of a shared tree and lands it whole', use: /partcopy/i, prevents: [] },
  { key: 'safekill', label: 'safekill', does: 'stops a process by its PID and tree', use: /safekill/i, prevents: [] },
  { key: 'hooks', label: 'context guard (hooks)', does: 'tells a session its context size and when to land and hand off', use: null, auto: true, prevents: ['context', 'context-cap'] },
  { key: 'blender-live', label: 'live Blender', does: 'drives a part\'s own Blender window', use: /blender-live|live_(exec|frame|screenshot|save|start)/i, prevents: [] },
  { key: 'preflight', label: 'preflight', does: 'checks the running server has what was built, before the user plays', use: /preflight/i, prevents: [], lead: true },
  { key: 'lanefit', label: 'lanefit', does: 'cuts a plan into parts', use: /lanefit/i, prevents: [], lead: true },
  { key: 'tokenmeter', label: 'tokenmeter', does: 'answers what something cost', use: /tokenmeter/i, prevents: [], lead: true },
];
function toolsFor(skillDir) {
  if (!skillDir) return [];
  const files = ['SKILL.md', 'references/stage-rules.md', ...(fs.existsSync(path.join(skillDir, 'references', 'jobs')) ? fs.readdirSync(path.join(skillDir, 'references', 'jobs')).filter(f => f.endsWith('.md')).map(f => `references/jobs/${f}`) : [])];
  return TOOLS.map(t => {
    const mentions = [];
    for (const f of files) {
      const text = read(path.join(skillDir, f));
      if (!text) continue;
      const lines = text.split(/\r?\n/);
      lines.forEach((l, i) => {
        if (!new RegExp(`hub-tools/${t.key}\\b`).test(l) || mentions.some(m => m.file === f && i + 1 >= m.start && i + 1 <= m.end)) return;
        // the paragraph (shared rules) or the bullet with its run-on lines that names the tool
        let s = i, e = i;
        if (/stage-rules\.md$/.test(f)) { while (s > 0 && lines[s - 1].trim()) s--; while (e + 1 < lines.length && lines[e + 1].trim()) e++; }
        else { while (s > 0 && /^\s{2,}\S/.test(lines[s]) && lines[s - 1].trim()) s--; while (e + 1 < lines.length && /^\s{2,}\S/.test(lines[e + 1])) e++; }
        mentions.push({ file: f, start: s + 1, end: e + 1, text: lines.slice(s, e + 1).join('\n') });
      });
    }
    return { key: t.key, label: t.label, does: t.does, prevents: t.prevents, auto: !!t.auto, lead: !!t.lead, use: t.use ? t.use.source : null, mentions };
  }).filter(t => t.mentions.length);
}

// ---------------------------------------------------------------- fixes and their outcome on later runs
// a fix: { flag, sessionKey, savedAs, ... }; builds: the draft's ships; later: scanRun records of the same job's runs
function fixStatus(fix, builds, later, { rules = null } = {}) {
  const ship = (builds || []).filter(b => b.version >= fix.savedAs).sort((a, b) => a.at.localeCompare(b.at))[0];
  if (!ship) return { state: 'saved', label: `in the draft as version ${fix.savedAs}; not shipped yet` };
  const after = (later || []).filter(r => r.start && r.start > ship.at).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  if (!after.length) return { state: 'shipped', shippedAt: ship.at, label: `shipped ${String(ship.at).slice(0, 16).replace('T', ' ')}; waiting for the next ${fix.sessionKey === 'plain' ? 'session of yours' : `${fix.sessionKey} run`}` };
  // a retired flag is still checked here: a fix for it held or came back whatever the flag views show
  const judge = rules && Array.isArray(rules.retired) ? { ...rules, retired: [] } : rules;
  const checks = after.map(r => {
    if (!r.loop) r.loop = J.topLoop(r.steps || []);
    const had = ST.flagsFor({ status: 'done', runs: 1, jobKey: fix.job, effort: 'medium' }, r, { rules: judge }).some(f => f.id === fix.flag);
    return { title: r.title, start: r.start, had };
  });
  const back = checks.filter(c => c.had).length;
  return { state: back ? 'back' : 'held', shippedAt: ship.at, checks,
    label: back ? `came back in ${back} of ${checks.length} later runs` : `held in ${checks.length} later run${checks.length > 1 ? 's' : ''}` };
}

// the transcripts a project's sessions keep under <session>/subagents (Agent and Workflow runs, at any depth)
function subagentFiles(dir) {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.jsonl') ? [path.join(d, e.name)] : []);
  return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'subagents')))
    .flatMap(e => walk(path.join(dir, e.name, 'subagents')));
}

// a plain part's runs: the stretch of each session that worked on its plan between the part's start and done, from the
// Jobs project folder and the plan folder's own project, subagents' transcripts included (a part may run in those
// alone). `scan(file, opts)` defaults to J.scanRun (the app passes a cached one); the part's gate field names the checks
// to count as gates.
async function plainRuns({ projects, dir, cwd, plan, part, now = Date.now(), timeline = false, scan = J.scanRun }) {
  // a part left started but not running (blocked, waiting, removed) has no end of its own: it ends at the plan file's
  // last change (22 such parts on my repo each read up to all 940 transcripts, the bulk of a 4 min plan list)
  const end = part.ended || part.status === 'running' || !plan.touched ? now : Math.min(now, plan.touched);
  const w = ST.plainWindow(part, end), out = [];
  if (!w) return out;
  const other = ST.claudeProjectDir(projects, plan.folder);
  const dirs = [dir, ...(other && path.resolve(other).toLowerCase() !== path.resolve(dir).toLowerCase() ? [other] : [])].filter(d => d && fs.existsSync(d));
  const gateNames = J.partGateNames(part.gate), partKeys = J.ownGateKeys(part.gate);
  for (const full of dirs.flatMap(d => [...fs.readdirSync(d).filter(x => x.endsWith('.jsonl')).map(x => path.join(d, x)), ...subagentFiles(d)])) {
    if (fs.statSync(full).mtimeMs < w.from) continue;
    // a transcript that began after the part ended holds none of its window (without this every old part read every
    // newer transcript whole: 99 plans on my repo took over 15 min and froze the window)
    const began = firstAt(full);
    if (began && began > w.to) continue;
    const r = await scan(full, { timeline, from: w.from, to: w.to, gateNames, partKeys });
    // a session whose stretch ends before the part's own start only closed out earlier work (a handoff) in the lead-in
    if (part.started && r.end && Date.parse(r.end) < part.started) continue;
    if (ST.workedOnPlain(r, plan, cwd)) out.push(r);
  }
  return out;
}

// when a transcript began: the first "timestamp" in its first 64 KB (ms), null when none is there; cached by file
// (a transcript's first entry never changes)
const firstAtCache = new Map();
function firstAt(full) {
  if (firstAtCache.has(full)) return firstAtCache.get(full);
  let at = null;
  try {
    const fd = fs.openSync(full, 'r'), b = Buffer.alloc(65536), n = fs.readSync(fd, b, 0, 65536, 0); fs.closeSync(fd);
    const m = /"timestamp":"([^"]+)"/.exec(b.toString('utf8', 0, n));
    const t = m ? Date.parse(m[1]) : NaN;
    at = Number.isFinite(t) ? t : null;
  } catch { at = null; }
  if (at !== null) firstAtCache.set(full, at);
  return at;
}

// a transcript's session title (the "customTitle" in its first 4 KB), '' when it has none
function titleOf(full) {
  try {
    const fd = fs.openSync(full, 'r'), b = Buffer.alloc(4096), n = fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd);
    return (/"customTitle":"([^"]*)"/.exec(b.toString('utf8', 0, n)) || [])[1] || '';
  } catch { return ''; }
}

// a conductor part's runs: every transcript of its session title touched since `since` (its tries share the title).
// `titled` (a cached titleOf) and `scan` (a cached scanRun) are the app's.
async function titledRuns({ dir, title, since = 0, titled = titleOf, scan = full => J.scanRun(full, { timeline: true }) }) {
  const out = [];
  if (!title || !dir || !fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.jsonl'))) {
    const full = path.join(dir, f);
    if (fs.statSync(full).mtimeMs < since || titled(full) !== title) continue;
    out.push(await scan(full));
  }
  return out;
}

module.exports = { factsOf, plainRuns, titledRuns, titleOf, jobFiles, toolsFor, TOOLS, dossier, evidence, anchorsFor, locate, triesOf, partLog, fold, targetFor, fixStatus, watcherNotes, planDir, ANCHORS };
